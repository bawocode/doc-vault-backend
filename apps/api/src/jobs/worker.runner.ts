import { Inject, Injectable, Logger, OnApplicationShutdown, OnModuleInit } from '@nestjs/common';
import { UnrecoverableError, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { PurgeProcessor } from './processors/purge.processor.js';
import { ExportProcessor } from '../privacy/export.processor.js';
import { AccountPurgeProcessor } from '../privacy/account-purge.processor.js';
import { NotifyProcessor } from '../notify/notify.processor.js';
import { ResearchProcessor } from '../research/research.processor.js';
import { ReaperService } from './processors/reaper.service.js';
import { EmbedProcessor } from '../embed/embed.processor.js';
import { SummariseProcessor } from '../summarise/summarise.processor.js';
import { IntelligenceProcessor } from '../intelligence/intelligence.processor.js';
import { QUEUE_PREFIX, QUEUES, type QueueName } from './queues.js';
import { QueueService } from './queue.service.js';
import { queueDepthSource, queueJobDuration, queueJobs } from '../metrics/metrics.js';
import { assertQueuePayload } from '@docvault/contracts/openapi-validator';

/** Node queue consumers for ROLE=worker (ADR-0005) plus the repeatable maintenance sweep. */
@Injectable()
export class WorkerRunner implements OnModuleInit, OnApplicationShutdown {
  private readonly log = new Logger(WorkerRunner.name);
  private readonly workers: Worker[] = [];
  private readonly connections: Redis[] = [];

  constructor(
    @Inject(ENV) private readonly env: Env,
    private readonly queues: QueueService,
    private readonly purge: PurgeProcessor,
    private readonly summarise: SummariseProcessor,
    private readonly intelligence: IntelligenceProcessor,
    private readonly embed: EmbedProcessor,
    private readonly reaper: ReaperService,
    private readonly exportJob: ExportProcessor,
    private readonly accountPurge: AccountPurgeProcessor,
    private readonly notify: NotifyProcessor,
    private readonly research: ResearchProcessor,
  ) {}

  async onModuleInit(): Promise<void> {
    // Queue depth, read when Prometheus scrapes (worker only): backlog and failures per queue.
    queueDepthSource.read = async () => {
      const out: { queue: string; state: string; n: number }[] = [];
      for (const name of Object.values(QUEUES)) {
        const counts = await this.queues
          .queue(name)
          .getJobCounts('waiting', 'delayed', 'active', 'failed')
          .catch(() => null);
        if (counts) for (const [state, n] of Object.entries(counts)) out.push({ queue: name, state, n });
      }
      return out;
    };
    this.consume(QUEUES.documentPurge, 4, 'DocumentPurge', (d) => this.purge.process(d as never));
    // Model-bound stages: capped across every worker process (global concurrency), not per process.
    await this.queues.queue(QUEUES.ingestSummarise).setGlobalConcurrency(this.env.SUMMARISE_CONCURRENCY);
    await this.queues.queue(QUEUES.ingestEmbed).setGlobalConcurrency(this.env.EMBED_CONCURRENCY);
    this.consume(QUEUES.ingestSummarise, this.env.SUMMARISE_CONCURRENCY, 'IngestSummarise', (d, job) =>
      this.summarise.process(d as never, job),
    );
    this.consume(QUEUES.ingestEmbed, this.env.EMBED_CONCURRENCY, 'IngestEmbed', (d, job) =>
      this.embed.process(d as never, job),
    );
    await this.queues.queue(QUEUES.ingestExtract).setGlobalConcurrency(this.env.EXTRACT_CONCURRENCY);
    this.consume(QUEUES.ingestExtract, this.env.EXTRACT_CONCURRENCY, 'IngestExtract', (d, job) =>
      this.intelligence.process(d as never, job),
    );
    this.consume(QUEUES.export, 1, 'Export', (d, job) => this.exportJob.process(d as never, job));
    this.consume(QUEUES.accountPurge, 2, 'AccountPurge', (d) => this.accountPurge.process(d as never));
    this.consume(QUEUES.notify, 4, 'Notify', (d) => this.notify.process(d as never));
    // Research is model-bound: 2 at a time keeps a self-hosted model responsive.
    this.consume(QUEUES.research, 2, 'Research', (d, job) => this.research.process(d as never, job));
    this.consume(QUEUES.maintenance, 1, null, () => this.reaper.sweep());
    await this.queues
      .queue(QUEUES.maintenance)
      .upsertJobScheduler('reaper', { every: 60_000 }, { name: 'reaper', data: {} });
  }

  private consume(
    name: QueueName,
    concurrency: number,
    schema: string | null,
    handler: (data: unknown, job: JobAttempt) => Promise<unknown>,
  ) {
    const connection = new Redis(this.env.REDIS_URL, { maxRetriesPerRequest: null });
    connection.on('error', () => undefined);
    this.connections.push(connection);
    const worker = new Worker(
      name,
      async (job: Job) => {
        if (schema) {
          try {
            assertQueuePayload(schema, job.data); // a malformed payload is a producer bug: never retry
          } catch (e) {
            throw new UnrecoverableError(`PAYLOAD_INVALID: ${(e as Error).message}`);
          }
        }
        return handler(job.data, { attempt: job.attemptsMade + 1, maxAttempts: job.opts.attempts ?? 1 });
      },
      { connection, prefix: QUEUE_PREFIX, concurrency, lockDuration: 60_000 },
    );
    worker.on('failed', (job, err) => {
      queueJobs.inc({ queue: name, outcome: 'failed' });
      this.log.warn(`${name} job ${job?.id} failed: ${err.message}`);
    });
    worker.on('completed', (job) => {
      queueJobs.inc({ queue: name, outcome: 'completed' });
      if (job.processedOn && job.finishedOn)
        queueJobDuration.observe({ queue: name }, (job.finishedOn - job.processedOn) / 1000);
    });
    this.workers.push(worker);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled(this.workers.map((w) => w.close()));
    for (const c of this.connections) c.disconnect();
  }
}

/** Which attempt of a job is running (for "last attempt" fallbacks). */
export interface JobAttempt {
  attempt: number;
  maxAttempts: number;
}

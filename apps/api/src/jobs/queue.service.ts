import { Inject, Injectable, OnApplicationShutdown } from '@nestjs/common';
import type { DocumentPurge, IngestRead } from '@docvault/contracts';
import { Queue } from 'bullmq';
import { Redis } from 'ioredis';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { QUEUE_PREFIX, QUEUES, type QueueName } from './queues.js';

export const readJobId = (documentId: string, pipelineVersion: number, attempt: number) =>
  `read.${documentId}.${pipelineVersion}.${attempt}`;

/** Default job options per queue (background-processing §1). */
const DEFAULTS: Partial<
  Record<QueueName, { attempts: number; backoff: { type: 'exponential'; delay: number } }>
> = {
  [QUEUES.ingestRead]: { attempts: 3, backoff: { type: 'exponential', delay: 10_000 } },
  [QUEUES.documentPurge]: { attempts: 10, backoff: { type: 'exponential', delay: 30_000 } },
  // Export resumes from its checkpoint on each retry; account purge must finish, so it retries long.
  [QUEUES.export]: { attempts: 6, backoff: { type: 'exponential', delay: 30_000 } },
  [QUEUES.accountPurge]: { attempts: 20, backoff: { type: 'exponential', delay: 30_000 } },
  [QUEUES.notify]: { attempts: 5, backoff: { type: 'exponential', delay: 10_000 } },
  // Research resumes from its saved step on each retry; transient AI errors get a few tries.
  [QUEUES.research]: { attempts: 3, backoff: { type: 'exponential', delay: 15_000 } },
};

/**
 * Producer side of the queues. Deterministic job ids make enqueueing idempotent: re-adding
 * `read.{documentId}.{pv}.{attempt}` while it exists is a no-op (BullMQ rejects `:` in custom ids) (background-processing §2, ADR-0005).
 */
@Injectable()
export class QueueService implements OnApplicationShutdown {
  private readonly connection: Redis;
  private readonly queues = new Map<QueueName, Queue>();

  constructor(@Inject(ENV) private readonly env: Env) {
    // BullMQ needs its own blocking-friendly connection (no offline-queue fail-fast).
    // Producer-only connection (no blocking commands), so a command timeout is safe: enqueueing
    // during a Redis partition fails in 5 s instead of hanging the request.
    this.connection = new Redis(env.REDIS_URL, { maxRetriesPerRequest: null, commandTimeout: 5_000 });
    this.connection.on('error', () => undefined); // reported by readiness; avoid unhandled events
  }

  queue(name: QueueName): Queue {
    let q = this.queues.get(name);
    if (!q) {
      q = new Queue(name, {
        connection: this.connection,
        prefix: QUEUE_PREFIX,
        defaultJobOptions: {
          removeOnComplete: { age: 86_400, count: 10_000 },
          removeOnFail: { age: 7 * 86_400 },
          ...DEFAULTS[name],
        },
      });
      this.queues.set(name, q);
    }
    return q;
  }

  /**
   * "Documents ready" batching (OQ-15): the first document to become ready opens a window (a Redis key
   * that expires with it) and schedules one notification at its end; documents that become ready inside
   * the window are picked up by that job. Returns the job id, or null when a window is already open.
   */
  async notifyDocumentsReady(userId: string): Promise<string | null> {
    const windowMs = this.env.NOTIFY_BATCH_MS;
    const opened = Date.now();
    const ok = await this.connection.set(
      `${QUEUE_PREFIX}:notify-window:${userId}`,
      String(opened),
      'PX',
      Math.max(windowMs, 1),
      'NX',
    );
    if (ok !== 'OK') return null;
    const jobId = `notify.${userId}.documents_ready.${opened}`;
    await this.queue(QUEUES.notify).add(
      'notify',
      { v: 1, userId, kind: 'documents_ready' },
      { jobId, delay: windowMs },
    );
    return jobId;
  }

  /** `attempt` makes a user's Retry a new job (re-adding a finished id is a no-op). */
  async enqueueResearch(
    payload: {
      v: 1;
      userId: string;
      researchId: string;
      resumeFrom: 'decompose' | 'retrieve' | 'write' | 'verify';
    },
    attempt = 1,
  ): Promise<string> {
    const jobId = `research.${payload.researchId}.${attempt}`;
    await this.queue(QUEUES.research).add('research', payload, { jobId });
    return jobId;
  }

  /** Only when the user chose "Continue in background" (OQ-15). */
  async notifyResearchFinished(userId: string, researchId: string): Promise<string> {
    const jobId = `notify.${userId}.research_finished.${researchId}`;
    await this.queue(QUEUES.notify).add(
      'notify',
      { v: 1, userId, kind: 'research_finished', refId: researchId },
      { jobId },
    );
    return jobId;
  }

  async notifyExportReady(userId: string, exportId: string): Promise<string> {
    const jobId = `notify.${userId}.export_ready.${exportId}`;
    await this.queue(QUEUES.notify).add(
      'notify',
      { v: 1, userId, kind: 'export_ready', refId: exportId },
      { jobId },
    );
    return jobId;
  }

  /**
   * Document Intelligence (plan §2.2): queued once the summary has finished, so the model's one slot
   * isn't asked for both at once; deterministic id per extractor version.
   */
  async enqueueExtract(
    userId: string,
    documentId: string,
    extractorVersion: number,
    opts: { reason?: 'ingest' | 'retry' | 'backfill' | 'reextract'; priority?: number; jobId?: string } = {},
  ): Promise<string> {
    const jobId = opts.jobId ?? `extract.${documentId}.${extractorVersion}`;
    await this.queue(QUEUES.ingestExtract).add(
      'extract',
      { v: 1, userId, documentId, extractorVersion, reason: opts.reason ?? 'ingest' },
      {
        jobId,
        attempts: 3,
        backoff: { type: 'exponential', delay: 30_000 },
        ...(opts.priority ? { priority: opts.priority } : {}),
      },
    );
    return jobId;
  }

  /** `attempt` makes a user-triggered retry a new job (re-adding a failed job's id would be a no-op). */
  async enqueueRead(payload: IngestRead, attempt = 1, priority?: number): Promise<string> {
    const jobId = readJobId(payload.documentId, payload.pipelineVersion, attempt);
    await this.queue(QUEUES.ingestRead).add('read', payload, priority ? { jobId, priority } : { jobId });
    return jobId;
  }

  async enqueuePurge(payload: DocumentPurge): Promise<string> {
    const jobId = `purge.${payload.documentId}`;
    await this.queue(QUEUES.documentPurge).add('purge', payload, { jobId });
    return jobId;
  }

  /** `run` makes a user's Resume a new job: re-adding a finished job's id would be a no-op. */
  async enqueueExport(payload: { v: 1; userId: string; exportId: string }, run = 1): Promise<string> {
    const jobId = `export.${payload.exportId}.${run}`;
    await this.queue(QUEUES.export).add('export', payload, { jobId });
    return jobId;
  }

  async enqueueAccountPurge(payload: {
    v: 1;
    userId: string;
    reference: string;
    emailHash: string;
  }): Promise<string> {
    const jobId = `account-purge.${payload.userId}`;
    await this.queue(QUEUES.accountPurge).add('account-purge', payload, { jobId });
    return jobId;
  }

  /** Best effort: drop waiting/delayed jobs for a document that is being deleted. */
  async removeWaiting(name: QueueName, jobId: string): Promise<void> {
    const job = await this.queue(name).getJob(jobId);
    if (job && ((await job.isWaiting()) || (await job.isDelayed())))
      await job.remove().catch(() => undefined);
  }

  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([...this.queues.values()].map((q) => q.close()));
    this.connection.disconnect();
  }
}

/**
 * BullMQ priority from a user's backlog (lower runs first): a single upload gets 1 and jumps ahead
 * of another user's bulk batch, whose documents keep their order (1, 2, 3, …). Capped well inside
 * BullMQ's 2^21 limit.
 */
export function fairPriority(backlog: number): number {
  return Math.min(Math.max(1, backlog), 100_000);
}

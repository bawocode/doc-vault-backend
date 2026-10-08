import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNotNull, lt, sql } from 'drizzle-orm';
import type { Db } from '../../infra/infra.module.js';
import { MAINT_DB } from '../../infra/infra.module.js';
import { documents, exportsTable, feedback, jobs, uploadSessions } from '../../db/schema/index.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { EventsPublisher } from '../../events/events.publisher.js';
import { StorageService } from '../../storage/storage.service.js';
import { QUEUES } from '../queues.js';
import { EXTRACTOR_VERSION } from '../../intelligence/catalog.js';
import { QueueService, readJobId } from '../queue.service.js';

export const STAGE_DEADLINE_MS = { read: 20 * 60_000, summarise: 15 * 60_000 };
const LOST_AFTER_MS = 2 * 60_000;
/**
 * A ready document whose summary or embeddings never finished (model server down past every retry,
 * Redis lost the job, the worker restarted) is resumed after this quiet time: 15 min while pending,
 * 45 min once a background retry (30 min delay) may already be scheduled.
 */
export const RESUME_AFTER_MS = { pending: 15 * 60_000, retrying: 45 * 60_000 };
/** Resumed per sweep, oldest first, so a backlog (bulk upload, long outage) drains without a stampede. */
export const RESUME_PER_SWEEP = 20;
/**
 * Catch-up runs last: BullMQ runs un-prioritised jobs before prioritised ones, so resumed work gets
 * the lowest priority and never delays a fresh upload (whose priority is its owner's backlog).
 */
export const RESUME_PRIORITY = 2_000_000;

export interface ReaperReport {
  expiredExports: number;
  requeuedRead: number;
  requeuedSummarise: number;
  timedOut: number;
  expiredUploads: number;
  requeuedPurge: number;
  resumedSummaries: number;
  resumedEmbeddings: number;
  resumedExtractions: number;
  /** Documents queued for re-extraction by a newer extractor. */
  upgradedExtractions: number;
}

/**
 * Maintenance sweep (background-processing §3), every minute, as the BYPASSRLS maintenance role.
 * Recovers lost stage transitions (crash between commit and enqueue), times out stuck stages,
 * expires abandoned uploads, and re-queues purges. All actions are idempotent.
 */
@Injectable()
export class ReaperService {
  private readonly log = new Logger(ReaperService.name);

  constructor(
    @Inject(MAINT_DB) private readonly maint: Db | null,
    private readonly queues: QueueService,
    private readonly storage: StorageService,
    private readonly events: EventsPublisher,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async sweep(now = new Date()): Promise<ReaperReport> {
    const report: ReaperReport = {
      requeuedRead: 0,
      requeuedSummarise: 0,
      timedOut: 0,
      expiredUploads: 0,
      requeuedPurge: 0,
      expiredExports: 0,
      resumedSummaries: 0,
      resumedEmbeddings: 0,
      resumedExtractions: 0,
      upgradedExtractions: 0,
    };
    const db = this.maint;
    if (!db) {
      this.log.warn('DATABASE_URL_MAINT not set: reaper disabled');
      return report;
    }
    const lostBefore = new Date(now.getTime() - LOST_AFTER_MS);
    const inflight = await db
      .select()
      .from(documents)
      .where(and(inArray(documents.status, ['processing', 'deleting']), lt(documents.updatedAt, lostBefore)));

    for (const d of inflight) {
      const age = now.getTime() - d.updatedAt.getTime();
      if (d.status === 'deleting') {
        if (!(await this.isLive(QUEUES.documentPurge, `purge.${d.id}`))) {
          await this.queues.enqueuePurge({ v: 1, userId: d.userId, documentId: d.id });
          report.requeuedPurge++;
        }
        continue;
      }
      const deadline = d.stage === 'read' ? STAGE_DEADLINE_MS.read : STAGE_DEADLINE_MS.summarise;
      if (d.stage === 'read') {
        const [latest] = await db
          .select({ attempt: jobs.attempt })
          .from(jobs)
          .where(and(eq(jobs.documentId, d.id), eq(jobs.stage, 'read')))
          .orderBy(sql`${jobs.attempt} desc`)
          .limit(1);
        const attempt = latest?.attempt ?? 1;
        const live = await this.isLive(QUEUES.ingestRead, readJobId(d.id, d.pipelineVersion, attempt));
        if (age > deadline) {
          await this.fail(db, d.id, d.userId, 'STAGE_TIMEOUT');
          report.timedOut++;
        } else if (!live) {
          await this.queues.enqueueRead(
            {
              v: 1,
              userId: d.userId,
              documentId: d.id,
              pipelineVersion: d.pipelineVersion,
              blobKey: d.blobKey,
              declaredFileType: d.fileType as 'pdf' | 'docx',
              sha256: d.sha256.toString('hex'),
              sizeBytes: d.sizeBytes,
            },
            attempt,
          );
          report.requeuedRead++;
        }
      } else if (d.stage === 'summarise') {
        const summariseLive = await this.isLive(
          QUEUES.ingestSummarise,
          `summarise.${d.id}.${d.pipelineVersion}`,
        );
        const embedLive = await this.isLive(QUEUES.ingestEmbed, `embed.${d.id}.1`);
        if (!summariseLive && !embedLive) {
          // Re-adding with the deterministic ids is a no-op if they still exist; otherwise they run again.
          await this.queues.queue(QUEUES.ingestSummarise).add(
            'summarise',
            {
              v: 1,
              userId: d.userId,
              documentId: d.id,
              pipelineVersion: d.pipelineVersion,
              reason: 'retry',
            },
            { jobId: `summarise.${d.id}.${d.pipelineVersion}.r${now.getTime()}` },
          );
          report.requeuedSummarise++;
        }
      }
    }

    await this.resumeUnfinished(db, now, report);
    await this.resumeExtractions(db, now, report);

    // Abandoned uploads (24 h session TTL).
    const expired = await db
      .select()
      .from(uploadSessions)
      .where(and(eq(uploadSessions.status, 'active'), lt(uploadSessions.expiresAt, now)));
    for (const s of expired) {
      await this.storage.abortMultipart(s.objectKey, s.s3UploadId);
      await db.update(uploadSessions).set({ status: 'expired' }).where(eq(uploadSessions.id, s.id));
      await db
        .update(documents)
        .set({ status: 'failed', failureStage: 'upload', failureCode: 'UPLOAD_EXPIRED' })
        .where(and(eq(documents.id, s.documentId), eq(documents.status, 'uploading')));
      await this.events.publish(s.userId, { type: 'sync' });
      report.expiredUploads++;
    }

    // Exports (PRIV-2): the ZIP goes when its 7-day link ends; abandoned multipart uploads are released.
    const doneExports = await db
      .select()
      .from(exportsTable)
      .where(and(eq(exportsTable.status, 'ready'), lt(exportsTable.expiresAt, now)));
    for (const e of doneExports) {
      if (e.objectKey) await this.storage.deleteObject(e.objectKey).catch(() => undefined);
      await db
        .update(exportsTable)
        .set({ status: 'expired', objectKey: null })
        .where(eq(exportsTable.id, e.id));
      report.expiredExports++;
    }
    const abandoned = await db
      .select()
      .from(exportsTable)
      .where(
        and(
          inArray(exportsTable.status, ['failed', 'cancelled']),
          isNotNull(exportsTable.checkpoint),
          lt(exportsTable.createdAt, new Date(now.getTime() - 24 * 3600 * 1000)),
        ),
      );
    for (const e of abandoned) {
      const cp = e.checkpoint!;
      await this.storage.abortMultipart(`u/${e.userId}/exports/${e.id}.zip`, cp.multipartUploadId);
      await db.update(exportsTable).set({ checkpoint: null }).where(eq(exportsTable.id, e.id));
    }
    // Feedback is kept 90 days (database-design §3).
    await db.delete(feedback).where(lt(feedback.createdAt, new Date(now.getTime() - 90 * 24 * 3600 * 1000)));

    if (Object.values(report).some((n) => n > 0)) this.log.log(`reaper: ${JSON.stringify(report)}`);
    return report;
  }

  /** Ready documents still missing a summary or embeddings: queue them again, a bounded batch at a time. */
  private async resumeUnfinished(db: Db, now: Date, report: ReaperReport): Promise<void> {
    const pendingBefore = new Date(now.getTime() - RESUME_AFTER_MS.pending);
    const retryingBefore = new Date(now.getTime() - RESUME_AFTER_MS.retrying);
    // One window per 15 min: re-adding inside a window is a no-op, so sweeps can't pile up duplicates.
    const window = Math.floor(now.getTime() / RESUME_AFTER_MS.pending);
    const unfinished = await db
      .select()
      .from(documents)
      .where(
        and(
          eq(documents.status, 'ready'),
          sql`(
            (${documents.summaryStatus} = 'pending' AND ${documents.updatedAt} < ${pendingBefore}) OR
            (${documents.summaryStatus} = 'failed_retrying' AND ${documents.updatedAt} < ${retryingBefore}) OR
            (${documents.indexStatus} = 'lexical' AND ${documents.updatedAt} < ${pendingBefore}) OR
            (${documents.indexStatus} = 'lexical_degraded' AND ${documents.updatedAt} < ${retryingBefore})
          )`,
        ),
      )
      .orderBy(documents.updatedAt)
      .limit(RESUME_PER_SWEEP);
    for (const d of unfinished) {
      if (d.summaryStatus === 'pending' || d.summaryStatus === 'failed_retrying') {
        const live =
          (await this.isLive(QUEUES.ingestSummarise, `summarise.${d.id}.${d.pipelineVersion}`)) ||
          (await this.isLive(
            QUEUES.ingestSummarise,
            `summarise.${d.id}.${d.pipelineVersion}.resume${window}`,
          ));
        if (!live) {
          await this.queues.queue(QUEUES.ingestSummarise).add(
            'summarise',
            {
              v: 1,
              userId: d.userId,
              documentId: d.id,
              pipelineVersion: d.pipelineVersion,
              reason: 'retry',
            },
            {
              jobId: `summarise.${d.id}.${d.pipelineVersion}.resume${window}`,
              attempts: 3,
              backoff: { type: 'exponential', delay: 30_000 },
              priority: RESUME_PRIORITY,
            },
          );
          report.resumedSummaries++;
        }
      }
      if (d.indexStatus === 'lexical' || d.indexStatus === 'lexical_degraded') {
        const live =
          (await this.isLive(QUEUES.ingestEmbed, `embed.${d.id}.${this.env.EMBEDDING_VERSION}`)) ||
          (await this.isLive(
            QUEUES.ingestEmbed,
            `embed.${d.id}.${this.env.EMBEDDING_VERSION}.resume${window}`,
          ));
        if (!live) {
          await this.queues.queue(QUEUES.ingestEmbed).add(
            'embed',
            {
              v: 1,
              userId: d.userId,
              documentId: d.id,
              embeddingVersion: this.env.EMBEDDING_VERSION,
              reason: 'retry',
            },
            {
              jobId: `embed.${d.id}.${this.env.EMBEDDING_VERSION}.resume${window}`,
              attempts: 3,
              backoff: { type: 'exponential', delay: 30_000 },
              priority: RESUME_PRIORITY,
            },
          );
          report.resumedEmbeddings++;
        }
      }
    }
  }

  /**
   * Document Intelligence for ready documents without it: new documents whose extraction was lost or
   * failed, and the backfill of documents from before the feature. Runs after the summary has
   * finished, a bounded batch per sweep, at the lowest priority.
   */
  private async resumeExtractions(db: Db, now: Date, report: ReaperReport): Promise<void> {
    if (!this.env.INTELLIGENCE_ENABLED) return;
    // A newer extractor: re-extract older documents a few per sweep (they are picked up below once
    // pending; the owner's confirmed, edited and dismissed items are kept).
    const upgraded = await db
      .update(documents)
      .set({ intelStatus: 'pending' })
      .where(
        and(
          eq(documents.intelStatus, 'done'),
          sql`${documents.status} = 'ready'`,
          sql`${documents.id} IN (
            SELECT document_id FROM document_briefs WHERE extractor_version < ${EXTRACTOR_VERSION}
            ORDER BY updated_at LIMIT ${RESUME_PER_SWEEP}
          )`,
        ),
      )
      .returning({ id: documents.id });
    report.upgradedExtractions = upgraded.length;
    const pendingBefore = new Date(now.getTime() - RESUME_AFTER_MS.pending);
    const retryingBefore = new Date(now.getTime() - RESUME_AFTER_MS.retrying);
    const window = Math.floor(now.getTime() / RESUME_AFTER_MS.pending);
    const due = await db
      .select({ id: documents.id, userId: documents.userId })
      .from(documents)
      .where(
        and(
          eq(documents.status, 'ready'),
          sql`${documents.summaryStatus} <> 'pending'`,
          sql`(
            (${documents.intelStatus} = 'pending' AND ${documents.updatedAt} < ${pendingBefore}) OR
            (${documents.intelStatus} = 'failed' AND ${documents.updatedAt} < ${retryingBefore})
          )`,
        ),
      )
      .orderBy(documents.updatedAt)
      .limit(RESUME_PER_SWEEP);
    for (const d of due) {
      const live =
        (await this.isLive(QUEUES.ingestExtract, `extract.${d.id}.${EXTRACTOR_VERSION}`)) ||
        (await this.isLive(QUEUES.ingestExtract, `extract.${d.id}.${EXTRACTOR_VERSION}.resume${window}`));
      if (live) continue;
      await this.queues.enqueueExtract(d.userId, d.id, EXTRACTOR_VERSION, {
        reason: 'backfill',
        priority: RESUME_PRIORITY,
        jobId: `extract.${d.id}.${EXTRACTOR_VERSION}.resume${window}`,
      });
      report.resumedExtractions++;
    }
  }

  private async fail(db: Db, documentId: string, userId: string, code: string): Promise<void> {
    await db
      .update(documents)
      .set({ status: 'failed', failureStage: 'read', failureCode: code })
      .where(and(eq(documents.id, documentId), eq(documents.status, 'processing')));
    await this.events.publish(userId, { type: 'sync' });
  }

  private async isLive(queue: (typeof QUEUES)[keyof typeof QUEUES], jobId: string): Promise<boolean> {
    const job = await this.queues.queue(queue).getJob(jobId);
    if (!job) return false;
    const state = await job.getState();
    return (
      state === 'waiting' ||
      state === 'active' ||
      state === 'delayed' ||
      state === 'prioritized' ||
      state === 'waiting-children'
    );
  }
}

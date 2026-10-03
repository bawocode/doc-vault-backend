import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { categories, documentCategories, documents, jobs } from '../db/schema/index.js';
import { EventsPublisher } from '../events/events.publisher.js';
import { QUEUES } from '../jobs/queues.js';
import { QueueService, readJobId } from '../jobs/queue.service.js';
import { StorageService } from '../storage/storage.service.js';
import { PIPELINE_VERSION } from '../uploads/uploads.service.js';
import { loadDocumentDto } from './document.mapper.js';
import type { DocumentFileDto } from './documents.dto.js';
import type { DocumentDto } from './document.dto.js';
import type { DocumentDetailDto } from './documents.dto.js';

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'DOCUMENT_NOT_FOUND', 'That document no longer exists.');

@Injectable()
export class DocumentsService {
  constructor(
    private readonly db: DbService,
    private readonly queues: QueueService,
    private readonly events: EventsPublisher,
    private readonly storage: StorageService,
  ) {}

  async detail(userId: string, id: string): Promise<DocumentDetailDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const doc = await loadDocumentDto(tx, userId, id);
      if (!doc || doc.status === 'deleting') throw notFound();
      const stages = await tx
        .select()
        .from(jobs)
        .where(and(eq(jobs.documentId, id), eq(jobs.userId, userId)))
        .orderBy(asc(jobs.queuedAt));
      // `doc` is a plain object from the mapper; extend it rather than spreading a typed class.
      return Object.assign(doc, {
        processing: stages.map((j) => ({
          stage: j.stage,
          status: j.status,
          attempt: j.attempt,
          queuedAt: j.queuedAt.toISOString(),
          startedAt: j.startedAt?.toISOString() ?? null,
          finishedAt: j.finishedAt?.toISOString() ?? null,
          durationMs: j.durationMs,
          errorCode: j.errorCode,
        })),
      });
    });
  }

  /** Rename (title is the only user-editable field until Stage 4). Marks it user-edited (CARD-5). */
  async rename(userId: string, id: string, title: string): Promise<DocumentDto> {
    const dto = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)));
      if (!row || row.status === 'deleting') throw notFound();
      await tx
        .update(documents)
        .set({ title: title.trim(), titleSource: 'user', userEdited: { ...row.userEdited, title: true } })
        .where(eq(documents.id, id));
      return loadDocumentDto(tx, userId, id);
    });
    await this.events.publish(userId, { type: 'sync' });
    return dto!;
  }

  /** Set-replace the document's categories (SCR-p36 "Save in 2 categories"). */
  async setCategories(userId: string, id: string, categoryIds: string[]): Promise<DocumentDto> {
    const wanted = [...new Set(categoryIds)];
    const dto = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)));
      if (!row || row.status === 'deleting') throw notFound();
      if (wanted.length) {
        const owned = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(and(eq(categories.userId, userId), inArray(categories.id, wanted)));
        if (owned.length !== wanted.length)
          throw new AppError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND', 'That category no longer exists.');
      }
      await tx
        .delete(documentCategories)
        .where(and(eq(documentCategories.documentId, id), eq(documentCategories.userId, userId)));
      if (wanted.length) {
        await tx
          .insert(documentCategories)
          .values(wanted.map((categoryId) => ({ documentId: id, categoryId, userId })));
      }
      return loadDocumentDto(tx, userId, id);
    });
    await this.events.publish(userId, { type: 'sync' });
    return dto!;
  }

  /** "Retry reading": re-runs only the failed stage (DS-4). Upload failures need a new upload. */
  async retry(userId: string, id: string): Promise<DocumentDto> {
    const r = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)));
      if (!row || row.status === 'deleting') throw notFound();
      if (row.status !== 'failed')
        throw new AppError(
          HttpStatus.CONFLICT,
          'CONFLICT_STATE',
          'Only documents that failed can be retried.',
        );
      if (row.failureStage !== 'read') {
        throw new AppError(HttpStatus.CONFLICT, 'UPLOAD_AGAIN', 'This file needs to be uploaded again.');
      }
      const prior = await tx
        .select({ attempt: jobs.attempt })
        .from(jobs)
        .where(and(eq(jobs.documentId, id), eq(jobs.stage, 'read')));
      const attempt = Math.max(0, ...prior.map((p) => p.attempt)) + 1;
      await tx
        .update(documents)
        .set({ status: 'processing', stage: 'read', failureStage: null, failureCode: null })
        .where(eq(documents.id, id));
      await tx.insert(jobs).values({
        id: newId(),
        userId,
        documentId: id,
        queue: QUEUES.ingestRead,
        stage: 'read',
        attempt,
        status: 'queued',
        bullJobId: readJobId(id, PIPELINE_VERSION, attempt),
      });
      return { row, attempt, dto: await loadDocumentDto(tx, userId, id) };
    });
    await this.queues.enqueueRead(
      {
        v: 1,
        userId,
        documentId: id,
        pipelineVersion: PIPELINE_VERSION,
        blobKey: r.row.blobKey,
        declaredFileType: r.row.fileType as 'pdf' | 'docx',
        sha256: r.row.sha256.toString('hex'),
        sizeBytes: r.row.sizeBytes,
      },
      r.attempt,
    );
    await this.events.publish(userId, { type: 'sync' });
    return r.dto!;
  }

  /** "Keep file only" (DS-4): stop trying to read it; it stays as a file the user can open. */
  async keepFileOnly(userId: string, id: string): Promise<DocumentDto> {
    const dto = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId)));
      if (!row || row.status === 'deleting') throw notFound();
      if (row.status !== 'failed' || row.failureStage !== 'read') {
        throw new AppError(
          HttpStatus.CONFLICT,
          'CONFLICT_STATE',
          'Only documents that could not be read can be kept as files.',
        );
      }
      await tx
        .update(documents)
        .set({
          status: 'ready',
          stage: 'done',
          failureStage: null,
          failureCode: null,
          summaryStatus: 'not_applicable',
          indexStatus: 'not_applicable',
          readyAt: new Date(),
        })
        .where(eq(documents.id, id));
      return loadDocumentDto(tx, userId, id);
    });
    await this.events.publish(userId, { type: 'sync' });
    return dto!;
  }

  /**
   * Delete (PRIV-3): mark `deleting` (stages abort when they see it), drop waiting jobs, queue the purge.
   * Idempotent: deleting a document that's already being deleted just re-queues the purge.
   */
  async delete(userId: string, id: string): Promise<void> {
    const found = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .update(documents)
        // A failed document carries failure_stage; 'deleting' must not (documents_failed_has_stage).
        .set({ status: 'deleting', failureStage: null, failureCode: null })
        .where(and(eq(documents.id, id), eq(documents.userId, userId)))
        .returning({ id: documents.id, pipelineVersion: documents.pipelineVersion });
      if (!row) return null;
      const reads = await tx
        .select({ attempt: jobs.attempt })
        .from(jobs)
        .where(and(eq(jobs.documentId, id), eq(jobs.stage, 'read')));
      return { row, attempts: reads.map((r) => r.attempt) };
    });
    if (!found) throw notFound();
    for (const attempt of found.attempts) {
      await this.queues.removeWaiting(QUEUES.ingestRead, readJobId(id, found.row.pipelineVersion, attempt));
    }
    await this.queues.enqueuePurge({ v: 1, userId, documentId: id });
    await this.events.publish(userId, { type: 'sync' });
  }

  /** Signed URLs for the viewer: the PDF to render, the original, and the layout artefact. */
  async fileUrls(userId: string, id: string): Promise<DocumentFileDto> {
    const [row] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({
          status: documents.status,
          fileType: documents.fileType,
          blobKey: documents.blobKey,
          renditionKey: documents.renditionKey,
          layoutKey: documents.layoutKey,
          sizeBytes: documents.sizeBytes,
          originalFilename: documents.originalFilename,
        })
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId))),
    );
    if (!row || row.status === 'deleting' || row.status === 'uploading') throw notFound();
    const viewKey = row.renditionKey ?? (row.fileType === 'pdf' ? row.blobKey : null);
    const [viewUrl, originalUrl, layoutUrl, viewSizeBytes] = await Promise.all([
      viewKey ? this.storage.presignGet(viewKey) : null,
      this.storage.presignGet(row.blobKey, { download: row.originalFilename }),
      row.layoutKey ? this.storage.presignGet(row.layoutKey) : null,
      row.renditionKey ? this.storage.size(row.renditionKey) : row.fileType === 'pdf' ? row.sizeBytes : null,
    ]);
    return {
      viewUrl,
      originalUrl,
      layoutUrl,
      expiresAt: this.storage.viewUrlExpiry().toISOString(),
      viewSizeBytes,
      layoutVersion: row.layoutKey ? 1 : null,
    };
  }

  /** Recency signal for search tie-breaks and the cache (api-contract §4). */
  async markOpened(userId: string, id: string): Promise<void> {
    const updated = await this.db.withUserTx(userId, (tx) =>
      tx
        .update(documents)
        .set({ lastOpenedAt: new Date() })
        .where(and(eq(documents.id, id), eq(documents.userId, userId), ne(documents.status, 'deleting')))
        .returning({ id: documents.id }),
    );
    if (updated.length === 0) throw notFound();
  }

  /** Signed URL for a generated thumbnail (cached on the device). */
  async thumbnailUrl(userId: string, id: string, size: 's' | 'm' | 'l'): Promise<string> {
    const [row] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ thumbKeys: documents.thumbKeys, status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, id), eq(documents.userId, userId))),
    );
    if (!row || row.status === 'deleting' || !row.thumbKeys)
      throw new AppError(HttpStatus.NOT_FOUND, 'THUMBNAIL_NOT_FOUND', 'No preview yet.');
    return this.storage.presignGet(row.thumbKeys[size]);
  }
}

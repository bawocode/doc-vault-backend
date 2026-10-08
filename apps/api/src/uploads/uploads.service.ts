import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService, type Tx } from '../db/db.service.js';
import { PG, pgCode, pgConstraint } from '../db/pg-errors.js';
import {
  categories,
  documentCategories,
  documents,
  jobs,
  uploadSessions,
  users,
} from '../db/schema/index.js';
import { loadDocumentDto } from '../documents/document.mapper.js';
import type { DocumentDto } from '../documents/document.dto.js';
import { EventsPublisher } from '../events/events.publisher.js';
import { QUEUES } from '../jobs/queues.js';
import { QueueService, fairPriority, readJobId } from '../jobs/queue.service.js';
import { storageKeys } from '../storage/keys.js';
import { PART_SIZE, StorageService } from '../storage/storage.service.js';
import { declaredFileType, titleFromFilename } from './file-type.js';
import type {
  InitiateUploadDto,
  InitiateUploadResponseDto,
  PresignedPartDto,
  UploadStatusDto,
} from './uploads.dto.js';

const FIRST_BATCH = 20;
const SESSION_TTL_MS = 24 * 3_600_000;
export const PIPELINE_VERSION = 1;

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'UPLOAD_NOT_FOUND', 'That upload no longer exists.');

/** Upload lifecycle (data-flows §1). Bytes go device → S3 directly; the API never proxies them. */
@Injectable()
export class UploadsService {
  private readonly log = new Logger(UploadsService.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly queues: QueueService,
    private readonly events: EventsPublisher,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async initiate(userId: string, dto: InitiateUploadDto): Promise<InitiateUploadResponseDto> {
    if (dto.sizeBytes > this.env.MAX_UPLOAD_BYTES) {
      throw new AppError(HttpStatus.PAYLOAD_TOO_LARGE, 'FILE_TOO_LARGE', 'This file is too large to add.', {
        maxBytes: this.env.MAX_UPLOAD_BYTES,
      });
    }
    const sha = Buffer.from(dto.sha256, 'hex');
    const categoryIds = [...new Set(dto.categoryIds ?? [])];

    // 1) Idempotent replay of the same client id, or a per-user duplicate of the same bytes.
    const existing = await this.db.withUserTx(userId, async (tx) => {
      await this.assertCategoriesOwned(tx, userId, categoryIds);
      const [same] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, dto.documentId), eq(documents.userId, userId)));
      if (same) return { kind: 'replay' as const, doc: same };
      const [dup] = await tx
        .select()
        .from(documents)
        .where(
          and(eq(documents.userId, userId), eq(documents.sha256, sha), ne(documents.status, 'deleting')),
        );
      if (dup) {
        await this.link(tx, userId, dup.id, categoryIds);
        return { kind: 'duplicate' as const, doc: dup };
      }
      const [quota] = await tx
        .select({ used: users.storageUsedBytes, quota: users.storageQuotaBytes })
        .from(users)
        .where(eq(users.id, userId));
      if (quota?.quota != null && quota.used + dto.sizeBytes > quota.quota) {
        throw new AppError(HttpStatus.FORBIDDEN, 'QUOTA_EXCEEDED_STORAGE', "You're out of storage space.");
      }
      return null;
    });

    if (existing?.kind === 'duplicate') {
      return { status: 'duplicate', documentId: existing.doc.id, linkedCategoryIds: categoryIds };
    }
    if (existing?.kind === 'replay') return this.replay(userId, existing.doc.id);

    // 2) New upload: create the multipart upload first (no S3 call inside a DB transaction).
    const key = storageKeys.original(userId, dto.documentId);
    const fileType = declaredFileType(dto.filename, dto.mimeType);
    const partCount = Math.max(1, Math.ceil(dto.sizeBytes / PART_SIZE));
    const s3UploadId = await this.storage.createMultipart(key, dto.mimeType);
    const uploadId = newId();
    try {
      await this.db.withUserTx(userId, async (tx) => {
        await tx.insert(documents).values({
          id: dto.documentId,
          userId,
          sha256: sha,
          originalFilename: dto.filename,
          title: dto.title?.trim() || titleFromFilename(dto.filename),
          titleSource: dto.title ? 'user' : 'filename',
          fileType,
          mimeType: dto.mimeType,
          sizeBytes: dto.sizeBytes,
          pageCount: dto.pageCount ?? null,
          status: 'uploading',
          stage: 'upload',
          blobKey: key,
          userEdited: dto.title ? { title: true } : {},
          ...(fileType === 'other'
            ? { summaryStatus: 'not_applicable' as const, indexStatus: 'not_applicable' as const }
            : {}),
        });
        await this.link(tx, userId, dto.documentId, categoryIds);
        await tx.insert(uploadSessions).values({
          id: uploadId,
          userId,
          documentId: dto.documentId,
          s3UploadId,
          objectKey: key,
          partSize: PART_SIZE,
          partCount,
          status: 'active',
          expiresAt: new Date(Date.now() + SESSION_TTL_MS),
        });
      });
    } catch (e) {
      await this.storage.abortMultipart(key, s3UploadId);
      if (pgCode(e) === PG.uniqueViolation) {
        // Lost a race to a concurrent initiate of the same bytes or id: answer like a replay/duplicate.
        if (pgConstraint(e) === 'documents_user_sha256') {
          return this.initiate(userId, dto);
        }
        throw new AppError(HttpStatus.CONFLICT, 'CONFLICT_STATE', 'That document id is already in use.');
      }
      throw e;
    }
    await this.events.publish(userId, { type: 'sync' });
    return {
      status: 'upload',
      documentId: dto.documentId,
      uploadId,
      partSize: PART_SIZE,
      partCount,
      parts: await this.presign(key, s3UploadId, range(1, Math.min(FIRST_BATCH, partCount))),
    };
  }

  /** Same documentId again (e.g. app restart mid-upload): hand back the live session. */
  private async replay(userId: string, documentId: string): Promise<InitiateUploadResponseDto> {
    const session = await this.db.withUserTx(userId, async (tx) => {
      const [s] = await tx
        .select()
        .from(uploadSessions)
        .where(
          and(
            eq(uploadSessions.documentId, documentId),
            eq(uploadSessions.userId, userId),
            eq(uploadSessions.status, 'active'),
          ),
        );
      return s;
    });
    if (!session) return { status: 'duplicate', documentId, linkedCategoryIds: [] };
    const done = new Set(
      (await this.storage.listParts(session.objectKey, session.s3UploadId)).map((p) => p.PartNumber),
    );
    const pending = range(1, session.partCount)
      .filter((n) => !done.has(n))
      .slice(0, FIRST_BATCH);
    return {
      status: 'upload',
      documentId,
      uploadId: session.id,
      partSize: session.partSize,
      partCount: session.partCount,
      parts: await this.presign(session.objectKey, session.s3UploadId, pending),
    };
  }

  async status(userId: string, uploadId: string): Promise<UploadStatusDto> {
    const s = await this.session(userId, uploadId);
    const completed =
      s.status === 'active'
        ? (await this.storage.listParts(s.objectKey, s.s3UploadId))
            .map((p) => p.PartNumber!)
            .sort((a, b) => a - b)
        : s.status === 'completed'
          ? range(1, s.partCount)
          : [];
    return {
      status: s.status,
      documentId: s.documentId,
      partSize: s.partSize,
      partCount: s.partCount,
      completedParts: completed,
    };
  }

  async presignParts(userId: string, uploadId: string, partNumbers: number[]): Promise<PresignedPartDto[]> {
    const s = await this.activeSession(userId, uploadId);
    const bad = partNumbers.filter((n) => n > s.partCount);
    if (bad.length)
      throw new AppError(HttpStatus.UNPROCESSABLE_ENTITY, 'INVALID_PART', 'Part number out of range.', {
        invalid: bad,
      });
    return this.presign(s.objectKey, s.s3UploadId, [...new Set(partNumbers)]);
  }

  async complete(userId: string, uploadId: string): Promise<DocumentDto> {
    const s = await this.session(userId, uploadId);
    if (s.status === 'completed') return this.currentDocument(userId, s.documentId); // idempotent
    if (s.status !== 'active') throw notFound();

    const parts = (await this.storage.listParts(s.objectKey, s.s3UploadId)).sort(
      (a, b) => a.PartNumber! - b.PartNumber!,
    );
    const have = new Set(parts.map((p) => p.PartNumber));
    const missing = range(1, s.partCount).filter((n) => !have.has(n));
    if (missing.length) {
      throw new AppError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'UPLOAD_INCOMPLETE',
        'Some parts have not been uploaded yet.',
        {
          missingParts: missing.slice(0, 100),
        },
      );
    }
    const [doc] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, s.documentId), eq(documents.userId, userId))),
    );
    if (!doc || doc.status === 'deleting') throw notFound();
    const uploadedBytes = parts.reduce((n, p) => n + (p.Size ?? 0), 0);
    if (uploadedBytes !== doc.sizeBytes) {
      throw new AppError(
        HttpStatus.UNPROCESSABLE_ENTITY,
        'SIZE_MISMATCH',
        'The uploaded file is not the expected size.',
        {
          expected: doc.sizeBytes,
          received: uploadedBytes,
        },
      );
    }

    await this.storage.completeMultipart(s.objectKey, s.s3UploadId, parts);
    const processable = doc.fileType !== 'other';
    const jobRowId = newId();
    const advanced = await this.db.withUserTx(userId, async (tx) => {
      // Guarded transition: only an uploading document moves on (complete is safe to repeat).
      const moved = await tx
        .update(documents)
        .set(
          processable
            ? { status: 'processing', stage: 'read' }
            : { status: 'ready', stage: 'done', readyAt: new Date() }, // stored as a file only (UPL-4)
        )
        .where(and(eq(documents.id, doc.id), eq(documents.status, 'uploading')))
        .returning({ id: documents.id });
      await tx
        .update(uploadSessions)
        .set({ status: 'completed', completedAt: new Date() })
        .where(eq(uploadSessions.id, s.id));
      if (moved.length) {
        await tx
          .update(users)
          .set({ storageUsedBytes: sql`${users.storageUsedBytes} + ${doc.sizeBytes}` })
          .where(eq(users.id, userId));
        if (processable) {
          await tx.insert(jobs).values({
            id: jobRowId,
            userId,
            documentId: doc.id,
            queue: QUEUES.ingestRead,
            stage: 'read',
            status: 'queued',
            bullJobId: readJobId(doc.id, PIPELINE_VERSION, 1),
          });
        }
      }
      return moved.length > 0;
    });

    if (advanced && processable) {
      // Fairness under bulk uploads: priority = this user's documents still being read, so one person's
      // batch of 200 doesn't hold up someone else's single upload (BullMQ: lower runs first).
      const [backlog] = await this.db.withUserTx(userId, (tx) =>
        tx
          .select({ n: sql<number>`count(*)::int` })
          .from(documents)
          .where(and(eq(documents.userId, userId), eq(documents.status, 'processing'))),
      );
      // After commit. If this enqueue is lost (crash), the reaper re-enqueues (background-processing §3).
      await this.queues.enqueueRead(
        {
          v: 1,
          userId,
          documentId: doc.id,
          pipelineVersion: PIPELINE_VERSION,
          blobKey: s.objectKey,
          declaredFileType: doc.fileType as 'pdf' | 'docx',
          sha256: doc.sha256.toString('hex'),
          sizeBytes: doc.sizeBytes,
        },
        1,
        fairPriority(backlog?.n ?? 1),
      );
    }
    await this.events.publish(userId, { type: 'sync' });
    return this.currentDocument(userId, doc.id);
  }

  /** "Remove from queue" before completion: abort the multipart upload and drop the record. */
  async abort(userId: string, uploadId: string): Promise<void> {
    const s = await this.activeSession(userId, uploadId);
    await this.storage.abortMultipart(s.objectKey, s.s3UploadId);
    await this.db.withUserTx(userId, async (tx) => {
      await tx.update(uploadSessions).set({ status: 'aborted' }).where(eq(uploadSessions.id, s.id));
      await tx
        .delete(documents)
        .where(and(eq(documents.id, s.documentId), eq(documents.status, 'uploading'))); // tombstone via trigger
    });
    await this.events.publish(userId, { type: 'sync' });
  }

  // --- helpers

  private async session(userId: string, uploadId: string) {
    const [s] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select()
        .from(uploadSessions)
        .where(and(eq(uploadSessions.id, uploadId), eq(uploadSessions.userId, userId))),
    );
    if (!s) throw notFound();
    return s;
  }

  private async activeSession(userId: string, uploadId: string) {
    const s = await this.session(userId, uploadId);
    if (s.status !== 'active' || s.expiresAt < new Date()) throw notFound();
    return s;
  }

  private async presign(key: string, s3UploadId: string, partNumbers: number[]): Promise<PresignedPartDto[]> {
    const expiresAt = this.storage.uploadUrlExpiry().toISOString();
    return Promise.all(
      partNumbers.map(async (n) => ({
        partNumber: n,
        url: await this.storage.presignPart(key, s3UploadId, n),
        expiresAt,
      })),
    );
  }

  private async assertCategoriesOwned(tx: Tx, userId: string, ids: string[]): Promise<void> {
    if (!ids.length) return;
    const found = await tx
      .select({ id: categories.id })
      .from(categories)
      .where(and(eq(categories.userId, userId), inArray(categories.id, ids)));
    if (found.length !== ids.length)
      throw new AppError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND', 'That category no longer exists.');
  }

  private async link(tx: Tx, userId: string, documentId: string, categoryIds: string[]): Promise<void> {
    if (!categoryIds.length) return;
    await tx
      .insert(documentCategories)
      .values(categoryIds.map((categoryId) => ({ documentId, categoryId, userId })))
      .onConflictDoNothing();
  }

  private async currentDocument(userId: string, documentId: string): Promise<DocumentDto> {
    const dto = await this.db.withUserTx(userId, (tx) => loadDocumentDto(tx, userId, documentId));
    if (!dto) throw notFound();
    return dto;
  }
}

function range(from: number, to: number): number[] {
  return Array.from({ length: Math.max(0, to - from + 1) }, (_, i) => from + i);
}

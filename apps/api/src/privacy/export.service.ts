import { HttpStatus, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { exportsTable } from '../db/schema/index.js';
import { QueueService } from '../jobs/queue.service.js';
import { StorageService } from '../storage/storage.service.js';
import type { ExportDto } from './privacy.dto.js';

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'EXPORT_NOT_FOUND', 'That export no longer exists.');

/** Export everything (PRIV-2), API side: one active export per user; the worker does the packaging. */
@Injectable()
export class ExportService {
  constructor(
    private readonly db: DbService,
    private readonly queues: QueueService,
    private readonly storage: StorageService,
  ) {}

  /** Starts an export, or returns the one already running (idempotent). */
  async start(userId: string): Promise<ExportDto> {
    const existing = await this.active(userId);
    if (existing) return this.toDto(existing);
    let row: typeof exportsTable.$inferSelect | undefined;
    try {
      [row] = await this.db.withUserTx(userId, (tx) =>
        tx.insert(exportsTable).values({ id: newId(), userId, status: 'queued' }).returning(),
      );
    } catch (e) {
      if (pgCode(e) === PG.uniqueViolation) return this.toDto((await this.active(userId))!);
      throw e;
    }
    await this.queues.enqueueExport({ v: 1, userId, exportId: row!.id });
    return this.toDto(row!);
  }

  async get(userId: string, id: string): Promise<ExportDto> {
    const [row] = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(exportsTable).where(eq(exportsTable.id, id)),
    );
    if (!row) throw notFound();
    return this.toDto(row);
  }

  async list(userId: string): Promise<ExportDto[]> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(exportsTable).orderBy(desc(exportsTable.createdAt)).limit(5),
    );
    return Promise.all(rows.map((r) => this.toDto(r)));
  }

  /** Cancel: partial work is discarded (the worker aborts the multipart upload when it sees this). */
  async cancel(userId: string, id: string): Promise<ExportDto> {
    const [row] = await this.db.withUserTx(userId, (tx) =>
      tx
        .update(exportsTable)
        .set({ status: 'cancelled' })
        .where(and(eq(exportsTable.id, id), inArray(exportsTable.status, ['queued', 'running', 'failed'])))
        .returning(),
    );
    if (!row) return this.get(userId, id);
    return this.toDto(row);
  }

  /** Resume a failed export from its checkpoint ("Export failed at 38 %. Nothing was lost." → Resume). */
  async resume(userId: string, id: string): Promise<ExportDto> {
    const [row] = await this.db
      .withUserTx(userId, (tx) =>
        tx
          .update(exportsTable)
          .set({ status: 'queued', errorCode: null })
          .where(and(eq(exportsTable.id, id), eq(exportsTable.status, 'failed')))
          .returning(),
      )
      .catch((e: unknown) => {
        if (pgCode(e) === PG.uniqueViolation)
          throw new AppError(HttpStatus.CONFLICT, 'EXPORT_IN_PROGRESS', 'Another export is already running.');
        throw e;
      });
    if (!row) return this.get(userId, id);
    await this.queues.enqueueExport({ v: 1, userId, exportId: id }, Date.now());
    return this.toDto(row);
  }

  private async active(userId: string) {
    const [row] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select()
        .from(exportsTable)
        .where(inArray(exportsTable.status, ['queued', 'running']))
        .limit(1),
    );
    return row;
  }

  private async toDto(r: typeof exportsTable.$inferSelect): Promise<ExportDto> {
    const live = r.status === 'ready' && r.objectKey && r.expiresAt && r.expiresAt > new Date();
    return {
      id: r.id,
      status: r.status === 'ready' && !live ? 'expired' : r.status,
      progress: {
        phase: r.phase,
        filesDone: r.filesDone,
        filesTotal: r.filesTotal,
        bytesDone: r.bytesDone,
        bytesTotal: r.bytesTotal,
      },
      downloadUrl: live
        ? await this.storage.presignDownload(
            r.objectKey!,
            `DocVault export ${r.createdAt.toISOString().slice(0, 10)}.zip`,
            r.expiresAt!,
          )
        : null,
      sizeBytes: r.sizeBytes,
      expiresAt: r.expiresAt?.toISOString() ?? null,
      errorCode: r.errorCode,
      createdAt: r.createdAt.toISOString(),
    };
  }
}

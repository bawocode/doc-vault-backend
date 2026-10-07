import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { documents, highlights } from '../db/schema/index.js';
import type { HighlightDto, SaveHighlightDto } from './highlights.dto.js';

const notFound = (what = 'document') =>
  new AppError(
    HttpStatus.NOT_FOUND,
    what === 'document' ? 'DOCUMENT_NOT_FOUND' : 'HIGHLIGHT_NOT_FOUND',
    `That ${what} no longer exists.`,
  );

function toDto(r: typeof highlights.$inferSelect): HighlightDto {
  return {
    id: r.id,
    documentId: r.documentId,
    page: r.page,
    startOffset: r.startOffset,
    endOffset: r.endOffset,
    text: r.text,
    color: r.color,
    note: r.note,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

/** Highlights and their notes (viewer). Owner-only through RLS and the composite document FK. */
@Injectable()
export class HighlightsService {
  constructor(private readonly db: DbService) {}

  async list(userId: string, documentId: string): Promise<HighlightDto[]> {
    return this.db.withUserTx(userId, async (tx) => {
      const [doc] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!doc || doc.status === 'deleting') throw notFound();
      const rows = await tx
        .select()
        .from(highlights)
        .where(eq(highlights.documentId, documentId))
        .orderBy(asc(highlights.page), asc(highlights.startOffset));
      return rows.map(toDto);
    });
  }

  /** Create or replace (the id is the client's, so an offline retry is idempotent). */
  async save(userId: string, id: string, body: SaveHighlightDto): Promise<HighlightDto> {
    if (body.endOffset <= body.startOffset)
      throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'The highlight is empty.');
    const note = body.note?.trim() || null;
    try {
      return await this.db.withUserTx(userId, async (tx) => {
        const [doc] = await tx
          .select({ status: documents.status, pageCount: documents.pageCount })
          .from(documents)
          .where(and(eq(documents.id, body.documentId), eq(documents.userId, userId)));
        if (!doc || doc.status === 'deleting') throw notFound();
        if (doc.pageCount !== null && body.page > doc.pageCount)
          throw new AppError(
            HttpStatus.BAD_REQUEST,
            'VALIDATION_FAILED',
            'That page is not in the document.',
          );
        const [existing] = await tx.select().from(highlights).where(eq(highlights.id, id));
        if (existing && existing.documentId !== body.documentId)
          throw new AppError(
            HttpStatus.CONFLICT,
            'CONFLICT_STATE',
            'That highlight belongs to another document.',
          );
        const values = {
          page: body.page,
          startOffset: body.startOffset,
          endOffset: body.endOffset,
          text: body.text,
          color: body.color,
          note,
        };
        const [row] = existing
          ? await tx.update(highlights).set(values).where(eq(highlights.id, id)).returning()
          : await tx
              .insert(highlights)
              .values({ id, userId, documentId: body.documentId, ...values })
              .returning();
        return toDto(row!);
      });
    } catch (e) {
      // Another account's id (invisible under RLS) collides on the primary key: never reveal it exists.
      if (pgCode(e) === PG.uniqueViolation) throw notFound('highlight');
      throw e;
    }
  }

  async remove(userId: string, id: string): Promise<void> {
    const removed = await this.db.withUserTx(userId, (tx) =>
      tx.delete(highlights).where(eq(highlights.id, id)).returning({ id: highlights.id }),
    );
    if (removed.length === 0) throw notFound('highlight');
  }
}

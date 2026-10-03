import { Controller, Get, HttpStatus, Query } from '@nestjs/common';
import { ApiBearerAuth, ApiOkResponse, ApiProperty, ApiTags } from '@nestjs/swagger';
import { IsInt, IsOptional, IsString, Max, MaxLength, Min } from 'class-validator';
import { Type } from 'class-transformer';
import { and, asc, eq, gte, sql } from 'drizzle-orm';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { CategoryDto } from '../categories/categories.dto.js';
import { toCategoryDto } from '../categories/categories.controller.js';
import { AppError } from '../common/error-envelope.filter.js';
import { DbService } from '../db/db.service.js';
import { categories, documents, tombstones } from '../db/schema/index.js';
import { DocumentDto } from '../documents/document.dto.js';
import { loadDocumentDtos } from '../documents/document.mapper.js';
import { decodeCursor, encodeCursor, type SyncCursor, TOMBSTONE_RETENTION_MS } from './sync.cursor.js';

class SyncQueryDto {
  @ApiProperty({
    required: false,
    description: 'Opaque cursor from the previous response; omit for a full sync',
  })
  @IsOptional()
  @IsString()
  @MaxLength(512)
  cursor?: string;

  @ApiProperty({ required: false, minimum: 1, maximum: 500, default: 500 })
  @IsOptional()
  @Type(() => Number)
  @IsInt()
  @Min(1)
  @Max(500)
  limit?: number;
}

class TombstoneDto {
  @ApiProperty({ enum: ['document', 'category', 'research_note'] }) entity!: string;
  @ApiProperty({ format: 'uuid' }) id!: string;
}

class SyncResponseDto {
  @ApiProperty({ type: [DocumentDto] }) documents!: DocumentDto[];
  @ApiProperty({ type: [CategoryDto] }) categories!: CategoryDto[];
  @ApiProperty({ type: [TombstoneDto] }) tombstones!: TombstoneDto[];
  @ApiProperty() nextCursor!: string;
  @ApiProperty() hasMore!: boolean;
}

/**
 * Delta sync (ADR-0008, OFF-2). Correct under concurrency: the next cycle starts at the snapshot
 * xmin taken at the start of this one, so rows from transactions still running now are re-sent
 * later instead of being skipped. Repeats are possible and harmless (clients upsert).
 */
@ApiTags('sync')
@ApiBearerAuth()
@Controller('v1/sync')
export class SyncController {
  constructor(private readonly db: DbService) {}

  @Get()
  @ApiOkResponse({ type: SyncResponseDto })
  sync(@CurrentUser() u: AuthUser, @Query() q: SyncQueryDto): Promise<SyncResponseDto> {
    const limit = q.limit ?? 500;
    const incoming = q.cursor ? decodeCursor(q.cursor) : { x: '0', t: Date.now() };
    if (!incoming) throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Invalid sync cursor.');
    if (incoming.x !== '0' && Date.now() - incoming.t > TOMBSTONE_RETENTION_MS) {
      throw new AppError(HttpStatus.GONE, 'SYNC_RESET', 'Please refresh the whole library.');
    }

    return this.db.withUserTx(u.id, async (tx) => {
      const firstPage = !incoming.p;
      const cycleEnd =
        incoming.n ??
        (
          await tx.execute<{ xmin: string }>(
            sql`select pg_snapshot_xmin(pg_current_snapshot())::text as xmin`,
          )
        ).rows[0]!.xmin;
      const from = sql`${incoming.x}::xid8`;

      const docRows = await tx
        .select()
        .from(documents)
        .where(
          and(
            eq(documents.userId, u.id),
            gte(documents.changeXid, from as never),
            incoming.p
              ? sql`(${documents.changeXid}, ${documents.id}) > (${incoming.p.xid}::xid8, ${incoming.p.id}::uuid)`
              : undefined,
          ),
        )
        .orderBy(asc(documents.changeXid), asc(documents.id))
        .limit(limit + 1);
      const hasMore = docRows.length > limit;
      const page = docRows.slice(0, limit);

      // Categories and tombstones are small: sent once per cycle, on its first page.
      const [cats, tombs] = firstPage
        ? await Promise.all([
            tx
              .select()
              .from(categories)
              .where(and(eq(categories.userId, u.id), gte(categories.changeXid, from as never))),
            tx
              .select({ entity: tombstones.entity, id: tombstones.entityId })
              .from(tombstones)
              .where(and(eq(tombstones.userId, u.id), gte(tombstones.changeXid, from as never))),
          ])
        : [[], []];

      const last = page[page.length - 1];
      const next: SyncCursor = hasMore
        ? { x: incoming.x, n: cycleEnd, p: { xid: last!.changeXid, id: last!.id }, t: incoming.t }
        : { x: cycleEnd, t: Date.now() };
      return {
        documents: await loadDocumentDtos(tx, u.id, page),
        categories: cats.map(toCategoryDto),
        tombstones: tombs,
        nextCursor: encodeCursor(next),
        hasMore,
      };
    });
  }
}

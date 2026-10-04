import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { categories, documents } from '../db/schema/index.js';
import {
  CategoryDto,
  CategoryListDto,
  CategoryOrderDto,
  CreateCategoryDto,
  MergeCategoryDto,
  TagListDto,
  TagQueryDto,
  UpdateCategoryDto,
} from './categories.dto.js';

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND', 'That category no longer exists.');

/** Maps database constraint failures to API errors (api-contract §2 Categories). */
function mapWriteError(e: unknown): never {
  const code = pgCode(e);
  if (code === PG.uniqueViolation) {
    throw new AppError(
      HttpStatus.CONFLICT,
      'CATEGORY_NAME_TAKEN',
      'A category with this name already exists.',
    );
  }
  if (code === PG.checkViolation) {
    throw new AppError(
      HttpStatus.CONFLICT,
      'CATEGORY_DEPTH',
      'Categories can only be nested one level deep.',
    );
  }
  // Parent belongs to another user or doesn't exist: the composite FK fails. Same answer either way.
  if (code === PG.foreignKeyViolation) throw notFound();
  throw e as Error;
}

export const toCategoryDto = (r: typeof categories.$inferSelect): CategoryDto => ({
  id: r.id,
  name: r.name,
  colorKey: r.colorKey,
  iconKey: r.iconKey,
  parentId: r.parentId,
  sortOrder: r.sortOrder,
  documentCount: 0,
});

@ApiTags('categories')
@ApiBearerAuth()
@Controller('v1/categories')
export class CategoriesController {
  constructor(private readonly db: DbService) {}

  @Get()
  @ApiOkResponse({ type: CategoryListDto })
  list(@CurrentUser() user: AuthUser): Promise<CategoryListDto> {
    return this.db.withUserTx(user.id, async (tx) => ({
      items: (
        await tx
          .select()
          .from(categories)
          .where(eq(categories.userId, user.id))
          .orderBy(asc(categories.sortOrder), asc(categories.name))
      ).map(toCategoryDto),
    }));
  }

  @Post()
  @ApiCreatedResponse({ type: CategoryDto })
  create(@CurrentUser() user: AuthUser, @Body() body: CreateCategoryDto): Promise<CategoryDto> {
    return this.db
      .withUserTx(user.id, async (tx) => {
        const [max] = await tx
          .select({ next: sql<number>`coalesce(max(${categories.sortOrder}) + 1, 0)` })
          .from(categories)
          .where(eq(categories.userId, user.id));
        const [row] = await tx
          .insert(categories)
          .values({
            id: newId(),
            userId: user.id,
            name: body.name.trim(),
            colorKey: body.colorKey,
            iconKey: body.iconKey,
            parentId: body.parentId ?? null,
            sortOrder: Number(max?.next ?? 0),
          })
          .returning();
        return toCategoryDto(row!);
      })
      .catch(mapWriteError);
  }

  @Patch(':id')
  @ApiOkResponse({ type: CategoryDto })
  update(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: UpdateCategoryDto,
  ): Promise<CategoryDto> {
    return this.db
      .withUserTx(user.id, async (tx) => {
        const [row] = await tx
          .update(categories)
          .set({
            ...(body.name !== undefined ? { name: body.name.trim() } : {}),
            ...(body.colorKey !== undefined ? { colorKey: body.colorKey } : {}),
            ...(body.iconKey !== undefined ? { iconKey: body.iconKey } : {}),
            ...(body.parentId !== undefined ? { parentId: body.parentId } : {}),
            ...(body.sortOrder !== undefined ? { sortOrder: body.sortOrder } : {}),
          })
          .where(and(eq(categories.id, id), eq(categories.userId, user.id)))
          .returning();
        if (!row) throw notFound();
        return toCategoryDto(row);
      })
      .catch((e: unknown) => (e instanceof AppError ? Promise.reject(e) : mapWriteError(e)));
  }

  /**
   * Merge (manage screen): documents in the source move into the target (no duplicates), its
   * sub-categories move under the target, suggestions pointing at it follow, then it is deleted.
   */
  @Post(':id/merge')
  @HttpCode(200)
  @ApiOkResponse({ type: CategoryDto })
  merge(
    @CurrentUser() user: AuthUser,
    @Param('id', new ParseUUIDPipe()) id: string,
    @Body() body: MergeCategoryDto,
  ): Promise<CategoryDto> {
    if (id === body.intoCategoryId)
      throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'A category cannot merge into itself.');
    return this.db
      .withUserTx(user.id, async (tx) => {
        const rows = await tx
          .select()
          .from(categories)
          .where(and(eq(categories.userId, user.id), inArray(categories.id, [id, body.intoCategoryId])));
        const target = rows.find((r) => r.id === body.intoCategoryId);
        if (rows.length !== 2 || !target) throw notFound();
        await tx.execute(sql`
          insert into document_categories (document_id, category_id, user_id)
          select document_id, ${target.id}, user_id from document_categories where category_id = ${id}
          on conflict do nothing`);
        await tx
          .update(categories)
          .set({ parentId: target.id })
          .where(and(eq(categories.userId, user.id), eq(categories.parentId, id)));
        await tx
          .update(documents)
          .set({ suggestedCategoryId: target.id, suggestedCategoryName: target.name })
          .where(and(eq(documents.userId, user.id), eq(documents.suggestedCategoryId, id)));
        await tx.delete(categories).where(and(eq(categories.id, id), eq(categories.userId, user.id)));
        const [fresh] = await tx.select().from(categories).where(eq(categories.id, target.id));
        return toCategoryDto(fresh!);
      })
      .catch((e: unknown) => (e instanceof AppError ? Promise.reject(e) : mapWriteError(e)));
  }

  /** Reorder (arrows / drag handle): the ids are one parent's children, in their new order. */
  @Put('order')
  @HttpCode(204)
  async order(@CurrentUser() user: AuthUser, @Body() body: CategoryOrderDto): Promise<void> {
    const ids = [...new Set(body.ids)];
    await this.db.withUserTx(user.id, async (tx) => {
      const rows = await tx
        .select({ id: categories.id, parentId: categories.parentId })
        .from(categories)
        .where(and(eq(categories.userId, user.id), inArray(categories.id, ids)));
      if (rows.length !== ids.length) throw notFound();
      if (new Set(rows.map((r) => r.parentId ?? 'top')).size > 1)
        throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Order one level at a time.');
      for (const [i, cid] of ids.entries()) {
        await tx.update(categories).set({ sortOrder: i }).where(eq(categories.id, cid));
      }
    });
  }

  /** Documents are kept (links removed, Stage 2). Sub-categories go with their parent. */
  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: AuthUser, @Param('id', new ParseUUIDPipe()) id: string): Promise<void> {
    const deleted = await this.db.withUserTx(user.id, (tx) =>
      tx
        .delete(categories)
        .where(and(eq(categories.id, id), eq(categories.userId, user.id)))
        .returning({ id: categories.id }),
    );
    if (deleted.length === 0) throw notFound();
  }
}

/** Tag autocomplete for the tag editor (api-contract §4). */
@ApiTags('tags')
@ApiBearerAuth()
@Controller('v1/tags')
export class TagsController {
  constructor(private readonly db: DbService) {}

  @Get()
  @ApiOkResponse({ type: TagListDto })
  list(@CurrentUser() user: AuthUser, @Query() q: TagQueryDto): Promise<TagListDto> {
    const prefix = (q.query ?? '').trim().toLowerCase();
    return this.db.withUserTx(user.id, async (tx) => {
      const rows = await tx.execute<{ id: string; name: string; n: number }>(sql`
        select t.id, t.name::text as name, count(dt.document_id)::int as n
        from tags t left join document_tags dt on dt.tag_id = t.id
        where t.user_id = ${user.id} and t.name::text like ${prefix.replace(/[%_\\]/g, (m) => `\\${m}`) + '%'}
        group by t.id, t.name order by n desc, t.name limit 20`);
      return { items: rows.rows.map((r) => ({ id: r.id, name: r.name, documentCount: r.n })) };
    });
  }
}

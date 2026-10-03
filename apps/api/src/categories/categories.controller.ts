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
} from '@nestjs/common';
import { ApiBearerAuth, ApiCreatedResponse, ApiOkResponse, ApiTags } from '@nestjs/swagger';
import { and, asc, eq, sql } from 'drizzle-orm';
import { type AuthUser, CurrentUser } from '../auth/auth.guard.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import { categories } from '../db/schema/index.js';
import { CategoryDto, CategoryListDto, CreateCategoryDto, UpdateCategoryDto } from './categories.dto.js';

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

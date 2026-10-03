import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgTable,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { citext, xid8 } from './types.js';
import { users } from './users.js';

export const CATEGORY_COLORS = [
  'work',
  'finance',
  'personal',
  'manuals',
  'research',
  'teal',
  'rose',
  'slate',
] as const;
export type CategoryColor = (typeof CATEGORY_COLORS)[number];

export const categories = pgTable(
  'categories',
  {
    id: uuid('id').primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    parentId: uuid('parent_id'),
    name: citext('name').notNull(),
    colorKey: text('color_key').$type<CategoryColor>().notNull(),
    iconKey: text('icon_key').notNull(),
    sortOrder: integer('sort_order').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
    changeXid: xid8('change_xid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
  },
  (t) => [
    unique('categories_id_user').on(t.id, t.userId),
    unique('categories_user_parent_name').on(t.userId, t.parentId, t.name).nullsNotDistinct(),
    foreignKey({
      name: 'categories_parent_fk',
      columns: [t.parentId, t.userId],
      foreignColumns: [t.id, t.userId],
    }).onDelete('cascade'),
    index('categories_sync_idx').on(t.userId, t.changeXid),
    check('categories_name_len', sql`char_length(${t.name}) BETWEEN 1 AND 60`),
    check(
      'categories_color',
      sql`${t.colorKey} IN ('work','finance','personal','manuals','research','teal','rose','slate')`,
    ),
    check('categories_not_self_parent', sql`${t.parentId} IS DISTINCT FROM ${t.id}`),
  ],
);

/** Deletes of synced entities, for /v1/sync (ADR-0008). Pruned after 90 days. */
export const tombstones = pgTable(
  'tombstones',
  {
    id: bigint('id', { mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    entity: text('entity').notNull(),
    entityId: uuid('entity_id').notNull(),
    changeXid: xid8('change_xid')
      .notNull()
      .default(sql`pg_current_xact_id()`),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('tombstones_sync_idx').on(t.userId, t.changeXid),
    index('tombstones_created_idx').on(t.createdAt),
    check('tombstones_entity', sql`${t.entity} IN ('document','category','research_note')`),
  ],
);

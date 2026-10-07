import { sql } from 'drizzle-orm';
import { check, foreignKey, index, integer, pgTable, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { documents } from './documents.js';
import { users } from './users.js';

const ts = (name: string) => timestamp(name, { withTimezone: true });

/** Highlight colours the app offers; stored as keys, the app maps them to theme colours. */
export const HIGHLIGHT_COLORS = ['yellow', 'green', 'blue', 'pink', 'purple'] as const;
export type HighlightColor = (typeof HIGHLIGHT_COLORS)[number];

/**
 * A passage the user highlighted in the viewer, optionally with a note. The note's title is the
 * highlighted text. Positions are character offsets into the page's text layout (the same offsets
 * search and citation highlights use), so the overlay lands on the same glyphs on every device.
 */
export const highlights = pgTable(
  'highlights',
  {
    id: uuid('id').primaryKey(), // client-generated: a retried create is idempotent
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    documentId: uuid('document_id').notNull(),
    page: integer('page').notNull(),
    startOffset: integer('start_offset').notNull(),
    endOffset: integer('end_offset').notNull(),
    text: text('text').notNull(),
    color: text('color').$type<HighlightColor>().notNull().default('yellow'),
    note: text('note'),
    createdAt: ts('created_at').notNull().defaultNow(),
    updatedAt: ts('updated_at').notNull().defaultNow(),
  },
  (t) => [
    // Composite FK: a highlight can only point at its owner's document; deleting it removes them.
    foreignKey({
      name: 'highlights_document_fk',
      columns: [t.documentId, t.userId],
      foreignColumns: [documents.id, documents.userId],
    }).onDelete('cascade'),
    index('highlights_document').on(t.userId, t.documentId, t.page),
    check(
      'highlights_range',
      sql`${t.page} >= 1 AND ${t.startOffset} >= 0 AND ${t.endOffset} > ${t.startOffset}`,
    ),
    check('highlights_text_len', sql`char_length(${t.text}) BETWEEN 1 AND 2000`),
    check('highlights_note_len', sql`${t.note} IS NULL OR char_length(${t.note}) <= 5000`),
    check('highlights_color', sql`${t.color} IN ('yellow', 'green', 'blue', 'pink', 'purple')`),
  ],
);

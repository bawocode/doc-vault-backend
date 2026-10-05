import { type SQL, sql } from 'drizzle-orm';
import type { SearchQueryDto } from './search.dto.js';

/**
 * Document filters shared by lexical, semantic and hybrid retrieval. They go *inside* each query's
 * candidate set (alias `d` = documents), never after ranking (SRCH-3).
 */
/** Ask scopes a conversation to chosen documents (internal: not a search API parameter). */
export type RetrievalFilters = SearchQueryDto & { documentIds?: string[] };

export function filters(q: RetrievalFilters): SQL {
  const parts: SQL[] = [];
  if (q.documentIds?.length) parts.push(sql`and d.id = any(${pgArray(q.documentIds)}::uuid[])`);
  if (q.categoryIds?.length) {
    parts.push(sql`and exists (select 1 from document_categories dc where dc.document_id = d.id
      and dc.category_id = any(${pgArray(q.categoryIds)}::uuid[]))`);
  }
  if (q.tagIds?.length) {
    parts.push(sql`and exists (select 1 from document_tags dt where dt.document_id = d.id
      and dt.tag_id = any(${pgArray(q.tagIds)}::uuid[]))`);
  }
  if (q.types?.length) {
    const fileTypes = q.types.filter((t) => t !== 'scanned');
    const scanned = q.types.includes('scanned');
    parts.push(sql`and (d.file_type = any(${pgArray(fileTypes)}) ${scanned ? sql`or d.ocr` : sql``})`);
  }
  if (q.addedFrom) parts.push(sql`and d.created_at >= ${q.addedFrom}::timestamptz`);
  if (q.addedTo) parts.push(sql`and d.created_at < ${q.addedTo}::timestamptz`);
  return sql.join(parts, sql` `);
}

/**
 * One bound parameter holding a whole list (Drizzle expands JS arrays into tuples). Values are
 * validated UUIDs, enum values or regconfig names, so the comma can't occur inside one.
 */
export const pgArray = (values: string[]): SQL => sql`string_to_array(${values.join(',')}, ',')`;

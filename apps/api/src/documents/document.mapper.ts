import { and, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../db/db.service.js';
import { documentCategories, documentFacts, documents, documentTags, tags } from '../db/schema/index.js';
import type { DocumentDto } from './document.dto.js';

type Row = typeof documents.$inferSelect;

/** Loads cards with their category ids and tags in three queries (no N+1). */
export async function loadDocumentDtos(tx: Tx, userId: string, rows: Row[]): Promise<DocumentDto[]> {
  if (rows.length === 0) return [];
  const ids = rows.map((r) => r.id);
  const [links, tagRows, events] = await Promise.all([
    tx
      .select({ documentId: documentCategories.documentId, categoryId: documentCategories.categoryId })
      .from(documentCategories)
      .where(and(eq(documentCategories.userId, userId), inArray(documentCategories.documentId, ids))),
    tx
      .select({
        documentId: documentTags.documentId,
        id: tags.id,
        name: tags.name,
        source: documentTags.source,
        confirmed: documentTags.confirmed,
      })
      .from(documentTags)
      .innerJoin(tags, eq(tags.id, documentTags.tagId))
      .where(and(eq(documentTags.userId, userId), inArray(documentTags.documentId, ids))),
    // Document Intelligence: the soonest upcoming date per document ("Expires in 23 days" on the card).
    tx
      .selectDistinctOn([documentFacts.documentId], {
        documentId: documentFacts.documentId,
        type: documentFacts.type,
        label: documentFacts.label,
        date: documentFacts.valueDate,
      })
      .from(documentFacts)
      .where(
        and(
          eq(documentFacts.userId, userId),
          inArray(documentFacts.documentId, ids),
          eq(documentFacts.kind, 'date_event'),
          sql`${documentFacts.status} <> 'dismissed'`,
          sql`${documentFacts.valueDate} >= current_date`,
        ),
      )
      .orderBy(documentFacts.documentId, documentFacts.valueDate),
  ]);
  const next = new Map(events.map((e) => [e.documentId, { type: e.type, label: e.label, date: e.date! }]));
  const cats = new Map<string, string[]>();
  for (const l of links) cats.set(l.documentId, [...(cats.get(l.documentId) ?? []), l.categoryId]);
  const tagMap = new Map<string, DocumentDto['tags']>();
  for (const t of tagRows)
    tagMap.set(t.documentId, [
      ...(tagMap.get(t.documentId) ?? []),
      { id: t.id, name: t.name, source: t.source, confirmed: t.confirmed },
    ]);
  return rows.map((r) => {
    const dto = toDocumentDto(r, cats.get(r.id) ?? [], tagMap.get(r.id) ?? []);
    dto.nextEvent = next.get(r.id) ?? null;
    return dto;
  });
}

export async function loadDocumentDto(tx: Tx, userId: string, id: string): Promise<DocumentDto | null> {
  const rows = await tx
    .select()
    .from(documents)
    .where(and(eq(documents.id, id), eq(documents.userId, userId)));
  return (await loadDocumentDtos(tx, userId, rows))[0] ?? null;
}

export function toDocumentDto(r: Row, categoryIds: string[], tagList: DocumentDto['tags']): DocumentDto {
  return {
    id: r.id,
    title: r.title,
    titleSource: r.titleSource,
    originalFilename: r.originalFilename,
    fileType: r.fileType,
    mimeType: r.mimeType,
    sizeBytes: r.sizeBytes,
    sha256: r.sha256.toString('hex'),
    pageCount: r.pageCount,
    language: r.language,
    status: r.status,
    stage: r.stage,
    failure: r.failureStage ? { stage: r.failureStage, code: r.failureCode ?? 'UNKNOWN' } : null,
    ocr: r.ocr,
    summary: r.summary,
    keyPoints: r.keyPoints,
    docType: r.docType,
    summaryStatus: r.summaryStatus,
    indexStatus: r.indexStatus,
    categoryIds: categoryIds.sort(),
    tags: tagList,
    suggestion: {
      state: r.suggestionState,
      categoryId: r.suggestedCategoryId,
      categoryName: r.suggestedCategoryName,
    },
    userEdited: {
      title: !!r.userEdited.title,
      summary: !!r.userEdited.summary,
      keyPoints: !!r.userEdited.keyPoints,
    },
    thumbnailVersion: r.thumbKeys ? r.pipelineVersion : null,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
    readyAt: r.readyAt?.toISOString() ?? null,
    lastOpenedAt: r.lastOpenedAt?.toISOString() ?? null,
    favouritedAt: r.favouritedAt?.toISOString() ?? null,
    nextEvent: null,
  };
}

import { HttpStatus, Injectable } from '@nestjs/common';
import { and, asc, eq, ne, sql } from 'drizzle-orm';
import { type DocType, leadDaysFor, noteFor } from './catalog.js';
import { AppError } from '../common/error-envelope.filter.js';
import { DbService } from '../db/db.service.js';
import { documentBriefs, documentEntities, documentFacts, documents, entities } from '../db/schema/index.js';
import { EventsPublisher } from '../events/events.publisher.js';
import type { FactDto, IntelligenceDto, UpdateFactDto } from './intelligence.dto.js';

const notFound = (what: string) =>
  new AppError(HttpStatus.NOT_FOUND, `${what.toUpperCase()}_NOT_FOUND`, `That ${what} no longer exists.`);

export function toFact(r: typeof documentFacts.$inferSelect, docType: DocType = 'other'): FactDto {
  return {
    id: r.id,
    kind: r.kind,
    type: r.type,
    label: r.label,
    valueText: r.valueText,
    valueDate: r.valueDate,
    valueNum: r.valueNum,
    currency: r.currency,
    unit: r.unit,
    quote: r.quote,
    page: r.page,
    charStart: r.charStart,
    charEnd: r.charEnd,
    confidence: r.confidence,
    needsReview: r.needsReview,
    status: r.status,
    leadDays: r.kind === 'date_event' ? leadDaysFor(docType, r.type) : null,
    note: noteFor(r.kind, r.type),
  };
}

/** API side of Document Intelligence: read a document's facts, and record the owner's verdicts. */
@Injectable()
export class IntelligenceReadService {
  constructor(
    private readonly db: DbService,
    private readonly events: EventsPublisher,
  ) {}

  async forDocument(userId: string, documentId: string, includeDismissed = false): Promise<IntelligenceDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select({ status: documents.status, intelStatus: documents.intelStatus })
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!d || d.status === 'deleting') throw notFound('document');
      const [brief] = await tx
        .select({ docType: documentBriefs.docType })
        .from(documentBriefs)
        .where(eq(documentBriefs.documentId, documentId));
      const facts = await tx
        .select()
        .from(documentFacts)
        .where(
          and(
            eq(documentFacts.documentId, documentId),
            includeDismissed ? undefined : ne(documentFacts.status, 'dismissed'),
          ),
        )
        .orderBy(
          asc(documentFacts.kind),
          asc(documentFacts.valueDate),
          asc(documentFacts.page),
          asc(documentFacts.charStart),
        );
      const ents = await tx
        .select({ id: entities.id, name: entities.name, kind: entities.kind, role: documentEntities.role })
        .from(documentEntities)
        .innerJoin(entities, eq(entities.id, documentEntities.entityId))
        .where(eq(documentEntities.documentId, documentId));
      return {
        documentId,
        status: d.intelStatus,
        docType: brief?.docType ?? null,
        facts: facts.map((f) => toFact(f, (brief?.docType ?? 'other') as DocType)),
        entities: ents,
      };
    });
  }

  async update(userId: string, factId: string, body: UpdateFactDto): Promise<FactDto> {
    const corrected =
      body.valueDate !== undefined || body.valueNum !== undefined || body.valueText !== undefined;
    const row = await this.db.withUserTx(userId, async (tx) => {
      const [f] = await tx.select().from(documentFacts).where(eq(documentFacts.id, factId));
      if (!f) throw notFound('fact');
      const [updated] = await tx
        .update(documentFacts)
        .set({
          ...(body.valueDate !== undefined ? { valueDate: body.valueDate } : {}),
          ...(body.valueNum !== undefined ? { valueNum: body.valueNum } : {}),
          ...(body.valueText !== undefined ? { valueText: body.valueText.trim() } : {}),
          status:
            body.status === 'dismissed' ? 'dismissed' : corrected ? 'edited' : (body.status ?? f.status),
          needsReview: false,
        })
        .where(eq(documentFacts.id, factId))
        .returning();
      // Bumps the document's change marker so the next /v1/sync carries the new next date.
      await tx
        .update(documents)
        .set({ intelStatus: sql`${documents.intelStatus}` })
        .where(eq(documents.id, f.documentId));
      const [brief] = await tx
        .select({ docType: documentBriefs.docType })
        .from(documentBriefs)
        .where(eq(documentBriefs.documentId, f.documentId));
      return { fact: updated!, docType: (brief?.docType ?? 'other') as DocType };
    });
    await this.events.publish(userId, { type: 'sync' });
    return toFact(row.fact, row.docType);
  }
}

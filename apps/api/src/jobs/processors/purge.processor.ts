import { Injectable, Logger } from '@nestjs/common';
import type { DocumentPurge } from '@docvault/contracts';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { DbService, type Tx } from '../../db/db.service.js';
import {
  documents,
  researchNotes,
  researchRuns,
  researchSources,
  type ResearchPart,
  uploadSessions,
  users,
} from '../../db/schema/index.js';
import { partText } from '../../research/research.writer.js';
import { EventsPublisher } from '../../events/events.publisher.js';
import { storageKeys } from '../../storage/keys.js';
import { StorageService } from '../../storage/storage.service.js';

/**
 * document-purge (PRIV-3, data-flows §11): delete every object under the document's prefix, then the
 * row (pages, chunks, links, jobs, sessions cascade; tombstone via trigger) and give back the storage.
 * Idempotent: missing objects/rows are success. Never purges a document that isn't marked deleting.
 */
@Injectable()
export class PurgeProcessor {
  private readonly log = new Logger(PurgeProcessor.name);

  constructor(
    private readonly db: DbService,
    private readonly storage: StorageService,
    private readonly events: EventsPublisher,
  ) {}

  async process(data: DocumentPurge): Promise<{ objectsDeleted: number; rowDeleted: boolean }> {
    const { userId, documentId } = data;
    const doc = await this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      const sessions = row
        ? await tx
            .select()
            .from(uploadSessions)
            .where(and(eq(uploadSessions.documentId, documentId), eq(uploadSessions.status, 'active')))
        : [];
      return row ? { row, sessions } : null;
    });
    if (doc && doc.row.status !== 'deleting') {
      this.log.warn(`purge skipped: document ${documentId} is ${doc.row.status}, not deleting`);
      return { objectsDeleted: 0, rowDeleted: false };
    }
    for (const s of doc?.sessions ?? []) await this.storage.abortMultipart(s.objectKey, s.s3UploadId);
    // Objects first: if this job dies between the two steps, the row (and so a retry) still exists.
    const objectsDeleted = await this.storage.deletePrefix(storageKeys.documentPrefix(userId, documentId));

    const rowDeleted = await this.db.withUserTx(userId, async (tx) => {
      // Saved answers keep their text, but citations of this document lose title, page and quote
      // (ASK-14, data-flows §11). Done before the delete, which cascades message_sources away.
      await tx.execute(sql`
        update messages set citations = (
          select jsonb_agg(
            case when e->>'documentId' = ${documentId}
              then jsonb_build_object('index', e->'index', 'chunkId', e->'chunkId', 'documentId', e->'documentId',
                'documentTitle', '', 'page', 0, 'quote', '', 'headingPath', '[]'::jsonb, 'charRange', '[0,0]'::jsonb,
                'deleted', true)
              else e end
            order by ord)
          from jsonb_array_elements(citations) with ordinality as x(e, ord))
        where citations is not null
          and id in (select message_id from message_sources where document_id = ${documentId})`);
      await scrubResearch(tx, documentId);
      const deleted = await tx
        .delete(documents)
        .where(
          and(eq(documents.id, documentId), eq(documents.userId, userId), eq(documents.status, 'deleting')),
        )
        .returning({
          sizeBytes: documents.sizeBytes,
          wasUploaded: sql<boolean>`${documents.stage} <> 'upload'`,
        });
      const d = deleted[0];
      if (d?.wasUploaded) {
        await tx
          .update(users)
          .set({ storageUsedBytes: sql`greatest(${users.storageUsedBytes} - ${d.sizeBytes}, 0)` })
          .where(eq(users.id, userId));
      }
      return deleted.length > 0;
    });
    await this.events.publish(userId, { type: 'sync' });
    return { objectsDeleted, rowDeleted };
  }
}

/**
 * Research reports that drew on the document (Stage 10, ASK-14 rule): their text stays, citations of
 * it become "source deleted", its passages (quoted text) are dropped, and the search text of the
 * report and any saved note is rebuilt without its title.
 */
async function scrubResearch(tx: Tx, documentId: string): Promise<void> {
  const runs = await tx
    .select()
    .from(researchRuns)
    .where(
      inArray(
        researchRuns.id,
        tx
          .select({ id: researchSources.researchId })
          .from(researchSources)
          .where(eq(researchSources.documentId, documentId)),
      ),
    );
  for (const r of runs) {
    const scrub = (p: ResearchPart): ResearchPart => ({
      ...p,
      citations: p.citations.map((c) =>
        c.documentId === documentId
          ? {
              ...c,
              documentTitle: '',
              page: 0,
              quote: '',
              headingPath: [],
              charRange: [0, 0] as [number, number],
              deleted: true,
            }
          : c,
      ),
    });
    const sections = (r.sections ?? []).map(scrub);
    const synthesis = r.synthesis ? scrub(r.synthesis) : null;
    const reportText = synthesis
      ? [partText(synthesis), ...sections.map((s) => `${s.heading}\n${partText(s)}`)]
          .join('\n\n')
          .slice(0, 100_000)
      : r.reportText;
    await tx
      .update(researchRuns)
      .set({
        sections,
        synthesis,
        reportText,
        passages: (r.passages ?? []).filter((p) => p.documentId !== documentId),
      })
      .where(eq(researchRuns.id, r.id));
    await tx.update(researchNotes).set({ body: reportText }).where(eq(researchNotes.researchId, r.id));
  }
}

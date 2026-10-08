import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../ai/ai.module.js';
import { CircuitBreaker } from '../ai/circuit-breaker.js';
import { AiError, type ChatMessage, type ChatModel } from '../ai/types.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import {
  chunks,
  documentBriefs,
  documentEntities,
  documentFacts,
  documentPages,
  documents,
  entities,
  jobs,
} from '../db/schema/index.js';
import { EXTRACTOR_VERSION, normaliseDocType } from './catalog.js';
import { EXTRACT_SYSTEM, extractUserMessage } from './extract.prompt.js';
import {
  assemble,
  entitiesFrom,
  ExtractionSchema,
  extractionJsonSchema,
  type RawItem,
} from './extraction.js';

export { EXTRACTOR_VERSION } from './catalog.js';

/**
 * Passages sent to the model. Smaller than the summary's budget on purpose: extraction output is long
 * and a CPU model generates a few tokens a second. Quotes beyond these passages can't be verified, so
 * the budget also bounds what can be extracted (the start of most personal documents holds the facts).
 */
const INPUT_TOKEN_BUDGET = 3_500;

export type ExtractOutcome = 'done' | 'skipped' | 'cancelled';

/**
 * The extract stage (docs/plans/document-intelligence.md §2.2): classify (from the summary's docType),
 * ask the model for typed items with verbatim quotes under a schema narrowed to the type, then verify
 * every quote against the page text, re-parse values, resolve relative dates, and store facts, brief
 * and entities in one transaction. Facts the owner confirmed, edited or dismissed survive re-runs.
 */
@Injectable()
export class IntelligenceService {
  private readonly log = new Logger(IntelligenceService.name);
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async extract(userId: string, documentId: string): Promise<ExtractOutcome> {
    const started = Date.now();
    const loaded = await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!d || d.status === 'deleting') return { skip: 'cancelled' as const };
      // Reading must be done; embeddings may still be running (status processing, stage summarise).
      const readDone = d.status === 'ready' || (d.status === 'processing' && d.stage === 'summarise');
      if (!readDone || (d.intelStatus !== 'pending' && d.intelStatus !== 'failed'))
        return { skip: 'skipped' as const };
      const pages = await tx
        .select({ page: documentPages.pageNo, text: documentPages.text, ocr: documentPages.ocr })
        .from(documentPages)
        .where(eq(documentPages.documentId, documentId))
        .orderBy(asc(documentPages.pageNo));
      const rows = await tx
        .select({
          page: chunks.pageFrom,
          heading: chunks.headingPath,
          text: chunks.text,
          tokens: chunks.tokenCount,
          ordinal: chunks.ordinal,
        })
        .from(chunks)
        .where(eq(chunks.documentId, documentId))
        .orderBy(asc(chunks.ordinal))
        .limit(40);
      let budget = INPUT_TOKEN_BUDGET;
      const passages = rows
        .filter((r) => (budget -= r.tokens) >= 0 || r.ordinal === 0)
        .map((r) => ({ page: r.page, heading: r.heading.join(' › '), text: r.text }));
      return { skip: null, doc: d, pages, passages };
    });
    if (loaded.skip !== null) return loaded.skip;
    const { doc, pages, passages } = loaded;
    if (passages.length === 0) {
      await this.setStatus(userId, documentId, 'not_applicable');
      return 'done';
    }
    // A title that names a type ("Payslip", "Your bill") beats the summary's docType, which can be
    // swayed by words in the text (a payslip mentions employment); then the summary's.
    const fromTitle = normaliseDocType(doc.title.split('\n')[0]);
    const docType = fromTitle !== 'other' ? fromTitle : normaliseDocType(doc.docType);
    const { items, model, latencyMs } = await this.callModel(userId, docType, doc.title, passages);
    const assembled = assemble({
      docType,
      items,
      pages: pages.map((p) => ({ page: p.page, text: p.text })),
      ocrPages: new Set(pages.filter((p) => p.ocr).map((p) => p.page)),
    });
    const dropped: Record<string, number> = {};
    for (const d of assembled.dropped) dropped[d.reason] = (dropped[d.reason] ?? 0) + 1;
    const found = entitiesFrom(assembled.facts);

    await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
        .for('update');
      if (!d || d.status === 'deleting') return;
      // Keep what the owner touched; replace the rest.
      const kept = await tx
        .select()
        .from(documentFacts)
        .where(
          and(
            eq(documentFacts.documentId, documentId),
            inArray(documentFacts.status, ['confirmed', 'edited', 'dismissed']),
          ),
        );
      await tx
        .delete(documentFacts)
        .where(and(eq(documentFacts.documentId, documentId), eq(documentFacts.status, 'suggested')));
      const sameAs = (f: {
        type: string;
        valueDate: string | null;
        valueNum: number | null;
        valueText: string;
      }) =>
        kept.some(
          (k) =>
            k.type === f.type &&
            ((k.valueDate === f.valueDate && k.valueNum === f.valueNum) ||
              k.valueText.toLowerCase() === f.valueText.toLowerCase()),
        );
      const fresh = assembled.facts.filter((f) => !sameAs(f));
      if (fresh.length) {
        await tx.insert(documentFacts).values(
          fresh.map((f) => ({
            id: newId(),
            userId,
            documentId,
            kind: f.kind,
            type: f.type,
            label: f.label,
            valueText: f.valueText,
            valueDate: f.valueDate,
            valueNum: f.valueNum,
            currency: f.currency,
            unit: f.unit,
            quote: f.quote,
            page: f.page,
            charStart: f.charStart,
            charEnd: f.charEnd,
            confidence: f.confidence,
            needsReview: f.needsReview,
            extractorVersion: EXTRACTOR_VERSION,
          })),
        );
      }
      await tx
        .insert(documentBriefs)
        .values({
          documentId,
          userId,
          docType,
          extractorVersion: EXTRACTOR_VERSION,
          stats: { extracted: items.length, dropped, model, latencyMs },
        })
        .onConflictDoUpdate({
          target: documentBriefs.documentId,
          set: {
            docType,
            extractorVersion: EXTRACTOR_VERSION,
            stats: { extracted: items.length, dropped, model, latencyMs },
          },
        });
      await tx.delete(documentEntities).where(eq(documentEntities.documentId, documentId));
      for (const e of found) {
        await tx
          .insert(entities)
          .values({ id: newId(), userId, name: e.name, normalised: e.normalised, kind: e.kind })
          .onConflictDoNothing();
        const [row] = await tx
          .select({ id: entities.id })
          .from(entities)
          .where(and(eq(entities.userId, userId), eq(entities.normalised, e.normalised)));
        if (row)
          await tx
            .insert(documentEntities)
            .values({ documentId, entityId: row.id, userId, role: e.role })
            .onConflictDoNothing();
      }
      await tx.update(documents).set({ intelStatus: 'done' }).where(eq(documents.id, documentId));
      await tx.insert(jobs).values({
        id: newId(),
        userId,
        documentId,
        queue: 'ingest-extract',
        stage: 'extract',
        status: 'succeeded',
        startedAt: new Date(started),
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      });
    });
    this.log.log(`extracted ${assembled.facts.length} facts (${JSON.stringify(dropped)}) from a ${docType}`);
    return 'done';
  }

  /** After the last attempt: marked failed; the reaper tries again later (lowest priority). */
  async markFailed(userId: string, documentId: string, code: string): Promise<void> {
    await this.db.withUserTx(userId, async (tx) => {
      await tx
        .update(documents)
        .set({ intelStatus: 'failed' })
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.userId, userId),
            sql`${documents.status} <> 'deleting'`,
          ),
        );
      await tx.insert(jobs).values({
        id: newId(),
        userId,
        documentId,
        queue: 'ingest-extract',
        stage: 'extract',
        status: 'failed',
        errorCode: code,
        finishedAt: new Date(),
      });
    });
  }

  private async setStatus(userId: string, documentId: string, status: 'not_applicable'): Promise<void> {
    await this.db.withUserTx(userId, (tx) =>
      tx.update(documents).set({ intelStatus: status }).where(eq(documents.id, documentId)),
    );
  }

  private async callModel(
    userId: string,
    docType: ReturnType<typeof normaliseDocType>,
    title: string,
    passages: { page: number; heading: string; text: string }[],
  ) {
    const messages: ChatMessage[] = [{ role: 'user', content: extractUserMessage(docType, title, passages) }];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const t0 = Date.now();
      let result;
      try {
        result = await this.breaker.run(() =>
          this.model.complete(
            {
              task: 'extract',
              input: { docType, title, passages },
              system: EXTRACT_SYSTEM,
              messages,
              jsonSchema: extractionJsonSchema(docType) as unknown as Record<string, unknown>,
              maxOutputTokens: 1_400,
            },
            { purpose: 'extract', userId, timeoutMs: this.env.AI_EXTRACT_TIMEOUT_MS },
          ),
        );
      } catch (e) {
        await this.usage.record(userId, {
          purpose: 'extract',
          provider: this.model.provider,
          model: 'unknown',
          outcome: 'error',
          latencyMs: Date.now() - t0,
        });
        throw e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
      }
      let items: RawItem[] | null = null;
      let error = '';
      try {
        const parsed = ExtractionSchema.safeParse(JSON.parse(result.text));
        if (parsed.success) items = parsed.data.items;
        else error = parsed.error.issues[0]?.message ?? 'invalid';
      } catch (e) {
        error = (e as Error).message;
      }
      await this.usage.record(userId, {
        purpose: 'extract',
        provider: this.model.provider,
        model: result.model,
        outcome: items ? 'ok' : 'invalid_output',
        usage: result.usage,
        latencyMs: result.latencyMs,
        costMicros: result.costMicros,
      });
      if (items) return { items, model: result.model, latencyMs: result.latencyMs };
      messages.push(
        { role: 'assistant', content: result.text },
        {
          role: 'user',
          content: `That reply was not valid JSON for the schema: ${error}. Reply again with corrected JSON only.`,
        },
      );
    }
    throw new AiError('InvalidOutput', 'extraction output invalid after a corrective retry');
  }
}

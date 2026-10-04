import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../ai/ai.module.js';
import { CircuitBreaker } from '../ai/circuit-breaker.js';
import { AiError, type ChatMessage, type ChatModel, type ChatRequest } from '../ai/types.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService, type Tx } from '../db/db.service.js';
import { categories, chunks, documents, documentTags, jobs, tags } from '../db/schema/index.js';
import {
  SUMMARY_JSON_SCHEMA,
  SUMMARY_SYSTEM,
  type SummariseInput,
  type Summary,
  SummarySchema,
  summaryUserMessage,
} from './summary.schema.js';

/** Passages from the start of the document sent to the model (data-flows §5: ~8k tokens). */
const INPUT_TOKEN_BUDGET = 8_000;

export type SummariseOutcome = 'done' | 'skipped' | 'cancelled';

/**
 * The summarise stage (data-flows §5, background-processing §2 stage protocol): read the first
 * passages, ask the model for the card, validate it (one corrective retry), and write only what the
 * user hasn't edited (CARD-5). AI tags are unconfirmed suggestions; the category is only suggested.
 */
@Injectable()
export class SummariseService {
  private readonly log = new Logger(SummariseService.name);
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async summarise(userId: string, documentId: string, pipelineVersion: number): Promise<SummariseOutcome> {
    const started = Date.now();
    const loaded = await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
        .for('update');
      if (!d || d.status === 'deleting') return { skip: 'cancelled' as const };
      const due =
        (d.status === 'processing' || d.status === 'ready') && d.pipelineVersion === pipelineVersion;
      if (!due || (d.summaryStatus !== 'pending' && d.summaryStatus !== 'failed_retrying'))
        return { skip: 'skipped' as const };
      const rows = await tx
        .select({
          ordinal: chunks.ordinal,
          page: chunks.pageFrom,
          heading: chunks.headingPath,
          text: chunks.text,
          tokens: chunks.tokenCount,
        })
        .from(chunks)
        .where(eq(chunks.documentId, documentId))
        .orderBy(asc(chunks.ordinal))
        .limit(60);
      let budget = INPUT_TOKEN_BUDGET;
      const passages = rows
        .filter((r) => (budget -= r.tokens) >= 0 || r.ordinal === 0)
        .map((r) => ({ ordinal: r.ordinal, page: r.page, heading: r.heading.join(' › '), text: r.text }));
      const cats = await tx
        .select({ name: categories.name })
        .from(categories)
        .where(eq(categories.userId, userId));
      const input: SummariseInput = {
        title: d.title,
        filename: d.originalFilename,
        passages,
        categories: cats.map((c) => c.name),
      };
      return { input };
    });
    if ('skip' in loaded) return loaded.skip!;
    if (loaded.input.passages.length === 0) {
      // Nothing to summarise (blank or image-only with no OCR text): not an error, just no card text.
      await this.finish(userId, documentId, null, started);
      return 'done';
    }

    const summary = await this.callModel(userId, loaded.input);
    const applied = await this.finish(userId, documentId, summary, started);
    return applied ? 'done' : 'cancelled';
  }

  /** Model call with validation and one corrective retry; throws AiError on failure. */
  private async callModel(userId: string, input: SummariseInput): Promise<Summary> {
    const messages: ChatMessage[] = [{ role: 'user', content: summaryUserMessage(input) }];
    for (let attempt = 1; attempt <= 2; attempt++) {
      const req: ChatRequest<SummariseInput> = {
        task: 'summarise',
        input,
        system: SUMMARY_SYSTEM,
        messages,
        jsonSchema: SUMMARY_JSON_SCHEMA as unknown as Record<string, unknown>,
        maxOutputTokens: 800,
      };
      const t0 = Date.now();
      let result;
      try {
        result = await this.breaker.run(() =>
          this.model.complete(req, {
            purpose: 'summarise',
            userId,
            timeoutMs: this.env.AI_SUMMARY_TIMEOUT_MS,
          }),
        );
      } catch (e) {
        await this.usage.record(userId, {
          purpose: 'summarise',
          provider: this.model.provider,
          model: 'unknown',
          outcome: 'error',
          latencyMs: Date.now() - t0,
        });
        throw e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
      }
      const parsed = parseSummary(result.text);
      await this.usage.record(userId, {
        purpose: 'summarise',
        provider: this.model.provider,
        model: result.model,
        outcome: parsed.ok ? 'ok' : 'invalid_output',
        usage: result.usage,
        latencyMs: result.latencyMs,
        costMicros: result.costMicros,
      });
      if (parsed.ok) return parsed.value;
      this.log.warn(`summary output invalid (attempt ${attempt}): ${parsed.error}`);
      messages.push(
        { role: 'assistant', content: result.text },
        {
          role: 'user',
          content: `That reply was not valid: ${parsed.error}. Reply again with corrected JSON only.`,
        },
      );
    }
    throw new AiError('InvalidOutput', 'summary output invalid after a corrective retry');
  }

  /** Step 4 of the stage protocol: re-lock, re-check, write. Returns false if the document went away. */
  private async finish(
    userId: string,
    documentId: string,
    s: Summary | null,
    started: number,
  ): Promise<boolean> {
    return this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)))
        .for('update');
      if (!d || d.status === 'deleting') return false;
      const edited = d.userEdited ?? {};
      const update: Partial<typeof documents.$inferInsert> = { summaryStatus: 'done' };
      if (s) {
        if (!edited.title && d.titleSource !== 'user') {
          update.title = s.title;
          update.titleSource = 'ai';
        }
        if (!edited.summary) update.summary = s.summary;
        if (!edited.keyPoints) update.keyPoints = await this.keyPointsWithPages(tx, documentId, s);
        update.docType = s.docType;
        update.exampleQuestions = s.exampleQuestions;
        const suggestedTags = edited.tags ? 0 : await this.addAiTags(tx, userId, documentId, s.tags);
        const category = s.suggestedCategory
          ? (
              await tx
                .select({ id: categories.id, name: categories.name })
                .from(categories)
                .where(
                  and(
                    eq(categories.userId, userId),
                    sql`lower(${categories.name}) = lower(${s.suggestedCategory})`,
                  ),
                )
            )[0]
          : undefined;
        if (category) {
          update.suggestedCategoryId = category.id;
          update.suggestedCategoryName = category.name;
        }
        // The suggestion sheet is offered once (CAT-7); a re-run never re-prompts.
        if (d.suggestionState === 'none' && (category || suggestedTags > 0))
          update.suggestionState = 'pending';
      }
      await tx.update(documents).set(update).where(eq(documents.id, documentId));
      await tx.insert(jobs).values({
        id: newId(),
        userId,
        documentId,
        queue: 'ingest-summarise',
        stage: 'summarise',
        status: 'succeeded',
        startedAt: new Date(started),
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      });
      return true;
    });
  }

  /** Key points cite chunks by ordinal; map them to pages, dropping ordinals that don't exist. */
  private async keyPointsWithPages(tx: Tx, documentId: string, s: Summary) {
    const ordinals = [...new Set(s.keyPoints.flatMap((k) => k.chunkOrdinals))];
    const pages = ordinals.length
      ? await tx
          .select({ ordinal: chunks.ordinal, page: chunks.pageFrom })
          .from(chunks)
          .where(
            and(
              eq(chunks.documentId, documentId),
              sql`${chunks.ordinal} = any(string_to_array(${ordinals.join(',')}, ',')::int[])`,
            ),
          )
      : [];
    const byOrdinal = new Map(pages.map((p) => [p.ordinal, p.page]));
    return s.keyPoints.map((k) => {
      const page = k.chunkOrdinals.map((o) => byOrdinal.get(o)).find((p) => p !== undefined);
      return page ? { text: k.text, page } : { text: k.text };
    });
  }

  /** AI tags are suggestions (confirmed=false); existing links (user or AI) are left as they are. */
  private async addAiTags(tx: Tx, userId: string, documentId: string, names: string[]): Promise<number> {
    let added = 0;
    for (const raw of [...new Set(names.map((n) => n.trim().toLowerCase()).filter(Boolean))].slice(0, 5)) {
      await tx.insert(tags).values({ id: newId(), userId, name: raw }).onConflictDoNothing();
      const [tag] = await tx
        .select({ id: tags.id })
        .from(tags)
        .where(and(eq(tags.userId, userId), eq(tags.name, raw)));
      if (!tag) continue;
      const inserted = await tx
        .insert(documentTags)
        .values({ documentId, tagId: tag.id, userId, source: 'ai', confirmed: false })
        .onConflictDoNothing()
        .returning({ tagId: documentTags.tagId });
      added += inserted.length;
    }
    return added;
  }

  /** After the last attempt: Ready anyway with `failed_retrying` (data-flows §5). */
  async markFailedRetrying(userId: string, documentId: string, code: string): Promise<boolean> {
    return this.db.withUserTx(userId, async (tx) => {
      const updated = await tx
        .update(documents)
        .set({ summaryStatus: 'failed_retrying' })
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.userId, userId),
            sql`${documents.status} <> 'deleting'`,
          ),
        )
        .returning({ id: documents.id });
      if (updated.length) {
        await tx.insert(jobs).values({
          id: newId(),
          userId,
          documentId,
          queue: 'ingest-summarise',
          stage: 'summarise',
          status: 'failed',
          errorCode: code,
          finishedAt: new Date(),
        });
      }
      return updated.length > 0;
    });
  }

  /** How many times summarising this document has failed (for the background re-try cap). */
  async failureCount(userId: string, documentId: string): Promise<number> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(jobs)
        .where(and(eq(jobs.documentId, documentId), eq(jobs.stage, 'summarise'), eq(jobs.status, 'failed'))),
    );
    return r?.n ?? 0;
  }
}

export function parseSummary(text: string): { ok: true; value: Summary } | { ok: false; error: string } {
  let json: unknown;
  try {
    json = JSON.parse(stripFence(text));
  } catch {
    return { ok: false, error: 'not valid JSON' };
  }
  const r = SummarySchema.safeParse(json);
  if (r.success) return { ok: true, value: r.data };
  return {
    ok: false,
    error: r.error.issues
      .slice(0, 5)
      .map((i) => `${i.path.join('.') || 'reply'}: ${i.message}`)
      .join('; '),
  };
}

/** Some models wrap JSON in a ```json fence even when asked not to. */
function stripFence(text: string): string {
  const m = text.trim().match(/^```(?:json)?\s*([\s\S]*?)\s*```$/);
  return m ? m[1]! : text.trim();
}

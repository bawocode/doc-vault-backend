import { Inject, Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { EMBEDDER } from '../ai/ai.module.js';
import { CircuitBreaker } from '../ai/circuit-breaker.js';
import type { Embedder } from '../ai/embedder.js';
import { AiError } from '../ai/types.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { chunks, documents, jobs } from '../db/schema/index.js';

export type EmbedOutcome = 'done' | 'skipped' | 'cancelled';

/** What gets embedded for a chunk: the title and heading path give a passage its context. */
export function chunkEmbeddingText(title: string, headingText: string, text: string): string {
  return [title, headingText, text].filter((s) => s.trim()).join('\n');
}

/**
 * The embed stage (data-flows §6–7). Embeds every chunk whose `embedding_version` isn't the current
 * one, in batches, then the document vector (title + summary, for "similar documents"), then marks
 * the index done. Idempotent: a re-run only embeds what is missing or stale.
 */
@Injectable()
export class EmbedService {
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(EMBEDDER) private readonly embedder: Embedder,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  get version(): number {
    return this.env.EMBEDDING_VERSION;
  }

  async embedDocument(userId: string, documentId: string): Promise<EmbedOutcome> {
    const started = Date.now();
    const version = this.version;
    const loaded = await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select()
        .from(documents)
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!d || d.status === 'deleting') return null;
      const pending = await tx
        .select({ id: chunks.id, heading: chunks.headingText, text: chunks.text })
        .from(chunks)
        .where(
          and(
            eq(chunks.documentId, documentId),
            or(isNull(chunks.embeddingVersion), ne(chunks.embeddingVersion, version)),
          ),
        )
        .orderBy(asc(chunks.ordinal));
      return { d, pending };
    });
    if (!loaded) return 'cancelled';
    const { d, pending } = loaded;
    if (pending.length === 0 && d.indexStatus === 'done' && d.docVectorVersion === version) return 'skipped';

    for (let i = 0; i < pending.length; i += this.env.EMBED_BATCH) {
      const batch = pending.slice(i, i + this.env.EMBED_BATCH);
      const vectors = await this.call(
        userId,
        'embed.chunks',
        batch.map((c) => chunkEmbeddingText(d.title, c.heading, c.text)),
      );
      const alive = await this.db.withUserTx(userId, async (tx) => {
        const [row] = await tx
          .select({ status: documents.status })
          .from(documents)
          .where(eq(documents.id, documentId))
          .for('update');
        if (!row || row.status === 'deleting') return false;
        for (const [j, c] of batch.entries()) {
          await tx
            .update(chunks)
            .set({ embedding: vectors[j]!, embeddingVersion: version })
            .where(eq(chunks.id, c.id));
        }
        return true;
      });
      if (!alive) return 'cancelled';
    }

    // Document vector: what the document is about (title + summary), or its opening when there's no summary yet.
    const [opening] = d.summary
      ? []
      : await this.db.withUserTx(userId, (tx) =>
          tx
            .select({ text: chunks.text })
            .from(chunks)
            .where(eq(chunks.documentId, documentId))
            .orderBy(asc(chunks.ordinal))
            .limit(1),
        );
    const docText = [d.title, d.summary ?? opening?.text ?? ''].filter(Boolean).join('\n');
    const [docVector] = await this.call(userId, 'embed.chunks', [docText]);

    return this.db.withUserTx(userId, async (tx) => {
      const [row] = await tx
        .select({ status: documents.status })
        .from(documents)
        .where(eq(documents.id, documentId))
        .for('update');
      if (!row || row.status === 'deleting') return 'cancelled' as const;
      await tx
        .update(documents)
        .set({
          docVector,
          docVectorVersion: version,
          ...(row.status === 'processing' || row.status === 'ready' ? { indexStatus: 'done' as const } : {}),
        })
        .where(eq(documents.id, documentId));
      await tx.insert(jobs).values({
        id: newId(),
        userId,
        documentId,
        queue: 'ingest-embed',
        stage: 'embed',
        status: 'succeeded',
        startedAt: new Date(started),
        finishedAt: new Date(),
        durationMs: Date.now() - started,
      });
      return 'done' as const;
    });
  }

  private async call(userId: string, purpose: 'embed.chunks', texts: string[]): Promise<number[][]> {
    const t0 = Date.now();
    try {
      const r = await this.breaker.run(() =>
        this.embedder.embed(texts, 'document', { purpose, userId, timeoutMs: this.env.EMBED_TIMEOUT_MS }),
      );
      await this.usage.record(userId, {
        purpose,
        provider: this.embedder.provider,
        model: r.model,
        outcome: 'ok',
        usage: r.usage,
        latencyMs: r.latencyMs,
      });
      return r.vectors;
    } catch (e) {
      await this.usage.record(userId, {
        purpose,
        provider: this.embedder.provider,
        model: this.embedder.model,
        outcome: 'error',
        latencyMs: Date.now() - t0,
      });
      throw e instanceof AiError ? e : new AiError('ProviderUnavailable', (e as Error).message);
    }
  }

  /** After the last attempt: Ready (keyword search works) with `lexical_degraded`, re-tried later. */
  async markDegraded(userId: string, documentId: string, code: string): Promise<boolean> {
    return this.db.withUserTx(userId, async (tx) => {
      const updated = await tx
        .update(documents)
        .set({ indexStatus: 'lexical_degraded' })
        .where(
          and(
            eq(documents.id, documentId),
            eq(documents.userId, userId),
            sql`${documents.status} in ('processing','ready')`,
          ),
        )
        .returning({ id: documents.id });
      if (updated.length) {
        await tx.insert(jobs).values({
          id: newId(),
          userId,
          documentId,
          queue: 'ingest-embed',
          stage: 'embed',
          status: 'failed',
          errorCode: code,
          finishedAt: new Date(),
        });
      }
      return updated.length > 0;
    });
  }

  async failureCount(userId: string, documentId: string): Promise<number> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ n: sql<number>`count(*)::int` })
        .from(jobs)
        .where(and(eq(jobs.documentId, documentId), eq(jobs.stage, 'embed'), eq(jobs.status, 'failed'))),
    );
    return r?.n ?? 0;
  }
}

import { createHash } from 'node:crypto';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { Redis } from 'ioredis';
import { QUERY_EMBEDDER } from '../ai/ai.module.js';
import { CircuitBreaker } from '../ai/circuit-breaker.js';
import { type Embedder, toPgVector } from '../ai/embedder.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService, type Tx } from '../db/db.service.js';
import { REDIS } from '../infra/infra.module.js';
import type { SearchHitDto, SearchQueryDto } from './search.dto.js';
import { filters, pgArray, type RetrievalFilters } from './sql-filters.js';

const QUERY_CACHE_TTL_S = 24 * 3600;

export interface VectorHit {
  chunkId: string;
  documentId: string;
  pageFrom: number;
  startOffset: number;
  pageTo: number;
  endOffset: number;
  headingPath: string[];
  text: string;
  distance: number;
}

/**
 * Semantic search (ADR-0002): pgvector cosine distance over chunk embeddings of the current
 * `EMBEDDING_VERSION` only. Filters are inside the candidate set (SRCH-3), and documents whose
 * embeddings don't exist yet simply have no candidates (SRCH-13). Small libraries are scanned
 * exactly; large ones use the HNSW index with iterative filtered scans (pgvector ≥ 0.8).
 */
@Injectable()
export class VectorIndex {
  private readonly log = new Logger(VectorIndex.name);
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(QUERY_EMBEDDER) private readonly embedder: Embedder,
    @Inject(REDIS) private readonly redis: Redis,
    @Inject(ENV) private readonly env: Env,
  ) {}

  /** Query embedding, cached 24 h per user (ADR-0009): repeat searches cost nothing. */
  async embedQuery(userId: string, query: string): Promise<number[]> {
    const normalised = query.trim().toLowerCase().replace(/\s+/g, ' ');
    const key = `dv:qemb:${userId}:${createHash('sha256').update(`${this.embedder.model}|${this.env.EMBEDDING_VERSION}|${normalised}`).digest('hex')}`;
    const cached = await this.redis.get(key).catch(() => null);
    if (cached) return JSON.parse(cached) as number[];
    const r = await this.breaker.run(() =>
      this.embedder.embed([normalised], 'query', { purpose: 'embed.query', userId, timeoutMs: 10_000 }),
    );
    const v = r.vectors[0]!;
    await this.redis.set(key, JSON.stringify(v), 'EX', QUERY_CACHE_TTL_S).catch(() => undefined);
    return v;
  }

  /** Nearest chunks to `vector` among the user's filtered documents, excluding `excludeDocs`. */
  async nearestChunks(
    tx: Tx,
    userId: string,
    vector: number[],
    q: RetrievalFilters,
    limit: number,
    excludeDocs: string[] = [],
  ): Promise<VectorHit[]> {
    const v = toPgVector(vector);
    const version = this.env.EMBEDDING_VERSION;
    const exclude = excludeDocs.length
      ? sql`and c.document_id <> all(${pgArray(excludeDocs)}::uuid[])`
      : sql``;
    const [{ n }] =
      // Bounded: only "above the exact-scan limit or not" matters, and a full count of a large library
      // cost 830 ms per query (docs/evals/semantic-perf.md).
      (
        await tx.execute<{ n: number }>(sql`
      select count(*)::int as n from (
        select 1 from chunks where user_id = ${userId} and embedding_version = ${version}
        limit ${this.env.SEMANTIC_EXACT_SCAN_MAX + 1}) s`)
      ).rows as [{ n: number }];
    const candidates = sql`
      select c.id, c.document_id, c.page_from, c.start_offset, c.page_to, c.end_offset, c.heading_path, c.text, c.embedding
      from chunks c join documents d on d.id = c.document_id
      where c.user_id = ${userId} and c.embedding_version = ${version}
        and d.status <> 'deleting' ${filters(q)} ${exclude}`;
    let rows;
    if (n <= this.env.SEMANTIC_EXACT_SCAN_MAX) {
      // Exact scan. Materialised so the planner can't route it through the global HNSW index; ranks on
      // id + vector only, then reads text and positions for the winners.
      const ids = sql`
      select c.id, c.embedding
      from chunks c join documents d on d.id = c.document_id
      where c.user_id = ${userId} and c.embedding_version = ${version}
        and d.status <> 'deleting' ${filters(q)} ${exclude}`;
      rows = await tx.execute(sql`
        with mine as materialized (${ids}),
        top as (select id, embedding <=> ${v}::halfvec as distance from mine order by distance limit ${limit})
        select c.id, c.document_id, c.page_from, c.start_offset, c.page_to, c.end_offset, c.heading_path, c.text, top.distance
        from top join chunks c on c.id = top.id order by top.distance`);
    } else {
      await tx.execute(sql`set local hnsw.iterative_scan = relaxed_order`);
      await tx.execute(sql.raw(`set local hnsw.ef_search = ${this.env.SEMANTIC_EF_SEARCH}`));
      // relaxed_order returns neighbours slightly out of order: re-sort them (pgvector's documented pattern).
      rows = await tx.execute(sql`
        with nn as materialized (
          select x.*, x.embedding <=> ${v}::halfvec as distance from (${candidates}) x
          order by x.embedding <=> ${v}::halfvec limit ${limit})
        select * from nn order by distance`);
    }
    return (rows.rows as Record<string, unknown>[]).map((r) => ({
      chunkId: r.id as string,
      documentId: r.document_id as string,
      pageFrom: r.page_from as number,
      startOffset: r.start_offset as number,
      pageTo: r.page_to as number,
      endOffset: r.end_offset as number,
      headingPath: (r.heading_path as string[]) ?? [],
      text: r.text as string,
      distance: Number(r.distance),
    }));
  }

  /** `GET /v1/search/semantic`: one hit per document, below the lexical results (Mode A tail). */
  async search(
    userId: string,
    q: SearchQueryDto,
    exclude: string[],
  ): Promise<{ items: SearchHitDto[]; degraded: boolean }> {
    if (q.scope === 'notes') return { items: [], degraded: false };
    let vector: number[];
    try {
      vector = await this.embedQuery(userId, q.q);
    } catch (e) {
      this.log.warn(`semantic search degraded: ${(e as Error).message}`);
      return { items: [], degraded: true };
    }
    const limit = q.limit ?? 20;
    const hits = await this.db.withUserTx(userId, (tx) =>
      this.nearestChunks(tx, userId, vector, q, limit * 5, exclude),
    );
    const best = new Map<string, VectorHit>();
    for (const h of hits) if (!best.has(h.documentId)) best.set(h.documentId, h);
    const items = [...best.values()]
      .filter((h) => h.distance <= this.env.SEMANTIC_MAX_DISTANCE)
      .slice(0, limit)
      .map((h) => ({
        kind: 'document' as const,
        documentId: h.documentId,
        score: Math.round((1 - h.distance) * 10_000) / 10_000,
        match: {
          page: h.pageFrom,
          headingPath: h.headingPath,
          snippet: openingOf(h.text),
          highlights: [],
          chunkId: h.chunkId,
          charRange: [
            h.startOffset,
            h.pageTo === h.pageFrom ? h.endOffset : h.startOffset + h.text.length,
          ] as [number, number],
        },
        relatedLabel: relatedLabel(h),
      }));
    return { items, degraded: false };
  }
}

/** "Related: cancellation" — the passage's heading, else its first few words (SCR-p14). */
export function relatedLabel(h: Pick<VectorHit, 'headingPath' | 'text'>): string {
  const heading = h.headingPath[h.headingPath.length - 1]?.replace(/^[\d.\s]+/, '').trim();
  if (heading) return heading.toLowerCase();
  return h.text
    .split(/\s+/)
    .slice(0, 6)
    .join(' ')
    .replace(/[.,;:]+$/, '');
}

/** The passage's opening sentence(s), trimmed to ~200 chars on a word boundary. */
export function openingOf(text: string, max = 200): string {
  const t = text.replace(/\s+/g, ' ').trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max);
  return `${cut.slice(0, cut.lastIndexOf(' ')).trimEnd()}…`;
}

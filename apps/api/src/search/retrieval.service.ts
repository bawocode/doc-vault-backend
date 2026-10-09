import { Inject, Injectable, Logger, Optional } from '@nestjs/common';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { sql } from 'drizzle-orm';
import { DbService } from '../db/db.service.js';
import { filters, pgArray, type RetrievalFilters } from './sql-filters.js';
import { RERANKER, type Reranker } from './rerank.js';
import { VectorIndex } from './vector-index.js';

/** Reciprocal-rank-fusion constant (ARCH p.5, ADR-0002). */
export const RRF_K = 60;
const CANDIDATES = 50;

export interface RetrievedChunk {
  chunkId: string;
  documentId: string;
  pageFrom: number;
  startOffset: number;
  pageTo: number;
  endOffset: number;
  headingPath: string[];
  text: string;
  score: number;
  lexRank: number | null;
  vecRank: number | null;
  /** Position after re-ranking (1-based); null when re-ranking is off or failed. */
  rerankRank?: number | null;
}

/** Fuse ranked id lists: score(id) = Σ 1 / (k + rank). Ties keep the earlier list's order. */
export function rrf(lists: string[][], k = RRF_K): Map<string, number> {
  const scores = new Map<string, number>();
  for (const list of lists) list.forEach((id, i) => scores.set(id, (scores.get(id) ?? 0) + 1 / (k + i + 1)));
  return scores;
}

/**
 * Mode B retrieval (ADR-0002) for Ask, Research and Similar: lexical ∥ vector at chunk level, filters
 * inside both, fused with RRF (k = 60), then optionally re-ranked by a cross-encoder (OQ-14,
 * RERANK_PROVIDER). If the embedder is down, retrieval is lexical-only and says so; if the re-ranker
 * is down or slow, the fused order stands (ADR-0009 degradation).
 */
@Injectable()
export class RetrievalService {
  private readonly log = new Logger(RetrievalService.name);

  constructor(
    private readonly db: DbService,
    private readonly vectors: VectorIndex,
    @Optional() @Inject(RERANKER) private readonly reranker: Reranker | null = null,
    @Optional() @Inject(ENV) private readonly env: Env | null = null,
  ) {}

  async retrieve(
    userId: string,
    q: RetrievalFilters,
    topK = 10,
  ): Promise<{ chunks: RetrievedChunk[]; degraded: boolean; reranked: boolean }> {
    let vector: number[] | null = null;
    try {
      vector = await this.vectors.embedQuery(userId, q.q);
    } catch (e) {
      this.log.warn(`retrieval is lexical-only: ${(e as Error).message}`);
    }
    const fusedResult = await this.db.withUserTx(userId, async (tx) => {
      const cfgs = await tx.execute<{ cfg: string }>(
        sql`select distinct fts_config::text as cfg from documents where user_id = ${userId}`,
      );
      const configs = [...new Set(['simple', ...cfgs.rows.map((r) => r.cfg)])];
      const lex = await tx.execute<Record<string, unknown>>(sql`
        with q as (select cfg, websearch_to_tsquery(cfg, ${q.q}) as tsq from unnest(${pgArray(configs)}::regconfig[]) as cfg)
        select c.id, c.document_id, c.page_from, c.start_offset, c.page_to, c.end_offset, c.heading_path, c.text
        from chunks c join documents d on d.id = c.document_id join q on q.cfg = c.fts_config
        where c.user_id = ${userId} and d.status <> 'deleting' and d.index_status <> 'pending'
          and numnode(q.tsq) > 0 and c.tsv @@ q.tsq ${filters(q)}
        order by ts_rank_cd(c.tsv, q.tsq) desc, c.id
        limit ${CANDIDATES}`);
      const vec = vector ? await this.vectors.nearestChunks(tx, userId, vector, q, CANDIDATES) : [];
      const byId = new Map<string, Omit<RetrievedChunk, 'score' | 'lexRank' | 'vecRank'>>();
      for (const r of lex.rows) {
        byId.set(r.id as string, {
          chunkId: r.id as string,
          documentId: r.document_id as string,
          pageFrom: r.page_from as number,
          startOffset: r.start_offset as number,
          pageTo: r.page_to as number,
          endOffset: r.end_offset as number,
          headingPath: (r.heading_path as string[]) ?? [],
          text: r.text as string,
        });
      }
      for (const h of vec) byId.set(h.chunkId, { ...h });
      const lexIds = lex.rows.map((r) => r.id as string);
      const vecIds = vec.map((h) => h.chunkId);
      const fused = rrf([lexIds, vecIds]);
      const ordered = [...fused.entries()]
        .sort((a, b) => b[1] - a[1])
        .map(([id, score]) => ({
          ...byId.get(id)!,
          score,
          lexRank: lexIds.includes(id) ? lexIds.indexOf(id) + 1 : null,
          vecRank: vecIds.includes(id) ? vecIds.indexOf(id) + 1 : null,
        }));
      return { ordered, degraded: vector === null };
    });
    const { ordered, degraded } = fusedResult;
    // Re-rank outside the transaction: no database connection is held while the model scores.
    const reranked = await this.rerank(q.q, ordered);
    return { chunks: (reranked ?? ordered).slice(0, topK), degraded, reranked: reranked !== null };
  }

  /** Re-orders the top fused candidates by cross-encoder relevance; null when off or failing. */
  private async rerank(query: string, ordered: RetrievedChunk[]): Promise<RetrievedChunk[] | null> {
    if (!this.reranker || !this.env || ordered.length < 2) return null;
    const head = ordered.slice(0, this.env.RERANK_CANDIDATES);
    try {
      const scores = await this.reranker.rerank(
        query,
        head.map((c) => [c.headingPath.join(' › '), c.text].filter(Boolean).join('\n')),
        this.env.RERANK_TIMEOUT_MS,
      );
      const order = head
        .map((c, i) => ({ c, s: scores[i] ?? Number.NEGATIVE_INFINITY, i }))
        .sort((a, b) => b.s - a.s || a.i - b.i);
      return [...order.map(({ c }, i) => ({ ...c, rerankRank: i + 1 })), ...ordered.slice(head.length)];
    } catch (e) {
      this.log.warn(`re-rank skipped (fused order stands): ${(e as Error).message}`);
      return null;
    }
  }

  /** Similar-documents style grouping: best chunk per document, in fused order. */
  static groupByDocument(chunks: RetrievedChunk[]): RetrievedChunk[] {
    const seen = new Set<string>();
    return chunks.filter((c) => (seen.has(c.documentId) ? false : (seen.add(c.documentId), true)));
  }
}

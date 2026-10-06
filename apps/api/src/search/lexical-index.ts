import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { DbService } from '../db/db.service.js';
import type { SearchHitDto, SearchQueryDto } from './search.dto.js';
import { HL_START, HL_STOP, highlightedWords, locateInPage, parseHeadline } from './snippet.js';
import { filters } from './sql-filters.js';

/** Keyword search engine behind an interface so it can be swapped if the eval justifies it (ADR-0002). */
export abstract class LexicalIndex {
  abstract search(userId: string, q: SearchQueryDto): Promise<{ items: SearchHitDto[]; total: number }>;
}

const HEADLINE_OPTS = `StartSel="${HL_START}", StopSel="${HL_STOP}", MaxWords=32, MinWords=14, ShortWord=2, MaxFragments=0`;

interface Row extends Record<string, unknown> {
  document_id: string;
  chunk_id: string | null;
  page_from: number | null;
  start_offset: number | null;
  page_to: number | null;
  end_offset: number | null;
  heading_path: string[] | null;
  headline: string | null;
  chunk_text: string | null;
  page_from_text: string | null;
  page_to_text: string | null;
  score: number;
  total: number;
}

/**
 * Postgres full-text search (ADR-0002 "lexical ranking"): `ts_rank_cd` over chunk tsvectors (heading B,
 * body C), phrase matches ×1.5, title matches boosted, recency of opening as the tie-break. Each query
 * is parsed with every text-search config the user's documents use, so a French document is matched
 * with French stemming. Filters live inside the CTE that every match joins — never applied after ranking
 * (SRCH-3). Documents still waiting for their text (`index_status = 'pending'`) never match (SRCH-13).
 */
@Injectable()
export class PostgresLexicalIndex extends LexicalIndex {
  constructor(private readonly db: DbService) {
    super();
  }

  async search(userId: string, q: SearchQueryDto): Promise<{ items: SearchHitDto[]; total: number }> {
    if (q.scope === 'notes') return { items: [], total: 0 }; // research notes arrive in Stage 10
    const limit = q.limit ?? 20;
    return this.db.withUserTx(userId, async (tx) => {
      const cfgs = await tx.execute<{ cfg: string }>(
        sql`select distinct fts_config::text as cfg from documents where user_id = ${userId}`,
      );
      const configs = [...new Set(['simple', ...cfgs.rows.map((r) => r.cfg)])];
      // Keyword matches come from search_chunk_hits / search_title_hits (migration 0016): SECURITY
      // DEFINER functions limited to the caller (app_user_id()), so the GIN indexes work under RLS.
      // Without them every search scanned all of the user's chunks (Stage 11 load test).
      const chunkBranches = sql.join(
        configs.map(
          (cfg) => sql`
            select h.document_id, h.chunk_id, h.rank * (case when h.phrase then 1.5 else 1 end) as rank
            from search_chunk_hits(${cfg}::regconfig, ${q.q}) h`,
        ),
        sql` union all `,
      );
      const titleBranches = sql.join(
        configs.map(
          (cfg) => sql`select t.document_id, t.rank from search_title_hits(${cfg}::regconfig, ${q.q}) t`,
        ),
        sql` union all `,
      );
      const result = await tx.execute<Row>(sql`
        with docs as (
          select d.id, d.fts_config, d.last_opened_at, d.created_at
          from documents d
          where d.user_id = ${userId} and d.status <> 'deleting' and d.index_status <> 'pending'
            ${filters(q)}
        ),
        chunk_hits as (
          select distinct on (x.document_id) x.document_id, x.chunk_id, x.rank
          from (${chunkBranches}) x
          join docs on docs.id = x.document_id
          order by x.document_id, x.rank desc
        ),
        title_hits as (
          select t.document_id, max(t.rank) as rank
          from (${titleBranches}) t
          join docs on docs.id = t.document_id
          group by t.document_id
        ),
        ranked as (
          select coalesce(h.document_id, t.document_id) as document_id, h.chunk_id,
            coalesce(h.rank, 0) + 2 * coalesce(t.rank, 0) as score,
            count(*) over () as total
          from chunk_hits h full outer join title_hits t on t.document_id = h.document_id
        )
        select r.document_id, r.chunk_id, r.score::float8 as score, r.total::int as total,
          c.page_from, c.start_offset, c.page_to, c.end_offset, c.heading_path, c.text as chunk_text,
          case when c.id is null then null
               else ts_headline(c.fts_config, c.text, websearch_to_tsquery(c.fts_config, ${q.q}), ${HEADLINE_OPTS}) end as headline,
          pf.text as page_from_text, pt.text as page_to_text
        from ranked r
        join docs on docs.id = r.document_id
        left join chunks c on c.id = r.chunk_id
        left join document_pages pf on pf.document_id = c.document_id and pf.page_no = c.page_from
        left join document_pages pt on pt.document_id = c.document_id and pt.page_no = c.page_to and c.page_to <> c.page_from
        order by r.score desc, docs.last_opened_at desc nulls last, docs.created_at desc, r.document_id
        limit ${limit}
      `);
      return { items: result.rows.map(toHit), total: result.rows[0]?.total ?? 0 };
    });
  }
}

function toHit(r: Row): SearchHitDto {
  const base = {
    kind: 'document' as const,
    documentId: r.document_id,
    score: round(r.score),
    relatedLabel: null,
  };
  if (!r.chunk_id || r.headline === null || r.chunk_text === null) return { ...base, match: null };
  const plainHeadline = r.headline
    .replaceAll(HL_START, '')
    .replaceAll(HL_STOP, '')
    .replace(/\s+/g, ' ')
    .trim();
  const chunkText = r.chunk_text.replace(/\s+/g, ' ').trim();
  const parsed = parseHeadline(r.headline, {
    leadingEllipsis: !chunkText.startsWith(plainHeadline.slice(0, 40)),
    trailingEllipsis: !chunkText.endsWith(plainHeadline.slice(-40)),
  });
  const words = highlightedWords(parsed);
  let page = r.page_from!;
  let range = locateInPage(
    r.page_from_text ?? '',
    r.start_offset!,
    r.page_to === r.page_from ? r.end_offset! : (r.page_from_text ?? '').length,
    words,
  );
  // A chunk that spans pages may only match on its second page.
  if (
    r.page_to_text &&
    words.length &&
    !words.some((w) =>
      (r.page_from_text ?? '').slice(r.start_offset!).toLowerCase().includes(w.toLowerCase()),
    )
  ) {
    page = r.page_to!;
    range = locateInPage(r.page_to_text, 0, r.end_offset!, words);
  }
  return {
    ...base,
    match: {
      page,
      headingPath: r.heading_path ?? [],
      snippet: parsed.snippet,
      highlights: parsed.highlights,
      chunkId: r.chunk_id,
      charRange: range,
    },
  };
}

const round = (n: number) => Math.round(n * 10_000) / 10_000;

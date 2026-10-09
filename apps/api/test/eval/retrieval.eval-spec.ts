/**
 * Retrieval eval (R-17, golden set v1). Loads the golden documents into a real database, embeds them
 * with the configured embedder, then measures recall@10 / MRR for lexical, semantic and hybrid
 * retrieval, split by exact vs paraphrase queries. Not part of CI's integration run:
 *
 *   EVAL_LABEL=fake pnpm eval:retrieval
 *   EVAL_LABEL=qwen3-emb EVAL_EMBED_BASE_URL=http://host.docker.internal:58081 … pnpm eval:retrieval
 *
 * Writes docs/evals/retrieval-<label>.md.
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { Client } from 'pg';
import {
  GOLDEN_DOCS,
  GOLDEN_FOLLOWUPS,
  GOLDEN_NEGATIVES,
  GOLDEN_QUERIES,
  type GoldenQuery,
} from '../../src/ai/eval/retrieval-golden.js';
import { AiUsageService } from '../../src/ai/ai-usage.service.js';
import { CHAT_MODEL } from '../../src/ai/ai.module.js';
import type { ChatModel } from '../../src/ai/types.js';
import { heuristicStandalone, QueryRewriter } from '../../src/answers/query-rewriter.js';
import { ENV } from '../../src/config/config.module.js';
import type { Env } from '../../src/config/env.js';
import { DbService } from '../../src/db/db.service.js';
import { FakeReranker, OpenAICompatibleReranker, type Reranker } from '../../src/search/rerank.js';
import { EmbedService } from '../../src/embed/embed.service.js';
import { LexicalIndex } from '../../src/search/lexical-index.js';
import { RetrievalService } from '../../src/search/retrieval.service.js';
import { VectorIndex } from '../../src/search/vector-index.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from '../support/app.js';
import { roleUri, startInfra, type TestInfra } from '../support/containers.js';
import { randomPdfLike, uploadFile } from '../support/upload.js';

const OUT = fileURLToPath(new URL('../../../../docs/evals/', import.meta.url));
const label = process.env.EVAL_LABEL ?? 'fake';
// Re-ranker arm (OQ-14): EVAL_RERANK_BASE_URL + EVAL_RERANK_MODEL (a /v1/rerank server); the fake
// re-ranker otherwise (plumbing only). Model rewrite arm: EVAL_AI_BASE_URL + EVAL_AI_MODEL.
const rerankEnv = process.env.EVAL_RERANK_BASE_URL
  ? { url: process.env.EVAL_RERANK_BASE_URL, model: process.env.EVAL_RERANK_MODEL ?? 'reranker' }
  : null;
const aiEnv = process.env.EVAL_AI_BASE_URL
  ? {
      AI_PROVIDER: 'openai-compatible' as const,
      AI_BASE_URL: process.env.EVAL_AI_BASE_URL,
      AI_MODEL: process.env.EVAL_AI_MODEL ?? 'qwen3-4b',
      AI_EXTRA_BODY: { chat_template_kwargs: { enable_thinking: false } } as Record<string, unknown>,
      AI_REWRITE_TIMEOUT_MS: 120_000,
    }
  : {};
const embedEnv = process.env.EVAL_EMBED_BASE_URL
  ? {
      EMBED_PROVIDER: 'openai-compatible' as const,
      EMBED_BASE_URL: process.env.EVAL_EMBED_BASE_URL,
      EMBED_MODEL: process.env.EVAL_EMBED_MODEL ?? 'embedding',
      EMBED_QUERY_PREFIX: process.env.EVAL_EMBED_QUERY_PREFIX,
      EMBED_BATCH: 8,
      EMBED_TIMEOUT_MS: 600_000,
    }
  : {};

interface Ranked {
  doc: string[];
  chunk: string[];
}

describe(`retrieval eval (${label})`, () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let user: SignedIn;
  let pg: Client;
  const docIds = new Map<string, string>(); // golden id → document id
  const chunkIds = new Map<string, string>(); // `${golden}:${passage}` → chunk id

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    const env = { ...infra.env, ...embedEnv, ...aiEnv, SEMANTIC_MAX_DISTANCE: 2 };
    const mailer = new CapturingMailer();
    app = await createTestApp(env, mailer);
    worker = await createTestWorker(env);
    user = await signIn(app, mailer, 'eval@example.com');
    pg = new Client({ connectionString: infra.postgres.getConnectionUri() });
    await pg.connect();
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    for (const d of GOLDEN_DOCS) {
      const { document } = await uploadFile(app, user.auth, randomPdfLike(3000 + docIds.size * 13), {
        filename: `${d.id}.pdf`,
      });
      docIds.set(d.id, document.id);
      await w.query('BEGIN');
      await w.query("select set_config('app.user_id', $1, true)", [user.userId]);
      for (const [i, p] of d.passages.entries()) {
        const text = `${p.heading}\r\n${p.text}`;
        await w.query(
          'insert into document_pages (document_id, page_no, user_id, width_pt, height_pt, char_count, text) values ($1, $2, $3, 595, 842, $4, $5)',
          [document.id, i + 1, user.userId, text.length, text],
        );
        const r = await w.query(
          `insert into chunks (id, document_id, user_id, ordinal, page_from, start_offset, page_to, end_offset, heading_path, heading_text, text, token_count, fts_config)
           values (gen_random_uuid(), $1, $2, $3, $4, 0, $4, $5, $6, $7, $8, 40, 'english') returning id`,
          [document.id, user.userId, i, i + 1, text.length, [p.heading], p.heading, p.text],
        );
        chunkIds.set(`${d.id}:${i}`, r.rows[0].id);
      }
      await w.query(
        "update documents set title = $2, title_source = 'user', stage = 'summarise', index_status = 'lexical', fts_config = 'english', summary_status = 'done' where id = $1",
        [document.id, d.title],
      );
      await w.query('COMMIT');
    }
    await w.end();
    const embeds = worker.get(EmbedService);
    for (const id of docIds.values()) await embeds.embedDocument(user.userId, id);
  }, 3_600_000);

  afterAll(async () => {
    await pg?.end();
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  it('measures recall@10 and MRR by retriever and query kind', async () => {
    const lexical = app.get(LexicalIndex);
    const vectors = app.get(VectorIndex);
    const retrieval = app.get(RetrievalService);
    const byId = new Map([...docIds.entries()].map(([g, d]) => [d, g]));
    const chunkGolden = new Map([...chunkIds.entries()].map(([g, c]) => [c, g]));
    const results: {
      q: GoldenQuery;
      lex: Ranked;
      sem: Ranked;
      semScores: number[];
      hyb: Ranked;
      ms: Record<string, number>;
    }[] = [];
    for (const q of GOLDEN_QUERIES) {
      const t0 = performance.now();
      const lex = await lexical.search(user.userId, { q: q.q, limit: 10 });
      const t1 = performance.now();
      const sem = await vectors.search(user.userId, { q: q.q, limit: 10 }, []);
      const t2 = performance.now();
      const hyb = await retrieval.retrieve(user.userId, { q: q.q }, 10);
      const t3 = performance.now();
      results.push({
        q,
        lex: {
          doc: lex.items.map((i) => byId.get(i.documentId)!),
          chunk: lex.items.map((i) => chunkGolden.get(i.match?.chunkId ?? '') ?? ''),
        },
        semScores: sem.items.map((i) => i.score),
        sem: {
          doc: sem.items.map((i) => byId.get(i.documentId)!),
          chunk: sem.items.map((i) => chunkGolden.get(i.match?.chunkId ?? '') ?? ''),
        },
        hyb: {
          doc: [...new Set(hyb.chunks.map((c) => byId.get(c.documentId)!))],
          chunk: hyb.chunks.map((c) => chunkGolden.get(c.chunkId) ?? ''),
        },
        ms: { lex: t1 - t0, sem: t2 - t1, hyb: t3 - t2 },
      });
    }
    const metric = (kind: 'exact' | 'paraphrase' | 'all', which: 'lex' | 'sem' | 'hyb') => {
      const rs = results.filter((r) => kind === 'all' || r.q.kind === kind);
      const docRank = rs.map((r) => r[which].doc.indexOf(r.q.doc));
      const chunkRank = rs.map((r) => r[which].chunk.indexOf(`${r.q.doc}:${r.q.passage}`));
      const recall = (ranks: number[]) => ranks.filter((x) => x >= 0 && x < 10).length / ranks.length;
      const mrr = (ranks: number[]) =>
        ranks.reduce((s, x) => s + (x >= 0 ? 1 / (x + 1) : 0), 0) / ranks.length;
      return {
        docRecall: recall(docRank),
        docRecall3: docRank.filter((x) => x >= 0 && x < 3).length / docRank.length,
        docMrr: mrr(docRank),
        passageRecall: recall(chunkRank),
        n: rs.length,
      };
    };
    const pct = (x: number) => `${Math.round(x * 100)} %`;
    const lines = [
      `# Retrieval eval — ${label} (golden set v2)`,
      '',
      `${GOLDEN_DOCS.length} documents (16 answer documents + 50 look-alike distractors), ${GOLDEN_QUERIES.length} queries (${GOLDEN_QUERIES.filter((q) => q.kind === 'exact').length} exact-wording, ${GOLDEN_QUERIES.filter((q) => q.kind === 'paraphrase').length} paraphrase). Embedder: ${embedEnv.EMBED_MODEL ?? 'fake-embedder-1'}.`,
      '',
      '| Retriever | Queries | Document recall@3 | Document recall@10 | Document MRR | Passage recall@10 |',
      '|---|---|---|---|---|---|',
    ];
    for (const which of ['lex', 'sem', 'hyb'] as const) {
      for (const kind of ['exact', 'paraphrase', 'all'] as const) {
        const m = metric(kind, which);
        lines.push(
          `| ${{ lex: 'Lexical', sem: 'Semantic', hyb: 'Hybrid (RRF)' }[which]} | ${kind} (${m.n}) | ${pct(m.docRecall3)} | ${pct(m.docRecall)} | ${m.docMrr.toFixed(2)} | ${pct(m.passageRecall)} |`,
        );
      }
    }
    const ms = (k: string) => {
      const xs = results.map((r) => r.ms[k]!).sort((a, b) => a - b);
      return `${xs[Math.floor(xs.length / 2)]!.toFixed(0)} / ${xs[Math.floor(xs.length * 0.95)]!.toFixed(0)} ms`;
    };
    lines.push(
      '',
      `Server time per query (median / p95, includes the query embedding unless cached): lexical ${ms('lex')}, semantic ${ms('sem')}, hybrid ${ms('hyb')}.`,
      '',
      '## Misses (hybrid, document not in top 10 or not first)',
      '',
    );
    for (const r of results) {
      const rank = r.hyb.doc.indexOf(r.q.doc);
      if (rank !== 0)
        lines.push(
          `- (${r.q.kind}) "${r.q.q}" → expected ${r.q.doc}; ${rank < 0 ? 'not found' : `rank ${rank + 1}`}; top: ${r.hyb.doc.slice(0, 3).join(', ')}`,
        );
    }
    // Distance calibration for SEMANTIC_MAX_DISTANCE: the correct document's distance vs. the
    // nearest match for a query the library cannot answer.
    const correct = results
      .map((r) => {
        const i = r.sem.doc.indexOf(r.q.doc);
        return i < 0 ? undefined : 1 - r.semScores[i]!;
      })
      .filter((d): d is number => d !== undefined)
      .sort((a, b) => a - b);
    const negatives: number[] = [];
    const negativeLines: string[] = [];
    for (const q of GOLDEN_NEGATIVES) {
      const sem = await vectors.search(user.userId, { q, limit: 1 }, []);
      const top = sem.items[0];
      if (!top) continue;
      negatives.push(1 - top.score);
      negativeLines.push(`- "${q}" → ${byId.get(top.documentId)} at ${(1 - top.score).toFixed(3)}`);
    }
    negatives.sort((a, b) => a - b);
    const q = (xs: number[], p: number) => xs[Math.min(xs.length - 1, Math.floor(xs.length * p))]!.toFixed(3);
    lines.push(
      '',
      '## Distance calibration (SEMANTIC_MAX_DISTANCE)',
      '',
      '| Set | n | min | p50 | p90 | max |',
      '|---|---|---|---|---|---|',
      `| Correct document (golden queries) | ${correct.length} | ${q(correct, 0)} | ${q(correct, 0.5)} | ${q(correct, 0.9)} | ${q(correct, 1)} |`,
      `| Nearest match, unanswerable queries | ${negatives.length} | ${q(negatives, 0)} | ${q(negatives, 0.5)} | ${q(negatives, 0.9)} | ${q(negatives, 1)} |`,
      '',
      'Nearest match per unanswerable query:',
      '',
      ...negativeLines,
    );
    // R-17 gate (agreed 2026-10-05): hybrid document and passage recall@10 ≥ 95 % on golden set v2.
    // Enforced for real embedding models only; the fake embedder is a plumbing baseline.
    const gate = metric('all', 'hyb');
    const gated = Boolean(process.env.EVAL_EMBED_BASE_URL);
    const pass = gate.docRecall >= 0.95 && gate.passageRecall >= 0.95;
    lines.push(
      '',
      `R-17 gate (hybrid document and passage recall@10 ≥ 95 %): ${gated ? (pass ? '**PASS**' : '**FAIL**') : 'not applied (fake embedder)'} — document ${pct(gate.docRecall)}, passage ${pct(gate.passageRecall)}.`,
    );
    mkdirSync(OUT, { recursive: true });
    writeFileSync(`${OUT}retrieval-${label}.md`, `${lines.join('\n')}\n`);
    console.log(lines.join('\n'));
    expect(results).toHaveLength(GOLDEN_QUERIES.length);
    if (gated) {
      expect(gate.docRecall).toBeGreaterThanOrEqual(0.95);
      expect(gate.passageRecall).toBeGreaterThanOrEqual(0.95);
    }
  });

  it('re-ranking (OQ-14) and follow-up rewriting (QUERY_REWRITE): passage ranking with and without', async () => {
    const vectors = app.get(VectorIndex);
    const env = app.get<Env>(ENV);
    const db = app.get(DbService);
    const reranker: Reranker = rerankEnv
      ? new OpenAICompatibleReranker(rerankEnv.url, rerankEnv.model)
      : new FakeReranker();
    const plain = new RetrievalService(db, vectors, null, env);
    const ranked = new RetrievalService(db, vectors, reranker, { ...env, RERANK_TIMEOUT_MS: 120_000 });
    const modelRewriter = aiEnv.AI_BASE_URL
      ? new QueryRewriter(app.get<ChatModel>(CHAT_MODEL), app.get(AiUsageService), {
          ...env,
          QUERY_REWRITE: 'model',
        })
      : null;
    const byId = new Map([...docIds.entries()].map(([g, d]) => [d, g]));
    const chunkGolden = new Map([...chunkIds.entries()].map(([g, c]) => [c, g]));
    const ASK_K = env.ASK_TOP_K;

    type Row = { set: string; arm: string; passageRank: number; docRank: number; ms: number };
    const rows: Row[] = [];
    const run = async (
      set: string,
      arm: string,
      svc: RetrievalService,
      query: string,
      doc: string,
      passage: number,
    ) => {
      const t0 = performance.now();
      const r = await svc.retrieve(user.userId, { q: query }, ASK_K);
      const ms = performance.now() - t0;
      const chunks = r.chunks.map((c) => chunkGolden.get(c.chunkId) ?? '');
      const docs = [...new Set(r.chunks.map((c) => byId.get(c.documentId)!))];
      rows.push({
        set,
        arm,
        passageRank: chunks.indexOf(`${doc}:${passage}`),
        docRank: docs.indexOf(doc),
        ms,
      });
    };
    for (const q of GOLDEN_QUERIES) {
      await run('golden', 'hybrid', plain, q.q, q.doc, q.passage);
      await run('golden', 'hybrid + re-rank', ranked, q.q, q.doc, q.passage);
    }
    const rewrites: string[] = [];
    for (const f of GOLDEN_FOLLOWUPS) {
      const history = [{ question: f.previous, answer: '' }];
      const heuristic = heuristicStandalone(f.q, history);
      await run('follow-ups', 'raw', plain, f.q, f.doc, f.passage);
      await run('follow-ups', 'heuristic', plain, heuristic, f.doc, f.passage);
      await run('follow-ups', 'heuristic + re-rank', ranked, heuristic, f.doc, f.passage);
      let model = '';
      if (modelRewriter) {
        model = (await modelRewriter.standalone(user.userId, f.q, history)).query;
        await run('follow-ups', 'model', plain, model, f.doc, f.passage);
        await run('follow-ups', 'model + re-rank', ranked, model, f.doc, f.passage);
      }
      rewrites.push(
        `- "${f.previous}" → "${f.q}": heuristic "${heuristic}"${model ? `; model "${model}"` : ''}`,
      );
    }

    const pct = (x: number) => `${Math.round(x * 100)} %`;
    const lines = [
      '',
      `## Re-ranking and follow-up rewriting (${rerankEnv ? rerankEnv.model : 'fake re-ranker: plumbing only'}${modelRewriter ? `; rewrite model ${aiEnv.AI_MODEL}` : ''})`,
      '',
      `Passages handed to the answer model: top ${ASK_K}. "Passage@3" = the golden passage is in the top 3.`,
      '',
      '| Set | Arm | Passage@1 | Passage@3 | Passage@' +
        ASK_K +
        ' | Passage MRR | Document@3 | Retrieval ms p50 / p95 |',
      '|---|---|---|---|---|---|---|---|',
    ];
    const summary: Record<string, { p3: number; mrr: number }> = {};
    for (const key of new Set(rows.map((r) => `${r.set}|${r.arm}`))) {
      const rs = rows.filter((r) => `${r.set}|${r.arm}` === key);
      const at = (k: number) => rs.filter((r) => r.passageRank >= 0 && r.passageRank < k).length / rs.length;
      const mrr = rs.reduce((s, r) => s + (r.passageRank >= 0 ? 1 / (r.passageRank + 1) : 0), 0) / rs.length;
      const d3 = rs.filter((r) => r.docRank >= 0 && r.docRank < 3).length / rs.length;
      const ms = rs.map((r) => r.ms).sort((a, b) => a - b);
      const [set, arm] = key.split('|');
      summary[key] = { p3: at(3), mrr };
      lines.push(
        `| ${set} (${rs.length}) | ${arm} | ${pct(at(1))} | ${pct(at(3))} | ${pct(at(ASK_K))} | ${mrr.toFixed(2)} | ${pct(d3)} | ${ms[Math.floor(ms.length / 2)]!.toFixed(0)} / ${ms[Math.floor(ms.length * 0.95)]!.toFixed(0)} |`,
      );
    }
    lines.push('', '### Rewrites', '', ...rewrites);
    const report = `${OUT}retrieval-${label}.md`;
    mkdirSync(OUT, { recursive: true });
    const { readFileSync, existsSync } = await import('node:fs');
    const before = existsSync(report)
      ? readFileSync(report, 'utf8').split('\n## Re-ranking and follow-up rewriting')[0]!
      : '';
    writeFileSync(report, `${before.trimEnd()}\n${lines.join('\n')}\n`);
    console.log(lines.join('\n'));
    // The rewrite must never make follow-ups worse than searching them raw.
    expect(summary['follow-ups|heuristic']!.mrr).toBeGreaterThanOrEqual(summary['follow-ups|raw']!.mrr);
  });
});

/**
 * Research eval (RES-1…3): five reports over the golden library, through the real API and worker.
 * Measures how many cited claims their passage supports (same judge as the Ask eval), how many
 * sections get an answer, that an unanswerable topic says so, and how long reports take. Not CI:
 *
 *   EVAL_LABEL=fake pnpm eval:research
 *   EVAL_LABEL=qwen3-4b EVAL_EMBED_BASE_URL=… EVAL_AI_BASE_URL=http://localhost:58080 EVAL_AI_MODEL=qwen3-4b \
 *     EVAL_AI_EXTRA_BODY='{"chat_template_kwargs":{"enable_thinking":false}}' pnpm eval:research
 *
 * Writes docs/evals/research-<label>.md (with every judged claim, for human audit).
 */
import type { INestApplication, INestApplicationContext } from '@nestjs/common';
import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import request from 'supertest';
import { words } from '../../src/ai/fake-answer.js';
import { ASK_DOCS } from '../../src/ai/eval/ask-golden.js';
import { OpenAICompatibleChatModel } from '../../src/ai/openai-compatible-chat-model.js';
import { EmbedService } from '../../src/embed/embed.service.js';
import { CapturingMailer, createTestApp, createTestWorker, signIn, type SignedIn } from '../support/app.js';
import { roleUri, startInfra, type TestInfra } from '../support/containers.js';
import { randomPdfLike, uploadFile } from '../support/upload.js';
import { Client } from 'pg';

const OUT = fileURLToPath(new URL('../../../../docs/evals/', import.meta.url));
const label = process.env.EVAL_LABEL ?? 'fake';
const extraBody = process.env.EVAL_AI_EXTRA_BODY
  ? (JSON.parse(process.env.EVAL_AI_EXTRA_BODY) as Record<string, unknown>)
  : undefined;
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
const aiEnv = process.env.EVAL_AI_BASE_URL
  ? {
      AI_PROVIDER: 'openai-compatible' as const,
      AI_BASE_URL: process.env.EVAL_AI_BASE_URL,
      AI_MODEL: process.env.EVAL_AI_MODEL ?? 'model',
      ...(extraBody ? { AI_EXTRA_BODY: extraBody } : {}),
      AI_ANSWER_TIMEOUT_MS: 900_000,
    }
  : {};
const judgeModel = process.env.EVAL_AI_BASE_URL
  ? new OpenAICompatibleChatModel({
      baseUrl: process.env.EVAL_AI_BASE_URL,
      model: process.env.EVAL_AI_MODEL ?? 'model',
      extraBody,
    })
  : null;

const JUDGE_SYSTEM = `You check citations. Given a CLAIM and the PASSAGE it cites, decide whether the passage states the claim.
"supported" is true only if every fact in the claim (amounts, dates, names, periods, conditions) is stated in the passage or follows directly from it. Paraphrase is fine; extra facts not in the passage are not.
Reply with JSON only.`;
const JUDGE_SCHEMA = {
  type: 'object',
  properties: { supported: { type: 'boolean' }, reason: { type: 'string' } },
  required: ['supported', 'reason'],
  additionalProperties: false,
};

const QUESTIONS: { q: string; answerable: boolean; facts: string[] }[] = [
  {
    q: 'What do I pay and what are my obligations under my flat tenancy?',
    answerable: true,
    facts: ['1,250', 'deposit', 'notice'],
  },
  {
    q: 'Give me an overview of my home insurance: what it covers, the excess, claims and renewal.',
    answerable: true,
    facts: ['excess', '30 days', 'september'],
  },
  {
    q: 'What are the key terms of my employment contract: pay, probation and notice?',
    answerable: true,
    facts: ['58,500', 'probation', 'notice'],
  },
  {
    q: 'What do I need to know about my car loan and paying it off early?',
    answerable: true,
    facts: ['early', 'settle'],
  },
  {
    q: 'What does my mortgage say about early repayment charges and the fixed-rate period?',
    answerable: false,
    facts: [],
  },
];

interface Part {
  heading: string;
  status: string;
  segments: { type: string; text?: string; index?: number }[];
  citations: { index: number; chunkId: string; quote: string | null }[];
}

describe(`research eval (${label})`, () => {
  let infra: TestInfra;
  let app: INestApplication;
  let worker: INestApplicationContext;
  let user: SignedIn;
  const chunkText = new Map<string, string>();

  beforeAll(async () => {
    infra = await startInfra({ migrate: true });
    const env = { ...infra.env, ...embedEnv, ...aiEnv, SUMMARIES_ENABLED: false, RESEARCH_DAILY_LIMIT: 100 };
    const mailer = new CapturingMailer();
    app = await createTestApp(env, mailer);
    worker = await createTestWorker(env);
    user = await signIn(app, mailer, 'research-eval@example.com');
    const w = new Client({ connectionString: roleUri(infra.postgres, 'docvault_worker_login') });
    await w.connect();
    const ids: string[] = [];
    for (const [k, d] of ASK_DOCS.entries()) {
      const { document } = await uploadFile(app, user.auth, randomPdfLike(3000 + k * 13), {
        filename: `${d.id}.pdf`,
      });
      ids.push(document.id);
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
        chunkText.set(r.rows[0].id, p.text);
      }
      await w.query(
        "update documents set title = $2, title_source = 'user', stage = 'done', status = 'ready', index_status = 'lexical', fts_config = 'english', summary_status = 'done' where id = $1",
        [document.id, d.title],
      );
      await w.query('COMMIT');
    }
    await w.end();
    const embeds = worker.get(EmbedService);
    for (const id of ids) await embeds.embedDocument(user.userId, id);
  }, 4 * 3_600_000);

  afterAll(async () => {
    await worker?.close();
    await app?.close();
    await infra?.stop();
  });

  let refreshedAt = Date.now();
  async function fresh(force = false) {
    if (!force && Date.now() - refreshedAt < 10 * 60_000) return;
    const r = await request(app.getHttpServer())
      .post('/v1/auth/refresh')
      .send({ refreshToken: user.refreshToken })
      .expect(200);
    user = {
      ...user,
      accessToken: r.body.accessToken,
      refreshToken: r.body.refreshToken,
      auth: { Authorization: `Bearer ${r.body.accessToken}` },
    };
    refreshedAt = Date.now();
  }

  async function judge(claim: string, passage: string): Promise<{ supported: boolean; reason: string }> {
    if (!judgeModel) {
      const cw = words(claim);
      const pw = new Set(words(passage));
      const share = cw.length ? cw.filter((x) => pw.has(x)).length / cw.length : 0;
      return { supported: share >= 0.6, reason: `word overlap ${(share * 100).toFixed(0)} %` };
    }
    try {
      const r = await judgeModel.complete(
        {
          task: 'judge',
          input: {},
          system: JUDGE_SYSTEM,
          messages: [{ role: 'user', content: `CLAIM: ${claim}\n\nPASSAGE:\n"""\n${passage}\n"""` }],
          jsonSchema: JUDGE_SCHEMA,
          maxOutputTokens: 200,
        },
        { purpose: 'answer', userId: user.userId, timeoutMs: 600_000 },
      );
      const j = JSON.parse(r.text) as { supported: boolean; reason: string };
      return { supported: Boolean(j.supported), reason: String(j.reason ?? '') };
    } catch (e) {
      return { supported: false, reason: `judge failed: ${(e as Error).message}` };
    }
  }

  /** (claim, cited chunk) pairs: each sentence with the chips that follow it. */
  function claims(p: Part): { claim: string; chunkId: string }[] {
    const byIndex = new Map(p.citations.map((c) => [c.index, c.chunkId]));
    const out: { claim: string; chunkId: string }[] = [];
    let sentence = '';
    let lastCite = false;
    for (const s of p.segments) {
      if (s.type === 'text') {
        if (lastCite) sentence = '';
        sentence += s.text ?? '';
        lastCite = false;
      } else if (s.type === 'cite') {
        out.push({ claim: sentence.trim(), chunkId: byIndex.get(s.index!)! });
        lastCite = true;
      }
    }
    return out;
  }

  it(
    'measures supported citations, answered sections, not-found handling and duration',
    async () => {
      const rows: {
        q: string;
        answerable: boolean;
        status: string;
        ms: number;
        sections: number;
        answered: number;
        overview: string;
        claims: { claim: string; passage: string; supported: boolean; reason: string }[];
        onTarget: boolean;
        text: string;
      }[] = [];
      for (const item of QUESTIONS) {
        await fresh();
        const t0 = Date.now();
        const start = await request(app.getHttpServer())
          .post('/v1/research')
          .set(user.auth)
          .send({ question: item.q })
          .expect(202);
        let r: {
          status: string;
          report: { overview: Part; sections: Part[] } | null;
          errorCode: string | null;
        };
        for (;;) {
          await new Promise((res) => setTimeout(res, 3000));
          await fresh();
          let res = await request(app.getHttpServer()).get(`/v1/research/${start.body.id}`).set(user.auth);
          if (res.status === 401) {
            await fresh(true); // a long run outlives the access token
            res = await request(app.getHttpServer()).get(`/v1/research/${start.body.id}`).set(user.auth);
          }
          expect(res.status).toBe(200);
          r = res.body;
          if (['complete', 'failed', 'cancelled'].includes(r.status)) break;
        }
        const parts = r.report ? [r.report.overview, ...r.report.sections] : [];
        const judged = [];
        for (const p of parts)
          for (const c of claims(p)) {
            const passage = chunkText.get(c.chunkId) ?? '';
            judged.push({ ...c, passage, ...(await judge(c.claim, passage)) });
          }
        const text = parts
          .flatMap((p) => p.segments.filter((s) => s.type === 'text').map((s) => s.text))
          .join(' ');
        rows.push({
          q: item.q,
          answerable: item.answerable,
          status: r.status === 'failed' ? `failed ${r.errorCode}` : r.status,
          ms: Date.now() - t0,
          sections: r.report?.sections.length ?? 0,
          answered: r.report?.sections.filter((s) => s.status === 'complete').length ?? 0,
          overview: r.report?.overview.status ?? '—',
          claims: judged,
          onTarget: item.facts.length === 0 || item.facts.some((f) => text.toLowerCase().includes(f)),
          text,
        });
        console.log(
          `[${rows.length}] ${item.q} → ${rows.at(-1)!.status}, ${judged.length} claims, ${((Date.now() - t0) / 1000).toFixed(0)} s`,
        );
      }

      const pos = rows.filter((x) => x.answerable);
      const allClaims = pos.flatMap((x) => x.claims);
      const supported = allClaims.filter((c) => c.supported).length;
      const support = allClaims.length ? supported / allClaims.length : 0;
      const neg = rows.filter((x) => !x.answerable);
      const negClaims = neg.flatMap((x) => x.claims);
      const negUnsupported = negClaims.filter((c) => !c.supported).length;
      const pct = (n: number) => `${(n * 100).toFixed(0)} %`;
      const secs = rows.map((x) => x.ms / 1000).sort((a, b) => a - b);
      const md = [
        `# Research eval — ${label}`,
        '',
        `Date: ${new Date().toISOString().slice(0, 10)} · ${rows.length} reports (${pos.length} answerable, ${neg.length} unanswerable)`,
        '',
        '| Metric | Result |',
        '|---|---|',
        `| Cited claims supported by their passage (answerable) | **${pct(support)}** (${supported}/${allClaims.length}) |`,
        `| Sections answered (answerable) | ${pos.reduce((n, x) => n + x.answered, 0)}/${pos.reduce((n, x) => n + x.sections, 0)} |`,
        `| Reports mentioning an expected fact | ${pos.filter((x) => x.onTarget).length}/${pos.length} |`,
        `| Unanswerable topic: unsupported claims made | ${negUnsupported} of ${negClaims.length} claims (overview: ${neg.map((x) => x.overview).join(', ')}) |`,
        `| Report time | median ${secs[Math.floor(secs.length / 2)]?.toFixed(0)} s, max ${secs.at(-1)?.toFixed(0)} s |`,
        '',
        '## Reports',
        ...rows.map((x) =>
          [
            '',
            `### ${x.q}`,
            `${x.status} · ${x.answered}/${x.sections} sections answered · overview ${x.overview} · ${(x.ms / 1000).toFixed(0)} s`,
            '',
            '| Claim | Supported | Judge |',
            '|---|---|---|',
            ...x.claims.map(
              (c) =>
                `| ${c.claim.replace(/\|/g, '\\|').slice(0, 220)} | ${c.supported ? 'yes' : '**no**'} | ${c.reason.replace(/\|/g, '\\|').slice(0, 160)} |`,
            ),
          ].join('\n'),
        ),
        '',
      ].join('\n');
      mkdirSync(OUT, { recursive: true });
      writeFileSync(`${OUT}research-${label}.md`, md);
      console.log(md.split('## Reports')[0]);
      expect(rows.every((x) => x.status === 'complete')).toBe(true);
    },
    6 * 3_600_000,
  );
});

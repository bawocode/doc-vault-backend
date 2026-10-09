import type { SummariseInput, Summary } from '../summarise/summary.schema.js';
import type { AnswerInput } from '../answers/answer.prompt.js';
import { fakeAnswer, fakeTokens } from './fake-answer.js';
import { fakeExtract } from './fake-extract.js';
import { parseQuery } from '../intelligence/query/parse-query.js';
import { type DraftFacts, fakeDraft } from '../intelligence/actions/draft.prompt.js';
import { heuristicStandalone } from '../answers/query-heuristics.js';
import type { AnswerTurn } from '../answers/answer.prompt.js';
import {
  AiError,
  type CallOpts,
  type ChatModel,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
} from './types.js';

const STOP = new Set(
  (
    'the and for that with this from shall will must have been are was were not any all may can its into such than then ' +
    'their there these those which while where when what your you our they them his her has had per each other upon also ' +
    'within without under over after before about between page section agreement document'
  ).split(' '),
);

const CATEGORY_HINTS: Record<string, string[]> = {
  finance: [
    'invoice',
    'payment',
    'bank',
    'tax',
    'salary',
    'payslip',
    'receipt',
    'statement',
    'paid',
    'total',
  ],
  work: ['employment', 'employee', 'project', 'report', 'meeting', 'contract', 'probation', 'salary'],
  personal: ['insurance', 'lease', 'tenancy', 'tenant', 'landlord', 'medical', 'policy', 'deposit'],
  manuals: ['manual', 'warranty', 'device', 'setup', 'troubleshooting', 'battery', 'install'],
};

const DOC_TYPES: [string, string[]][] = [
  ['payslip', ['payslip']],
  ['passport', ['passport']],
  ['tax', ['self assessment', 'revenue & customs']],
  ['warranty', ['warranty']],
  ['certificate', ['certificate of', 'certifies']],
  ['bill', ['your bill', 'amount due']],
  ['lease', ['tenancy', 'tenant', 'landlord', 'lease']],
  ['invoice', ['invoice']],
  ['receipt', ['receipt', 'total paid']],
  ['employment contract', ['employment', 'probation']],
  ['insurance policy', ['insurance', 'policy', 'excess']],
  ['manual', ['manual', 'troubleshooting']],
];

/**
 * Deterministic stand-in for a real model (ADR-0009): the same input always gives the same card, so
 * tests and local development need no provider and cost nothing. Titles containing "[fake:malformed]"
 * get one invalid reply, "[fake:malformed-always]" only invalid replies (validation/retry tests).
 */
export class FakeChatModel implements ChatModel {
  readonly provider = 'fake';
  async complete(req: ChatRequest, _opts: CallOpts): Promise<ChatResult> {
    const started = Date.now();
    if (req.task === 'research.decompose') {
      const text = JSON.stringify({
        subQuestions: fakeSubQuestions((req.input as { question: string }).question),
      });
      return {
        text,
        model: 'fake-planner-1',
        usage: { inputTokens: 50, outputTokens: Math.ceil(text.length / 4) },
        latencyMs: Date.now() - started,
        costMicros: 0,
      };
    }
    if (req.task === 'rewrite') {
      // The heuristic, phrased as a model reply (deterministic tests of the model path).
      const { question, history } = req.input as { question: string; history: AnswerTurn[] };
      const text = heuristicStandalone(question, history);
      return {
        text,
        model: 'fake-rewriter-1',
        usage: { inputTokens: 60, outputTokens: 12 },
        latencyMs: Date.now() - started,
        costMicros: 0,
      };
    }
    if (req.task === 'draft') {
      const text = JSON.stringify(fakeDraft(req.input as DraftFacts));
      return {
        text,
        model: 'fake-drafter-1',
        usage: { inputTokens: 120, outputTokens: Math.ceil(text.length / 4) },
        latencyMs: Date.now() - started,
        costMicros: 0,
      };
    }
    if (req.task === 'plan') {
      // The rules, phrased as a model plan; "[fake:plan] …" queries name an insurance expiry.
      const { query, today } = req.input as { query: string; today: string };
      const r = parseQuery(query.replace('[fake:plan]', ''), today);
      const fake = query.includes('[fake:plan]');
      const text = JSON.stringify({
        intent: fake ? 'answer' : r.intent,
        docTypes: fake ? ['insurance_policy'] : r.docTypes,
        factTypes: fake ? ['expiry'] : r.factTypes.length ? r.factTypes : r.kinds,
        amount: r.amount,
        dateFrom: r.dateRange?.from ?? null,
        dateTo: r.dateRange?.to ?? null,
        entities: r.entities,
        text: fake ? '' : r.text,
      });
      return {
        text,
        model: 'fake-query-planner-1',
        usage: { inputTokens: 80, outputTokens: Math.ceil(text.length / 4) },
        latencyMs: Date.now() - started,
        costMicros: 0,
      };
    }
    if (req.task === 'extract') {
      const text = JSON.stringify(fakeExtract(req.input as Parameters<typeof fakeExtract>[0]));
      return {
        text,
        model: 'fake-extractor-1',
        usage: { inputTokens: 200, outputTokens: Math.ceil(text.length / 4) },
        latencyMs: Date.now() - started,
        costMicros: 0,
      };
    }
    if (req.task !== 'summarise')
      throw new AiError('BadRequest', `fake model has no task ${String(req.task)}`);
    const input = req.input as SummariseInput;
    const retrying = req.messages.length > 1;
    let text: string;
    if (
      input.title.includes('[fake:malformed-always]') ||
      (input.title.includes('[fake:malformed]') && !retrying)
    ) {
      text = '{"title": "Unfinished", "summary": ';
    } else {
      text = JSON.stringify(summarise(input));
    }
    const inputTokens = Math.ceil(
      (req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4,
    );
    return {
      text,
      model: 'fake-summariser-1',
      usage: { inputTokens, outputTokens: Math.ceil(text.length / 4) },
      latencyMs: Date.now() - started,
      costMicros: 0,
    };
  }

  /**
   * Answers (task 'answer') as irregular token pieces. Extra question triggers: "[fake:slow]" waits
   * 150 ms per piece (disconnect tests), "[fake:error]" fails as unavailable after a few pieces.
   */
  async *stream(req: ChatRequest, opts: CallOpts): AsyncIterable<ChatStreamEvent> {
    const started = Date.now();
    if (req.task !== 'answer')
      throw new AiError('BadRequest', `fake model cannot stream ${String(req.task)}`);
    const input = req.input as AnswerInput;
    const text = fakeAnswer(input);
    const slow = input.question.includes('[fake:slow]');
    // "[fake:error-once]": the first stream for this exact question fails, a retry succeeds (RES-4).
    const failOnce = input.question.includes('[fake:error-once]') && !FAILED_ONCE.has(input.question);
    if (failOnce) FAILED_ONCE.add(input.question);
    const fail = input.question.includes('[fake:error]') || failOnce;
    let firstTokenMs: number | undefined;
    let i = 0;
    for (const piece of fakeTokens(text)) {
      opts.signal?.throwIfAborted();
      if (fail && i === 8) throw new AiError('ProviderUnavailable', 'fake provider went away mid-answer');
      if (slow) await new Promise((r) => setTimeout(r, 150));
      firstTokenMs ??= Date.now() - started;
      i++;
      yield { type: 'delta', text: piece };
    }
    const inputTokens = Math.ceil(
      (req.system.length + req.messages.reduce((n, m) => n + m.content.length, 0)) / 4,
    );
    yield {
      type: 'done',
      model: 'fake-answerer-1',
      usage: { inputTokens, outputTokens: Math.ceil(text.length / 4) },
      latencyMs: Date.now() - started,
      costMicros: 0,
      firstTokenMs,
    };
  }
}

const FAILED_ONCE = new Set<string>();

/**
 * Deterministic research plan: the question, then two follow-ups about its main topic. Triggers in
 * the question ("[fake:…]") are carried into every sub-question so they reach the section writer.
 */
export function fakeSubQuestions(question: string): string[] {
  const triggers = question.match(/\[fake:[a-z-]+\]/g) ?? [];
  const clean = question
    .replace(/\[fake:[a-z-]+\]/g, '')
    .replace(/\s+/g, ' ')
    .trim();
  const topic =
    clean
      .replace(/[?.!]+$/, '')
      .split(' ')
      .filter((w) => w.length > 3)
      .slice(-3)
      .join(' ') || clean;
  const tag = triggers.length ? ` ${triggers.join(' ')}` : '';
  const base = clean.replace(/[?.!]+$/, '');
  // Triggers go before the "?", where the plan parser keeps them.
  return [
    `${base}${tag}?`,
    `What amounts, dates or deadlines apply to ${topic}${tag}?`,
    `What conditions or exceptions apply to ${topic}${tag}?`,
  ];
}

export function summarise(input: SummariseInput): Summary {
  const passages = input.passages.filter((p) => p.text.trim().length > 0);
  const all = passages.map((p) => p.text).join(' ');
  const lower = all.toLowerCase();
  const sentences = passages.flatMap((p) => sentencesOf(p.text).map((s) => ({ s, ordinal: p.ordinal })));
  const firstHeading = passages.find((p) => p.heading)?.heading;
  const title = clip(cleanTitle(firstHeading && firstHeading.length > 3 ? firstHeading : input.title), 200);
  const summary = clip(sentences[0]?.s ?? `${title}.`, 160);
  const keyPoints = dedupe(sentences.slice(1).map((x) => x.s))
    .slice(0, 4)
    .map((s) => ({ text: clip(s, 200), chunkOrdinals: [sentences.find((x) => x.s === s)!.ordinal] }));
  if (keyPoints.length === 0)
    keyPoints.push({ text: summary, chunkOrdinals: passages[0] ? [passages[0].ordinal] : [] });
  const counts = new Map<string, number>();
  for (const w of lower.match(/[a-z][a-z-]{3,}/g) ?? [])
    if (!STOP.has(w)) counts.set(w, (counts.get(w) ?? 0) + 1);
  const tags = [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .slice(0, 5)
    .map(([w]) => w);
  const suggestedCategory = pickCategory(lower, input.categories);
  const docType = DOC_TYPES.find(([, words]) => words.some((w) => lower.includes(w)))?.[0] ?? null;
  const exampleQuestions = tags.slice(0, 2).map((t) => `What does it say about ${t}?`);
  return { title, summary, keyPoints, tags, suggestedCategory, docType, exampleQuestions };
}

function pickCategory(lower: string, categories: string[]): string | null {
  let best: { name: string; score: number } | null = null;
  for (const name of categories) {
    const hints = CATEGORY_HINTS[name.toLowerCase()] ?? [name.toLowerCase()];
    const score = hints.reduce((n, h) => n + (lower.split(h).length - 1), 0);
    if (score > 0 && (!best || score > best.score)) best = { name, score };
  }
  return best?.name ?? null;
}

function sentencesOf(text: string): string[] {
  return text
    .replace(/\s+/g, ' ')
    .split(/(?<=[.!?])\s+(?=[A-Z0-9])/)
    .map((s) => s.trim())
    .filter((s) => s.split(' ').length >= 4);
}

const dedupe = (xs: string[]) => [...new Set(xs)];
const cleanTitle = (t: string) =>
  t
    .replace(/\.[a-z0-9]{2,4}$/i, '')
    .replace(/[_]+/g, ' ')
    .trim() || 'Untitled document';

function clip(s: string, max: number): string {
  const t = s.trim();
  if (t.length <= max) return t;
  const cut = t.slice(0, max - 1);
  return `${cut.slice(0, Math.max(cut.lastIndexOf(' '), max / 2)).trimEnd()}…`;
}

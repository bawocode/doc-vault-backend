/**
 * Summary trial (ADR-0009 Stage 4 note): runs the production summarise prompt, JSON schema, validation
 * and corrective retry against a model endpoint over a synthetic corpus, and writes a report.
 *
 *   node dist/ai/eval/summary-trial.cli.js --label qwen3-4b --base-url http://localhost:8080 \
 *     --model qwen3-4b --extra-body '{"chat_template_kwargs":{"enable_thinking":false}}' --out ../../docs/evals
 *   node dist/ai/eval/summary-trial.cli.js --label fake --fake --out ../../docs/evals
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { parseSummary } from '../../summarise/summarise.service.js';
import {
  SUMMARY_JSON_SCHEMA,
  SUMMARY_SYSTEM,
  type Summary,
  summaryUserMessage,
} from '../../summarise/summary.schema.js';
import { FakeChatModel } from '../fake-chat-model.js';
import { OpenAICompatibleChatModel } from '../openai-compatible-chat-model.js';
import type { ChatMessage, ChatModel } from '../types.js';
import { CORPUS, type TrialDoc } from './corpus.js';

interface DocResult {
  id: string;
  ok: boolean;
  validFirstTry: boolean;
  attempts: number;
  latencyMs: number;
  inputTokens: number;
  outputTokens: number;
  factRecall: number;
  missedFacts: string[];
  categoryCorrect: boolean;
  badOrdinals: number;
  summary?: Summary;
  error?: string;
}

const { values: args } = parseArgs({
  options: {
    label: { type: 'string' },
    'base-url': { type: 'string' },
    model: { type: 'string' },
    'extra-body': { type: 'string' },
    fake: { type: 'boolean', default: false },
    out: { type: 'string', default: '.' },
    timeout: { type: 'string', default: '600000' },
  },
});

async function runDoc(model: ChatModel, d: TrialDoc, timeoutMs: number): Promise<DocResult> {
  const messages: ChatMessage[] = [{ role: 'user', content: summaryUserMessage(d.input) }];
  let latency = 0;
  let inTok = 0;
  let outTok = 0;
  for (let attempt = 1; attempt <= 2; attempt++) {
    try {
      const r = await model.complete(
        {
          task: 'summarise',
          input: d.input,
          system: SUMMARY_SYSTEM,
          messages,
          jsonSchema: SUMMARY_JSON_SCHEMA as unknown as Record<string, unknown>,
          maxOutputTokens: 800,
        },
        { purpose: 'summarise', userId: 'trial', timeoutMs },
      );
      latency += r.latencyMs;
      inTok += r.usage.inputTokens;
      outTok += r.usage.outputTokens;
      const parsed = parseSummary(r.text);
      if (parsed.ok) return score(d, parsed.value, attempt, latency, inTok, outTok);
      messages.push(
        { role: 'assistant', content: r.text },
        {
          role: 'user',
          content: `That reply was not valid: ${parsed.error}. Reply again with corrected JSON only.`,
        },
      );
      if (attempt === 2) return failed(d, `invalid output: ${parsed.error}`, latency, inTok, outTok);
    } catch (e) {
      return failed(d, (e as Error).message, latency, inTok, outTok);
    }
  }
  return failed(d, 'unreachable', latency, inTok, outTok);
}

function score(
  d: TrialDoc,
  s: Summary,
  attempts: number,
  latencyMs: number,
  inputTokens: number,
  outputTokens: number,
): DocResult {
  const card = [s.title, s.summary, ...s.keyPoints.map((k) => k.text)].join(' \n ').toLowerCase();
  const missed = d.facts
    .filter((alts) => !alts.some((a) => card.includes(a.toLowerCase())))
    .map((alts) => alts[0]!);
  const maxOrdinal = d.input.passages.length - 1;
  return {
    id: d.id,
    ok: true,
    validFirstTry: attempts === 1,
    attempts,
    latencyMs,
    inputTokens,
    outputTokens,
    factRecall: (d.facts.length - missed.length) / d.facts.length,
    missedFacts: missed,
    categoryCorrect: (s.suggestedCategory ?? null)?.toLowerCase() === d.expectedCategory?.toLowerCase(),
    badOrdinals: s.keyPoints.flatMap((k) => k.chunkOrdinals).filter((o) => o < 0 || o > maxOrdinal).length,
    summary: s,
  };
}

const failed = (
  d: TrialDoc,
  error: string,
  latencyMs: number,
  inputTokens: number,
  outputTokens: number,
): DocResult => ({
  id: d.id,
  ok: false,
  validFirstTry: false,
  attempts: 2,
  latencyMs,
  inputTokens,
  outputTokens,
  factRecall: 0,
  missedFacts: d.facts.map((f) => f[0]!),
  categoryCorrect: false,
  badOrdinals: 0,
  error,
});

function report(label: string, modelName: string, results: DocResult[], wallMs: number): string {
  const ok = results.filter((r) => r.ok);
  const lat = ok.map((r) => r.latencyMs).sort((a, b) => a - b);
  const pct = (n: number, d: number) => (d ? `${Math.round((100 * n) / d)} %` : '—');
  const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
  const tps = mean(ok.map((r) => (r.outputTokens / Math.max(r.latencyMs, 1)) * 1000));
  const lines = [
    `## ${label} (\`${modelName}\`)`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Valid output, first try | ${pct(results.filter((r) => r.validFirstTry).length, results.length)} |`,
    `| Valid output after one corrective retry | ${pct(ok.length, results.length)} |`,
    `| Key facts on the card (recall) | ${pct(Math.round(mean(results.map((r) => r.factRecall)) * 100), 100)} |`,
    `| Category suggestion correct | ${pct(results.filter((r) => r.categoryCorrect).length, results.length)} |`,
    `| Key points citing a passage that doesn't exist | ${ok.reduce((n, r) => n + r.badOrdinals, 0)} |`,
    `| Latency per document: median / max | ${lat.length ? `${(lat[Math.floor(lat.length / 2)]! / 1000).toFixed(1)} s / ${(lat[lat.length - 1]! / 1000).toFixed(1)} s` : '—'} |`,
    `| Output speed | ${tps.toFixed(1)} tokens/s |`,
    `| Tokens per document: input / output (mean) | ${Math.round(mean(ok.map((r) => r.inputTokens)))} / ${Math.round(mean(ok.map((r) => r.outputTokens)))} |`,
    `| Wall time for ${results.length} documents | ${(wallMs / 1000).toFixed(0)} s |`,
    '',
    '### Cards',
    '',
  ];
  for (const r of results) {
    lines.push(
      `**${r.id}** — ${r.ok ? `recall ${Math.round(r.factRecall * 100)} %${r.missedFacts.length ? ` (missed: ${r.missedFacts.join(', ')})` : ''}, category ${r.summary?.suggestedCategory ?? 'none'} ${r.categoryCorrect ? '✓' : '✗'}, ${(r.latencyMs / 1000).toFixed(1)} s${r.attempts > 1 ? ', needed retry' : ''}` : `FAILED: ${r.error}`}`,
    );
    if (r.summary) {
      lines.push(
        '',
        `- Title: ${r.summary.title}`,
        `- Summary: ${r.summary.summary}`,
        ...r.summary.keyPoints.map((k) => `- Key point [${k.chunkOrdinals.join(',')}]: ${k.text}`),
        `- Tags: ${r.summary.tags.join(', ')} · type: ${r.summary.docType ?? '—'}`,
      );
    }
    lines.push('');
  }
  return lines.join('\n');
}

async function main() {
  const label = args.label ?? (args.fake ? 'fake' : (args.model ?? 'model'));
  const model: ChatModel = args.fake
    ? new FakeChatModel()
    : new OpenAICompatibleChatModel({
        baseUrl: args['base-url'] ?? 'http://localhost:8080',
        model: args.model ?? 'local',
        extraBody: args['extra-body']
          ? (JSON.parse(args['extra-body']) as Record<string, unknown>)
          : undefined,
      });
  const timeoutMs = Number(args.timeout);
  const started = Date.now();
  const results: DocResult[] = [];
  for (const d of CORPUS) {
    const r = await runDoc(model, d, timeoutMs);
    console.log(
      `${label} ${d.id}: ${r.ok ? `ok in ${(r.latencyMs / 1000).toFixed(1)} s, recall ${Math.round(r.factRecall * 100)} %` : `FAILED ${r.error}`}`,
    );
    results.push(r);
  }
  mkdirSync(args.out!, { recursive: true });
  const base = join(args.out!, `summary-trial-${label}`);
  writeFileSync(`${base}.json`, JSON.stringify(results, null, 1));
  writeFileSync(
    `${base}.md`,
    report(label, args.fake ? 'fake-summariser-1' : (args.model ?? 'local'), results, Date.now() - started),
  );
  console.log(`wrote ${base}.md`);
}

void main();

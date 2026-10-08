/**
 * Document Intelligence eval (plan §2.4): runs the production extraction prompt, schema and assembly
 * over the synthetic gold set against a model endpoint, scores it, and writes a report.
 *
 *   node dist/intelligence/eval/extract-eval.cli.js --label qwen3-4b --base-url http://localhost:58080 \
 *     --model qwen3-4b --extra-body '{"chat_template_kwargs":{"enable_thinking":false}}' --variants 2 --out ../../docs/evals
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { parseArgs } from 'node:util';
import { OpenAICompatibleChatModel } from '../../ai/openai-compatible-chat-model.js';
import { EXTRACT_SYSTEM, extractUserMessage } from '../extract.prompt.js';
import { assemble, ExtractionSchema, extractionJsonSchema, type Fact } from '../extraction.js';
import { goldSet } from './gold.js';
import { type DocScore, matches, scoreDoc, summarise } from './score.js';

const { values } = parseArgs({
  options: {
    label: { type: 'string', default: 'model' },
    'base-url': { type: 'string' },
    model: { type: 'string', default: 'qwen3-4b' },
    'extra-body': { type: 'string' },
    variants: { type: 'string', default: '2' },
    'timeout-ms': { type: 'string', default: '300000' },
    out: { type: 'string', default: '.' },
  },
});

async function main() {
  const model = new OpenAICompatibleChatModel({
    baseUrl: values['base-url']!,
    model: values.model!,
    extraBody: values['extra-body'] ? JSON.parse(values['extra-body']) : undefined,
  });
  const docs = goldSet(Number(values.variants));
  const scores: DocScore[] = [];
  const byKind: { kind: string; ok: boolean }[] = [];
  const rows: string[] = [];
  let latency = 0;
  let quoteDropped = 0;
  let items = 0;
  for (const d of docs) {
    const pages = d.pages.map((text, i) => ({ page: i + 1, text }));
    let facts: Fact[] = [];
    let error = '';
    const t0 = Date.now();
    try {
      const r = await model.complete(
        {
          task: 'summarise',
          input: null,
          system: EXTRACT_SYSTEM,
          messages: [
            {
              role: 'user',
              content: extractUserMessage(
                d.docType,
                d.title,
                pages.map((p) => ({ page: p.page, heading: '', text: p.text })),
              ),
            },
          ],
          jsonSchema: extractionJsonSchema(d.docType) as unknown as Record<string, unknown>,
          maxOutputTokens: 1800,
        },
        { purpose: 'summarise', userId: 'eval', timeoutMs: Number(values['timeout-ms']) },
      );
      const parsed = ExtractionSchema.safeParse(JSON.parse(r.text));
      if (!parsed.success) throw new Error(`invalid: ${parsed.error.issues[0]?.message}`);
      const a = assemble({ docType: d.docType, items: parsed.data.items, pages });
      facts = a.facts;
      items += parsed.data.items.length;
      quoteDropped += a.dropped.filter((x) => x.reason === 'quote_not_found').length;
    } catch (e) {
      error = (e as Error).message.slice(0, 120);
    }
    latency += Date.now() - t0;
    const s = scoreDoc(d, facts);
    scores.push(s);
    for (const e of d.expected.filter((x) => x.kind === 'date_event' || x.kind === 'amount')) {
      const same = facts.find((f) => f.kind === e.kind && f.type === e.type);
      if (same) byKind.push({ kind: e.kind, ok: matches(same, e) });
    }
    rows.push(
      `| ${d.id} | ${s.matched}/${s.expected} | ${s.wrongValue.map((w) => `${w.type}: ${w.got} (want ${w.expected})`).join('; ') || '—'} | ${s.missing.join(', ') || '—'} | ${s.extra.length} | ${error || ''} |`,
    );
    process.stdout.write(`${d.id} ${s.matched}/${s.expected}${error ? ` ERROR ${error}` : ''}\n`);
  }
  const sum = summarise(scores, byKind);
  const pct = (x: number) => `${(x * 100).toFixed(1)}%`;
  const report = [
    `# Document Intelligence eval — ${values.label} (${new Date().toISOString().slice(0, 10)})`,
    '',
    `Synthetic gold set: ${sum.docs} documents (${docs.length / 12} per template × 12 templates). Production prompt, JSON schema and assembly (evidence check, re-parse, relative dates).`,
    '',
    '| Metric | Value |',
    '|---|---|',
    `| Recall (expected facts found with the right value) | **${pct(sum.recall)}** |`,
    `| Value accuracy (right value, when the type was reported) | ${pct(sum.valueAccuracy)} |`,
    `| Date accuracy | ${pct(sum.dateAccuracy)} |`,
    `| Amount accuracy | ${pct(sum.amountAccuracy)} |`,
    `| Extra facts per document (not in the answer key; may be valid) | ${sum.extraPerDoc.toFixed(1)} |`,
    `| Items dropped for an unfound quote | ${items ? pct(quoteDropped / items) : '—'} of ${items} |`,
    `| Median-ish latency per document | ${(latency / Math.max(1, docs.length) / 1000).toFixed(1)} s (mean) |`,
    '',
    '| Document | Matched | Wrong value | Missing | Extra | Error |',
    '|---|---|---|---|---|---|',
    ...rows,
  ].join('\n');
  mkdirSync(values.out!, { recursive: true });
  const file = join(values.out!, `intelligence-${values.label}.md`);
  writeFileSync(file, `${report}\n`);
  console.log(`\n${JSON.stringify(sum)}\nwrote ${file}`);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});

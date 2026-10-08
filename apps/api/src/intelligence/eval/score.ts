import type { Fact } from '../extraction.js';
import type { Expected, GoldDoc } from './gold.js';

export interface DocScore {
  id: string;
  expected: number;
  found: number;
  extracted: number;
  matched: number;
  wrongValue: { type: string; expected: string | number; got: string | number | null }[];
  missing: string[];
  extra: string[];
}

/** Does a fact carry the expected value? Dates exact, amounts to the penny, text contains. */
export function matches(f: Fact, e: Expected): boolean {
  if (f.kind !== e.kind || f.type !== e.type) return false;
  if (e.kind === 'date_event') return f.valueDate === e.value;
  if (typeof e.value === 'number') return f.valueNum != null && Math.abs(f.valueNum - e.value) < 0.005;
  return `${f.valueText} ${f.quote}`.toLowerCase().includes(String(e.value).toLowerCase());
}

export function scoreDoc(doc: GoldDoc, facts: Fact[]): DocScore {
  const used = new Set<Fact>();
  const wrongValue: DocScore['wrongValue'] = [];
  const missing: string[] = [];
  let matched = 0;
  for (const e of doc.expected) {
    const hit = facts.find((f) => !used.has(f) && matches(f, e));
    if (hit) {
      used.add(hit);
      matched++;
      continue;
    }
    const sameType = facts.find((f) => !used.has(f) && f.kind === e.kind && f.type === e.type);
    if (sameType) {
      used.add(sameType);
      wrongValue.push({
        type: e.type,
        expected: e.value,
        got: sameType.valueDate ?? sameType.valueNum ?? sameType.valueText,
      });
    } else missing.push(e.type);
  }
  const extra = facts.filter((f) => !used.has(f)).map((f) => `${f.kind}:${f.type}`);
  return {
    id: doc.id,
    expected: doc.expected.length,
    found: matched + wrongValue.length,
    extracted: facts.length,
    matched,
    wrongValue,
    missing,
    extra,
  };
}

export interface Summary {
  docs: number;
  recall: number;
  /** Of the items it reported for expected types, how many carried the right value. */
  valueAccuracy: number;
  dateAccuracy: number;
  amountAccuracy: number;
  extraPerDoc: number;
}

export function summarise(scores: DocScore[], byKind: { kind: string; ok: boolean }[]): Summary {
  const exp = scores.reduce((s, d) => s + d.expected, 0);
  const matched = scores.reduce((s, d) => s + d.matched, 0);
  const found = scores.reduce((s, d) => s + d.found, 0);
  const acc = (k: string) => {
    const xs = byKind.filter((b) => b.kind === k);
    return xs.length ? xs.filter((b) => b.ok).length / xs.length : 0;
  };
  return {
    docs: scores.length,
    recall: exp ? matched / exp : 0,
    valueAccuracy: found ? matched / found : 0,
    dateAccuracy: acc('date_event'),
    amountAccuracy: acc('amount'),
    extraPerDoc: scores.length ? scores.reduce((s, d) => s + d.extra.length, 0) / scores.length : 0,
  };
}

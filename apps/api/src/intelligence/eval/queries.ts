/**
 * "Find anything" query set (plan F3 eval): queries in the shapes people type, each with the gold
 * document that should come back in the top 3. Built from the gold set's known values, so it stays
 * correct as the generator changes. Scored by test/find-anything.int-spec.ts (fake extractor, CI) and
 * usable against real-model facts.
 */
import type { GoldDoc } from './gold.js';

export interface GoldQuery {
  q: string;
  /** Gold document id that must be in the top 3 documents. */
  expect: string;
  shape: 'question' | 'date-range' | 'amount' | 'name' | 'type' | 'review';
}

const MONTHS = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];
const WORD: Record<string, string> = {
  lease: 'lease',
  employment: 'employment contract',
  insurance: 'car insurance',
  passport: 'passport',
  licence: 'driving licence',
  payslip: 'payslip',
  bill: 'bill',
  warranty: 'warranty',
  loan: 'loan',
  tax: 'tax',
  subscription: 'membership',
  certificate: 'certificate',
};

const money = (n: number) => n.toLocaleString('en-GB', { maximumFractionDigits: 2 });
const monthOf = (iso: string) => `${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

export function querySet(gold: GoldDoc[]): GoldQuery[] {
  const out: GoldQuery[] = [];
  for (const d of gold) {
    const template = d.id.replace(/-\d+$/, '');
    const word = WORD[template];
    if (!word) continue;
    const val = (type: string) => d.expected.find((e) => e.type === type)?.value;
    const push = (q: string, shape: GoldQuery['shape']) => out.push({ q, expect: d.id, shape });

    const expiry = val('expiry');
    if (typeof expiry === 'string') {
      push(`When does my ${word} expire?`, 'question');
      push(`${word} expiring in ${monthOf(expiry)}`, 'date-range');
    }
    const end = val('end');
    if (typeof end === 'string') {
      push(`When does my ${word} end?`, 'question');
      push(`${word} ending in ${end.slice(0, 4)}`, 'date-range');
    }
    const start = val('start');
    if (typeof start === 'string') push(`When did my ${word} start?`, 'question');
    const due = val('payment_due') ?? val('tax_deadline');
    if (typeof due === 'string') {
      push(`When is my ${word} due?`, 'question');
      push(`${word} due in ${monthOf(due)}`, 'date-range');
    }
    for (const type of ['rent', 'salary', 'premium', 'total_due', 'price', 'net_pay', 'tax'] as const) {
      const v = val(type);
      if (typeof v === 'number') push(`${word} £${money(v)}`, 'amount');
    }
    const rent = val('rent');
    if (typeof rent === 'number') push(`How much is my rent?`, 'question');
    const salary = val('salary');
    if (typeof salary === 'number') push(`salary over £${money(Math.floor(salary * 0.9))}`, 'amount');
    for (const type of ['landlord', 'employer', 'provider', 'lender', 'insurer']) {
      const v = val(type);
      if (typeof v === 'string') push(`${word} with ${v.split(' ')[0]}`, 'name');
    }
    if (val('auto_renewal') !== undefined) push(`${word} that auto-renews`, 'review');
    if (val('non_compete') !== undefined) push('anything with a non-compete', 'review');
    if (val('policy_number') !== undefined) push('my car insurance policy number', 'type');
    if (val('passport_number') !== undefined) push('what is my passport number?', 'type');
  }
  return out;
}

/** Top-3 hit rate overall and per shape. */
export function scoreQueries(results: { query: GoldQuery; topDocs: string[] }[]) {
  const by = new Map<string, { hit: number; n: number }>();
  let hit = 0;
  for (const r of results) {
    const ok = r.topDocs.slice(0, 3).includes(r.query.expect);
    if (ok) hit++;
    const s = by.get(r.query.shape) ?? { hit: 0, n: 0 };
    s.n++;
    if (ok) s.hit++;
    by.set(r.query.shape, s);
  }
  return {
    top3: results.length ? hit / results.length : 0,
    n: results.length,
    byShape: Object.fromEntries([...by].map(([k, v]) => [k, `${v.hit}/${v.n}`])),
    misses: results.filter((r) => !r.topDocs.slice(0, 3).includes(r.query.expect)).map((r) => r.query.q),
  };
}

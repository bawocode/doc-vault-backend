import { FACT_TYPES } from '../catalog.js';

export interface ComparableFact {
  id: string;
  kind: string;
  type: string;
  label: string;
  valueText: string;
  valueDate: string | null;
  valueNum: number | null;
  currency: string | null;
  unit: string | null;
  quote: string;
  page: number;
  charStart: number;
  charEnd: number;
}

export interface CompareRow<F extends ComparableFact = ComparableFact> {
  type: string;
  label: string;
  before: F | null;
  after: F | null;
  changed: boolean;
}

const ORDER: string[] = [
  ...FACT_TYPES.amount,
  ...FACT_TYPES.date_event,
  ...FACT_TYPES.term,
  ...FACT_TYPES.party,
  ...FACT_TYPES.identifier,
  ...FACT_TYPES.place,
  ...FACT_TYPES.review_item,
];

const same = (a: ComparableFact, b: ComparableFact) =>
  a.valueDate !== null || b.valueDate !== null
    ? a.valueDate === b.valueDate
    : a.valueNum !== null || b.valueNum !== null
      ? a.valueNum === b.valueNum &&
        (a.unit ?? '') === (b.unit ?? '') &&
        (a.currency ?? '') === (b.currency ?? '')
      : a.valueText.trim().toLowerCase() === b.valueText.trim().toLowerCase();

/**
 * Two versions of a document side by side (plan F5 "Compare with previous"): one row per fact type
 * found in either (first of each type), amounts first, changes marked. Computed from facts: no model.
 * Obligations are left out (free text with no stable key to pair them by).
 */
export function compareFacts<F extends ComparableFact>(before: F[], after: F[]): CompareRow<F>[] {
  const first = (xs: F[]) => {
    const m = new Map<string, F>();
    for (const f of xs) if (f.kind !== 'obligation' && !m.has(f.type)) m.set(f.type, f);
    return m;
  };
  const b = first(before);
  const a = first(after);
  const types = [...new Set([...b.keys(), ...a.keys()])].sort(
    (x, y) => (ORDER.indexOf(x) + 1 || 999) - (ORDER.indexOf(y) + 1 || 999),
  );
  return types.map((type) => {
    const x = b.get(type) ?? null;
    const y = a.get(type) ?? null;
    return { type, label: (y ?? x)!.label, before: x, after: y, changed: !x || !y || !same(x, y) };
  });
}

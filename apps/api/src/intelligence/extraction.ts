import { z } from 'zod';
import {
  allowedTypes,
  type DocType,
  FACT_KINDS,
  type FactKind,
  hasEvidenceWording,
  kindOf,
  TYPE_LABELS,
} from './catalog.js';
import { locateQuote, type PageText } from './evidence.js';
import { addDuration, amountsIn, datesIn, durationsIn } from './parse.js';

/**
 * One item as the model returns it. Lean on purpose (every output token costs seconds on a CPU
 * model): the kind and the label are derived from `type` in code; optional fields are left out when
 * they don't apply.
 */
export const RawItemSchema = z.object({
  type: z.string().min(1).max(40),
  value: z.string().trim().max(160),
  quote: z.string().trim().min(3).max(400),
  date: z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}$/)
    .nullable()
    .optional(),
  amount: z.number().nullable().optional(),
  currency: z.string().max(3).nullable().optional(),
  relative: z
    .object({
      anchor: z.string().max(40),
      amount: z.number().int().min(0).max(3650),
      unit: z.enum(['days', 'weeks', 'months', 'years']),
      direction: z.enum(['before', 'after']),
    })
    .nullable()
    .optional(),
});
export type RawItem = z.infer<typeof RawItemSchema>;

export const ExtractionSchema = z.object({ items: z.array(RawItemSchema).max(40) });

/**
 * JSON Schema for constrained decoding (llama.cpp `json_schema`, hosted structured outputs). The
 * `type` enum is narrowed to the document type's allowed fact types: small models do much better on a
 * small schema than on one universal one.
 */
export function extractionJsonSchema(docType: DocType) {
  const allowed = allowedTypes(docType);
  const types = [...new Set(FACT_KINDS.flatMap((k) => [...allowed[k]]))];
  return {
    type: 'object',
    additionalProperties: false,
    required: ['items'],
    properties: {
      items: {
        type: 'array',
        maxItems: 40,
        items: {
          type: 'object',
          additionalProperties: false,
          required: ['type', 'value', 'quote'],
          properties: {
            type: { type: 'string', enum: types },
            value: { type: 'string', maxLength: 120 },
            quote: { type: 'string', maxLength: 200 },
            date: { type: 'string', pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
            amount: { type: 'number' },
            currency: { type: 'string', maxLength: 3 },
            relative: {
              type: 'object',
              additionalProperties: false,
              required: ['anchor', 'amount', 'unit', 'direction'],
              properties: {
                anchor: { type: 'string', enum: [...allowed.date_event] },
                amount: { type: 'integer', minimum: 0, maximum: 3650 },
                unit: { type: 'string', enum: ['days', 'weeks', 'months', 'years'] },
                direction: { type: 'string', enum: ['before', 'after'] },
              },
            },
          },
        },
      },
    },
  } as const;
}

/** A verified fact, ready to store. */
export interface Fact {
  kind: FactKind;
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
  confidence: number;
  /** Low confidence or unresolved: shown as "Please confirm" (plan F1). */
  needsReview: boolean;
}

export interface AssembleInput {
  docType: DocType;
  items: RawItem[];
  pages: PageText[];
  /** Pages that came from OCR (scans): slightly less trust. */
  ocrPages?: Set<number>;
}

export interface Assembled {
  facts: Fact[];
  dropped: {
    item: RawItem;
    reason: 'type_not_allowed' | 'quote_not_found' | 'wording_not_found' | 'duplicate';
  }[];
}

const REVIEW_AT = 0.7;

/**
 * Model items → facts. Steps (plan §2.2): type allowed for the document type; quote found in the page
 * text (else dropped); dates/amounts/durations re-parsed from the quote (disagreement lowers
 * confidence); relative dates resolved against other facts in code; duplicates merged.
 */
export function assemble(input: AssembleInput): Assembled {
  const allowed = allowedTypes(input.docType);
  const dropped: Assembled['dropped'] = [];
  const facts: (Fact & { raw: RawItem })[] = [];
  for (const item of input.items) {
    const kind = kindOf(item.type);
    if (!kind || !(allowed[kind] as readonly string[]).includes(item.type)) {
      dropped.push({ item, reason: 'type_not_allowed' });
      continue;
    }
    const at = locateQuote(item.quote, input.pages);
    if (!at) {
      dropped.push({ item, reason: 'quote_not_found' });
      continue;
    }
    const pageText = input.pages.find((p) => p.page === at.page)!.text;
    const quote = pageText.slice(at.start, at.end);
    // An obligation must say what must be done; an item to review must mention what it is about.
    if (!hasEvidenceWording(item.type, quote)) {
      dropped.push({ item, reason: 'wording_not_found' });
      continue;
    }
    let confidence = at.match === 'exact' ? 0.75 : 0.6;
    let valueDate: string | null = null;
    let valueNum: number | null = null;
    let currency: string | null = null;
    let unit: string | null = null;

    if (kind === 'date_event') {
      const found = datesIn(quote);
      if (item.date && found.includes(item.date)) {
        valueDate = item.date;
        confidence += 0.2;
      } else if (!item.relative && datesIn(item.value).filter((v) => found.includes(v)).length === 1) {
        // The date is in the value text ("20 March 2027") and in the quote, which may hold several.
        valueDate = datesIn(item.value).find((v) => found.includes(v))!;
        confidence += 0.15;
      } else if (!item.relative && found.length === 1) {
        valueDate = found[0]!; // the quote says it plainly; the model's value is ignored
        confidence += item.date ? -0.05 : 0.1;
      } else if (item.date && !item.relative) {
        valueDate = item.date;
        confidence -= 0.35; // the quote doesn't state that date
      }
    } else if (kind === 'amount') {
      const found = amountsIn(quote);
      const match =
        item.amount != null
          ? found.find((m) => Math.abs(m.value - item.amount!) < 0.005)
          : found.length === 1
            ? found[0]
            : undefined;
      if (match) {
        valueNum = match.value;
        currency = match.currency ?? item.currency ?? null;
        unit = match.percent ? 'percent' : null;
        confidence += 0.2;
      } else if (item.amount != null) {
        valueNum = item.amount;
        currency = item.currency ?? null;
        confidence -= 0.35;
      }
    } else if (kind === 'term') {
      const d = durationsIn(quote)[0];
      if (d) {
        valueNum = d.amount;
        unit = d.unit;
        confidence += 0.15;
      }
    } else {
      confidence += 0.1;
    }
    if (input.ocrPages?.has(at.page)) confidence -= 0.1;
    facts.push({
      raw: item,
      kind,
      type: item.type,
      label: TYPE_LABELS[item.type] ?? item.type,
      valueText: item.value || quote,
      valueDate,
      valueNum,
      currency,
      unit,
      quote,
      page: at.page,
      charStart: at.start,
      charEnd: at.end,
      confidence: Math.max(0, Math.min(1, confidence)),
      needsReview: false,
    });
  }

  // Relative dates ("60 days before the end date"): resolved here, never by the model.
  for (const f of facts) {
    if (f.kind !== 'date_event' || f.valueDate || !f.raw.relative) continue;
    const r = f.raw.relative;
    const anchor = facts.find((a) => a.kind === 'date_event' && a.type === r.anchor && a.valueDate);
    if (anchor) {
      f.valueDate = addDuration(anchor.valueDate!, { amount: r.amount, unit: r.unit }, r.direction);
      f.confidence = Math.min(f.confidence, anchor.confidence) - 0.05;
    } else {
      f.confidence = Math.min(f.confidence, 0.5); // "needs confirmation": no anchor to count from
    }
  }

  // Same type + same value + same place = one fact (models repeat themselves).
  const seen = new Map<string, Fact & { raw: RawItem }>();
  for (const f of facts) {
    const key = `${f.kind}|${f.type}|${f.valueDate ?? f.valueNum ?? f.valueText.toLowerCase()}`;
    const prev = seen.get(key);
    if (prev) {
      dropped.push({ item: f.raw, reason: 'duplicate' });
      if (f.confidence > prev.confidence) seen.set(key, f);
    } else seen.set(key, f);
  }
  const out = [...seen.values()].map(({ raw: _raw, ...f }) => ({
    ...f,
    confidence: Math.round(f.confidence * 100) / 100,
    needsReview: f.confidence < REVIEW_AT || (f.kind === 'date_event' && !f.valueDate),
  }));
  return { facts: out, dropped };
}

/** People and organisations from party facts, normalised for "my agreement with John". */
export function entitiesFrom(
  facts: Fact[],
): { name: string; normalised: string; role: string; kind: 'person' | 'organisation' }[] {
  const out = new Map<
    string,
    { name: string; normalised: string; role: string; kind: 'person' | 'organisation' }
  >();
  for (const f of facts) {
    if (f.kind !== 'party') continue;
    const name = f.valueText.replace(/\s+/g, ' ').trim();
    if (!name || name.length > 120) continue;
    const normalised = name
      .toLowerCase()
      .replace(/[.,]/g, '')
      .replace(/\b(ltd|limited|plc|inc|llc|co)\b/g, '')
      .replace(/\s+/g, ' ')
      .trim();
    const kind = /\b(ltd|limited|plc|inc|llc|council|bank|insurance|group|services|company|co\.?)\b/i.test(
      name,
    )
      ? 'organisation'
      : 'person';
    if (!out.has(normalised)) out.set(normalised, { name, normalised, role: f.type, kind });
  }
  return [...out.values()];
}

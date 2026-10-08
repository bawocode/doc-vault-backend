import { z } from 'zod';
import { DOC_TYPES, type DocType, FACT_KINDS, type FactKind, FACT_TYPES } from '../catalog.js';

const ALL_FACT_TYPES: readonly string[] = Object.values(FACT_TYPES).flat();

/**
 * What a "Find anything" query asks for (plan F3). Built by the rule parser, or by the model when the
 * rules aren't confident; either way it is only data. compileFactQuery turns it into parameterised SQL,
 * so the model never writes SQL and an odd plan can only narrow or widen the search.
 */
export interface QueryPlan {
  /** answer: "when does my insurance expire?"; list: "all my leases"; find: anything else. */
  intent: 'find' | 'answer' | 'list';
  docTypes: DocType[];
  factTypes: string[];
  /** Used when no specific fact type was named ("when…" → dates, "how much…" → amounts). */
  kinds: FactKind[];
  amount: {
    op: 'eq' | 'approx' | 'gt' | 'lt';
    value: number;
    currency: string | null;
    percent: boolean;
  } | null;
  /** Inclusive calendar dates (YYYY-MM-DD); either end may be open. */
  dateRange: { from: string | null; to: string | null } | null;
  /** Names to look for among the document's parties ("with Brightway"). */
  entities: string[];
  /** What's left once the structured parts are taken out; boosts title/quote matches. */
  text: string;
  /** Short labels of what was understood, shown as chips ("Insurance", "Expiry dates", "Next 90 days"). */
  understood: string[];
  /** True when the structured parts carry the query (no model plan needed). */
  confident: boolean;
}

export const emptyPlan = (): QueryPlan => ({
  intent: 'find',
  docTypes: [],
  factTypes: [],
  kinds: [],
  amount: null,
  dateRange: null,
  entities: [],
  text: '',
  understood: [],
  confident: false,
});

/** True when the plan has anything to search facts by. */
export const hasStructure = (p: QueryPlan) =>
  p.docTypes.length > 0 ||
  p.factTypes.length > 0 ||
  p.amount !== null ||
  p.dateRange !== null ||
  p.entities.length > 0 ||
  (p.kinds.length > 0 && p.intent === 'answer');

const ymd = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);

/** The model's plan: same fields, validated and narrowed to the catalogue (unknown values dropped). */
export const ModelPlanSchema = z.object({
  intent: z.enum(['find', 'answer', 'list']).catch('find'),
  docTypes: z.array(z.string()).max(5).catch([]),
  factTypes: z.array(z.string()).max(8).catch([]),
  amount: z
    .object({
      op: z.enum(['eq', 'approx', 'gt', 'lt']),
      value: z.number().finite(),
      currency: z.string().max(3).nullable().optional(),
      percent: z.boolean().optional(),
    })
    .nullable()
    .optional()
    .catch(null),
  dateFrom: ymd.nullable().optional().catch(null),
  dateTo: ymd.nullable().optional().catch(null),
  entities: z.array(z.string().max(80)).max(4).catch([]),
  text: z.string().max(200).catch(''),
});
export type ModelPlan = z.infer<typeof ModelPlanSchema>;

export function fromModelPlan(m: ModelPlan): Omit<QueryPlan, 'understood' | 'confident'> {
  const factTypes = m.factTypes.filter((t) => ALL_FACT_TYPES.includes(t));
  const kinds = m.factTypes.filter((t): t is FactKind => (FACT_KINDS as readonly string[]).includes(t));
  return {
    intent: m.intent,
    docTypes: m.docTypes.filter(
      (t): t is DocType => (DOC_TYPES as readonly string[]).includes(t) && t !== 'other',
    ),
    factTypes,
    kinds,
    amount: m.amount
      ? {
          op: m.amount.op,
          value: m.amount.value,
          currency: m.amount.currency?.toUpperCase() ?? null,
          percent: m.amount.percent ?? false,
        }
      : null,
    dateRange: m.dateFrom || m.dateTo ? { from: m.dateFrom ?? null, to: m.dateTo ?? null } : null,
    entities: m.entities.map((e) => e.trim()).filter((e) => e.length >= 2),
    text: m.text.trim(),
  };
}

/** JSON Schema for the model's structured output (kept small: a CPU model writes a few tokens a second). */
export const planJsonSchema = {
  type: 'object',
  additionalProperties: false,
  required: ['intent', 'docTypes', 'factTypes', 'entities', 'text'],
  properties: {
    intent: { type: 'string', enum: ['find', 'answer', 'list'] },
    docTypes: { type: 'array', items: { type: 'string', enum: DOC_TYPES.filter((t) => t !== 'other') } },
    factTypes: { type: 'array', items: { type: 'string', enum: [...ALL_FACT_TYPES, ...FACT_KINDS] } },
    amount: {
      type: ['object', 'null'],
      additionalProperties: false,
      required: ['op', 'value'],
      properties: {
        op: { type: 'string', enum: ['eq', 'approx', 'gt', 'lt'] },
        value: { type: 'number' },
        currency: { type: ['string', 'null'] },
        percent: { type: 'boolean' },
      },
    },
    dateFrom: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    dateTo: { type: ['string', 'null'], pattern: '^\\d{4}-\\d{2}-\\d{2}$' },
    entities: { type: 'array', items: { type: 'string' } },
    text: { type: 'string' },
  },
} as const;

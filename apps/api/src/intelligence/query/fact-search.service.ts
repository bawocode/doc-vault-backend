import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, gte, inArray, lte, ne, type SQL, sql } from 'drizzle-orm';
import { AiUsageService } from '../../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../../ai/ai.module.js';
import { CircuitBreaker } from '../../ai/circuit-breaker.js';
import type { ChatModel } from '../../ai/types.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DbService } from '../../db/db.service.js';
import {
  documentBriefs,
  documentEntities,
  documentFacts,
  documents,
  entities,
} from '../../db/schema/index.js';
import { type DocType, FACT_TYPES, TYPE_LABELS } from '../catalog.js';
import type { FactSearchResponseDto } from '../intelligence.dto.js';
import { toFact } from '../intelligence.read.service.js';
import { parseQuery } from './parse-query.js';
import { fromModelPlan, hasStructure, ModelPlanSchema, planJsonSchema, type QueryPlan } from './plan.js';

const DOC_LABELS: Record<string, string> = {
  lease: 'Leases',
  employment_contract: 'Employment',
  insurance_policy: 'Insurance',
  id_document: 'ID documents',
  payslip: 'Payslips',
  bill: 'Bills',
  warranty: 'Warranties',
  loan_agreement: 'Loans',
  tax_letter: 'Tax',
  subscription: 'Subscriptions',
  certificate: 'Certificates',
  receipt: 'Receipts',
};

const PLAN_SYSTEM = `You turn one search over a person's own documents into a JSON search plan.
Use only values allowed by the schema. Fill only what the query says; leave the rest empty.
docTypes: the kinds of document meant. factTypes: the specific facts asked about (or a kind: date_event, amount, party).
Resolve relative dates against today into dateFrom/dateTo (YYYY-MM-DD). amount: a money or percent value with a comparison.
entities: names of people or organisations mentioned. text: remaining meaningful words.
intent: answer for questions, list for "all/show me", otherwise find. Reply with JSON only.`;

/**
 * "Find anything" over extracted facts (plan F3): the query becomes a QueryPlan (rules first; the
 * model's plan only when asked and the rules aren't confident), and the plan compiles to a fixed,
 * parameterised query over facts, briefs and entities. Answers come from facts with their passage;
 * when several documents match, all are returned (the app lists them rather than picking one).
 */
@Injectable()
export class FactSearchService {
  private readonly log = new Logger(FactSearchService.name);
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async search(userId: string, q: string, today: string, deep = false): Promise<FactSearchResponseDto> {
    let plan = parseQuery(q, today);
    let source: 'rules' | 'model' = 'rules';
    if (deep && !plan.confident && this.env.INTELLIGENCE_ENABLED) {
      const merged = await this.modelPlan(userId, q, today, plan).catch((e: Error) => {
        this.log.warn(`query plan failed (rules stand): ${e.message}`);
        return null;
      });
      if (merged) {
        plan = merged;
        source = 'model';
      }
    }

    return this.db.withUserTx(userId, async (tx) => {
      // Names: the user's own parties that the query mentions ("Brightway", "with Ada").
      const qNorm = q.toLowerCase().replace(/[.,]/g, '');
      const nameConds: SQL[] = [
        sql`(length(${entities.normalised}) >= 4 AND position(${entities.normalised} in ${qNorm}) > 0)`,
      ];
      for (const n of plan.entities)
        nameConds.push(sql`${entities.normalised} ~ ${`\\m${escapeRegex(n.toLowerCase())}\\M`}`);
      const named = await tx
        .select({ id: entities.id, name: entities.name })
        .from(entities)
        .where(and(eq(entities.userId, userId), sql`(${sql.join(nameConds, sql` OR `)})`))
        .limit(10);
      plan = { ...plan, entities: named.map((e) => e.name) };
      for (const e of named) if (!plan.understood.includes(e.name)) plan.understood.push(e.name);
      if (named.length > 0 && plan.text) {
        // The name's words are accounted for.
        const nameWords = new Set(named.flatMap((e) => e.name.toLowerCase().split(/\s+/)));
        plan.text = plan.text
          .split(' ')
          .filter((w) => !nameWords.has(w))
          .join(' ');
      }
      if (named.length > 0)
        plan.confident = plan.confident || plan.text.split(' ').filter(Boolean).length <= 3;

      const dto = { ...plan, source };
      if (!hasStructure(plan)) return { plan: dto, items: [], documentCount: 0 };

      const conds: SQL[] = [ne(documentFacts.status, 'dismissed'), sql`${documents.status} <> 'deleting'`];
      if (plan.factTypes.length) conds.push(inArray(documentFacts.type, plan.factTypes));
      else if (plan.kinds.length) conds.push(inArray(documentFacts.kind, plan.kinds));
      // Documents whose type couldn't be told ('other') still count, ranked after typed matches.
      if (plan.docTypes.length)
        conds.push(
          sql`(${inArray(documentBriefs.docType, plan.docTypes)} OR ${documentBriefs.docType} = 'other' OR ${documentBriefs.docType} IS NULL)`,
        );
      const typed = plan.docTypes.length
        ? [sql`CASE WHEN ${inArray(documentBriefs.docType, plan.docTypes)} THEN 0 ELSE 1 END`]
        : [];
      if (plan.amount) {
        const v = plan.amount.value;
        const col = documentFacts.valueNum;
        conds.push(
          plan.amount.op === 'gt'
            ? sql`${col} > ${v}`
            : plan.amount.op === 'lt'
              ? sql`${col} < ${v}`
              : plan.amount.op === 'approx'
                ? sql`${col} BETWEEN ${v * 0.9} AND ${v * 1.1}`
                : sql`abs(${col} - ${v}) <= greatest(0.01, ${v * 0.005})`,
        );
        if (plan.amount.percent)
          conds.push(sql`(${documentFacts.unit} = '%' OR ${documentFacts.type} = 'interest_rate')`);
        else if (plan.amount.currency)
          conds.push(
            sql`(${documentFacts.currency} = ${plan.amount.currency} OR ${documentFacts.currency} IS NULL)`,
          );
      }
      if (plan.dateRange?.from) conds.push(gte(documentFacts.valueDate, plan.dateRange.from));
      if (plan.dateRange?.to) conds.push(lte(documentFacts.valueDate, plan.dateRange.to));
      const byParty = named.length
        ? inArray(
            documentFacts.documentId,
            tx
              .select({ id: documentEntities.documentId })
              .from(documentEntities)
              .where(
                inArray(
                  documentEntities.entityId,
                  named.map((e) => e.id),
                ),
              ),
          )
        : null;
      const past =
        plan.dateRange !== null &&
        plan.dateRange.from === null &&
        plan.dateRange.to !== null &&
        plan.dateRange.to < today;
      const dated =
        plan.dateRange !== null || plan.kinds.includes('date_event') || plan.factTypes.some(isDateType);
      const like = (words: string[]) => {
        const patterns = words.map((w) => `%${w.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
        return sql`ARRAY[${sql.join(
          patterns.map((x) => sql`${x}`),
          sql`, `,
        )}]::text[]`;
      };
      // Leftover words rank title and passage matches first ("car insurance" → the car policy).
      const words = plan.text
        .split(' ')
        .filter((w) => w.length >= 3)
        .slice(0, 6);

      const run = (extra: SQL[], rank: string[]) => {
        const anyOf = like(rank);
        const boost = rank.length
          ? [
              desc(sql`(CASE WHEN ${documents.title} ILIKE ANY(${anyOf}) THEN 2 ELSE 0 END
              + CASE WHEN ${documentFacts.quote} ILIKE ANY(${anyOf}) OR ${documentFacts.valueText} ILIKE ANY(${anyOf}) THEN 1 ELSE 0 END)`),
            ]
          : [];
        return tx
          .select({ fact: documentFacts, title: documents.title, docType: documentBriefs.docType })
          .from(documentFacts)
          .innerJoin(documents, eq(documents.id, documentFacts.documentId))
          .leftJoin(documentBriefs, eq(documentBriefs.documentId, documentFacts.documentId))
          .where(and(...conds, ...extra))
          .orderBy(
            ...typed,
            ...boost,
            ...(dated
              ? [
                  past
                    ? sql`${documentFacts.valueDate} DESC NULLS LAST`
                    : sql`${documentFacts.valueDate} ASC NULLS LAST`,
                ]
              : []),
            desc(documentFacts.confidence),
            asc(documentFacts.page),
          )
          .limit(30);
      };

      let rows = await run(byParty ? [byParty] : [], words);
      if (rows.length === 0 && named.length) {
        // The name is known but not as this document's party (extraction missed it): accept documents
        // whose title or passages say the name instead.
        const nameWords = named.flatMap((e) =>
          e.name.split(/\s+/).filter((w) => w.length >= 3 && !/^(ltd|plc|inc|llc)$/i.test(w)),
        );
        const names = like(nameWords);
        rows = await run(
          [sql`(${documents.title} ILIKE ANY(${names}) OR ${documentFacts.quote} ILIKE ANY(${names}))`],
          [...words, ...nameWords],
        );
      }
      const items = rows.map((r) => ({
        documentId: r.fact.documentId,
        documentTitle: r.title,
        docType: r.docType,
        fact: toFact(r.fact, (r.docType ?? 'other') as DocType),
      }));
      return { plan: dto, items, documentCount: new Set(items.map((i) => i.documentId)).size };
    });
  }

  /** The model's reading of the query, filling only what the rules left empty. */
  private async modelPlan(
    userId: string,
    q: string,
    today: string,
    rules: QueryPlan,
  ): Promise<QueryPlan | null> {
    const result = await this.breaker.run(() =>
      this.model.complete(
        {
          task: 'plan',
          input: { query: q, today },
          system: `${PLAN_SYSTEM}\nToday is ${today}.`,
          messages: [{ role: 'user', content: `<query>${q.replace(/[<>]/g, ' ')}</query>` }],
          jsonSchema: planJsonSchema as unknown as Record<string, unknown>,
          maxOutputTokens: 200,
        },
        { purpose: 'plan', userId, timeoutMs: this.env.AI_PLAN_TIMEOUT_MS },
      ),
    );
    let parsed;
    try {
      parsed = ModelPlanSchema.safeParse(JSON.parse(result.text));
    } catch {
      parsed = null;
    }
    await this.usage.record(userId, {
      purpose: 'plan',
      provider: this.model.provider,
      model: result.model,
      outcome: parsed?.success ? 'ok' : 'invalid_output',
      usage: result.usage,
      latencyMs: result.latencyMs,
      costMicros: result.costMicros,
    });
    if (!parsed?.success) return null;
    const m = fromModelPlan(parsed.data);
    const plan: QueryPlan = { ...rules, understood: [...rules.understood] };
    if (rules.intent === 'find') plan.intent = m.intent;
    if (!rules.docTypes.length && m.docTypes.length) {
      plan.docTypes = m.docTypes;
      plan.understood.push(...m.docTypes.map((t) => DOC_LABELS[t] ?? t));
    }
    if (!rules.factTypes.length && m.factTypes.length) {
      plan.factTypes = m.factTypes;
      plan.understood.push(...m.factTypes.slice(0, 3).map((t) => TYPE_LABELS[t] ?? t));
    }
    if (!plan.factTypes.length && !rules.kinds.length && m.kinds.length) plan.kinds = m.kinds;
    if (!rules.amount && m.amount) plan.amount = m.amount;
    if (!rules.dateRange && m.dateRange) {
      plan.dateRange = m.dateRange;
      plan.understood.push(
        m.dateRange.from && m.dateRange.to
          ? `${m.dateRange.from} – ${m.dateRange.to}`
          : m.dateRange.from
            ? `After ${m.dateRange.from}`
            : `Before ${m.dateRange.to}`,
      );
    }
    if (!rules.entities.length) plan.entities = m.entities;
    plan.text = m.text || rules.text;
    plan.confident = hasStructure(plan);
    return plan;
  }
}

const isDateType = (t: string) => (FACT_TYPES.date_event as readonly string[]).includes(t);
const escapeRegex = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

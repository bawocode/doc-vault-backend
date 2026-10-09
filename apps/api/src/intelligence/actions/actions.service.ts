import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import { AiUsageService } from '../../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../../ai/ai.module.js';
import { CircuitBreaker } from '../../ai/circuit-breaker.js';
import type { ChatMessage, ChatModel } from '../../ai/types.js';
import { AppError } from '../../common/error-envelope.filter.js';
import { ENV } from '../../config/config.module.js';
import type { Env } from '../../config/env.js';
import { DbService, type Tx } from '../../db/db.service.js';
import {
  documentBriefs,
  documentEntities,
  documentFacts,
  documentPages,
  documents,
  entities,
} from '../../db/schema/index.js';
import type { DocType } from '../catalog.js';
import type { CompareDto, ContactDto, ContactListDto, DraftEmailDto } from '../intelligence.dto.js';
import { toFact } from '../intelligence.read.service.js';
import { compareFacts } from './compare.js';
import { contactsIn } from './contacts.js';
import { DRAFT_JSON_SCHEMA, DRAFT_SYSTEM, type DraftFacts, draftUserMessage } from './draft.prompt.js';

const notFound = (what: string) =>
  new AppError(HttpStatus.NOT_FOUND, `${what.toUpperCase()}_NOT_FOUND`, `That ${what} no longer exists.`);

/** The other side of an agreement, in the order a draft would be addressed to them. */
const COUNTERPARTY = [
  'landlord',
  'employer',
  'insurer',
  'lender',
  'provider',
  'issuer',
  'payee',
  'other_party',
];
const EFFECTIVE = ['start', 'effective', 'issue'];
const DraftSchema = z.object({
  subject: z
    .string()
    .min(1)
    .transform((t) => t.replace(/\s+/g, ' ').trim().slice(0, 200)),
  body: z.string().min(1).max(4000),
});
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
const longDate = (iso: string) =>
  `${Number(iso.slice(8, 10))} ${MONTHS[Number(iso.slice(5, 7)) - 1]} ${iso.slice(0, 4)}`;

/**
 * Document-to-action (plan F5): contact details found across the user's documents, the previous
 * version of a document side by side, and a draft email. Actions only produce drafts or open system
 * screens on the phone; nothing here sends or changes anything outside DocVault.
 */
@Injectable()
export class ActionsService {
  private readonly log = new Logger(ActionsService.name);
  private readonly breaker = new CircuitBreaker();

  constructor(
    private readonly db: DbService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    private readonly usage: AiUsageService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async contacts(userId: string, entityId: string): Promise<ContactListDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const [e] = await tx
        .select()
        .from(entities)
        .where(and(eq(entities.id, entityId), eq(entities.userId, userId)));
      if (!e) throw notFound('entity');
      return { entityName: e.name, items: await this.contactsFor(tx, e.id, e.name) };
    });
  }

  private async contactsFor(tx: Tx, entityId: string, name: string): Promise<ContactDto[]> {
    const docs = await tx
      .select({ id: documents.id, title: documents.title })
      .from(documentEntities)
      .innerJoin(documents, eq(documents.id, documentEntities.documentId))
      .where(and(eq(documentEntities.entityId, entityId), ne(documents.status, 'deleting')));
    if (docs.length === 0) return [];
    const ids = docs.map((d) => d.id);
    const titleOf = new Map(docs.map((d) => [d.id, d.title]));
    const pages = await tx
      .select({ documentId: documentPages.documentId, page: documentPages.pageNo, text: documentPages.text })
      .from(documentPages)
      .where(inArray(documentPages.documentId, ids));
    const needle = name
      .toLowerCase()
      .replace(/\b(ltd|limited|plc|inc|llc)\.?$/i, '')
      .trim();
    const found = new Map<string, ContactDto & { distance: number }>();
    for (const p of pages) {
      const lower = p.text.toLowerCase();
      const at: number[] = [];
      for (let i = lower.indexOf(needle); i >= 0 && needle.length >= 3; i = lower.indexOf(needle, i + 1))
        at.push(i);
      for (const h of contactsIn(p.text)) {
        const distance = at.length ? Math.min(...at.map((i) => Math.abs(i - h.start))) : 100_000;
        const key = `${h.kind}|${h.kind === 'phone' ? h.value.replace(/\D/g, '') : h.value}`;
        const prev = found.get(key);
        if (prev && prev.distance <= distance) continue;
        found.set(key, {
          kind: h.kind,
          value: h.value,
          documentId: p.documentId,
          documentTitle: titleOf.get(p.documentId) ?? '',
          page: p.page,
          charStart: h.start,
          charEnd: h.end,
          quote: p.text
            .slice(Math.max(0, h.start - 60), Math.min(p.text.length, h.end + 40))
            .replace(/\s+/g, ' ')
            .trim(),
          distance,
        });
      }
    }
    // Addresses already extracted from the same documents.
    const places = await tx
      .select()
      .from(documentFacts)
      .where(
        and(
          inArray(documentFacts.documentId, ids),
          eq(documentFacts.kind, 'place'),
          ne(documentFacts.status, 'dismissed'),
        ),
      );
    for (const f of places) {
      const key = `address|${f.valueText.toLowerCase()}`;
      if (!found.has(key))
        found.set(key, {
          kind: 'address',
          value: f.valueText,
          documentId: f.documentId,
          documentTitle: titleOf.get(f.documentId) ?? '',
          page: f.page,
          charStart: f.charStart,
          charEnd: f.charEnd,
          quote: f.quote,
          distance: 50_000,
        });
    }
    return [...found.values()]
      .sort((a, b) => a.distance - b.distance)
      .slice(0, 10)
      .map(({ distance: _d, ...c }) => c);
  }

  async compare(userId: string, documentId: string): Promise<CompareDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select({
          id: documents.id,
          title: documents.title,
          createdAt: documents.createdAt,
          status: documents.status,
          docType: documentBriefs.docType,
        })
        .from(documents)
        .leftJoin(documentBriefs, eq(documentBriefs.documentId, documents.id))
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!d || d.status === 'deleting') throw notFound('document');
      const ref = (x: { id: string; title: string; createdAt: Date }) => ({
        id: x.id,
        title: x.title,
        createdAt: x.createdAt.toISOString(),
      });
      const mine = await this.factsOf(tx, [d.id]);
      const ents = await tx
        .select({ id: documentEntities.entityId })
        .from(documentEntities)
        .where(eq(documentEntities.documentId, d.id));
      if (!d.docType || d.docType === 'other' || ents.length === 0)
        return { document: ref(d), previous: null, rows: [] };

      // Same type, a shared party, older: the previous version.
      const candidates = await tx
        .selectDistinct({ id: documents.id, title: documents.title, createdAt: documents.createdAt })
        .from(documents)
        .innerJoin(documentBriefs, eq(documentBriefs.documentId, documents.id))
        .innerJoin(documentEntities, eq(documentEntities.documentId, documents.id))
        .where(
          and(
            ne(documents.id, d.id),
            ne(documents.status, 'deleting'),
            eq(documentBriefs.docType, d.docType),
            inArray(
              documentEntities.entityId,
              ents.map((e) => e.id),
            ),
          ),
        );
      if (candidates.length === 0) return { document: ref(d), previous: null, rows: [] };
      const theirs = await this.factsOf(
        tx,
        candidates.map((c) => c.id),
      );
      const effective = (id: string, created: Date, facts: typeof mine) =>
        facts
          .filter((f) => f.documentId === id && EFFECTIVE.includes(f.type) && f.valueDate)
          .map((f) => f.valueDate!)
          .sort()[0] ?? created.toISOString().slice(0, 10);
      const me = effective(d.id, d.createdAt, mine);
      const older = candidates
        .map((c) => ({ c, at: effective(c.id, c.createdAt, theirs) }))
        .filter((x) => x.at < me || (x.at === me && x.c.createdAt < d.createdAt))
        .sort((x, y) => (x.at < y.at ? 1 : x.at > y.at ? -1 : 0))[0];
      if (!older) return { document: ref(d), previous: null, rows: [] };
      const docType = d.docType as DocType;
      const rows = compareFacts(
        theirs.filter((f) => f.documentId === older.c.id),
        mine,
      ).map((r) => ({
        ...r,
        before: r.before && toFact(r.before, docType),
        after: r.after && toFact(r.after, docType),
      }));
      return { document: ref(d), previous: ref(older.c), rows };
    });
  }

  private factsOf(tx: Tx, ids: string[]) {
    return tx
      .select()
      .from(documentFacts)
      .where(and(inArray(documentFacts.documentId, ids), ne(documentFacts.status, 'dismissed')))
      .orderBy(documentFacts.page, documentFacts.charStart);
  }

  async draftEmail(
    userId: string,
    documentId: string,
    purpose: DraftFacts['purpose'],
  ): Promise<DraftEmailDto> {
    const input = await this.db.withUserTx(userId, async (tx) => {
      const [d] = await tx
        .select({ title: documents.title, status: documents.status, docType: documentBriefs.docType })
        .from(documents)
        .leftJoin(documentBriefs, eq(documentBriefs.documentId, documents.id))
        .where(and(eq(documents.id, documentId), eq(documents.userId, userId)));
      if (!d || d.status === 'deleting') throw notFound('document');
      const facts = await this.factsOf(tx, [documentId]);
      const counter = COUNTERPARTY.map((t) => facts.find((f) => f.type === t)).find(Boolean) ?? null;
      let to: string | null = null;
      if (counter) {
        const [e] = await tx
          .select({ id: entities.id, name: entities.name })
          .from(documentEntities)
          .innerJoin(entities, eq(entities.id, documentEntities.entityId))
          .where(
            and(
              eq(documentEntities.documentId, documentId),
              sql`lower(${entities.name}) = lower(${counter.valueText})`,
            ),
          );
        if (e) to = (await this.contactsFor(tx, e.id, e.name)).find((c) => c.kind === 'email')?.value ?? null;
      }
      const wanted = facts.filter((f) => f.kind !== 'obligation' && f.kind !== 'review_item').slice(0, 20);
      const value = (f: (typeof facts)[number]) =>
        f.valueDate
          ? longDate(f.valueDate)
          : f.kind === 'amount' && f.valueNum !== null
            ? `${f.currency ?? ''} ${f.valueNum}`.trim()
            : f.valueText;
      const draft: DraftFacts = {
        title: d.title.split('\n')[0]!.trim().slice(0, 120),
        docType: d.docType ?? 'other',
        purpose,
        recipient: counter?.valueText ?? null,
        facts: wanted.map((f) => ({ label: f.label, value: value(f) })),
      };
      return { draft, to };
    });

    const messages: ChatMessage[] = [{ role: 'user', content: draftUserMessage(input.draft) }];
    for (let attempt = 1; attempt <= 2; attempt++) {
      let result;
      try {
        result = await this.breaker.run(() =>
          this.model.complete(
            {
              task: 'draft',
              input: input.draft,
              system: DRAFT_SYSTEM,
              messages,
              jsonSchema: DRAFT_JSON_SCHEMA as unknown as Record<string, unknown>,
              maxOutputTokens: 450,
            },
            { purpose: 'draft', userId, timeoutMs: this.env.AI_DRAFT_TIMEOUT_MS },
          ),
        );
      } catch (e) {
        this.log.warn(`draft failed: ${(e as Error).message}`);
        throw new AppError(
          HttpStatus.SERVICE_UNAVAILABLE,
          'AI_UNAVAILABLE',
          "Drafting isn't available right now. Try again in a moment.",
        );
      }
      let parsed: z.infer<typeof DraftSchema> | null = null;
      try {
        const r = DraftSchema.safeParse(JSON.parse(result.text));
        if (r.success) parsed = r.data;
      } catch {
        parsed = null;
      }
      await this.usage.record(userId, {
        purpose: 'draft',
        provider: this.model.provider,
        model: result.model,
        outcome: parsed ? 'ok' : 'invalid_output',
        usage: result.usage,
        latencyMs: result.latencyMs,
        costMicros: result.costMicros,
      });
      if (parsed) return { ...parsed, to: input.to, recipientName: input.draft.recipient, aiDraft: true };
      messages.push(
        { role: 'assistant', content: result.text },
        {
          role: 'user',
          content: 'That was not valid JSON with "subject" and "body". Reply again with the JSON only.',
        },
      );
    }
    throw new AppError(
      HttpStatus.SERVICE_UNAVAILABLE,
      'AI_UNAVAILABLE',
      "Couldn't write a draft this time. Try again.",
    );
  }
}

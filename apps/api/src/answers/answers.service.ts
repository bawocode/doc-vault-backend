import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { and, asc, desc, eq, inArray, lt, ne, or, sql } from 'drizzle-orm';
import { CHAT_MODEL } from '../ai/ai.module.js';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { AiError, type ChatModel, type Usage } from '../ai/types.js';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import { PG, pgCode } from '../db/pg-errors.js';
import {
  categories,
  chunks,
  conversations,
  documents,
  feedback,
  messages,
  messageSources,
  type StoredCitation,
  type StoredPassage,
  type StoredSegment,
} from '../db/schema/index.js';
import { FactSearchService } from '../intelligence/query/fact-search.service.js';
import { RetrievalService, type RetrievedChunk } from '../search/retrieval.service.js';
import type { RetrievalFilters } from '../search/sql-filters.js';
import { type AnswerPassage, type AnswerTurn, buildAnswerRequest } from './answer.prompt.js';
import type {
  AskDto,
  CitationDto,
  ConversationDetailDto,
  ConversationDto,
  ConversationListDto,
  CreateConversationDto,
  FeedbackDto,
  MessageDto,
  ScopeType,
  AskSuggestionsDto,
} from './answers.dto.js';
import { CitationMarkerParser, type ParsedEvent } from './citation-parser.js';
import { QueryRewriter } from './query-rewriter.js';

/** Events of `POST /v1/conversations/{id}/messages` (packages/contracts/schemas/ask-stream.schema.json). */
export type AskEvent =
  | { type: 'message.start'; messageId: string; passageCount: number; documentCount: number }
  | { type: 'text'; delta: string }
  | {
      type: 'cite';
      index: number;
      chunkId: string;
      documentId: string;
      documentTitle: string;
      page: number;
      quote: string;
      headingPath: string[];
      charRange: [number, number];
    }
  | { type: 'gap'; text: string }
  | {
      type: 'message.end';
      status: 'complete' | 'not_found' | 'partial';
      basedOn: { passages: number; documents: number };
      checkedDocuments?: { id: string; title: string }[];
    }
  | { type: 'error'; code: string; message: string; retryable: boolean };

/** Everything decided before the stream opens (so failures here are plain HTTP errors). */
export type Prepared =
  | { kind: 'replay'; events: AskEvent[] }
  | {
      kind: 'answer';
      userId: string;
      conversationId: string;
      scope: { type: ScopeType; ids: string[] };
      question: string;
      userMessageId: string;
      history: AnswerTurn[];
      previousChunkIds: string[];
    };

type Passage = AnswerPassage & { chunk: RetrievedChunk; documentId: string };

const QUOTE_MAX = 1200;
const HISTORY_TURNS = 3;
const PAGE_SIZE = 20;

const conversationNotFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'CONVERSATION_NOT_FOUND', 'That conversation no longer exists.');
const messageNotFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'MESSAGE_NOT_FOUND', 'That answer no longer exists.');

/**
 * Ask (data-flows §8–10, ADR-0009): retrieval over the conversation's scope, a streamed answer whose
 * citations are verified against the passages it was given, and a saved message that is replayed —
 * never regenerated — on retry. No transaction is held while the model streams (ADR-0007).
 */
@Injectable()
export class AnswersService {
  private readonly log = new Logger(AnswersService.name);

  constructor(
    private readonly db: DbService,
    private readonly retrieval: RetrievalService,
    private readonly usage: AiUsageService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    @Inject(ENV) private readonly env: Env,
    private readonly rewriter: QueryRewriter,
    private readonly facts: FactSearchService,
  ) {}

  // --- conversations ---------------------------------------------------------------------------

  async createConversation(userId: string, dto: CreateConversationDto): Promise<ConversationDto> {
    const { type } = dto.scope;
    const ids = [...new Set(dto.scope.ids)];
    if (
      (type === 'all') !== (ids.length === 0) ||
      ((type === 'category' || type === 'document') && ids.length !== 1)
    )
      throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'The scope and its ids do not match.');
    return this.db.withUserTx(userId, async (tx) => {
      // Ids must be the user's own (RLS hides everyone else's, so "not found" either way).
      if (type === 'category') {
        const found = await tx
          .select({ id: categories.id })
          .from(categories)
          .where(inArray(categories.id, ids));
        if (found.length !== ids.length)
          throw new AppError(HttpStatus.NOT_FOUND, 'CATEGORY_NOT_FOUND', 'That category no longer exists.');
      } else if (type !== 'all') {
        const found = await tx
          .select({ id: documents.id })
          .from(documents)
          .where(and(inArray(documents.id, ids), ne(documents.status, 'deleting')));
        if (found.length !== ids.length)
          throw new AppError(HttpStatus.NOT_FOUND, 'DOCUMENT_NOT_FOUND', 'That document no longer exists.');
      }
      const [row] = await tx
        .insert(conversations)
        .values({ id: newId(), userId, scopeType: type, scopeIds: ids })
        .returning();
      return toConversationDto(row!);
    });
  }

  async listConversations(userId: string, cursor?: string): Promise<ConversationListDto> {
    const after = decodeCursor(cursor);
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select()
        .from(conversations)
        .where(
          after
            ? or(
                lt(conversations.updatedAt, after.at),
                and(eq(conversations.updatedAt, after.at), lt(conversations.id, after.id)),
              )
            : undefined,
        )
        .orderBy(desc(conversations.updatedAt), desc(conversations.id))
        .limit(PAGE_SIZE + 1),
    );
    const page = rows.slice(0, PAGE_SIZE);
    const last = page[page.length - 1];
    return {
      items: page.map(toConversationDto),
      nextCursor: rows.length > PAGE_SIZE && last ? encodeCursor(last.updatedAt, last.id) : null,
    };
  }

  async getConversation(userId: string, id: string): Promise<ConversationDetailDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, id));
      if (!conv) throw conversationNotFound();
      const rows = await tx
        .select()
        .from(messages)
        .where(eq(messages.conversationId, id))
        .orderBy(asc(messages.createdAt), asc(messages.id));
      // Citations of documents being deleted are shown as deleted before the purge scrubs them.
      const cited = [...new Set(rows.flatMap((m) => (m.citations ?? []).map((c) => c.documentId)))];
      const live = new Set(
        cited.length
          ? (
              await tx
                .select({ id: documents.id })
                .from(documents)
                .where(and(inArray(documents.id, cited), ne(documents.status, 'deleting')))
            ).map((r) => r.id)
          : [],
      );
      return Object.assign(toConversationDto(conv), { messages: rows.map((m) => toMessageDto(m, live)) });
    });
  }

  async deleteConversation(userId: string, id: string): Promise<void> {
    const deleted = await this.db.withUserTx(userId, (tx) =>
      tx.delete(conversations).where(eq(conversations.id, id)).returning({ id: conversations.id }),
    );
    if (deleted.length === 0) throw conversationNotFound();
  }

  async feedback(userId: string, messageId: string, dto: FeedbackDto): Promise<void> {
    await this.db.withUserTx(userId, async (tx) => {
      const [m] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.id, messageId), eq(messages.role, 'assistant')));
      if (!m) throw messageNotFound();
      const cite = dto.citationIndex
        ? (m.citations ?? []).find((c) => c.index === dto.citationIndex)
        : undefined;
      if (dto.citationIndex && !cite)
        throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'That answer has no such citation.');
      await tx.insert(feedback).values({
        id: newId(),
        messageId,
        userId,
        rating: dto.rating,
        citationIndex: dto.citationIndex ?? null,
        reason: dto.reason ?? null,
        chunkId: cite?.chunkId ?? null,
        documentId: cite && !cite.deleted ? cite.documentId : null,
      });
    });
  }

  /** Up to three starter questions from recently used Ready documents (no AI call). */
  async suggestions(userId: string): Promise<AskSuggestionsDto> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ id: documents.id, title: documents.title, docType: documents.docType })
        .from(documents)
        .where(eq(documents.status, 'ready'))
        .orderBy(sql`coalesce(${documents.lastOpenedAt}, ${documents.createdAt}) desc`, desc(documents.id))
        .limit(3),
    );
    return { questions: rows.map((d) => ({ text: suggestionFor(d.title, d.docType), documentId: d.id })) };
  }

  // --- asking ----------------------------------------------------------------------------------

  async prepare(userId: string, conversationId: string, dto: AskDto): Promise<Prepared> {
    let question = dto.question.trim();
    if (!question) throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Ask a question.');
    return this.db.withUserTx(userId, async (tx) => {
      const [conv] = await tx.select().from(conversations).where(eq(conversations.id, conversationId));
      if (!conv) throw conversationNotFound();

      // Idempotent on clientMessageId: a saved answer is replayed, never regenerated.
      let [userMsg] = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.userId, userId), eq(messages.clientMessageId, dto.clientMessageId)));
      if (userMsg) {
        if (userMsg.conversationId !== conversationId)
          throw new AppError(
            HttpStatus.CONFLICT,
            'IDEMPOTENCY_CONFLICT',
            'That message id was used in another conversation.',
          );
        const [reply] = await tx.select().from(messages).where(eq(messages.replyTo, userMsg.id));
        if (reply && reply.status !== 'error') return { kind: 'replay', events: await this.replay(reply) };
        if (reply) await tx.delete(messages).where(eq(messages.id, reply.id)); // failed before: try again
        question = userMsg.content; // the key is bound to the question first sent with it
      } else {
        // Cost guard (ADR-0009): a daily soft limit per user. Replays above don't count.
        const [{ n }] = (
          await tx.execute<{ n: number }>(sql`
            select count(*)::int as n from messages
            where user_id = ${userId} and role = 'user' and created_at >= date_trunc('day', now() at time zone 'utc') at time zone 'utc'`)
        ).rows as [{ n: number }];
        if (n >= this.env.ASK_DAILY_LIMIT)
          throw new AppError(
            HttpStatus.TOO_MANY_REQUESTS,
            'QUOTA_EXCEEDED',
            `You've asked ${this.env.ASK_DAILY_LIMIT} questions today, the daily limit. Ask again tomorrow; your library and search still work.`,
          );
        try {
          [userMsg] = await tx
            .insert(messages)
            .values({
              id: newId(),
              conversationId,
              userId,
              role: 'user',
              clientMessageId: dto.clientMessageId,
              status: 'complete',
              content: question,
            })
            .returning();
        } catch (e) {
          if (pgCode(e) === PG.uniqueViolation)
            throw new AppError(
              HttpStatus.CONFLICT,
              'IN_PROGRESS',
              'This question is already being answered.',
            );
          throw e;
        }
        await tx
          .update(conversations)
          .set({ updatedAt: sql`now()`, title: conv.title ?? clip(question, 80) })
          .where(eq(conversations.id, conversationId));
      }

      // Earlier turns, oldest first, for follow-ups.
      const earlier = await tx
        .select()
        .from(messages)
        .where(and(eq(messages.conversationId, conversationId), lt(messages.createdAt, userMsg!.createdAt)))
        .orderBy(desc(messages.createdAt), desc(messages.id))
        .limit(HISTORY_TURNS * 2);
      const history: AnswerTurn[] = [];
      const byId = new Map(earlier.map((m) => [m.id, m]));
      for (const m of earlier.slice().reverse()) {
        if (m.role !== 'assistant' || (m.status !== 'complete' && m.status !== 'partial')) continue;
        const q = byId.get(m.replyTo!);
        if (q) history.push({ question: q.content, answer: m.content });
      }
      const lastAnswer = earlier.find((m) => m.role === 'assistant' && m.status === 'complete');
      const previousChunkIds = (lastAnswer?.citations ?? []).filter((c) => !c.deleted).map((c) => c.chunkId);
      return {
        kind: 'answer',
        userId,
        conversationId,
        scope: { type: conv.scopeType as ScopeType, ids: conv.scopeIds },
        question,
        userMessageId: userMsg!.id,
        history,
        previousChunkIds,
      };
    });
  }

  /**
   * Streams one answer through `emit`. Aborting `signal` (client disconnect) stops the model and saves
   * what the user saw as `partial` (ASK-8). Never throws: failures become an `error` event.
   */
  async run(
    p: Extract<Prepared, { kind: 'answer' }>,
    emit: (e: AskEvent) => void,
    signal: AbortSignal,
  ): Promise<void> {
    const assistantId = newId();
    const segments: StoredSegment[] = [];
    const citations = new Map<number, StoredCitation>();
    let passages: Passage[] = [];
    let status: 'complete' | 'not_found' | 'partial' | 'error' = 'complete';
    let usage: Usage | undefined;
    let modelName: string | undefined;
    let costMicros = 0;
    let started = false;
    const t0 = Date.now();
    try {
      passages = await this.passages(p);
      const docIds = [...new Set(passages.map((x) => x.documentId))];
      emit({
        type: 'message.start',
        messageId: assistantId,
        passageCount: passages.length,
        documentCount: docIds.length,
      });
      started = true;
      if (passages.length === 0) {
        status = 'not_found';
        emit({
          type: 'message.end',
          status,
          basedOn: { passages: 0, documents: 0 },
          checkedDocuments: await this.scopeDocuments(p),
        });
        return;
      }
      const parser = new CitationMarkerParser({ k: passages.length, strict: this.env.ASK_STRICT });
      const handle = (events: ParsedEvent[]) => {
        for (const e of events) {
          if (e.type === 'text') {
            const last = segments[segments.length - 1];
            if (last?.type === 'text') last.text += e.delta;
            else segments.push({ type: 'text', text: e.delta });
            emit({ type: 'text', delta: e.delta });
          } else if (e.type === 'gap') {
            segments.push({ type: 'gap', text: e.text });
            emit({ type: 'gap', text: e.text });
          } else {
            // Verified: the index is one of this answer's passages (the parser checked 1..k).
            const pass = passages[e.index - 1]!;
            const cite: StoredCitation = citations.get(e.index) ?? {
              index: e.index,
              chunkId: pass.chunk.chunkId,
              documentId: pass.documentId,
              documentTitle: pass.documentTitle,
              page: pass.chunk.pageFrom,
              quote: pass.chunk.text.slice(0, QUOTE_MAX),
              headingPath: pass.chunk.headingPath,
              charRange: [
                pass.chunk.startOffset,
                pass.chunk.pageTo === pass.chunk.pageFrom
                  ? pass.chunk.endOffset
                  : pass.chunk.startOffset + pass.chunk.text.length,
              ],
            };
            citations.set(e.index, cite);
            segments.push({ type: 'cite', index: e.index });
            emit({ type: 'cite', ...cite, charRange: cite.charRange });
          }
        }
      };
      const req = buildAnswerRequest({
        question: p.question,
        passages: passages.map(({ n, documentTitle, page, headingPath, text }) => ({
          n,
          documentTitle,
          page,
          headingPath,
          text,
        })),
        history: p.history,
      });
      for await (const ev of this.model.stream(req, {
        purpose: 'answer',
        userId: p.userId,
        timeoutMs: this.env.AI_ANSWER_TIMEOUT_MS,
        signal,
      })) {
        if (ev.type === 'delta') handle(parser.push(ev.text));
        else {
          usage = ev.usage;
          modelName = ev.model;
          costMicros = ev.costMicros;
        }
      }
      handle(parser.end());
      const answered = segments.some((s) => s.type === 'text') && citations.size > 0;
      status = parser.notFound || !answered ? 'not_found' : 'complete';
      if (status === 'not_found') {
        segments.length = 0;
        citations.clear();
      }
      emit({
        type: 'message.end',
        status,
        basedOn: { passages: passages.length, documents: docIds.length },
        ...(status === 'not_found' ? { checkedDocuments: await this.titles(p.userId, docIds) } : {}),
      });
    } catch (e) {
      if (signal.aborted) {
        status = 'partial'; // the user saw what's in `segments`; nothing more is sent
      } else {
        status = 'error';
        const err = e instanceof AiError ? e : null;
        if (!err) this.log.error(`answer failed: ${(e as Error).stack ?? String(e)}`);
        const event: AskEvent = {
          type: 'error',
          code: err ? `AI_${err.kind.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}` : 'INTERNAL',
          message: err?.transient
            ? "Answers aren't available right now. Try again in a moment."
            : 'Something went wrong while answering. Try again.',
          retryable: err ? err.transient : true,
        };
        if (!started)
          emit({
            type: 'message.start',
            messageId: assistantId,
            passageCount: passages.length,
            documentCount: 0,
          });
        emit(event);
      }
    } finally {
      await this.save(p, assistantId, status, segments, citations, passages).catch((e: Error) =>
        this.log.error(`answer not saved: ${e.message}`),
      );
      if (passages.length > 0)
        await this.usage.record(p.userId, {
          purpose: 'answer',
          provider: this.model.provider,
          model: modelName ?? 'unknown',
          outcome: status === 'error' ? 'error' : 'ok',
          usage,
          latencyMs: Date.now() - t0,
          costMicros,
        });
    }
  }

  /**
   * The passages an answer is written from, in order:
   * 1. passages holding extracted facts that answer the question ("when does my insurance expire?");
   * 2. top-k hybrid passages for the question, rewritten as a standalone query when it's a follow-up;
   * 3. passages the previous answer cited.
   */
  private async passages(p: Extract<Prepared, { kind: 'answer' }>): Promise<Passage[]> {
    const { query, method } = await this.rewriter.standalone(p.userId, p.question, p.history);
    if (method !== 'none' && query !== p.question)
      this.log.debug(`follow-up searched as a standalone query (${method})`);
    const q: RetrievalFilters = { q: query } as RetrievalFilters;
    if (p.scope.type === 'category') q.categoryIds = p.scope.ids;
    if (p.scope.type === 'document' || p.scope.type === 'documents') q.documentIds = p.scope.ids;
    const { chunks: retrieved } = await this.retrieval.retrieve(p.userId, q, this.env.ASK_TOP_K);
    const fromFacts = this.env.ASK_USE_FACTS ? await this.factPassages(p, query, retrieved) : [];
    const pinned = new Set(fromFacts.map((c) => c.chunkId));
    const found = [...fromFacts, ...retrieved.filter((c) => !pinned.has(c.chunkId))].slice(
      0,
      Math.max(this.env.ASK_TOP_K, fromFacts.length),
    );
    const all = [...found];
    const seen = new Set(all.map((c) => c.chunkId));
    const extra = p.previousChunkIds.filter((id) => !seen.has(id));
    if (extra.length && all.length < this.env.ASK_MAX_PASSAGES) {
      const rows = await this.db.withUserTx(p.userId, (tx) =>
        tx
          .select({
            id: chunks.id,
            documentId: chunks.documentId,
            pageFrom: chunks.pageFrom,
            startOffset: chunks.startOffset,
            pageTo: chunks.pageTo,
            endOffset: chunks.endOffset,
            headingPath: chunks.headingPath,
            text: chunks.text,
          })
          .from(chunks)
          .innerJoin(documents, eq(documents.id, chunks.documentId))
          .where(and(inArray(chunks.id, extra), ne(documents.status, 'deleting'))),
      );
      for (const r of rows) {
        if (all.length >= this.env.ASK_MAX_PASSAGES) break;
        all.push({
          chunkId: r.id,
          ...r,
          headingPath: r.headingPath ?? [],
          score: 0,
          lexRank: null,
          vecRank: null,
        });
      }
    }
    if (all.length === 0) return [];
    const titles = new Map(
      (await this.titles(p.userId, [...new Set(all.map((c) => c.documentId))])).map((d) => [d.id, d.title]),
    );
    return all.map((c, i) => ({
      n: i + 1,
      documentId: c.documentId,
      documentTitle: titles.get(c.documentId) ?? 'Untitled',
      page: c.pageFrom,
      headingPath: c.headingPath,
      text: c.text,
      chunk: c,
    }));
  }

  /**
   * Passages that contain extracted facts answering the question (Find anything's rules, no model
   * call), so the answer model sees the exact clause first and cites it like any other passage.
   * Kept inside the conversation's scope; at most three.
   */
  private async factPassages(
    p: Extract<Prepared, { kind: 'answer' }>,
    query: string,
    retrieved: RetrievedChunk[],
  ): Promise<RetrievedChunk[]> {
    let hits;
    try {
      const r = await this.facts.search(p.userId, query, new Date().toISOString().slice(0, 10), false);
      if (!r.plan.confident) return [];
      hits = r.items;
    } catch (e) {
      this.log.warn(`facts lookup skipped: ${(e as Error).message}`);
      return [];
    }
    const inScope =
      p.scope.type === 'document' || p.scope.type === 'documents'
        ? new Set(p.scope.ids)
        : p.scope.type === 'category'
          ? new Set(retrieved.map((c) => c.documentId)) // documents already found inside the category
          : null;
    const picked = hits.filter((h) => !inScope || inScope.has(h.documentId)).slice(0, 3);
    if (picked.length === 0) return [];
    const rows = await this.db.withUserTx(p.userId, (tx) =>
      tx
        .select({
          id: chunks.id,
          documentId: chunks.documentId,
          pageFrom: chunks.pageFrom,
          startOffset: chunks.startOffset,
          pageTo: chunks.pageTo,
          endOffset: chunks.endOffset,
          headingPath: chunks.headingPath,
          text: chunks.text,
        })
        .from(chunks)
        .innerJoin(documents, eq(documents.id, chunks.documentId))
        .where(
          and(
            ne(documents.status, 'deleting'),
            or(
              ...picked.map(
                (h) =>
                  sql`(${chunks.documentId} = ${h.documentId}
                    AND (${chunks.pageFrom} < ${h.fact.page} OR (${chunks.pageFrom} = ${h.fact.page} AND ${chunks.startOffset} <= ${h.fact.charStart}))
                    AND (${chunks.pageTo} > ${h.fact.page} OR (${chunks.pageTo} = ${h.fact.page} AND ${chunks.endOffset} > ${h.fact.charStart})))`,
              ),
            ),
          ),
        ),
    );
    const order = (r: (typeof rows)[number]) => picked.findIndex((h) => h.documentId === r.documentId);
    return rows
      .sort((a, b) => order(a) - order(b))
      .map((r) => ({
        chunkId: r.id,
        ...r,
        headingPath: r.headingPath ?? [],
        score: 0,
        lexRank: null,
        vecRank: null,
      }));
  }

  private async titles(userId: string, ids: string[]): Promise<{ id: string; title: string }[]> {
    if (ids.length === 0) return [];
    return this.db.withUserTx(userId, (tx) =>
      tx
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(inArray(documents.id, ids)),
    );
  }

  private async scopeDocuments(
    p: Extract<Prepared, { kind: 'answer' }>,
  ): Promise<{ id: string; title: string }[]> {
    if (p.scope.type !== 'document' && p.scope.type !== 'documents') return [];
    return this.titles(p.userId, p.scope.ids);
  }

  private async save(
    p: Extract<Prepared, { kind: 'answer' }>,
    id: string,
    status: 'complete' | 'not_found' | 'partial' | 'error',
    segments: StoredSegment[],
    citations: Map<number, StoredCitation>,
    passages: Passage[],
  ): Promise<void> {
    const cited = new Set(citations.keys());
    const retrieved: StoredPassage[] = passages.map((x) => ({
      n: x.n,
      chunkId: x.chunk.chunkId,
      documentId: x.documentId,
      cited: cited.has(x.n),
    }));
    const content = segments
      .map((s) => (s.type === 'text' ? s.text : s.type === 'gap' ? `\n${s.text}` : ''))
      .join('')
      .trim();
    const docs = new Map<string, boolean>();
    for (const r of retrieved) docs.set(r.documentId, (docs.get(r.documentId) ?? false) || r.cited);
    await this.db.withUserTx(p.userId, async (tx) => {
      await tx.insert(messages).values({
        id,
        conversationId: p.conversationId,
        userId: p.userId,
        role: 'assistant',
        replyTo: p.userMessageId,
        status,
        content,
        segments,
        citations: [...citations.values()],
        retrieved,
        basedOn: { passages: passages.length, documents: docs.size },
        checkedDocuments: status === 'not_found' ? await this.titlesTx(tx, [...docs.keys()]) : null,
        model: this.model.provider,
      });
      if (docs.size)
        await tx
          .insert(messageSources)
          .values(
            [...docs.entries()].map(([documentId, c]) => ({
              messageId: id,
              documentId,
              userId: p.userId,
              cited: c,
            })),
          )
          .onConflictDoNothing();
      await tx
        .update(conversations)
        .set({ updatedAt: sql`now()` })
        .where(eq(conversations.id, p.conversationId));
    });
  }

  private async titlesTx(
    tx: Parameters<Parameters<DbService['withUserTx']>[1]>[0],
    ids: string[],
  ): Promise<{ id: string; title: string }[]> {
    if (ids.length === 0) return [];
    return tx
      .select({ id: documents.id, title: documents.title })
      .from(documents)
      .where(inArray(documents.id, ids));
  }

  /** A saved answer as the same event sequence the client saw (idempotent retry). */
  private async replay(m: typeof messages.$inferSelect): Promise<AskEvent[]> {
    const retrieved = m.retrieved ?? [];
    const cites = new Map((m.citations ?? []).map((c) => [c.index, c]));
    const events: AskEvent[] = [
      {
        type: 'message.start',
        messageId: m.id,
        passageCount: retrieved.length,
        documentCount: new Set(retrieved.map((r) => r.documentId)).size,
      },
    ];
    for (const s of m.segments ?? []) {
      if (s.type === 'text') events.push({ type: 'text', delta: s.text });
      else if (s.type === 'gap') events.push({ type: 'gap', text: s.text });
      else {
        const c = cites.get(s.index);
        if (c && !c.deleted) events.push({ type: 'cite', ...c, charRange: c.charRange });
      }
    }
    events.push({
      type: 'message.end',
      status: m.status === 'not_found' ? 'not_found' : m.status === 'partial' ? 'partial' : 'complete',
      basedOn: m.basedOn ?? { passages: retrieved.length, documents: 0 },
      ...(m.checkedDocuments ? { checkedDocuments: m.checkedDocuments } : {}),
    });
    return events;
  }
}

function toConversationDto(r: typeof conversations.$inferSelect): ConversationDto {
  return {
    id: r.id,
    scope: { type: r.scopeType as ScopeType, ids: r.scopeIds },
    title: r.title,
    createdAt: r.createdAt.toISOString(),
    updatedAt: r.updatedAt.toISOString(),
  };
}

function toMessageDto(m: typeof messages.$inferSelect, live: Set<string>): MessageDto {
  const citations: CitationDto[] = (m.citations ?? []).map((c) => {
    const deleted = Boolean(c.deleted) || !live.has(c.documentId);
    return {
      index: c.index,
      chunkId: c.chunkId,
      documentId: c.documentId,
      documentTitle: deleted ? null : c.documentTitle,
      page: deleted ? null : c.page,
      quote: deleted ? null : c.quote,
      headingPath: deleted ? [] : c.headingPath,
      charRange: deleted ? null : c.charRange,
      deleted,
    };
  });
  return {
    id: m.id,
    role: m.role as 'user' | 'assistant',
    status: m.status as MessageDto['status'],
    content: m.content,
    segments: (m.segments ?? []).map((s) =>
      s.type === 'cite' ? { type: s.type, index: s.index } : { type: s.type, text: s.text },
    ),
    citations,
    retrieved: m.retrieved ?? [],
    basedOn: m.basedOn ?? null,
    checkedDocuments: m.checkedDocuments ?? [],
    clientMessageId: m.clientMessageId,
    createdAt: m.createdAt.toISOString(),
  };
}

function clip(s: string, n: number): string {
  const one = s.replace(/\s+/g, ' ').trim();
  return one.length <= n ? one : `${one.slice(0, n - 1).trimEnd()}…`;
}

function suggestionFor(title: string, docType: string | null): string {
  const t = clip(title, 60);
  switch (docType) {
    case 'lease':
      return `How much notice do I need to give under "${t}"?`;
    case 'invoice':
      return `When is "${t}" due, and how much is it?`;
    case 'insurance policy':
      return `What does "${t}" cover, and what is the excess?`;
    case 'employment contract':
      return `What are the notice period and salary in "${t}"?`;
    case 'manual':
      return `How do I troubleshoot problems, according to "${t}"?`;
    default:
      return `What are the key points of "${t}"?`;
  }
}

function encodeCursor(at: Date, id: string): string {
  return Buffer.from(`${at.toISOString()}|${id}`).toString('base64url');
}

function decodeCursor(cursor?: string): { at: Date; id: string } | null {
  if (!cursor) return null;
  const [at, id] = Buffer.from(cursor, 'base64url').toString().split('|');
  const d = new Date(at ?? '');
  if (!id || Number.isNaN(d.getTime()) || !/^[0-9a-f-]{36}$/.test(id))
    throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Invalid cursor.');
  return { at: d, id };
}

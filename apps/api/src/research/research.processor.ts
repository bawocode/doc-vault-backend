import { Inject, Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import { AiUsageService } from '../ai/ai-usage.service.js';
import { CHAT_MODEL } from '../ai/ai.module.js';
import { AiError, type ChatModel } from '../ai/types.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import {
  documents,
  researchRuns,
  researchSources,
  type ResearchPart,
  type ResearchPassage,
  type ResearchStep,
} from '../db/schema/index.js';
import { EventsPublisher } from '../events/events.publisher.js';
import type { JobAttempt } from '../jobs/worker.runner.js';
import { QueueService } from '../jobs/queue.service.js';
import { RetrievalService } from '../search/retrieval.service.js';
import type { RetrievalFilters } from '../search/sql-filters.js';
import { buildDecomposeRequest, parseSubQuestions } from './research.prompt.js';
import { partText, unionPassages, writePart } from './research.writer.js';

type Run = typeof researchRuns.$inferSelect;
const STEPS: ResearchStep[] = ['decompose', 'retrieve', 'write', 'verify'];
const STATUS: Record<ResearchStep, string> = {
  decompose: 'decomposing',
  retrieve: 'retrieving',
  write: 'writing',
  verify: 'verifying',
};

class Cancelled extends Error {}

/**
 * Research job (RES-1…4). Steps run in order and each saves its output before the next starts; a
 * retry (automatic for transient AI failures, or the user's "Retry") resumes at the saved step, and
 * within "write" at the next unwritten section. Cancel is checked between parts and aborts the
 * running stream; cancelled work is discarded.
 */
@Injectable()
export class ResearchProcessor {
  private readonly log = new Logger(ResearchProcessor.name);

  constructor(
    private readonly db: DbService,
    private readonly retrieval: RetrievalService,
    private readonly events: EventsPublisher,
    private readonly queues: QueueService,
    private readonly usage: AiUsageService,
    @Inject(CHAT_MODEL) private readonly model: ChatModel,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async process(data: { userId: string; researchId: string }, attempt: JobAttempt): Promise<void> {
    const { userId, researchId } = data;
    let run = await this.load(userId, researchId);
    if (!run || run.status === 'complete' || run.status === 'cancelled') return;
    const started = Date.now();
    try {
      for (const step of STEPS.slice(STEPS.indexOf(run.step))) {
        run = await this.check(userId, researchId);
        await this.update(userId, researchId, { status: STATUS[step], step, errorCode: null });
        run = { ...run, status: STATUS[step], step };
        await this.progress(run);
        if (step === 'decompose') run = await this.decompose(run);
        if (step === 'retrieve') run = await this.retrieve(run);
        if (step === 'write') run = await this.write(run, started);
        if (step === 'verify') run = await this.verify(run);
      }
    } catch (e) {
      if (e instanceof Cancelled) {
        await this.discard(userId, researchId);
        return;
      }
      const transient = e instanceof AiError && e.transient;
      const final = attempt.attempt >= attempt.maxAttempts || !transient;
      if (!final) throw e; // BullMQ retries; the run resumes from its saved step
      const code =
        e instanceof AiError
          ? `AI_${e.kind.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()}`
          : 'RESEARCH_FAILED';
      if (!(e instanceof AiError)) this.log.error(`research failed: ${(e as Error).stack ?? String(e)}`);
      await this.update(userId, researchId, { status: 'failed', errorCode: code, etaSeconds: null });
      const failed = await this.load(userId, researchId);
      if (failed) await this.progress(failed);
    }
  }

  private async decompose(run: Run): Promise<Run> {
    const t0 = Date.now();
    let subQuestions: string[];
    try {
      const r = await this.model.complete(buildDecomposeRequest(run.question), {
        purpose: 'research.decompose',
        userId: run.userId,
        timeoutMs: this.env.AI_ANSWER_TIMEOUT_MS,
      });
      subQuestions = parseSubQuestions(r.text, run.question);
      await this.meter(run.userId, 'research.decompose', r.model, 'ok', r.usage, Date.now() - t0);
    } catch (e) {
      // A plan the model can't produce isn't fatal: research the question as one section.
      if (e instanceof AiError && e.transient) throw e;
      subQuestions = [run.question];
    }
    await this.update(run.userId, run.id, { subQuestions, step: 'retrieve' });
    return { ...run, subQuestions, step: 'retrieve' };
  }

  private async retrieve(run: Run): Promise<Run> {
    const subs = run.subQuestions ?? [run.question];
    const per = await Promise.all(
      subs.map(async (q) => {
        const f = { q: q.replace(/\[fake:[a-z-]+\]/g, '') } as RetrievalFilters;
        if (run.scopeType === 'category') f.categoryIds = run.scopeIds;
        if (run.scopeType === 'document' || run.scopeType === 'documents') f.documentIds = run.scopeIds;
        const { chunks } = await this.retrieval.retrieve(run.userId, f, this.env.RESEARCH_TOP_K);
        return chunks.map((c) => ({
          chunkId: c.chunkId,
          documentId: c.documentId,
          page: c.pageFrom,
          pageTo: c.pageTo,
          startOffset: c.startOffset,
          endOffset: c.endOffset,
          headingPath: c.headingPath,
          text: c.text,
        }));
      }),
    );
    const passages = unionPassages(per, this.env.RESEARCH_MAX_PASSAGES);
    await this.update(run.userId, run.id, { passages, sections: [], step: 'write' });
    const next = { ...run, passages, sections: [], step: 'write' as const };
    await this.progress(next);
    return next;
  }

  private async write(run: Run, started: number): Promise<Run> {
    const subs = run.subQuestions ?? [run.question];
    const passages = run.passages ?? [];
    const titles = await this.titles(run.userId, passages);
    const sections: ResearchPart[] = [...(run.sections ?? [])];
    const t0 = Date.now();
    const done0 = sections.length;
    for (let i = sections.length; i < subs.length; i++) {
      await this.check(run.userId, run.id);
      const mine = passages.filter((p) => p.for.includes(i));
      const part = await this.withCancel(run, (signal) =>
        writePart(this.model, 'section', clean(subs[i]!), subs[i]!, mine, titles, {
          userId: run.userId,
          timeoutMs: this.env.AI_ANSWER_TIMEOUT_MS,
          signal,
          strict: this.env.ASK_STRICT,
        }),
      );
      if (part.usage)
        await this.meter(run.userId, 'research.write', part.model ?? 'unknown', 'ok', part.usage, 0);
      sections.push(part.part);
      const perSection = (Date.now() - t0) / (sections.length - done0);
      const etaSeconds = Math.round((perSection * (subs.length - sections.length + 1)) / 1000);
      await this.update(run.userId, run.id, { sections, etaSeconds });
      await this.progress({ ...run, sections, etaSeconds });
    }
    void started;
    await this.update(run.userId, run.id, { step: 'verify' });
    return { ...run, sections, step: 'verify' };
  }

  /** Overview, sources, search text, then done (RES-1 "a synthesis plus a Sources list"). */
  private async verify(run: Run): Promise<Run> {
    const passages = run.passages ?? [];
    const sections = run.sections ?? [];
    const cited = new Set(sections.flatMap((s) => s.citations.map((c) => c.index)));
    const overviewPassages = passages.filter((p) => cited.has(p.n)).slice(0, 12);
    const titles = await this.titles(run.userId, passages);
    const synthesis = overviewPassages.length
      ? (
          await this.withCancel(run, (signal) =>
            writePart(this.model, 'synthesis', 'Overview', run.question, overviewPassages, titles, {
              userId: run.userId,
              timeoutMs: this.env.AI_ANSWER_TIMEOUT_MS,
              signal,
              strict: this.env.ASK_STRICT,
            }),
          )
        ).part
      : ({ heading: 'Overview', status: 'not_found', segments: [], citations: [] } satisfies ResearchPart);
    const allCited = [...sections, synthesis].flatMap((p) => p.citations);
    const perDoc = new Map<string, number>();
    for (const c of new Map(allCited.map((c) => [c.index, c])).values())
      perDoc.set(c.documentId, (perDoc.get(c.documentId) ?? 0) + 1);
    const reportText = [partText(synthesis), ...sections.map((s) => `${s.heading}\n${partText(s)}`)]
      .join('\n\n')
      .slice(0, 100_000);
    const background = await this.db.withUserTx(run.userId, async (tx) => {
      await tx.delete(researchSources).where(eq(researchSources.researchId, run.id));
      if (perDoc.size)
        await tx
          .insert(researchSources)
          .values(
            [...perDoc].map(([documentId, n]) => ({
              researchId: run.id,
              documentId,
              userId: run.userId,
              passages: n,
            })),
          )
          .onConflictDoNothing();
      const [r] = await tx
        .update(researchRuns)
        .set({
          synthesis,
          reportText,
          status: 'complete',
          etaSeconds: 0,
          completedAt: sql`now()`,
          updatedAt: sql`now()`,
        })
        .where(eq(researchRuns.id, run.id))
        .returning({ background: researchRuns.background });
      if (!r) throw new Cancelled(); // cancelled meanwhile: roll back the sources too
      return r.background;
    });
    const done = { ...run, synthesis, status: 'complete' };
    await this.progress(done);
    if (background) await this.queues.notifyResearchFinished(run.userId, run.id).catch(() => undefined);
    return done;
  }

  /** Runs one model call, aborting it if the user cancels meanwhile (checked every 2 s). */
  private async withCancel<T>(run: Run, fn: (signal: AbortSignal) => Promise<T>): Promise<T> {
    const ctl = new AbortController();
    const timer = setInterval(() => {
      void this.load(run.userId, run.id).then((r) => {
        if (!r || r.status === 'cancelled') ctl.abort();
      });
    }, 2000);
    try {
      return await fn(ctl.signal);
    } catch (e) {
      if (ctl.signal.aborted) throw new Cancelled();
      throw e;
    } finally {
      clearInterval(timer);
    }
  }

  private async check(userId: string, id: string): Promise<Run> {
    const r = await this.load(userId, id);
    if (!r || r.status === 'cancelled') throw new Cancelled();
    return r;
  }

  /** RES-4: a cancelled report keeps nothing. */
  private async discard(userId: string, id: string) {
    await this.update(userId, id, {
      passages: null,
      sections: null,
      synthesis: null,
      subQuestions: null,
      etaSeconds: null,
    });
    const r = await this.load(userId, id);
    if (r) await this.progress(r);
  }

  private load(userId: string, id: string): Promise<Run | undefined> {
    return this.db.withUserTx(
      userId,
      async (tx) => (await tx.select().from(researchRuns).where(eq(researchRuns.id, id)))[0],
    );
  }

  /** Never overwrites a cancel that landed meanwhile (the cancelled run keeps nothing). */
  private async update(userId: string, id: string, set: Partial<typeof researchRuns.$inferInsert>) {
    await this.db.withUserTx(userId, (tx) =>
      tx
        .update(researchRuns)
        .set({ ...set, updatedAt: sql`now()` })
        .where(and(eq(researchRuns.id, id), ne(researchRuns.status, 'cancelled'))),
    );
  }

  private async titles(userId: string, passages: ResearchPassage[]): Promise<Map<string, string>> {
    const ids = [...new Set(passages.map((p) => p.documentId))];
    if (ids.length === 0) return new Map();
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ id: documents.id, title: documents.title })
        .from(documents)
        .where(inArray(documents.id, ids)),
    );
    return new Map(rows.map((r) => [r.id, r.title]));
  }

  private async progress(run: Run) {
    const passages = run.passages ?? [];
    const titles = await this.titles(run.userId, passages);
    await this.events.publish(run.userId, {
      type: 'research.progress',
      researchId: run.id,
      status: run.status as never,
      subQuestions: (run.subQuestions ?? []).map(clean).slice(0, 6),
      passagesFound: passages.length,
      documentsUsed: [...titles].map(([id, title]) => ({ id, title })),
      ...(run.etaSeconds != null ? { etaSeconds: run.etaSeconds } : {}),
    });
  }

  private async meter(
    userId: string,
    purpose: 'research.decompose' | 'research.write',
    model: string,
    outcome: 'ok' | 'error',
    usage: import('../ai/types.js').Usage,
    latencyMs: number,
  ) {
    await this.usage
      .record(userId, {
        purpose,
        provider: this.model.provider,
        model,
        outcome,
        usage,
        latencyMs,
        costMicros: 0,
      })
      .catch(() => undefined);
  }
}

const clean = (q: string) => q.replace(/\s*\[fake:[a-z-]+\]/g, '').trim();

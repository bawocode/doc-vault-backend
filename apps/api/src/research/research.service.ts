import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import { AppError } from '../common/error-envelope.filter.js';
import { newId } from '../common/ids.js';
import { ENV } from '../config/config.module.js';
import type { Env } from '../config/env.js';
import { DbService } from '../db/db.service.js';
import {
  conversations,
  documents,
  messages,
  researchNotes,
  researchRuns,
  researchSources,
  type ResearchPart,
} from '../db/schema/index.js';
import type { StoredCitation } from '../db/schema/ask.js';
import { QueueService } from '../jobs/queue.service.js';
import type { CitationDto } from '../answers/answers.dto.js';
import type {
  NoteDto,
  ResearchDto,
  ResearchPartDto,
  SimilarListDto,
  StartResearchDto,
} from './research.dto.js';
import { renderReportHtml } from './report-html.js';

type Run = typeof researchRuns.$inferSelect;
const ACTIVE = ['queued', 'decomposing', 'retrieving', 'writing', 'verifying'];

const notFound = () =>
  new AppError(HttpStatus.NOT_FOUND, 'RESEARCH_NOT_FOUND', 'That report no longer exists.');
const clean = (q: string) => q.replace(/\s*\[fake:[a-z-]+\]/g, '').trim();

/** Research (RES-1…6), API side: start, follow, cancel, retry, notes and the PDF. The worker writes. */
@Injectable()
export class ResearchService {
  constructor(
    private readonly db: DbService,
    private readonly queues: QueueService,
    @Inject(ENV) private readonly env: Env,
  ) {}

  async start(userId: string, dto: StartResearchDto): Promise<ResearchDto> {
    const run = await this.db.withUserTx(userId, async (tx) => {
      let question = dto.question?.trim();
      let scopeType = dto.scope?.type ?? 'all';
      let scopeIds = dto.scope?.ids ?? [];
      let conversationId: string | null = null;
      if (dto.messageId) {
        // "Go deeper" (RES-1): the question the answer replied to, in that conversation's scope.
        const [m] = await tx
          .select({ replyTo: messages.replyTo, conversationId: messages.conversationId })
          .from(messages)
          .where(and(eq(messages.id, dto.messageId), eq(messages.role, 'assistant')));
        if (!m?.replyTo)
          throw new AppError(HttpStatus.NOT_FOUND, 'MESSAGE_NOT_FOUND', 'That answer no longer exists.');
        const [q] = await tx
          .select({ content: messages.content })
          .from(messages)
          .where(eq(messages.id, m.replyTo));
        const [c] = await tx.select().from(conversations).where(eq(conversations.id, m.conversationId));
        question = q?.content;
        scopeType = (c?.scopeType ?? 'all') as typeof scopeType;
        scopeIds = c?.scopeIds ?? [];
        conversationId = m.conversationId;
      }
      if (!question)
        throw new AppError(HttpStatus.BAD_REQUEST, 'VALIDATION_FAILED', 'Type a question to research.');
      const [active] = await tx
        .select({ id: researchRuns.id })
        .from(researchRuns)
        .where(inArray(researchRuns.status, ACTIVE))
        .limit(1);
      if (active)
        throw new AppError(
          HttpStatus.CONFLICT,
          'RESEARCH_IN_PROGRESS',
          'A report is already being written.',
          {
            researchId: active.id,
          },
        );
      const [today] = await tx
        .select({ n: sql<number>`count(*)::int` })
        .from(researchRuns)
        .where(sql`${researchRuns.createdAt} > now() - interval '1 day'`);
      if ((today?.n ?? 0) >= this.env.RESEARCH_DAILY_LIMIT)
        throw new AppError(
          HttpStatus.TOO_MANY_REQUESTS,
          'QUOTA_EXCEEDED',
          "You've reached today's limit for research reports.",
        );
      const [r] = await tx
        .insert(researchRuns)
        .values({
          id: newId(),
          userId,
          question: question.slice(0, 1000),
          scopeType,
          scopeIds: scopeType === 'all' ? [] : scopeIds,
          conversationId,
          sourceMessageId: dto.messageId ?? null,
        })
        .returning();
      return r!;
    });
    await this.queues.enqueueResearch({ v: 1, userId, researchId: run.id, resumeFrom: 'decompose' });
    return this.toDto(userId, run);
  }

  async get(userId: string, id: string): Promise<ResearchDto> {
    return this.toDto(userId, await this.load(userId, id));
  }

  async list(userId: string): Promise<ResearchDto[]> {
    const rows = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(researchRuns).orderBy(desc(researchRuns.createdAt)).limit(20),
    );
    return Promise.all(rows.map((r) => this.toDto(userId, r)));
  }

  /** RES-4: cancel discards partial work (the worker clears what it had; a queued run is cleared here). */
  async cancel(userId: string, id: string): Promise<ResearchDto> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx
        .update(researchRuns)
        .set({ status: 'cancelled', etaSeconds: null, updatedAt: sql`now()` })
        .where(and(eq(researchRuns.id, id), inArray(researchRuns.status, [...ACTIVE, 'failed'])))
        .returning(),
    );
    if (!r) return this.get(userId, id);
    // Discard now; a worker mid-step sees the cancel, aborts its model call and discards too.
    await this.db.withUserTx(userId, (tx) =>
      tx
        .update(researchRuns)
        .set({ subQuestions: null, passages: null, sections: null, synthesis: null })
        .where(and(eq(researchRuns.id, id), eq(researchRuns.status, 'cancelled'))),
    );
    return this.get(userId, id);
  }

  /** RES-4: "Retry writing" resumes at the step that failed, keeping the earlier ones. */
  async retry(userId: string, id: string): Promise<ResearchDto> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx
        .update(researchRuns)
        .set({
          status: 'queued',
          errorCode: null,
          attempt: sql`${researchRuns.attempt} + 1`,
          updatedAt: sql`now()`,
        })
        .where(and(eq(researchRuns.id, id), eq(researchRuns.status, 'failed')))
        .returning(),
    );
    if (!r) return this.get(userId, id);
    await this.queues.enqueueResearch({ v: 1, userId, researchId: id, resumeFrom: r.step }, r.attempt);
    return this.toDto(userId, r);
  }

  /** "Continue in background": the user gets a notification when it's done (OQ-15). */
  async background(userId: string, id: string): Promise<ResearchDto> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx.update(researchRuns).set({ background: true }).where(eq(researchRuns.id, id)).returning(),
    );
    if (!r) throw notFound();
    return this.toDto(userId, r);
  }

  async saveNote(userId: string, id: string, title?: string): Promise<NoteDto> {
    const note = await this.db.withUserTx(userId, async (tx) => {
      const [r] = await tx.select().from(researchRuns).where(eq(researchRuns.id, id));
      if (!r) throw notFound();
      if (r.status !== 'complete')
        throw new AppError(HttpStatus.CONFLICT, 'CONFLICT_STATE', 'Only a finished report can be saved.');
      const t = (title?.trim() || clean(r.question)).slice(0, 200);
      const [n] = await tx
        .insert(researchNotes)
        .values({ id: newId(), userId, researchId: id, title: t, body: r.reportText })
        .onConflictDoUpdate({ target: researchNotes.researchId, set: { title: t } })
        .returning();
      return n!;
    });
    return (await this.noteDtos(userId, [note]))[0]!;
  }

  /** Research notes for the library and search (RES-5). */
  async notes(userId: string, q?: string): Promise<NoteDto[]> {
    const rows = await this.db.withUserTx(userId, (tx) => {
      const base = tx.select().from(researchNotes);
      return q?.trim()
        ? base
            .where(sql`${researchNotes.tsv} @@ websearch_to_tsquery('english', ${q.trim()})`)
            .orderBy(sql`ts_rank(${researchNotes.tsv}, websearch_to_tsquery('english', ${q.trim()})) desc`)
            .limit(20)
        : base.orderBy(desc(researchNotes.createdAt)).limit(100);
    });
    return this.noteDtos(userId, rows, q);
  }

  async deleteNote(userId: string, id: string): Promise<void> {
    const removed = await this.db.withUserTx(userId, (tx) =>
      tx.delete(researchNotes).where(eq(researchNotes.id, id)).returning({ id: researchNotes.id }),
    );
    if (removed.length === 0)
      throw new AppError(HttpStatus.NOT_FOUND, 'NOTE_NOT_FOUND', 'That note no longer exists.');
  }

  /** RES-6: the report as a PDF, rendered by Gotenberg from our own HTML (no external resources). */
  async pdf(userId: string, id: string): Promise<{ filename: string; body: Buffer }> {
    const dto = await this.get(userId, id);
    if (!dto.report)
      throw new AppError(HttpStatus.CONFLICT, 'CONFLICT_STATE', 'The report is not finished yet.');
    // LibreOffice route: our Gotenberg image is the LibreOffice variant (no Chromium), and it renders
    // this plain, self-contained HTML well.
    const form = new FormData();
    form.append('files', new Blob([renderReportHtml(dto)], { type: 'text/html' }), 'report.html');
    let res: Response;
    try {
      res = await fetch(`${this.env.GOTENBERG_URL.replace(/\/$/, '')}/forms/libreoffice/convert`, {
        method: 'POST',
        body: form,
        signal: AbortSignal.timeout(60_000),
      });
    } catch {
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PDF_UNAVAILABLE',
        "The PDF couldn't be made right now. Try again.",
      );
    }
    if (!res.ok)
      throw new AppError(
        HttpStatus.SERVICE_UNAVAILABLE,
        'PDF_UNAVAILABLE',
        "The PDF couldn't be made right now. Try again.",
      );
    const safe =
      clean(dto.question)
        .replace(/[^\p{L}\p{N} _-]+/gu, '')
        .slice(0, 60)
        .trim() || 'Research report';
    return { filename: `${safe}.pdf`, body: Buffer.from(await res.arrayBuffer()) };
  }

  /** SRCH-12 / OQ-20: the user's own documents closest to this one by document vector. */
  async similar(userId: string, documentId: string): Promise<SimilarListDto> {
    return this.db.withUserTx(userId, async (tx) => {
      const [target] = await tx
        .select({ status: documents.status, has: sql<boolean>`${documents.docVector} is not null` })
        .from(documents)
        .where(eq(documents.id, documentId));
      if (!target || target.status === 'deleting')
        throw new AppError(HttpStatus.NOT_FOUND, 'DOCUMENT_NOT_FOUND', 'That document no longer exists.');
      if (!target.has) return { items: [], status: 'not_indexed' };
      const r = await tx.execute<{ id: string; title: string; distance: number }>(sql`
        select d.id, d.title, (d.doc_vector <=> t.doc_vector)::float8 as distance
        from documents d, (select doc_vector, doc_vector_version from documents where id = ${documentId}) t
        where d.id <> ${documentId} and d.status = 'ready' and d.doc_vector is not null
          and d.doc_vector_version = t.doc_vector_version
          and (d.doc_vector <=> t.doc_vector) <= ${this.env.SIMILAR_MAX_DISTANCE}
        order by d.doc_vector <=> t.doc_vector, d.id
        limit 10`);
      return {
        status: 'ok',
        items: r.rows.map((x) => ({
          id: x.id,
          title: x.title,
          similarity: Math.round((1 - Number(x.distance)) * 1000) / 1000,
        })),
      };
    });
  }

  private async load(userId: string, id: string): Promise<Run> {
    const [r] = await this.db.withUserTx(userId, (tx) =>
      tx.select().from(researchRuns).where(eq(researchRuns.id, id)),
    );
    if (!r) throw notFound();
    return r;
  }

  private async toDto(userId: string, r: Run): Promise<ResearchDto> {
    const passages = r.passages ?? [];
    const { titles, noteId, sources } = await this.db.withUserTx(userId, async (tx) => {
      const ids = [...new Set(passages.map((p) => p.documentId))];
      const docs = ids.length
        ? await tx
            .select({ id: documents.id, title: documents.title })
            .from(documents)
            .where(inArray(documents.id, ids))
        : [];
      const [note] = await tx
        .select({ id: researchNotes.id })
        .from(researchNotes)
        .where(eq(researchNotes.researchId, r.id));
      const src =
        r.status === 'complete'
          ? await tx.select().from(researchSources).where(eq(researchSources.researchId, r.id))
          : [];
      return { titles: new Map(docs.map((d) => [d.id, d.title])), noteId: note?.id ?? null, sources: src };
    });
    const part = (p: ResearchPart): ResearchPartDto => ({
      heading: p.heading,
      status: p.status,
      segments: p.segments.map((s) =>
        s.type === 'cite' ? { type: 'cite', index: s.index } : { type: s.type, text: s.text },
      ),
      citations: p.citations.map((c) => citation(c, titles)),
    });
    const report =
      r.status === 'complete' && r.synthesis
        ? {
            overview: part(r.synthesis),
            sections: (r.sections ?? []).map(part),
            sources: sources
              .map((s) => ({
                documentId: s.documentId,
                title: titles.get(s.documentId) ?? null,
                passages: s.passages,
              }))
              .sort((a, b) => b.passages - a.passages),
          }
        : null;
    return {
      id: r.id,
      question: clean(r.question),
      scope: { type: r.scopeType as ResearchDto['scope']['type'], ids: r.scopeIds },
      status: r.status as ResearchDto['status'],
      step: r.step,
      subQuestions: (r.subQuestions ?? []).map(clean),
      sectionsDone: (r.sections ?? []).length,
      passagesFound: passages.length,
      documentsUsed: [...titles].map(([id, title]) => ({ id, title })),
      etaSeconds: r.etaSeconds,
      report,
      errorCode: r.errorCode,
      background: r.background,
      noteId,
      createdAt: r.createdAt.toISOString(),
      completedAt: r.completedAt?.toISOString() ?? null,
    };
  }

  private async noteDtos(
    userId: string,
    rows: (typeof researchNotes.$inferSelect)[],
    q?: string,
  ): Promise<NoteDto[]> {
    if (rows.length === 0) return [];
    const runIds = rows.map((n) => n.researchId);
    const src = await this.db.withUserTx(userId, (tx) =>
      tx
        .select({ researchId: researchSources.researchId, id: documents.id, title: documents.title })
        .from(researchSources)
        .innerJoin(documents, eq(documents.id, researchSources.documentId))
        .where(inArray(researchSources.researchId, runIds)),
    );
    const terms = (q ?? '')
      .toLowerCase()
      .split(/\W+/)
      .filter((t) => t.length > 2);
    return rows.map((n) => ({
      id: n.id,
      researchId: n.researchId,
      title: n.title,
      snippet: snippetOf(n.body ?? '', terms),
      sources: src.filter((s) => s.researchId === n.researchId).map((s) => ({ id: s.id, title: s.title })),
      createdAt: n.createdAt.toISOString(),
    }));
  }
}

function citation(c: StoredCitation, titles: Map<string, string>): CitationDto {
  if (c.deleted)
    return {
      ...c,
      documentTitle: null,
      page: null,
      quote: null,
      charRange: null,
      headingPath: [],
      deleted: true,
    };
  return { ...c, documentTitle: titles.get(c.documentId) ?? c.documentTitle, deleted: false };
}

function snippetOf(body: string, terms: string[]): string | null {
  const text = body.replace(/\s+/g, ' ').trim();
  if (!text) return null;
  const lower = text.toLowerCase();
  const at =
    terms
      .map((t) => lower.indexOf(t))
      .filter((i) => i >= 0)
      .sort((a, b) => a - b)[0] ?? 0;
  const start = Math.max(0, at - 60);
  return `${start > 0 ? '…' : ''}${text.slice(start, start + 200).trim()}${start + 200 < text.length ? '…' : ''}`;
}

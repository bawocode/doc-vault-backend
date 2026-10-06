import type { AnswerPassage } from '../answers/answer.prompt.js';
import { CitationMarkerParser, type ParsedEvent } from '../answers/citation-parser.js';
import type { ChatModel, Usage } from '../ai/types.js';
import type { ResearchPart, ResearchPassage } from '../db/schema/research.js';
import type { StoredCitation, StoredSegment } from '../db/schema/ask.js';
import { buildPartRequest } from './research.prompt.js';

const QUOTE_MAX = 300;

export interface WriteResult {
  part: ResearchPart;
  usage?: Usage;
  model?: string;
}

/**
 * Writes one part of a report (RES-1): the model sees its passages numbered 1..m; every marker is
 * checked by the same parser as Ask (strict mode drops uncited sentences) and mapped back to the
 * report-wide number, so chips read the same in every section and in the sources list.
 */
export async function writePart(
  model: ChatModel,
  kind: 'section' | 'synthesis',
  heading: string,
  question: string,
  passages: ResearchPassage[],
  titles: Map<string, string>,
  opts: { userId: string; timeoutMs: number; signal?: AbortSignal; strict: boolean },
): Promise<WriteResult> {
  if (passages.length === 0) return { part: { heading, status: 'not_found', segments: [], citations: [] } };
  const local: AnswerPassage[] = passages.map((p, i) => ({
    n: i + 1,
    documentTitle: titles.get(p.documentId) ?? 'Untitled',
    page: p.page,
    headingPath: p.headingPath,
    text: p.text,
  }));
  const parser = new CitationMarkerParser({ k: local.length, strict: opts.strict });
  const segments: StoredSegment[] = [];
  const citations = new Map<number, StoredCitation>();
  const handle = (events: ParsedEvent[]) => {
    for (const e of events) {
      if (e.type === 'text') {
        const last = segments[segments.length - 1];
        if (last?.type === 'text') last.text += e.delta;
        else segments.push({ type: 'text', text: e.delta });
      } else if (e.type === 'gap') {
        segments.push({ type: 'gap', text: e.text });
      } else {
        const p = passages[e.index - 1]!;
        if (!citations.has(p.n))
          citations.set(p.n, {
            index: p.n,
            chunkId: p.chunkId,
            documentId: p.documentId,
            documentTitle: titles.get(p.documentId) ?? 'Untitled',
            page: p.page,
            quote: p.text.slice(0, QUOTE_MAX),
            headingPath: p.headingPath,
            charRange: [p.startOffset, p.pageTo === p.page ? p.endOffset : p.startOffset + p.text.length],
          });
        segments.push({ type: 'cite', index: p.n });
      }
    }
  };
  let usage: Usage | undefined;
  let modelName: string | undefined;
  for await (const ev of model.stream(buildPartRequest(kind, question, local), {
    purpose: 'research.write',
    userId: opts.userId,
    timeoutMs: opts.timeoutMs,
    signal: opts.signal,
  })) {
    if (ev.type === 'delta') handle(parser.push(ev.text));
    else {
      usage = ev.usage;
      modelName = ev.model;
    }
  }
  handle(parser.end());
  const answered = segments.some((s) => s.type === 'text') && citations.size > 0;
  if (parser.notFound || !answered)
    return { part: { heading, status: 'not_found', segments: [], citations: [] }, usage, model: modelName };
  return {
    part: { heading, status: 'complete', segments, citations: [...citations.values()] },
    usage,
    model: modelName,
  };
}

/** The report as plain text (search body and PDF fallback): markers become "(Title, p. N)". */
export function partText(part: ResearchPart): string {
  const byIndex = new Map(part.citations.map((c) => [c.index, c]));
  return part.segments
    .map((s) => {
      if (s.type === 'text') return s.text;
      if (s.type === 'gap') return `\n${s.text}`;
      const c = byIndex.get(s.index);
      if (!c) return '';
      return c.deleted ? ' (source deleted)' : ` (${c.documentTitle}, p. ${c.page})`;
    })
    .join('')
    .replace(/\s+\(/g, ' (')
    .trim();
}

/**
 * Union of each sub-question's results, round-robin so every sub-question keeps its best passages,
 * deduplicated by chunk and capped (RES-1: cap 40).
 */
export function unionPassages(
  perQuestion: Omit<ResearchPassage, 'n' | 'for'>[][],
  cap: number,
): ResearchPassage[] {
  const byChunk = new Map<string, ResearchPassage>();
  const order: ResearchPassage[] = [];
  const longest = Math.max(0, ...perQuestion.map((l) => l.length));
  for (let rank = 0; rank < longest; rank++) {
    for (let q = 0; q < perQuestion.length; q++) {
      const c = perQuestion[q]![rank];
      if (!c) continue;
      const seen = byChunk.get(c.chunkId);
      if (seen) {
        if (!seen.for.includes(q)) seen.for.push(q);
        continue;
      }
      if (order.length >= cap) continue;
      const p: ResearchPassage = { ...c, n: order.length + 1, for: [q] };
      byChunk.set(c.chunkId, p);
      order.push(p);
    }
  }
  return order;
}

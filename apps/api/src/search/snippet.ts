/**
 * Snippet helpers for lexical search. Postgres `ts_headline` marks matches with sentinel characters;
 * these turn that into plain text plus `[start, end)` highlight offsets (api-contract `SearchHit`), and
 * locate the matched words in the page text so the viewer can highlight them (ADR-0003).
 */

/** Sentinels passed to ts_headline as StartSel/StopSel. Control characters never occur in page text. */
export const HL_START = '\u0002';
export const HL_STOP = '\u0003';

export interface ParsedSnippet {
  snippet: string;
  highlights: [number, number][];
}

export function parseHeadline(
  marked: string,
  opts: { leadingEllipsis: boolean; trailingEllipsis: boolean },
): ParsedSnippet {
  let text = '';
  const highlights: [number, number][] = [];
  let open = -1;
  const body = marked.replace(/\s+/g, ' ').trim();
  if (opts.leadingEllipsis) text += '…';
  for (const ch of body) {
    if (ch === HL_START) open = text.length;
    else if (ch === HL_STOP) {
      if (open >= 0 && text.length > open) highlights.push([open, text.length]);
      open = -1;
    } else text += ch;
  }
  if (opts.trailingEllipsis) text += '…';
  return { snippet: text, highlights: mergeAdjacent(highlights, text) };
}

/** "notice period" highlighted as two words separated by a space reads better as one span. */
function mergeAdjacent(spans: [number, number][], text: string): [number, number][] {
  const out: [number, number][] = [];
  for (const s of spans) {
    const prev = out[out.length - 1];
    if (prev && text.slice(prev[1], s[0]).trim() === '') prev[1] = s[1];
    else out.push([s[0], s[1]]);
  }
  return out;
}

/**
 * Page-text range covering the snippet's matched words, searched within `[from, to)` of the page text.
 * Starts at the first matched word found and extends over matched words that follow within `window`
 * characters. Falls back to the chunk's own range when nothing is found (e.g. stemmed matches).
 */
export function locateInPage(
  pageText: string,
  from: number,
  to: number,
  words: string[],
  window = 240,
): [number, number] {
  const region = pageText.slice(from, to).toLowerCase();
  const terms = [...new Set(words.map((w) => w.toLowerCase()).filter((w) => w.length > 0))];
  let first = -1;
  let firstLen = 0;
  for (const t of terms) {
    const i = region.indexOf(t);
    if (i >= 0 && (first < 0 || i < first)) {
      first = i;
      firstLen = t.length;
    }
  }
  if (first < 0) return [from, Math.min(to, from + window)];
  let end = first + firstLen;
  for (const t of terms) {
    let i = region.indexOf(t, first);
    while (i >= 0 && i < first + window) {
      end = Math.max(end, i + t.length);
      i = region.indexOf(t, i + 1);
    }
  }
  return [from + first, from + end];
}

/** The highlighted words of a parsed snippet, used to find the passage in the page text. */
export function highlightedWords(p: ParsedSnippet): string[] {
  return p.highlights.flatMap(([s, e]) => p.snippet.slice(s, e).split(/\s+/)).filter(Boolean);
}

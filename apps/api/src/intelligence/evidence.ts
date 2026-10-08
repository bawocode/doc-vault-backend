/**
 * Evidence check (plan §2.2 step 3): every extracted item must quote the document. The quote is
 * looked up in the stored page text — the same text the viewer highlights — and an item whose quote
 * can't be found is dropped. This is the main guard against made-up facts.
 */
export interface PageText {
  page: number;
  text: string;
}

export interface Located {
  page: number;
  start: number;
  end: number;
  /** "exact": the whole quote; "partial": at least a long part of it (lower confidence). */
  match: 'exact' | 'partial';
}

/** Lowercase, unify quotes/dashes, collapse whitespace; keeps a map back to original offsets. */
function normalise(s: string): { text: string; map: number[] } {
  let text = '';
  const map: number[] = [];
  let lastSpace = true;
  for (let i = 0; i < s.length; i++) {
    let ch = s[i]!;
    if (/[‘’‛′]/.test(ch)) ch = "'";
    else if (/[“”″]/.test(ch)) ch = '"';
    else if (/[‐-―−]/.test(ch)) ch = '-';
    if (/\s/.test(ch)) {
      if (lastSpace) continue;
      ch = ' ';
      lastSpace = true;
    } else lastSpace = false;
    text += ch.toLowerCase();
    map.push(i);
  }
  if (text.endsWith(' ')) {
    text = text.slice(0, -1);
    map.pop();
  }
  return { text, map };
}

const MIN_PARTIAL = 24;

/** Finds the quote in the pages: exact (normalised) first, then its longer half. */
export function locateQuote(quote: string, pages: PageText[]): Located | null {
  const q = normalise(quote.trim().replace(/^["'“‘]+|["'”’.…]+$/g, '')).text;
  if (q.length < 3) return null;
  const norm = pages.map((p) => ({ page: p.page, ...normalise(p.text) }));
  const find = (needle: string, match: Located['match']): Located | null => {
    for (const p of norm) {
      const at = p.text.indexOf(needle);
      if (at >= 0) return { page: p.page, start: p.map[at]!, end: p.map[at + needle.length - 1]! + 1, match };
    }
    return null;
  };
  const exact = find(q, 'exact');
  if (exact) return exact;
  if (q.length >= MIN_PARTIAL * 2) {
    const half = Math.ceil(q.length * 0.6);
    for (const part of [q.slice(0, half), q.slice(q.length - half)]) {
      const p = find(part.trim(), 'partial');
      if (p) return p;
    }
  }
  return null;
}

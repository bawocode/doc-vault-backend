import { GAP_PREFIX, NOT_FOUND_TEXT } from './answer.prompt.js';

export type ParsedEvent =
  { type: 'text'; delta: string } | { type: 'cite'; index: number } | { type: 'gap'; text: string };

export interface ParserOptions {
  /** Passages in this answer's set: valid markers are [1]..[k]. */
  k: number;
  /** Drop sentences that carry no valid citation (data-flows §8–10). */
  strict: boolean;
}

const MARKER = /\[(\d{1,3})\]/g;
// Words whose trailing full stop doesn't end a sentence.
const ABBREVIATIONS = new Set([
  'e.g',
  'i.e',
  'etc',
  'p',
  'pp',
  'no',
  'nos',
  'mr',
  'mrs',
  'ms',
  'dr',
  'st',
  'vs',
  'approx',
  'incl',
  'ref',
  'fig',
  'sec',
  'art',
  'cl',
]);
const NOT_FOUND_RE = /^not found in (?:your|the) documents\.?$/i;

/**
 * Streaming CitationMarkerParser (ADR-0009, ASK-3). Feed model deltas with `push`, then call `end`.
 * Output is emitted a sentence at a time, so a chip is only ever produced for a marker that has been
 * validated (1..k), markers never appear in text, and strict mode can drop uncited sentences before
 * the user sees them. The output is independent of how the model's text was split into deltas.
 */
export class CitationMarkerParser {
  private buffer = '';
  private emittedText = false;
  private decided = false;
  /** The answer was the not-found reply: nothing is emitted. */
  notFound = false;
  readonly cited = new Set<number>();
  /** Sentences dropped by strict mode (for metrics). */
  dropped = 0;

  constructor(private readonly opts: ParserOptions) {}

  push(delta: string): ParsedEvent[] {
    this.buffer += delta;
    return this.drain(false);
  }

  end(): ParsedEvent[] {
    return this.drain(true);
  }

  private drain(final: boolean): ParsedEvent[] {
    const out: ParsedEvent[] = [];
    for (;;) {
      if (this.notFound) {
        this.buffer = '';
        return out;
      }
      const cut = this.boundary(final);
      if (cut === null) break;
      const sentence = this.buffer.slice(0, cut);
      this.buffer = this.buffer.slice(cut);
      this.emit(sentence, out);
      if (this.buffer.length === 0) break;
    }
    return out;
  }

  /** End offset of the first complete sentence or line in the buffer, or null if more text is needed. */
  private boundary(final: boolean): number | null {
    const b = this.buffer;
    // A gap line runs to the end of its line, whatever punctuation it contains.
    const lead = b.length - b.trimStart().length;
    const start = b.slice(lead, lead + GAP_PREFIX.length).toUpperCase();
    if (start.length < GAP_PREFIX.length && GAP_PREFIX.startsWith(start) && !final) return null;
    if (start === GAP_PREFIX) {
      const nl = b.indexOf('\n', lead);
      return nl >= 0 ? nl + 1 : final ? b.length : null;
    }
    for (let i = 0; i < b.length; i++) {
      const c = b[i]!;
      // A gap glued onto the previous sentence ("…Ltd.NOT_FOUND: …") still starts a gap line. If the
      // buffer ends in what may be the start of the prefix, wait for the next delta.
      if (i > lead && c === GAP_PREFIX[0]) {
        const tail = b.slice(i, i + GAP_PREFIX.length);
        if (tail === GAP_PREFIX) return i;
        if (!final && i + tail.length === b.length && GAP_PREFIX.startsWith(tail)) return null;
      }
      if (c === '\n') return i + 1;
      if (c !== '.' && c !== '!' && c !== '?') continue;
      if (c === '.' && this.isAbbreviation(i)) continue;
      // After the punctuation: closing quotes/brackets, then markers that belong to this sentence.
      let j = i + 1;
      while (j < b.length && (b[j] === '"' || b[j] === "'" || b[j] === ')' || b[j] === '”' || b[j] === '’'))
        j++;
      for (;;) {
        let k = j;
        while (k < b.length && b[k] === ' ') k++;
        const m = /^\[\d{0,3}\]?/.exec(b.slice(k));
        if (k < b.length && b[k] === '[' && m) {
          if (!m[0].endsWith(']')) {
            // A marker still arriving: wait, unless the stream is over.
            if (!final && k + m[0].length >= b.length) return null;
            break;
          }
          j = k + m[0].length;
          continue;
        }
        break;
      }
      let k = j;
      while (k < b.length && (b[k] === ' ' || b[k] === '\t')) k++;
      if (k >= b.length) return final ? b.length : null; // can't tell yet what follows
      if (k === j && b[k] !== '\n') continue; // "3.5", "e.g.x": no space, not a boundary
      const next = b[k]!;
      if (next === '\n' || /[A-Z0-9£₦$€"'(“‘]/.test(next)) return j;
      // lower-case after a full stop ("approx. three"): keep reading
    }
    return final && b.length > 0 ? b.length : null;
  }

  private isAbbreviation(dot: number): boolean {
    const before = /([A-Za-z.]+)$/.exec(this.buffer.slice(Math.max(0, dot - 8), dot))?.[1] ?? '';
    const word = before.toLowerCase().replace(/^\.+/, '');
    if (ABBREVIATIONS.has(word)) return true;
    // Single capital initial ("J. Silva") — but not the end of a sentence like "… plan B."
    return /^[A-Z]$/.test(before) && /\s[A-Z]$/.test(this.buffer.slice(Math.max(0, dot - 2), dot));
  }

  private emit(raw: string, out: ParsedEvent[]): void {
    const line = raw.replace(/\s+$/, '');
    const trimmed = line.trim();
    if (!trimmed) return;
    if (!this.decided) {
      this.decided = true;
      if (NOT_FOUND_RE.test(trimmed.replace(MARKER, '').trim()) || trimmed === NOT_FOUND_TEXT) {
        this.notFound = true;
        return;
      }
    }
    if (trimmed.toUpperCase().startsWith(GAP_PREFIX)) {
      const text = clean(trimmed.slice(GAP_PREFIX.length));
      if (text) out.push({ type: 'gap', text });
      return;
    }
    // Split into text and valid markers; drop invalid markers and an unfinished one at the end.
    const parts: ParsedEvent[] = [];
    const seen = new Set<number>();
    let last = 0;
    // Unfinished marker at the end dropped; end punctuation moved before trailing markers, so the
    // chip follows the full stop ("… per month. [1]") rather than splitting it off.
    let body = trimmed.replace(/\[\d{0,3}$/, '').replace(/((?:\s*\[\d{1,3}\])+)\s*([.!?;:]+)$/, '$2$1');
    for (const m of body.matchAll(MARKER)) {
      parts.push({ type: 'text', delta: body.slice(last, m.index) });
      const n = Number(m[1]);
      if (n >= 1 && n <= this.opts.k && !seen.has(n)) {
        seen.add(n);
        parts.push({ type: 'cite', index: n });
      }
      last = m.index + m[0].length;
    }
    parts.push({ type: 'text', delta: body.slice(last) });
    body = '';
    if (this.opts.strict && seen.size === 0) {
      this.dropped++;
      return;
    }
    // Tidy text pieces: no space before a marker or punctuation, stray brackets from "[[1]]" removed.
    let first = true;
    for (const p of parts) {
      if (p.type === 'cite') {
        this.cited.add(p.index);
        out.push(p);
        continue;
      }
      if (p.type !== 'text') continue;
      let t = scrub(p.delta).replace(/\s+/g, ' ').trim();
      if (!t || /^[\s\].,;:]*$/.test(t)) {
        if (/[.,;:!?]/.test(t)) appendPunct(out, t.trim());
        continue;
      }
      if (first && this.emittedText) t = ` ${t}`;
      else if (!first && !/^[.,;:!?)]/.test(t)) t = ` ${t}`;
      out.push({ type: 'text', delta: t });
      first = false;
      this.emittedText = true;
    }
  }
}

/**
 * Removes marker debris from a text piece until nothing marker-like is left: tidying can create a
 * marker ("[[]2]" minus "[]" is "[2]"), so it repeats until stable.
 */
function scrub(s: string): string {
  let prev: string;
  let t = s;
  do {
    prev = t;
    t = t
      .replace(/\[\d{1,3}\]/g, '')
      .replace(/\[\s*\]/g, '')
      .replace(/\[\d{1,3}(?![\d\]])/g, '')
      .replace(/\[+$/, '')
      .replace(/^\]+/, '');
  } while (t !== prev);
  return t;
}

function clean(s: string): string {
  return s.replace(MARKER, '').replace(/\s+/g, ' ').trim();
}

function appendPunct(out: ParsedEvent[], punct: string): void {
  const cleaned = punct.replace(/[\][]/g, '');
  if (!cleaned) return;
  out.push({ type: 'text', delta: cleaned });
}

/** Plain text of an answer's events (history for follow-ups, search, copy). */
export function plainText(events: ParsedEvent[]): string {
  return events
    .map((e) => (e.type === 'text' ? e.delta : e.type === 'gap' ? `\n${e.text}` : ''))
    .join('')
    .trim();
}

import { fakeAnswer, fakeTokens } from '../ai/fake-answer.js';
import { CitationMarkerParser, type ParsedEvent, plainText } from './citation-parser.js';

function parse(
  text: string,
  k = 5,
  strict = true,
  pieces?: string[],
): { events: ParsedEvent[]; p: CitationMarkerParser } {
  const p = new CitationMarkerParser({ k, strict });
  const events: ParsedEvent[] = [];
  for (const piece of pieces ?? [text]) events.push(...p.push(piece));
  events.push(...p.end());
  return { events, p };
}

/** Adjacent text events merged, so outputs from different splits compare equal. */
function normalise(events: ParsedEvent[]): ParsedEvent[] {
  const out: ParsedEvent[] = [];
  for (const e of events) {
    const last = out[out.length - 1];
    if (e.type === 'text' && last?.type === 'text') last.delta += e.delta;
    else out.push({ ...e });
  }
  return out;
}

/** Deterministic pseudo-random splits of a string. */
function* splits(text: string, runs: number): Generator<string[]> {
  let seed = 42;
  const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
  for (let r = 0; r < runs; r++) {
    const pieces: string[] = [];
    let i = 0;
    while (i < text.length) {
      const n = 1 + Math.floor(rnd() * (r % 3 === 0 ? 2 : 9));
      pieces.push(text.slice(i, i + n));
      i += n;
    }
    yield pieces;
  }
}

describe('CitationMarkerParser (ASK-3)', () => {
  it('turns markers into cites after their sentence and strips them from the text', () => {
    const { events } = parse('The rent is £1,250 per month [1]. The deposit is £1,442 [2][3].');
    expect(events).toEqual([
      { type: 'text', delta: 'The rent is £1,250 per month.' },
      { type: 'cite', index: 1 },
      { type: 'text', delta: ' The deposit is £1,442.' },
      { type: 'cite', index: 2 },
      { type: 'cite', index: 3 },
    ]);
  });

  it('keeps markers written after the full stop with their sentence', () => {
    const { events } = parse('Notice is two months. [4] Rent is due monthly. [1]');
    expect(normalise(events)).toEqual([
      { type: 'text', delta: 'Notice is two months.' },
      { type: 'cite', index: 4 },
      { type: 'text', delta: ' Rent is due monthly.' },
      { type: 'cite', index: 1 },
    ]);
  });

  it('never emits a chip outside 1..k, and never leaks a marker into text', () => {
    const { events, p } = parse('Odd [0] and [99] and [6] and [[2]] and [a] here [1]. Unfinished [3', 5);
    const cites = events.filter((e) => e.type === 'cite').map((e) => (e as { index: number }).index);
    expect(cites).toEqual([2, 1]);
    const text = plainText(events);
    expect(text).not.toMatch(/\[\d/);
    expect(text).toContain('[a]'); // not a marker: left as written
    expect(p.cited).toEqual(new Set([2, 1]));
  });

  it('strict mode drops sentences without a valid citation; lenient mode keeps them', () => {
    const text = 'Rent is £1,250 [1]. This has no source. Bad source only [9]. Deposit £1,442 [2].';
    const strict = parse(text, 5, true);
    expect(plainText(strict.events)).toBe('Rent is £1,250. Deposit £1,442.');
    expect(strict.p.dropped).toBe(2);
    const lenient = parse(text, 5, false);
    expect(plainText(lenient.events)).toBe(
      'Rent is £1,250. This has no source. Bad source only. Deposit £1,442.',
    );
  });

  it('recognises the not-found reply and emits nothing', () => {
    for (const reply of [
      'Not found in your documents.',
      'Not found in your documents',
      ' not found in the documents. ',
    ]) {
      const { events, p } = parse(reply);
      expect(events).toEqual([]);
      expect(p.notFound).toBe(true);
    }
  });

  it('turns a NOT_FOUND: line into a gap, even with several sentences in it', () => {
    const { events } = parse(
      'Rent is £1,250 [1].\nNOT_FOUND: The documents do not say. Nor do they mention pets.',
    );
    expect(normalise(events)).toEqual([
      { type: 'text', delta: 'Rent is £1,250.' },
      { type: 'cite', index: 1 },
      { type: 'gap', text: 'The documents do not say. Nor do they mention pets.' },
    ]);
  });

  it('a NOT_FOUND: glued onto the previous sentence still becomes a gap', () => {
    const { events } = parse(
      'The landlord is Harbour Lettings Ltd [1].NOT_FOUND: The documents do not cover Leeds.',
    );
    expect(normalise(events)).toEqual([
      { type: 'text', delta: 'The landlord is Harbour Lettings Ltd.' },
      { type: 'cite', index: 1 },
      { type: 'gap', text: 'The documents do not cover Leeds.' },
    ]);
  });

  it('does not split on abbreviations, decimals or initials', () => {
    const { events } = parse(
      'Pay by standing order, e.g. on the 1st, approx. 2.5 percent, per J. Silva [1]. Next point [2].',
    );
    expect(normalise(events)).toEqual([
      { type: 'text', delta: 'Pay by standing order, e.g. on the 1st, approx. 2.5 percent, per J. Silva.' },
      { type: 'cite', index: 1 },
      { type: 'text', delta: ' Next point.' },
      { type: 'cite', index: 2 },
    ]);
  });

  it('cites a passage once per sentence even if repeated', () => {
    const { events } = parse('Rent is due monthly [1][1] [1].');
    expect(events.filter((e) => e.type === 'cite')).toHaveLength(1);
  });

  describe('fuzz: output does not depend on how the stream is split', () => {
    const corpus = [
      'The rent is £1,250 per month [1]. The deposit is £1,442 [2][3]. Notice is two months. [4]',
      'Odd [0] and [99] and [[2]] here [1]. Unfinished [3',
      'Rent is £1,250 [1].\nNOT_FOUND: The documents do not say. Nor pets.\nDeposit £1,442 [2].',
      'Not found in your documents.',
      'Pay by standing order, e.g. on the 1st [1]! Really? Yes [2]. "Quoted." [3] (Bracketed.) [1]',
      'No source here. Still none. Finally one [5].',
      '[1] Starts with a marker. Ends without [2]',
      'Multi\n\nline [1]\nanswer [2]',
      'Glued gap [1].NOT_FOUND: Not covered. Nor this. NOW back [2].',
    ];
    for (const text of corpus) {
      it(JSON.stringify(text.slice(0, 40)), () => {
        for (const strict of [true, false]) {
          const whole = normalise(parse(text, 5, strict).events);
          for (const pieces of splits(text, 200)) {
            const got = normalise(parse(text, 5, strict, pieces).events);
            expect(got).toEqual(whole);
          }
          for (const e of whole) {
            if (e.type === 'text') expect(e.delta).not.toMatch(/\[\d+\]/);
            if (e.type === 'cite') expect(e.index >= 1 && e.index <= 5).toBe(true);
          }
        }
      });
    }

    it('random marker soup never yields an out-of-range chip or a marker in text', () => {
      let seed = 7;
      const rnd = () => (seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31;
      const atoms = [
        'Rent ',
        'is ',
        'due',
        '. ',
        '! ',
        '? ',
        '\n',
        '[',
        ']',
        '[1]',
        '[3]',
        '[9]',
        '[0]',
        '[12',
        '2]',
        'e.g. ',
        'NOT_FOUND: ',
        '£1,250',
        ' ',
        'X',
      ];
      for (let r = 0; r < 2000; r++) {
        const text = Array.from(
          { length: 5 + Math.floor(rnd() * 40) },
          () => atoms[Math.floor(rnd() * atoms.length)],
        ).join('');
        const k = 1 + Math.floor(rnd() * 4);
        const pieces = [...splits(text, 1)][0]!;
        const { events } = parse(text, k, rnd() < 0.5, pieces);
        for (const e of events) {
          if (e.type === 'cite') expect(e.index >= 1 && e.index <= k).toBe(true);
          if (e.type === 'text') expect(e.delta).not.toMatch(/\[\d+\]/);
        }
      }
    });
  });

  it("parses the fake model's streamed answers, including split and invalid markers", () => {
    const passages = [
      {
        n: 1,
        documentTitle: 'Lease',
        page: 2,
        headingPath: ['Rent'],
        text: 'The rent is £1,250 per month. It is paid by standing order.',
      },
      {
        n: 2,
        documentTitle: 'Lease',
        page: 3,
        headingPath: ['Notice'],
        text: 'The tenant must give two months written notice.',
      },
    ];
    const answer = fakeAnswer({
      question: 'What is the rent and the notice? [fake:bad-markers] [fake:uncited]',
      passages,
      history: [],
    });
    const { events, p } = parse(answer, 2, true, fakeTokens(answer));
    expect(p.cited).toEqual(new Set([1, 2]));
    expect(plainText(events)).not.toContain('no source');
    expect(plainText(events)).not.toMatch(/\[\d/);
  });
});

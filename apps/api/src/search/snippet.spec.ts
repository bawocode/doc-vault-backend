import { HL_START as S, HL_STOP as E, highlightedWords, locateInPage, parseHeadline } from './snippet.js';

describe('parseHeadline', () => {
  it('turns sentinel marks into offsets into the cleaned snippet', () => {
    const p = parseHeadline(
      `either party may end this agreement by giving 30 days' written ${S}notice${E} after`,
      {
        leadingEllipsis: true,
        trailingEllipsis: true,
      },
    );
    expect(p.snippet.startsWith('…either')).toBe(true);
    expect(p.snippet.endsWith('after…')).toBe(true);
    expect(p.highlights).toHaveLength(1);
    const [s, e] = p.highlights[0]!;
    expect(p.snippet.slice(s, e)).toBe('notice');
  });

  it('merges adjacent highlighted words into one span and collapses whitespace', () => {
    const p = parseHeadline(`the ${S}notice${E}\n  ${S}period${E} begins`, {
      leadingEllipsis: false,
      trailingEllipsis: false,
    });
    expect(p.snippet).toBe('the notice period begins');
    expect(p.highlights).toEqual([[4, 17]]);
    expect(highlightedWords(p)).toEqual(['notice', 'period']);
  });
});

describe('locateInPage', () => {
  const page =
    'Termination\r\n4.1 Either party may end this agreement. The notice period is 30 days. Notice must be written.';

  it('finds the first matched word inside the chunk range and spans the following matches', () => {
    const [s, e] = locateInPage(page, 13, page.length, ['notice', 'period']);
    expect(page.slice(s, e)).toBe('notice period is 30 days. Notice');
  });

  it('is case-insensitive and respects the chunk start', () => {
    const [s] = locateInPage(page, 70, page.length, ['NOTICE']);
    expect(s).toBeGreaterThanOrEqual(70);
    expect(page.slice(s, s + 6)).toBe('Notice');
  });

  it('falls back to the start of the chunk when no word is found (stemmed match)', () => {
    expect(locateInPage(page, 13, page.length, ['terminating'], 20)).toEqual([13, 33]);
  });
});

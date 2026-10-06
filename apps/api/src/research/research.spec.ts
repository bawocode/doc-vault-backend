import { parseSubQuestions } from './research.prompt.js';
import { dropUngroundedNumbers, partText, unionPassages } from './research.writer.js';
import { renderReportHtml } from './report-html.js';
import type { ResearchDto } from './research.dto.js';

const chunk = (id: string, doc = 'd1') => ({
  chunkId: id,
  documentId: doc,
  page: 1,
  pageTo: 1,
  startOffset: 0,
  endOffset: 5,
  headingPath: [],
  text: id,
});

describe('research helpers', () => {
  it('unions per-question results round-robin, deduped, capped, remembering which questions found each', () => {
    const u = unionPassages(
      [[chunk('a'), chunk('b'), chunk('c')], [chunk('b'), chunk('d')], [chunk('e')]],
      4,
    );
    expect(u.map((p) => p.chunkId)).toEqual(['a', 'b', 'e', 'd']);
    expect(u.map((p) => p.n)).toEqual([1, 2, 3, 4]);
    expect(u.find((p) => p.chunkId === 'b')!.for).toEqual([1, 0]);
  });

  it('parses the plan, drops duplicates and falls back to the question', () => {
    expect(
      parseSubQuestions('{"subQuestions":["What is the rent?","what is the rent?","When is it due?"]}', 'Q'),
    ).toEqual(['What is the rent?', 'When is it due?']);
    expect(
      parseSubQuestions('```json\n{"subQuestions":["What is A?","When is B due?","Who pays C?"]}\n```', 'Q'),
    ).toHaveLength(3);
    expect(parseSubQuestions('not json', 'The question')).toEqual(['The question']);
    expect(parseSubQuestions('{"subQuestions":[1,2]}', 'The question')).toEqual(['The question']);
    // Seen with Qwen3-4B on the emulator: commentary leaked into the strings.
    const leaked = JSON.stringify({
      subQuestions: [
        'How much are my bills?',
        "When are my bills due?']}.EOF</think> aps. The user's question is incomplete, but based on the provided text, the sub-questions can be identified as follows:",
        ". The user's question is incomplete, but based on the provided text, the sub-questions can be identified as follows:",
      ],
    });
    expect(parseSubQuestions(leaked, 'Q')).toEqual(['How much are my bills?', 'When are my bills due?']);
  });

  it('writes citations as page references, and deleted sources as such', () => {
    const part = {
      heading: 'h',
      status: 'complete' as const,
      segments: [
        { type: 'text' as const, text: 'Rent is £1,250.' },
        { type: 'cite' as const, index: 2 },
        { type: 'text' as const, text: ' Gone.' },
        { type: 'cite' as const, index: 3 },
      ],
      citations: [
        {
          index: 2,
          chunkId: 'c',
          documentId: 'd',
          documentTitle: 'Lease',
          page: 3,
          quote: '',
          headingPath: [],
          charRange: [0, 1] as [number, number],
        },
        {
          index: 3,
          chunkId: 'c',
          documentId: 'e',
          documentTitle: '',
          page: 0,
          quote: '',
          headingPath: [],
          charRange: [0, 0] as [number, number],
          deleted: true,
        },
      ],
    };
    expect(partText(part)).toBe('Rent is £1,250. (Lease, p. 3) Gone. (source deleted)');
  });

  it('drops a sentence whose numbers its passages do not contain (no computed totals)', () => {
    const passages = [
      {
        ...chunk('a'),
        n: 1,
        for: [0],
        text: 'There are 48 monthly instalments of £289.50. The APR is 7.9%.',
      },
    ];
    const segments = [
      { type: 'text' as const, text: 'You pay £289.50 a month for 48 months.' },
      { type: 'cite' as const, index: 1 },
      { type: 'text' as const, text: ' The total is £13,900.80.' },
      { type: 'cite' as const, index: 1 },
      { type: 'text' as const, text: ' The rate is 7.9 percent.' },
      { type: 'cite' as const, index: 1 },
    ];
    dropUngroundedNumbers(segments, new Map(), passages);
    expect(segments.filter((s) => s.type === 'text').map((s) => (s as { text: string }).text)).toEqual([
      'You pay £289.50 a month for 48 months.',
      ' The rate is 7.9 percent.',
    ]);
  });

  it('escapes everything that came from documents or the model in the PDF HTML', () => {
    const evil = '<script>alert(1)</script>';
    const html = renderReportHtml({
      question: evil,
      createdAt: '2026-10-06T10:00:00Z',
      completedAt: null,
      report: {
        overview: {
          heading: 'Overview',
          status: 'complete',
          segments: [
            { type: 'text', text: evil },
            { type: 'cite', index: 1 },
          ],
          citations: [
            {
              index: 1,
              chunkId: 'c',
              documentId: 'd',
              documentTitle: evil,
              page: 2,
              quote: null,
              headingPath: [],
              charRange: null,
              deleted: false,
            },
          ],
        },
        sections: [{ heading: evil, status: 'not_found', segments: [], citations: [] }],
        sources: [{ documentId: 'd', title: evil, passages: 1 }],
      },
    } as unknown as ResearchDto);
    expect(html).not.toContain('<script>');
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('Not found in your documents.');
    expect(html).toMatch(/p\.&nbsp;2/);
  });
});

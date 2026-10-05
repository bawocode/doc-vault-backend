import { relatedLabel, openingOf } from './vector-index.js';
import { RetrievalService, rrf, type RetrievedChunk } from './retrieval.service.js';

describe('rrf', () => {
  it('rewards documents found by both lists and keeps rank order within a list', () => {
    const s = rrf([
      ['a', 'b', 'c'],
      ['c', 'd'],
    ]);
    expect([...s.entries()].sort((x, y) => y[1] - x[1]).map(([id]) => id)).toEqual(['c', 'a', 'b', 'd']);
    expect(s.get('a')).toBeCloseTo(1 / 61);
    expect(s.get('c')).toBeCloseTo(1 / 63 + 1 / 61);
  });
});

describe('helpers', () => {
  it('labels a related match by its heading, else its opening words', () => {
    expect(relatedLabel({ headingPath: ['5. Cancellation'], text: 'x' })).toBe('cancellation');
    expect(
      relatedLabel({ headingPath: [], text: 'You may cancel this policy at any time by writing.' }),
    ).toBe('You may cancel this policy at');
  });

  it('trims a snippet on a word boundary', () => {
    expect(openingOf('word '.repeat(100), 20)).toBe('word word word word…');
  });

  it('groups to one chunk per document in fused order', () => {
    const c = (chunkId: string, documentId: string) => ({ chunkId, documentId }) as RetrievedChunk;
    expect(
      RetrievalService.groupByDocument([c('1', 'a'), c('2', 'a'), c('3', 'b')]).map((x) => x.chunkId),
    ).toEqual(['1', '3']);
  });
});

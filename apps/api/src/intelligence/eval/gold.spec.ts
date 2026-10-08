import { locateQuote } from '../evidence.js';
import { datesIn } from '../parse.js';
import { goldSet } from './gold.js';

describe('synthetic gold set', () => {
  const set = goldSet();
  it('is deterministic and covers every template', () => {
    expect(set).toHaveLength(72);
    expect(goldSet()[5]).toEqual(set[5]);
    expect(new Set(set.map((d) => d.docType)).size).toBe(11);
  });
  it('every expected date is written in the document (answers are findable)', () => {
    for (const d of set) {
      const text = d.pages.join('\n');
      for (const e of d.expected.filter((x) => x.kind === 'date_event')) {
        expect(datesIn(text)).toContain(e.value);
      }
      for (const e of d.expected.filter((x) => x.kind === 'party' || x.kind === 'identifier')) {
        expect(
          locateQuote(
            String(e.value),
            d.pages.map((t, i) => ({ page: i + 1, text: t })),
          ),
        ).not.toBeNull();
      }
    }
  });
});

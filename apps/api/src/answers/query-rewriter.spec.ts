import { heuristicStandalone, keyTerms } from './query-rewriter.js';

const turn = (question: string) => ({ question, answer: '…' });

describe('heuristicStandalone (Ask follow-ups)', () => {
  it('adds the previous question’s key terms to a follow-up that leans on it', () => {
    expect(heuristicStandalone('and when does it end?', [turn('How much is the rent on my flat?')])).toBe(
      'and when does it end? rent flat',
    );
    expect(heuristicStandalone('what about the deposit?', [turn('How much is the rent on my flat?')])).toBe(
      'what about the deposit? rent flat',
    );
    expect(heuristicStandalone('how do I cancel it?', [turn('How much is my gym membership?')])).toBe(
      'how do I cancel it? gym membership',
    );
  });

  it('leaves self-contained questions and first questions alone', () => {
    const q = 'How much notice do I need to give my employer before leaving Meridian Analytics?';
    expect(heuristicStandalone(q, [turn('What is my salary?')])).toBe(q);
    expect(heuristicStandalone('and when does it end?', [])).toBe('and when does it end?');
  });

  it('only borrows words the follow-up doesn’t already have', () => {
    expect(heuristicStandalone('and the next boiler one?', [turn('When was my boiler last serviced?')])).toBe(
      'and the next boiler one? last serviced',
    );
    // Self-contained (no pronoun, long enough): searched as asked.
    expect(
      heuristicStandalone('when is the next boiler service due?', [
        turn('When was my boiler last serviced?'),
      ]),
    ).toBe('when is the next boiler service due?');
    expect(keyTerms('What is the reference for my passport renewal?')).toEqual([
      'reference',
      'passport',
      'renewal',
    ]);
  });
});

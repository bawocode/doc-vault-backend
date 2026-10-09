import type { AnswerTurn } from './answer.prompt.js';

// Pure (no Nest or model imports): also used by the fake model, which the AI module loads.
const STOP = new Set(
  (
    'a an the of to in on at by for and or is are was were be been do does did my me i we you your our what ' +
    'when where how which who whom why it its this that these those there here with from about can could ' +
    'should would will much many any some please tell show give find get have has had am not no yes ok so'
  ).split(' '),
);
const FOLLOW_UP =
  /\b(it|its|that|this|those|these|they|them|their|there|he|she|his|her|one|same|also|too|else)\b|^\s*(and|but|so|what about|how about|then)\b/i;
const WORD = /[\p{L}\p{N}][\p{L}\p{N}'-]*/gu;

/** Content words of a question, in order, without duplicates. */
export function keyTerms(text: string, max = 6): string[] {
  const out: string[] = [];
  for (const w of text.toLowerCase().match(WORD) ?? []) {
    if (!STOP.has(w) && w.length > 1 && !out.includes(w)) out.push(w);
    if (out.length >= max) break;
  }
  return out;
}

/**
 * The model-free rewrite: a follow-up that leans on the conversation ("and when does it end?",
 * "what about the deposit?") is searched with the previous question's key terms added, so retrieval
 * knows what "it" is. Self-contained questions are left alone.
 */
export function heuristicStandalone(question: string, history: AnswerTurn[]): string {
  const last = history.at(-1);
  if (!last) return question;
  const words = question.match(WORD) ?? [];
  const leans = FOLLOW_UP.test(question) || words.length <= 5;
  if (!leans) return question;
  const own = new Set(keyTerms(question, 20));
  const borrowed = keyTerms(last.question).filter((t) => !own.has(t));
  return borrowed.length ? `${question.trim()} ${borrowed.join(' ')}` : question;
}

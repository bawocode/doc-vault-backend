/**
 * Re-ranking (OQ-14): a cross-encoder scores (query, passage) pairs after hybrid fusion, so the
 * passages handed to the answer model are the most relevant, not just the best-fused. Off by default;
 * switched on where the eval shows lift within the latency budget.
 */
export interface Reranker {
  readonly name: string;
  /** One relevance score per text, in input order (higher is more relevant). */
  rerank(query: string, texts: string[], timeoutMs: number): Promise<number[]>;
}

export const RERANKER = Symbol('RERANKER');

/**
 * The common /v1/rerank API (llama.cpp `--reranking`, vLLM, Hugging Face TEI, Jina/Cohere shape):
 * POST { model, query, documents } → { results: [{ index, relevance_score }] }.
 */
export class OpenAICompatibleReranker implements Reranker {
  readonly name: string;

  constructor(
    private readonly baseUrl: string,
    private readonly model: string,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.name = model;
  }

  async rerank(query: string, texts: string[], timeoutMs: number): Promise<number[]> {
    const res = await this.fetchImpl(`${this.baseUrl.replace(/\/$/, '')}/v1/rerank`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ model: this.model, query, documents: texts }),
      signal: AbortSignal.timeout(timeoutMs),
    });
    if (!res.ok) throw new Error(`rerank returned ${res.status}`);
    const body = (await res.json()) as { results?: { index: number; relevance_score: number }[] };
    const scores = Array.from({ length: texts.length }, () => Number.NEGATIVE_INFINITY);
    for (const r of body.results ?? [])
      if (r.index >= 0 && r.index < texts.length) scores[r.index] = r.relevance_score;
    return scores;
  }
}

const WORD = /[\p{L}\p{N}]+/gu;
const STOP = new Set(
  'a an the of to in on at by for and or is are was do does did my i me what when how which who it its this that with from be can'.split(
    ' ',
  ),
);
const terms = (s: string) => new Set((s.toLowerCase().match(WORD) ?? []).filter((w) => !STOP.has(w)));

/** Tests and local development: the share of the query's words found in the passage. */
export class FakeReranker implements Reranker {
  readonly name = 'fake-reranker-1';

  async rerank(query: string, texts: string[]): Promise<number[]> {
    const q = terms(query);
    return texts.map((t) => {
      if (q.size === 0) return 0;
      const words = terms(t);
      let hit = 0;
      for (const w of q)
        if (words.has(w) || [...words].some((x) => x.startsWith(w) || w.startsWith(x))) hit++;
      return hit / q.size;
    });
  }
}

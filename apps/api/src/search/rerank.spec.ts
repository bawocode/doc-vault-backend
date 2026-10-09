import { FakeReranker, OpenAICompatibleReranker } from './rerank.js';

describe('rerankers', () => {
  it('openai-compatible: posts the /v1/rerank shape and maps results back to input order', async () => {
    let body: unknown;
    let url = '';
    const fetchImpl = (async (u: string, init?: RequestInit) => {
      url = u;
      body = JSON.parse(init?.body as string);
      return new Response(
        JSON.stringify({
          results: [
            { index: 2, relevance_score: 0.9 },
            { index: 0, relevance_score: 0.1 },
          ],
        }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;
    const r = new OpenAICompatibleReranker('http://rerank:8080/', 'bge-reranker-v2-m3', fetchImpl);
    const scores = await r.rerank('when does my lease end', ['a', 'b', 'c'], 1000);
    expect(url).toBe('http://rerank:8080/v1/rerank');
    expect(body).toEqual({
      model: 'bge-reranker-v2-m3',
      query: 'when does my lease end',
      documents: ['a', 'b', 'c'],
    });
    expect(scores).toEqual([0.1, Number.NEGATIVE_INFINITY, 0.9]); // unscored texts sink
  });

  it('openai-compatible: an error status throws (the caller keeps the fused order)', async () => {
    const r = new OpenAICompatibleReranker(
      'http://x',
      'm',
      (async () => new Response('', { status: 503 })) as typeof fetch,
    );
    await expect(r.rerank('q', ['a'], 1000)).rejects.toThrow(/503/);
  });

  it('fake: share of query words found in each passage', async () => {
    const s = await new FakeReranker().rerank('lease end date', [
      'The rent is £1,250 per month.',
      'The tenancy ends on 31 August 2027.',
      'This lease ends on 31 August 2027.',
    ]);
    expect(s[2]).toBeGreaterThan(s[1]!);
    expect(s[1]).toBeGreaterThan(s[0]!);
  });
});

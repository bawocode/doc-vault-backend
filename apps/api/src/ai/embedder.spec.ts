import { EMBEDDING_DIMS, FakeEmbedder, OpenAICompatibleEmbedder, toPgVector } from './embedder.js';

const opts = { purpose: 'embed.chunks' as const, userId: 'u', timeoutMs: 1000 };
const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0);

describe('FakeEmbedder', () => {
  it('is deterministic, unit-length, 1024-d, and puts lexically similar texts closer', async () => {
    const e = new FakeEmbedder();
    const {
      vectors: [a, b, c],
    } = await e.embed(
      ['notice period for the tenancy', 'the tenancy notice period', 'battery charger for phones'],
      'document',
      opts,
    );
    expect(a!.length).toBe(EMBEDDING_DIMS);
    expect(dot(a!, a!)).toBeCloseTo(1, 5);
    expect(dot(a!, b!)).toBeGreaterThan(dot(a!, c!));
    expect((await e.embed(['notice period for the tenancy'], 'query', opts)).vectors[0]).toEqual(a);
  });
});

describe('OpenAICompatibleEmbedder', () => {
  const vec = (x: number) => Array.from({ length: EMBEDDING_DIMS }, (_, i) => (i === 0 ? x : 0));

  it('prefixes queries only, restores input order, normalises', async () => {
    const sent: unknown[] = [];
    const fetchImpl = (async (_url: string, init: RequestInit) => {
      sent.push(JSON.parse(init.body as string));
      return new Response(
        JSON.stringify({
          data: [
            { index: 1, embedding: vec(2) },
            { index: 0, embedding: vec(4) },
          ],
          usage: { prompt_tokens: 9 },
        }),
      );
    }) as unknown as typeof fetch;
    const e = new OpenAICompatibleEmbedder(
      { baseUrl: 'http://emb:8081', model: 'qwen3-embedding', queryPrefix: 'Query: ' },
      fetchImpl,
    );
    const r = await e.embed(['a', 'b'], 'query', opts);
    expect((sent[0] as { input: string[] }).input).toEqual(['Query: a', 'Query: b']);
    expect(r.vectors[0]![0]).toBeCloseTo(1);
    await e.embed(['a', 'b'], 'document', opts);
    expect((sent[1] as { input: string[] }).input).toEqual(['a', 'b']);
  });

  it('rejects vectors of the wrong size (a misconfigured model never writes)', async () => {
    const fetchImpl = (async () =>
      new Response(
        JSON.stringify({ data: [{ index: 0, embedding: [1, 2, 3] }] }),
      )) as unknown as typeof fetch;
    await expect(
      new OpenAICompatibleEmbedder({ baseUrl: 'http://x', model: 'm' }, fetchImpl).embed(
        ['a'],
        'document',
        opts,
      ),
    ).rejects.toMatchObject({ kind: 'InvalidOutput' });
  });

  it('formats pgvector literals', () => {
    expect(toPgVector([0.5, -1, Number.NaN])).toBe('[0.500000,-1.000000,0]');
  });
});

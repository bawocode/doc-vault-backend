import { AiError, type CallOpts, type Usage } from './types.js';

/** Vector size of `chunks.embedding` / `documents.doc_vector` (halfvec(1024)). */
export const EMBEDDING_DIMS = 1024;

export interface EmbedResult {
  vectors: number[][];
  model: string;
  usage: Usage;
  latencyMs: number;
}

/**
 * Embeddings (ADR-0009). `kind` lets instruction-tuned models embed queries differently from
 * documents. Vectors are L2-normalised and exactly EMBEDDING_DIMS long — adapters enforce it, so a
 * misconfigured model can never write vectors of the wrong space.
 */
export interface Embedder {
  readonly provider: string;
  readonly model: string;
  embed(texts: string[], kind: 'document' | 'query', opts: CallOpts): Promise<EmbedResult>;
}

export function normalise(v: number[]): number[] {
  const n = Math.sqrt(v.reduce((s, x) => s + x * x, 0)) || 1;
  return v.map((x) => x / n);
}

/** FNV-1a 32-bit. */
function hash(s: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < s.length; i++) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return h >>> 0;
}

/**
 * Deterministic stand-in (tests, CI, local dev without a model): hashed words and character trigrams
 * into 1024 dims, so texts sharing words land near each other. It has no notion of meaning —
 * synonyms don't match — which the retrieval eval makes visible.
 */
export class FakeEmbedder implements Embedder {
  readonly provider = 'fake';
  readonly model = 'fake-embedder-1';

  async embed(texts: string[], _kind: 'document' | 'query', _opts: CallOpts): Promise<EmbedResult> {
    const started = Date.now();
    const vectors = texts.map((t) => {
      const v: number[] = Array.from({ length: EMBEDDING_DIMS }, () => 0);
      const words =
        t
          .toLowerCase()
          .normalize('NFKD')
          .replace(/[̀-ͯ]/g, '')
          .match(/[a-z0-9]+/g) ?? [];
      for (const w of words) {
        const h = hash(w);
        v[h % EMBEDDING_DIMS]! += h & 1 ? 1 : -1;
        for (let i = 0; i + 3 <= w.length; i++) {
          const g = hash(`#${w.slice(i, i + 3)}`);
          v[g % EMBEDDING_DIMS]! += (g & 1 ? 1 : -1) * 0.3;
        }
      }
      return normalise(v);
    });
    const tokens = texts.reduce((n, t) => n + Math.ceil(t.length / 4), 0);
    return {
      vectors,
      model: this.model,
      usage: { inputTokens: tokens, outputTokens: 0 },
      latencyMs: Date.now() - started,
    };
  }
}

export interface OpenAICompatibleEmbedderConfig {
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Prepended to queries only, e.g. Qwen3-Embedding's "Instruct: …\nQuery: ". */
  queryPrefix?: string;
}

/** `/v1/embeddings` on a self-hosted server (llama.cpp, TEI, vLLM, Ollama) or a compatible API. */
export class OpenAICompatibleEmbedder implements Embedder {
  readonly provider = 'openai-compatible';
  readonly model: string;

  constructor(
    private readonly config: OpenAICompatibleEmbedderConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {
    this.model = config.model;
  }

  async embed(texts: string[], kind: 'document' | 'query', opts: CallOpts): Promise<EmbedResult> {
    const started = Date.now();
    const input =
      kind === 'query' && this.config.queryPrefix ? texts.map((t) => this.config.queryPrefix + t) : texts;
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.baseUrl.replace(/\/$/, '')}/v1/embeddings`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify({ model: this.config.model, input, encoding_format: 'float' }),
        signal: AbortSignal.any([AbortSignal.timeout(opts.timeoutMs), ...(opts.signal ? [opts.signal] : [])]),
      });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'TimeoutError' || name === 'AbortError')
        throw new AiError('Timeout', `no reply within ${opts.timeoutMs} ms`);
      throw new AiError('ProviderUnavailable', (e as Error).message);
    }
    if (res.status === 429) throw new AiError('RateLimited', 'rate limited');
    if (res.status >= 500) throw new AiError('ProviderUnavailable', `server error ${res.status}`);
    if (!res.ok)
      throw new AiError('BadRequest', `request rejected ${res.status}: ${(await res.text()).slice(0, 200)}`);
    const json = (await res.json()) as {
      data?: { index?: number; embedding: number[] }[];
      model?: string;
      usage?: { prompt_tokens?: number };
    };
    const data = [...(json.data ?? [])].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (data.length !== texts.length)
      throw new AiError('InvalidOutput', `expected ${texts.length} vectors, got ${data.length}`);
    const vectors = data.map((d) => {
      if (d.embedding.length !== EMBEDDING_DIMS)
        throw new AiError('InvalidOutput', `expected ${EMBEDDING_DIMS} dims, got ${d.embedding.length}`);
      return normalise(d.embedding);
    });
    return {
      vectors,
      model: json.model ?? this.config.model,
      usage: { inputTokens: json.usage?.prompt_tokens ?? 0, outputTokens: 0 },
      latencyMs: Date.now() - started,
    };
  }
}

/** pgvector literal for halfvec/vector parameters: "[0.1,0.2,…]". */
export const toPgVector = (v: number[]) =>
  `[${v.map((x) => (Number.isFinite(x) ? x.toFixed(6) : '0')).join(',')}]`;

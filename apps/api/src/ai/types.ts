/**
 * Provider-neutral AI interfaces (ADR-0009). Adapters — the deterministic fake today; Anthropic, or a
 * self-hosted open model behind an OpenAI-compatible server, later — implement these, and nothing
 * above this layer knows which one is configured.
 */

export type AiPurpose =
  | 'summarise'
  | 'answer'
  | 'research.decompose'
  | 'research.write'
  | 'embed.chunks'
  | 'embed.query'
  | 'extract'
  | 'plan'
  | 'draft'
  | 'rewrite';

export interface CallOpts {
  purpose: AiPurpose;
  /** For metering only; never sent to a provider. */
  userId: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export interface ChatMessage {
  role: 'user' | 'assistant';
  content: string;
}

/**
 * A completion request. `messages`/`system` + `jsonSchema` are what a real model sees. `task` and
 * `input` carry the same request in structured form: the fake model uses them to answer
 * deterministically, and real adapters ignore them.
 */
export interface ChatRequest<I = unknown> {
  task: 'summarise' | 'answer' | 'judge' | 'research.decompose' | 'extract' | 'plan' | 'draft' | 'rewrite';
  input: I;
  system: string;
  messages: ChatMessage[];
  /** JSON Schema the reply must match (structured output). */
  jsonSchema?: Record<string, unknown>;
  maxOutputTokens: number;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
}

export interface ChatResult {
  text: string;
  model: string;
  usage: Usage;
  latencyMs: number;
  /** Provider's price for this call in micro-dollars, when known (fake: 0). */
  costMicros: number;
}

/** Streamed reply: text deltas in order, then one `done` with usage (ADR-0009). */
export type ChatStreamEvent =
  | { type: 'delta'; text: string }
  | {
      type: 'done';
      model: string;
      usage: Usage;
      latencyMs: number;
      costMicros: number;
      firstTokenMs?: number;
    };

export interface ChatModel {
  readonly provider: string;
  complete(req: ChatRequest, opts: CallOpts): Promise<ChatResult>;
  /** Answers and report sections. Aborting `opts.signal` stops generation (partial answers, ASK-8). */
  stream(req: ChatRequest, opts: CallOpts): AsyncIterable<ChatStreamEvent>;
}

/** Normalised failure classes, so callers decide retry vs. give up without provider knowledge. */
export type AiErrorKind =
  'RateLimited' | 'Timeout' | 'ProviderUnavailable' | 'InvalidOutput' | 'Refused' | 'BadRequest';

export class AiError extends Error {
  constructor(
    readonly kind: AiErrorKind,
    message: string,
    readonly retryAfterMs?: number,
  ) {
    super(message);
  }

  get transient(): boolean {
    return this.kind === 'RateLimited' || this.kind === 'Timeout' || this.kind === 'ProviderUnavailable';
  }
}

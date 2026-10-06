import {
  AiError,
  type CallOpts,
  type ChatModel,
  type ChatRequest,
  type ChatResult,
  type ChatStreamEvent,
  type Usage,
} from './types.js';

export interface OpenAICompatibleConfig {
  /** Server root, e.g. http://localhost:8080 (llama.cpp), http://vllm:8000, https://api.example.com. */
  baseUrl: string;
  model: string;
  apiKey?: string;
  /** Extra request fields the server understands, e.g. {"chat_template_kwargs":{"enable_thinking":false}}. */
  extraBody?: Record<string, unknown>;
  /** Micro-dollars per 1k input / output tokens, if the endpoint is billed; 0 for self-hosted. */
  costPer1kInputMicros?: number;
  costPer1kOutputMicros?: number;
}

interface CompletionResponse {
  model?: string;
  choices?: { message?: { content?: string | null }; finish_reason?: string }[];
  usage?: {
    prompt_tokens?: number;
    completion_tokens?: number;
    prompt_tokens_details?: { cached_tokens?: number };
  };
}

/**
 * ChatModel over the OpenAI-compatible `/v1/chat/completions` API (ADR-0009). Serves a self-hosted
 * open model (llama.cpp, vLLM, TGI, Ollama) or any compatible hosted endpoint. Structured output uses
 * `response_format: json_schema`, which these servers enforce with constrained decoding.
 */
export class OpenAICompatibleChatModel implements ChatModel {
  readonly provider = 'openai-compatible';

  constructor(
    private readonly config: OpenAICompatibleConfig,
    private readonly fetchImpl: typeof fetch = fetch,
  ) {}

  async complete(req: ChatRequest, opts: CallOpts): Promise<ChatResult> {
    const started = Date.now();
    const signals = [AbortSignal.timeout(opts.timeoutMs), ...(opts.signal ? [opts.signal] : [])];
    const body = {
      model: this.config.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages],
      max_tokens: req.maxOutputTokens,
      temperature: 0.2,
      ...(req.jsonSchema
        ? {
            response_format: {
              type: 'json_schema',
              json_schema: {
                name: req.task.replace(/[^a-zA-Z0-9_-]/g, '_'),
                schema: req.jsonSchema,
                strict: true,
              },
            },
          }
        : {}),
      ...this.config.extraBody,
    };
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
    } catch (e) {
      const name = (e as Error).name;
      if (name === 'TimeoutError') throw new AiError('Timeout', `no reply within ${opts.timeoutMs} ms`);
      if (name === 'AbortError') throw new AiError('Timeout', 'aborted');
      throw new AiError('ProviderUnavailable', (e as Error).message);
    }
    if (!res.ok) throw await toAiError(res);
    const json = (await res.json()) as CompletionResponse;
    const choice = json.choices?.[0];
    const text = choice?.message?.content ?? '';
    if (choice?.finish_reason === 'length')
      throw new AiError('InvalidOutput', 'reply was cut off at max_tokens');
    const inputTokens = json.usage?.prompt_tokens ?? 0;
    const outputTokens = json.usage?.completion_tokens ?? 0;
    return {
      text: stripThinking(text),
      model: json.model ?? this.config.model,
      usage: {
        inputTokens,
        outputTokens,
        cacheReadTokens: json.usage?.prompt_tokens_details?.cached_tokens ?? 0,
      },
      latencyMs: Date.now() - started,
      costMicros: this.cost(inputTokens, outputTokens),
    };
  }

  /** Streams `/v1/chat/completions` (SSE). Aborting `opts.signal` closes the connection. */
  async *stream(req: ChatRequest, opts: CallOpts): AsyncIterable<ChatStreamEvent> {
    const started = Date.now();
    const signals = [AbortSignal.timeout(opts.timeoutMs), ...(opts.signal ? [opts.signal] : [])];
    const body = {
      model: this.config.model,
      messages: [{ role: 'system', content: req.system }, ...req.messages],
      max_tokens: req.maxOutputTokens,
      temperature: 0.2,
      stream: true,
      stream_options: { include_usage: true },
      ...this.config.extraBody,
    };
    let res: Response;
    try {
      res = await this.fetchImpl(`${this.config.baseUrl.replace(/\/$/, '')}/v1/chat/completions`, {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          accept: 'text/event-stream',
          ...(this.config.apiKey ? { authorization: `Bearer ${this.config.apiKey}` } : {}),
        },
        body: JSON.stringify(body),
        signal: AbortSignal.any(signals),
      });
    } catch (e) {
      throw this.networkError(e as Error, opts);
    }
    if (!res.ok || !res.body) throw await toAiError(res);

    let model = this.config.model;
    let usage: Usage = { inputTokens: 0, outputTokens: 0 };
    let firstTokenMs: number | undefined;
    let outputChars = 0;
    // A reasoning model may open with <think>…</think>; hold text back until it's clearly not that.
    let head = '';
    let headDone = false;
    const decoder = new TextDecoder();
    let buffer = '';
    try {
      for await (const bytes of res.body as unknown as AsyncIterable<Uint8Array>) {
        buffer += decoder.decode(bytes, { stream: true });
        let nl: number;
        while ((nl = buffer.indexOf('\n')) >= 0) {
          const line = buffer.slice(0, nl).trim();
          buffer = buffer.slice(nl + 1);
          if (!line.startsWith('data:')) continue;
          const data = line.slice(5).trim();
          if (data === '[DONE]') continue;
          let chunk: StreamChunk;
          try {
            chunk = JSON.parse(data) as StreamChunk;
          } catch {
            continue;
          }
          if (chunk.model) model = chunk.model;
          if (chunk.usage)
            usage = {
              inputTokens: chunk.usage.prompt_tokens ?? 0,
              outputTokens: chunk.usage.completion_tokens ?? 0,
              cacheReadTokens: chunk.usage.prompt_tokens_details?.cached_tokens ?? 0,
            };
          let text = chunk.choices?.[0]?.delta?.content ?? '';
          if (!text) continue;
          if (!headDone) {
            head += text;
            const trimmed = head.trimStart();
            if ('<think>'.startsWith(trimmed) && trimmed.length < 7) continue;
            if (trimmed.startsWith('<think>')) {
              const end = trimmed.indexOf('</think>');
              if (end < 0) continue;
              text = trimmed.slice(end + '</think>'.length).trimStart();
            } else text = head;
            headDone = true;
            if (!text) continue;
          }
          firstTokenMs ??= Date.now() - started;
          outputChars += text.length;
          yield { type: 'delta', text };
        }
      }
    } catch (e) {
      if (e instanceof AiError) throw e;
      throw this.networkError(e as Error, opts);
    }
    if (usage.outputTokens === 0) usage = { ...usage, outputTokens: Math.ceil(outputChars / 4) };
    yield {
      type: 'done',
      model,
      usage,
      latencyMs: Date.now() - started,
      costMicros: this.cost(usage.inputTokens, usage.outputTokens),
      firstTokenMs,
    };
  }

  private cost(inputTokens: number, outputTokens: number): number {
    return Math.round(
      (inputTokens / 1000) * (this.config.costPer1kInputMicros ?? 0) +
        (outputTokens / 1000) * (this.config.costPer1kOutputMicros ?? 0),
    );
  }

  private networkError(e: Error, opts: CallOpts): Error {
    // The caller's own abort (client disconnect) is passed through untouched.
    if (opts.signal?.aborted) return opts.signal.reason instanceof Error ? opts.signal.reason : e;
    if (e.name === 'TimeoutError') return new AiError('Timeout', `no reply within ${opts.timeoutMs} ms`);
    if (e.name === 'AbortError') return new AiError('Timeout', 'aborted');
    return new AiError('ProviderUnavailable', e.message);
  }
}

interface StreamChunk {
  model?: string;
  choices?: { delta?: { content?: string | null }; finish_reason?: string | null }[];
  usage?: CompletionResponse['usage'];
}

async function toAiError(res: Response): Promise<AiError> {
  const detail = (await res.text().catch(() => '')).slice(0, 300);
  if (res.status === 429) {
    const after = Number(res.headers.get('retry-after'));
    return new AiError('RateLimited', 'rate limited', Number.isFinite(after) ? after * 1000 : undefined);
  }
  if (res.status === 408 || res.status === 504)
    return new AiError('Timeout', `server timeout (${res.status})`);
  if (res.status >= 500) return new AiError('ProviderUnavailable', `server error ${res.status}: ${detail}`);
  return new AiError('BadRequest', `request rejected ${res.status}: ${detail}`);
}

/** Reasoning models may prefix a <think>…</think> block even when asked for JSON only. */
function stripThinking(text: string): string {
  return text.replace(/^\s*<think>[\s\S]*?<\/think>\s*/, '');
}

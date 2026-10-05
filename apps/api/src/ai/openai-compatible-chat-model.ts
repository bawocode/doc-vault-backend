import { AiError, type CallOpts, type ChatModel, type ChatRequest, type ChatResult } from './types.js';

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
              json_schema: { name: req.task, schema: req.jsonSchema, strict: true },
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
      costMicros: Math.round(
        (inputTokens / 1000) * (this.config.costPer1kInputMicros ?? 0) +
          (outputTokens / 1000) * (this.config.costPer1kOutputMicros ?? 0),
      ),
    };
  }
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

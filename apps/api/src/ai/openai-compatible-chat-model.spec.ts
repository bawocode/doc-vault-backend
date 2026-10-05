import { OpenAICompatibleChatModel } from './openai-compatible-chat-model.js';
import type { ChatRequest } from './types.js';

const req: ChatRequest = {
  task: 'summarise',
  input: {},
  system: 'sys',
  messages: [{ role: 'user', content: 'hello' }],
  jsonSchema: { type: 'object' },
  maxOutputTokens: 100,
};
const opts = { purpose: 'summarise' as const, userId: 'u', timeoutMs: 1000 };

function fakeFetch(status: number, body: unknown, headers: Record<string, string> = {}) {
  const calls: { url: string; init: RequestInit }[] = [];
  const impl = (async (url: string, init: RequestInit) => {
    calls.push({ url, init });
    return new Response(typeof body === 'string' ? body : JSON.stringify(body), { status, headers });
  }) as unknown as typeof fetch;
  return { impl, calls };
}

describe('OpenAICompatibleChatModel', () => {
  it('sends system + messages, the JSON schema and extra body; returns text, usage and model', async () => {
    const f = fakeFetch(200, {
      model: 'qwen3-4b',
      choices: [{ message: { content: '<think>\n</think>\n{"a":1}' }, finish_reason: 'stop' }],
      usage: { prompt_tokens: 120, completion_tokens: 30 },
    });
    const m = new OpenAICompatibleChatModel(
      {
        baseUrl: 'http://llm:8080/',
        model: 'local',
        apiKey: 'k',
        extraBody: { chat_template_kwargs: { enable_thinking: false } },
      },
      f.impl,
    );
    const r = await m.complete(req, opts);
    expect(r).toMatchObject({
      text: '{"a":1}',
      model: 'qwen3-4b',
      usage: { inputTokens: 120, outputTokens: 30 },
      costMicros: 0,
    });
    expect(f.calls[0]!.url).toBe('http://llm:8080/v1/chat/completions');
    const sent = JSON.parse(f.calls[0]!.init.body as string);
    expect(sent.messages[0]).toEqual({ role: 'system', content: 'sys' });
    expect(sent.response_format.json_schema.schema).toEqual({ type: 'object' });
    expect(sent.chat_template_kwargs).toEqual({ enable_thinking: false });
    expect((f.calls[0]!.init.headers as Record<string, string>).authorization).toBe('Bearer k');
  });

  it('maps HTTP failures to normalised error kinds', async () => {
    const cases: [number, string][] = [
      [429, 'RateLimited'],
      [503, 'ProviderUnavailable'],
      [504, 'Timeout'],
      [400, 'BadRequest'],
    ];
    for (const [status, kind] of cases) {
      const m = new OpenAICompatibleChatModel(
        { baseUrl: 'http://x', model: 'm' },
        fakeFetch(status, 'nope', { 'retry-after': '3' }).impl,
      );
      await expect(m.complete(req, opts)).rejects.toMatchObject({ kind });
    }
  });

  it('treats a reply cut off at max_tokens as invalid output, and connection failures as unavailable', async () => {
    const cut = new OpenAICompatibleChatModel(
      { baseUrl: 'http://x', model: 'm' },
      fakeFetch(200, { choices: [{ message: { content: '{"a"' }, finish_reason: 'length' }] }).impl,
    );
    await expect(cut.complete(req, opts)).rejects.toMatchObject({ kind: 'InvalidOutput' });
    const down = new OpenAICompatibleChatModel({ baseUrl: 'http://x', model: 'm' }, (async () => {
      throw new TypeError('fetch failed');
    }) as unknown as typeof fetch);
    await expect(down.complete(req, opts)).rejects.toMatchObject({ kind: 'ProviderUnavailable' });
  });
});

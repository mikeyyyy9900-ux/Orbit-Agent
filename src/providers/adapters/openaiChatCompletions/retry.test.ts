import { describe, expect, it, vi } from 'vitest';
import { OpenAiChatCompletionsLlm } from './llm';
import type { ModelDefinition, ProviderProfile } from '../../../shared/protocol';

const provider: ProviderProfile = {
  id: 'p', displayName: 'p', providerType: 'custom', protocol: 'openai-chat-completions',
  baseUrl: 'https://example.com/v1', authType: 'bearer', secretRef: 'orbit.provider.p.apiKey',
  customHeaderNames: [], enabled: true, createdAt: 1, updatedAt: 1,
};
const model: ModelDefinition = {
  id: 'm', providerId: 'p', displayName: 'm', remoteModelId: 'x', contextWindowTokens: 8000,
  maxOutputTokens: 1000, capabilities: {} as ModelDefinition['capabilities'], enabled: true, favourite: false, metadataSource: 'manual', createdAt: 1, updatedAt: 1,
};
function request(): Parameters<OpenAiChatCompletionsLlm['generateContentAsync']>[0] {
  return { model: model.remoteModelId, contents: [], config: {} } as never;
}
const okJson = () => new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }), { status: 200, headers: { 'content-type': 'application/json' } });
async function first(gen: AsyncGenerator<unknown>): Promise<unknown> { return (await gen.next()).value; }

describe('LLM retry', () => {
  it('retries transient 5xx then succeeds', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => { calls += 1; return calls === 1 ? new Response('boom', { status: 503 }) : okJson(); });
    const onRetry = vi.fn();
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, maxRetries: 2, onRetry });
    const result = await first(llm.generateContentAsync(request(), false)) as { content?: { parts?: Array<{ text?: string }> } };
    expect(result.content?.parts?.[0]?.text).toBe('ok');
    expect(calls).toBe(2);
    expect(onRetry).toHaveBeenCalledTimes(1);
  });

  it('does not retry non-transient 4xx', async () => {
    const fetchImpl = vi.fn(async () => new Response('bad', { status: 400 }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, maxRetries: 3 });
    await expect(first(llm.generateContentAsync(request(), false))).rejects.toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('stops after maxRetries on persistent transient failure', async () => {
    const fetchImpl = vi.fn(async () => new Response('boom', { status: 503 }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, maxRetries: 1 });
    await expect(first(llm.generateContentAsync(request(), false))).rejects.toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(2); // first + one retry
  });

  it('never retries cancellation', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn((_u: string, init?: RequestInit) => new Promise<Response>((_res, reject) => { init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError'))); }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, maxRetries: 3 });
    const pending = first(llm.generateContentAsync(request(), false, controller.signal));
    controller.abort();
    await expect(pending).rejects.toBeTruthy();
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('host budget denial on a retry stops immediately', async () => {
    let calls = 0;
    const fetchImpl = vi.fn(async () => { calls += 1; return new Response('boom', { status: 503 }); });
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, maxRetries: 5, canStartRequest: () => (calls >= 1 ? 'Maximum model requests exceeded.' : undefined) });
    await expect(first(llm.generateContentAsync(request(), false))).rejects.toMatchObject({ code: 'budget-exceeded' });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });
});

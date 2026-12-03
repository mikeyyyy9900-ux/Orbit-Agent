import { describe, expect, it, vi } from 'vitest';
import { OpenAiChatCompletionsLlm } from './llm';
import type { ModelDefinition, ProviderProfile } from '../../../shared/protocol';
import { ProviderError } from '../../../shared/errors';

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

async function first(gen: AsyncGenerator<unknown>): Promise<unknown> { return (await gen.next()).value; }

describe('cancellation and timeout are real', () => {
  it('rejects before any network call when host budget denies', async () => {
    const fetchImpl = vi.fn();
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, canStartRequest: () => 'Maximum model requests exceeded (1/1).' });
    await expect(first(llm.generateContentAsync(request()))).rejects.toMatchObject({ code: 'budget-exceeded' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('propagates an already-aborted signal without calling fetch', async () => {
    const fetchImpl = vi.fn();
    const controller = new AbortController();
    controller.abort();
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never });
    await expect(first(llm.generateContentAsync(request(), false, controller.signal))).rejects.toBeInstanceOf(ProviderError);
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('a run-level abort interrupts an in-flight request', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never });
    const pending = first(llm.generateContentAsync(request(), false, controller.signal));
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ProviderError);
  });

  it('modelTimeoutMs=0 disables only the per-request timeout, not cancellation', async () => {
    const controller = new AbortController();
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
      setTimeout(() => resolve(new Response(JSON.stringify({ choices: [{ message: { content: 'ok' } }] }), {
        status: 200, headers: { 'content-type': 'application/json' },
      })), 10);
    }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, modelTimeoutMs: 0 });
    await expect(first(llm.generateContentAsync(request(), false))).resolves.toBeTruthy();
    const pending = first(llm.generateContentAsync(request(), false, controller.signal));
    controller.abort();
    await expect(pending).rejects.toBeInstanceOf(ProviderError);
  });

  it('times out a hung provider request instead of waiting forever', async () => {
    const fetchImpl = vi.fn((_url: string, init?: RequestInit) => new Promise<Response>((_resolve, reject) => {
      init?.signal?.addEventListener('abort', () => reject(new DOMException('Aborted', 'AbortError')));
    }));
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey: 'k', fetchImpl: fetchImpl as never, modelTimeoutMs: 10 });
    await expect(first(llm.generateContentAsync(request()))).rejects.toMatchObject({ category: 'timeout' });
  });
});

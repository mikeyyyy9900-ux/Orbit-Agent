import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPABILITIES, emptyConfig, type ProviderProfile } from '../shared/protocol';
import { ConfigStore } from './configStore';

function memento(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => { values.set(key, value); },
  };
}

describe('ConfigStore legacy discovery migration', () => {
  it('promotes discovery-inferred unsupported tool/stream capabilities to unknown', () => {
    const config = emptyConfig();
    config.providers.push({
      id: 'provider-1',
      displayName: 'Mock',
      providerType: 'custom',
      protocol: 'openai-chat-completions',
      baseUrl: 'https://mock.local/v1',
      authType: 'none',
      secretRef: 'orbit.provider.provider-1.apiKey',
      customHeaderNames: [],
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    } satisfies ProviderProfile);
    config.models.push({
      id: 'model-1',
      providerId: 'provider-1',
      displayName: 'Old discovery',
      remoteModelId: 'old-model',
      contextWindowTokens: 32_000,
      maxOutputTokens: 2_000,
      capabilities: { ...DEFAULT_CAPABILITIES, toolCalling: 'unsupported', streaming: 'unsupported' },
      enabled: true,
      favourite: false,
      metadataSource: 'provider-discovery',
      createdAt: 0,
      updatedAt: 0,
    });
    const store = new ConfigStore(memento({ 'orbit.config.v1': config }) as never);
    const loaded = store.load();
    expect(loaded.models[0].capabilities.toolCalling).toBe('unknown');
    expect(loaded.models[0].capabilities.streaming).toBe('unknown');
  });

  it('preserves a manual unsupported capability', () => {
    const config = emptyConfig();
    config.providers.push({
      id: 'provider-1',
      displayName: 'Mock',
      providerType: 'custom',
      protocol: 'openai-chat-completions',
      baseUrl: 'https://mock.local/v1',
      authType: 'none',
      secretRef: 'orbit.provider.provider-1.apiKey',
      customHeaderNames: [],
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    } satisfies ProviderProfile);
    config.models.push({
      id: 'model-2',
      providerId: 'provider-1',
      displayName: 'Manual',
      remoteModelId: 'manual-model',
      contextWindowTokens: 32_000,
      maxOutputTokens: 2_000,
      capabilities: { ...DEFAULT_CAPABILITIES, toolCalling: 'unsupported' },
      enabled: true,
      favourite: false,
      metadataSource: 'manual',
      createdAt: 0,
      updatedAt: 0,
    });
    const store = new ConfigStore(memento({ 'orbit.config.v1': config }) as never);
    expect(store.load().models[0].capabilities.toolCalling).toBe('unsupported');
  });
});

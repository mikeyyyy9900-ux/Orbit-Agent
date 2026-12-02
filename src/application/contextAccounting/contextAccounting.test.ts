import { describe, expect, it } from 'vitest';
import { DEFAULT_CAPABILITIES, type ModelDefinition, type ProviderProfile } from '../../shared/protocol';
import { buildSystemPrompt, PROMPT_SPLIT_MARKER } from '../../adk/prompts';
import { extractDelta } from '../../providers/adapters/openaiChatCompletions/sse';
import { ContextAccountingService } from './ContextAccountingService';
import { ContextBudgetManager } from './ContextBudgetManager';
import { PromptCacheRegistry } from './PromptCacheRegistry';
import { PromptFingerprintingService } from './PromptFingerprintingService';
import { normalizeProviderUsage } from './usageNormalizer';
import type { ContextUsageRecord } from './types';

function model(overrides: Partial<ModelDefinition> = {}): ModelDefinition {
  return {
    id: 'm1', providerId: 'p1', displayName: 'Test', remoteModelId: 'gpt-4o-mini',
    contextWindowTokens: 128_000, maxOutputTokens: 4_000, capabilities: { ...DEFAULT_CAPABILITIES },
    enabled: true, favourite: false, metadataSource: 'manual', createdAt: 1, updatedAt: 1, ...overrides,
  };
}
function provider(overrides: Partial<ProviderProfile> = {}): ProviderProfile {
  return {
    id: 'p1', displayName: 'OpenAI', providerType: 'openai', protocol: 'openai-chat-completions',
    baseUrl: 'https://api.openai.com/v1', authType: 'bearer', secretRef: 'orbit.provider.p1.apiKey',
    customHeaderNames: [], enabled: true, createdAt: 1, updatedAt: 1, ...overrides,
  };
}
function capability(providerProfile = provider(), m = model()) { return new PromptCacheRegistry().resolve(providerProfile, m); }
function base(record: Partial<ContextUsageRecord> = {}): ContextUsageRecord {
  return {
    requestId: 'r1', conversationId: 'c1', sessionId: 's1', executionId: 'e1', providerId: 'p1', modelId: 'm1', protocol: 'openai-chat-completions',
    mode: 'agent', agentId: 'main', timestamp: 1, usageSource: 'reported', cacheStatus: 'unknown',
    completionStatus: 'completed', promptStructureVersion: 2, ...record,
  };
}

describe('context accounting', () => {
  it('normalizes reported OpenAI usage with cached tokens and preserves raw metadata', () => {
    const usage = normalizeProviderUsage({
      raw: { prompt_tokens: 10_000, completion_tokens: 500, total_tokens: 10_500, prompt_tokens_details: { cached_tokens: 8_000, cache_creation_input_tokens: 0 } },
      provider: provider(), model: model(), capability: capability(), requestId: 'r1', contextWindowTokens: 128_000,
    });
    expect(usage.source).toBe('reported');
    expect(usage.inputTokens).toBe(10_000);
    expect(usage.cachedInputTokens).toBe(8_000);
    expect(usage.uncachedInputTokens).toBe(2_000);
    expect(usage.cacheStatus).toBe('hit');
    expect(usage.raw?.prompt_tokens).toBe(10_000);
  });

  it('does not treat missing usage as zero', () => {
    const usage = normalizeProviderUsage({ raw: undefined, provider: provider(), model: model(), requestId: 'r2' });
    expect(usage.source).toBe('unavailable');
    expect(usage.inputTokens).toBeUndefined();
    expect(usage.totalTokens).toBeUndefined();
  });

  it('distinguishes estimated usage', () => {
    const usage = normalizeProviderUsage({ raw: undefined, provider: provider(), model: model(), requestId: 'r3', estimatedInputTokens: 123 });
    expect(usage.source).toBe('estimated');
  });

  it('calculates budgets from actual model window and reports unknown capacity', () => {
    const manager = new ContextBudgetManager();
    const known = manager.calculate(model(), 50_000, 0.15);
    expect(known.known).toBe(true);
    expect(known.contextWindowTokens).toBe(128_000);
    expect(known.level).toBe('normal');
    expect(manager.calculate(undefined, 100, 0.15).level).toBe('unknown');
    manager.updateThresholds({ warning: 0.2 });
    expect(manager.calculate(model(), 30_000, 0.15).level).toBe('warning');
  });

  it('deduplicates usage records by request id and aggregates parent/child once', () => {
    const service = new ContextAccountingService();
    const reported = normalizeProviderUsage({ raw: { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 }, provider: provider(), model: model(), requestId: 'main-1', capability: capability() });
    service.record(reported, base({ requestId: 'main-1', agentId: 'main' }));
    service.record({ ...reported, totalTokens: 130 }, base({ requestId: 'main-1', agentId: 'main' }));
    const child = normalizeProviderUsage({ raw: { prompt_tokens: 40, completion_tokens: 10, total_tokens: 50 }, provider: provider(), model: model(), requestId: 'sub-1', capability: capability() });
    service.record(child, base({ requestId: 'sub-1', executionId: 'sub-e1', parentExecutionId: 'e1', agentId: 'EXPLORER:sub' }));
    const snap = service.snapshot({ conversationId: 'c1', executionId: 'e1' });
    expect(snap.records).toHaveLength(2);
    expect(snap.execution.totalTokens).toBe(180);
    expect(snap.byAgent['main'].requests).toBe(1);
    expect(snap.byAgent['EXPLORER:sub'].requests).toBe(1);
    expect(snap.cacheHitRate).toBeUndefined();
  });

  it('computes cache hit rates from normalized metadata', () => {
    const service = new ContextAccountingService();
    for (let i = 0; i < 2; i += 1) {
      const usage = normalizeProviderUsage({
        raw: { prompt_tokens: 1_000, completion_tokens: 100, total_tokens: 1_100, prompt_tokens_details: { cached_tokens: 700 } },
        provider: provider(), model: model(), capability: capability(), requestId: `cache-${i}`,
      });
      service.record(usage, base({ requestId: `cache-${i}` }));
    }
    const snap = service.snapshot();
    expect(snap.cacheHitRate).toBeCloseTo(0.7);
    expect(snap.requestCacheHitRate).toBe(1);
    expect(snap.cacheStatus).toBe('hit');
  });
});

describe('prompt caching capabilities', () => {
  it('reports OpenAI automatic prefix caching and unknown for compatible third parties', () => {
    expect(capability().support).toBe('supported');
    expect(capability().strategy).toBe('automatic-prefix');
    const custom = provider({ providerType: 'custom', baseUrl: 'https://gateway.example.com/v1' });
    expect(capability(custom, model({ remoteModelId: 'gpt-4o' })).support).toBe('unknown');
  });

  it('only enables explicit cache key when provider config requests it', () => {
    const configured = provider({ caching: { support: 'supported', strategy: 'explicit', promptCacheKey: true, includeStreamUsage: true } });
    expect(capability(configured).promptCacheKey).toBe(true);
    expect(capability().promptCacheKey).toBe(false);
  });

  it('extracts cached tokens from streaming usage chunks', () => {
    const delta = extractDelta({ usage: { prompt_tokens: 900, completion_tokens: 30, total_tokens: 930, prompt_tokens_details: { cached_tokens: 600 } } });
    expect(delta.usage?.cachedInputTokens).toBe(600);
  });

  it('reconciles pre-existing capabilities.promptCaching with explicit model.promptCaching', () => {
    const custom = provider({ providerType: 'custom', baseUrl: 'https://gateway.example.com/v1' });
    // capability-only supported on a third-party provider
    expect(capability(custom, model({ capabilities: { ...DEFAULT_CAPABILITIES, promptCaching: 'supported' } })).support).toBe('supported');
    // capability-only unsupported
    expect(capability(custom, model({ capabilities: { ...DEFAULT_CAPABILITIES, promptCaching: 'unsupported' } })).support).toBe('unsupported');
    // explicit model-level supported + capability unknown
    expect(capability(custom, model({ promptCaching: 'supported' })).support).toBe('supported');
    // explicit model-level unsupported + capability supported -> conflicting evidence, not confirmed
    expect(
      capability(custom, model({ promptCaching: 'unsupported', capabilities: { ...DEFAULT_CAPABILITIES, promptCaching: 'supported' } })).support,
    ).toBe('unknown');
    // conflicting evidence must not fall through to adapter-known OpenAI inference
    expect(
      capability(provider(), model({ promptCaching: 'unsupported', capabilities: { ...DEFAULT_CAPABILITIES, promptCaching: 'supported' } })).support,
    ).toBe('unknown');
  });

  it('treats model-level unknown as no evidence and does not block adapter-known inference', () => {
    // explicit unknown + capability unknown on official OpenAI known family -> adapter-known supported
    const m = model({ promptCaching: 'unknown', remoteModelId: 'gpt-4o' });
    expect(capability(provider(), m).support).toBe('supported');
    expect(capability(provider(), m).source).toBe('adapter-known');
    // model-level unsupported still blocks adapter-known inference
    expect(capability(provider(), model({ promptCaching: 'unsupported', remoteModelId: 'gpt-4o' })).support).toBe('unsupported');
    // unknown third-party provider stays unknown
    const custom = provider({ providerType: 'custom', baseUrl: 'https://gateway.example.com/v1' });
    expect(capability(custom, model({ remoteModelId: 'gpt-4o' })).support).toBe('unknown');
  });

  it('keeps provider-level caching configuration highest precedence and notes conflicts', () => {
    const configured = provider({
      providerType: 'custom',
      baseUrl: 'https://gateway.example.com/v1',
      caching: { support: 'supported', strategy: 'explicit' },
    });
    const result = capability(configured, model({ promptCaching: 'unsupported' }));
    expect(result.support).toBe('supported');
    expect(result.source).toBe('provider-configured');
    expect(result.notes.some((note) => note.includes('takes precedence'))).toBe(true);
    // provider-level unsupported blocks model-level supported
    const disabled = provider({ caching: { support: 'unsupported' } });
    expect(capability(disabled, model({ promptCaching: 'supported' })).support).toBe('unsupported');
  });
});

describe('prompt prefix stability', () => {
  const context = {
    mode: 'agent' as const,
    workspace: { name: 'w', root: 'D:\\repo', platform: 'win32', trusted: true, restrictedMode: false, isRemote: false },
    approvalMode: 'review' as const,
    model: model(),
    provider: provider(),
    enableTerminal: true,
    enableNetworkTools: false,
    memoryFacts: ['fact'],
    workspaceContext: 'workspace context',
  };

  it('keeps stable prefix unchanged when dynamic context changes', () => {
    const first = buildSystemPrompt({ ...context, workspaceContext: 'A' });
    const second = buildSystemPrompt({ ...context, workspaceContext: 'B' });
    expect(first).toContain(PROMPT_SPLIT_MARKER);
    expect(first.split(PROMPT_SPLIT_MARKER)[0]).toBe(second.split(PROMPT_SPLIT_MARKER)[0]);
  });

  it('changes fingerprint when tool schemas change', () => {
    const service = new PromptFingerprintingService();
    const a = service.fingerprint('stable', 'dynamic', ['a']);
    const b = service.fingerprint('stable', 'dynamic', ['b']);
    expect(a.fingerprint).not.toBe(b.fingerprint);
    expect(service.invalidationReason(a.fingerprint, b.fingerprint)).toBe('prompt-prefix-changed');
  });
});

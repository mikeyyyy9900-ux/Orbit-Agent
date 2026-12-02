import type { ModelDefinition, ProviderProfile, TriState } from '../../shared/protocol';
import type { PromptCacheCapability } from './types';

/** Known official OpenAI families with automatic prefix caching. Unknown for compatible third parties. */
const OPENAI_AUTOMATIC_PREFIX = /^(gpt-4o|gpt-4\.1|gpt-5|o1|o3|o4|chatgpt-4o)/i;

/** A model-level signal contributes evidence only when it is an explicit supported/unsupported value. */
interface ModelCachingSignal {
  field: 'model.promptCaching' | 'model.capabilities.promptCaching';
  value: TriState;
}

/** Merged model-level caching evidence; `conflict` means sources disagree and support is not confirmed. */
interface MergedModelCaching {
  support: TriState;
  conflict: boolean;
  signals: ModelCachingSignal[];
}

function isTriState(value: unknown): value is TriState {
  return value === 'supported' || value === 'unsupported' || value === 'unknown';
}

/**
 * Reconcile the pre-existing `model.capabilities.promptCaching` tri-state with the
 * explicit `model.promptCaching` field. Both are trusted model-level evidence:
 * explicit non-unknown values are combined, `unknown`/unset contributes nothing,
 * and conflicting supported/unsupported signals degrade to `unknown` (never a
 * confirmed cache). No provider-native flags are invented from model evidence.
 */
function reconcileModelCaching(model: ModelDefinition): MergedModelCaching {
  const signals: ModelCachingSignal[] = [];
  if (isTriState(model.promptCaching)) {
    signals.push({ field: 'model.promptCaching', value: model.promptCaching });
  }
  const capability = model.capabilities?.promptCaching;
  if (isTriState(capability)) {
    signals.push({ field: 'model.capabilities.promptCaching', value: capability });
  }

  const meaningful = signals.filter((signal) => signal.value !== 'unknown');
  const supported = meaningful.some((signal) => signal.value === 'supported');
  const unsupported = meaningful.some((signal) => signal.value === 'unsupported');
  if (supported && unsupported) return { support: 'unknown', conflict: true, signals };
  if (supported) return { support: 'supported', conflict: false, signals };
  if (unsupported) return { support: 'unsupported', conflict: false, signals };
  return { support: 'unknown', conflict: false, signals };
}

function signalSummary(signals: ModelCachingSignal[]): string {
  return signals
    .filter((signal) => signal.value !== 'unknown')
    .map((signal) => `${signal.field}=${signal.value}`)
    .join(', ');
}

export class PromptCacheRegistry {
  resolve(provider: ProviderProfile, model: ModelDefinition): PromptCacheCapability {
    const base: PromptCacheCapability = {
      providerId: provider.id,
      modelId: model.id,
      protocol: provider.protocol,
      support: 'unknown',
      strategy: 'unknown',
      includeStreamUsage: false,
      promptCacheKey: false,
      source: 'unknown',
      notes: [],
    };

    const modelCaching = reconcileModelCaching(model);

    // 1. Provider-level explicit configuration is the strongest trusted evidence.
    if (provider.caching?.support) {
      base.support = provider.caching.support;
      base.strategy = provider.caching.strategy ?? (provider.caching.support === 'supported' ? 'explicit' : 'none');
      base.includeStreamUsage = provider.caching.includeStreamUsage === true;
      base.promptCacheKey = provider.caching.promptCacheKey === true;
      base.minCacheableTokens = provider.caching.minCacheableTokens;
      base.ttlSeconds = provider.caching.ttlSeconds;
      base.source = 'provider-configured';
      base.notes.push('Provider-specific prompt-cache configuration.');
      if (modelCaching.conflict) {
        base.notes.push('Conflicting model-level prompt-cache signals exist but provider-level configuration takes precedence.');
      } else if (modelCaching.support !== 'unknown' && modelCaching.support !== provider.caching.support) {
        base.notes.push(
          `Model-level prompt-cache evidence (${signalSummary(modelCaching.signals)}) disagrees; provider-level configuration takes precedence.`,
        );
      }
      return base;
    }

    // 2. Model-level reconciliation: `model.promptCaching` + `model.capabilities.promptCaching`.
    if (modelCaching.support === 'supported') {
      base.support = 'supported';
      base.strategy = 'automatic-prefix';
      base.source = 'model-configured';
      base.notes.push(`Model-level prompt-cache support confirmed (${signalSummary(modelCaching.signals)}); cache hits are still reported only from provider usage metadata.`);
      return base;
    }
    if (modelCaching.support === 'unsupported') {
      base.support = 'unsupported';
      base.strategy = 'none';
      base.source = 'model-configured';
      base.notes.push(`Model-level prompt caching disabled (${signalSummary(modelCaching.signals)}).`);
      return base;
    }
    if (modelCaching.conflict) {
      // Conflicting model-level evidence must not fall through to inference; support is not confirmed.
      base.support = 'unknown';
      base.strategy = 'unknown';
      base.source = 'model-configured';
      base.notes.push(
        `Conflicting model-level prompt-cache signals (${signalSummary(modelCaching.signals)}); support is not confirmed.`,
      );
      return base;
    }

    // 3. Adapter-known inference for official OpenAI providers with known automatic-prefix families.
    // Model-level `unknown`/unset contributes no evidence and does not block this inference.
    if (provider.providerType === 'openai' && OPENAI_AUTOMATIC_PREFIX.test(model.remoteModelId)) {
      base.support = 'supported';
      base.strategy = 'automatic-prefix';
      base.includeStreamUsage = true;
      base.minCacheableTokens = 1024;
      base.source = 'adapter-known';
      base.notes.push('Automatic prefix caching reported by provider usage metadata; no request-side cache fields are sent.');
      return base;
    }

    base.notes.push('No trusted evidence of prompt caching for this provider/model; cache hits are never assumed.');
    return base;
  }
}

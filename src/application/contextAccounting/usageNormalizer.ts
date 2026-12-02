import type { CacheStatus, ModelDefinition, ProviderProfile, TokenUsage, UsageSource } from '../../shared/protocol';
import { redactSecrets } from '../../security/redaction';
import type { PromptCacheCapability } from './types';

export interface UsageInput {
  raw?: unknown;
  provider: ProviderProfile;
  model: ModelDefinition;
  capability?: PromptCacheCapability;
  requestId: string;
  estimatedInputTokens?: number;
  completionStatus?: TokenUsage['completionStatus'];
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  contextUtilization?: number;
  durationMs?: number;
}

/** Provider-specific fields -> one normalized usage record. Missing fields stay undefined. */
export function normalizeProviderUsage(input: UsageInput): TokenUsage {
  const raw = sanitizeRaw(input.raw);
  const providerId = input.provider.id;
  const modelId = input.model.id;
  const protocol = input.provider.protocol;
  const fields = extractFields(providerId, modelId, protocol, raw);

  const inputTokens = firstNumber(fields.inputTokens) ?? firstNumber(fields.promptTokens);
  const outputTokens = firstNumber(fields.outputTokens) ?? firstNumber(fields.completionTokens) ?? firstNumber(fields.candidatesTokens);
  const totalTokens = firstNumber(fields.totalTokens);
  const cachedInputTokens = firstNumber(fields.cachedInputTokens);
  const cacheCreationTokens = firstNumber(fields.cacheCreationTokens);
  const reasoningTokens = firstNumber(fields.reasoningTokens);
  const anyReported = inputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined;
  const complete = inputTokens !== undefined && outputTokens !== undefined && totalTokens !== undefined;

  let source: UsageSource = anyReported ? (complete ? 'reported' : 'partial') : 'unavailable';
  if (!anyReported && input.estimatedInputTokens !== undefined) source = 'estimated';

  let cacheStatus: CacheStatus = 'unknown';
  if (cachedInputTokens !== undefined && cachedInputTokens > 0) cacheStatus = 'hit';
  else if (cacheCreationTokens !== undefined && cacheCreationTokens > 0) cacheStatus = 'write';
  else if (input.capability?.support === 'unsupported' || input.capability?.strategy === 'none') cacheStatus = 'unsupported';
  else if (input.capability?.support === 'supported' && cachedInputTokens === 0) cacheStatus = 'miss';

  const uncachedInputTokens = cachedInputTokens !== undefined && inputTokens !== undefined
    ? Math.max(0, inputTokens - cachedInputTokens)
    : undefined;

  return {
    inputTokens,
    outputTokens,
    totalTokens: totalTokens ?? (inputTokens !== undefined && outputTokens !== undefined ? inputTokens + outputTokens : undefined),
    estimated: source === 'estimated' || source === 'partial',
    source,
    requestId: input.requestId,
    providerId,
    modelId,
    cachedInputTokens,
    uncachedInputTokens,
    cacheCreationTokens,
    reasoningTokens,
    contextWindowTokens: input.contextWindowTokens,
    contextUtilization: input.contextUtilization,
    cacheStatus,
    completionStatus: input.completionStatus ?? 'completed',
    raw: Object.keys(raw).length > 0 ? raw : undefined,
  };
}

export type UsageRecordBase = Partial<import('./types').ContextUsageRecord> & Pick<import('./types').ContextUsageRecord,
  'requestId' | 'conversationId' | 'sessionId' | 'executionId' | 'protocol' | 'mode' | 'agentId' | 'timestamp' | 'promptStructureVersion'>;

export function usageToRecord(usage: TokenUsage, base: UsageRecordBase): import('./types').ContextUsageRecord {
  return {
    ...base,
    requestId: usage.requestId ?? base.requestId,
    providerId: usage.providerId ?? base.providerId ?? '',
    modelId: usage.modelId ?? base.modelId ?? '',
    protocol: base.protocol,
    timestamp: base.timestamp,
    estimatedInputTokens: base.estimatedInputTokens,
    reportedInputTokens: usage.inputTokens,
    uncachedInputTokens: usage.uncachedInputTokens,
    cachedInputTokens: usage.cachedInputTokens,
    cacheCreationTokens: usage.cacheCreationTokens,
    outputTokens: usage.outputTokens,
    reasoningTokens: usage.reasoningTokens,
    totalTokens: usage.totalTokens,
    contextWindowTokens: usage.contextWindowTokens ?? base.contextWindowTokens,
    maxOutputTokens: base.maxOutputTokens,
    contextUtilization: usage.contextUtilization ?? base.contextUtilization,
    usageSource: usage.source ?? (usage.estimated ? 'estimated' : 'unavailable'),
    cacheStatus: usage.cacheStatus ?? 'unknown',
    completionStatus: usage.completionStatus ?? 'completed',
    raw: usage.raw,
    prefixFingerprint: base.prefixFingerprint,
    previousPrefixFingerprint: base.previousPrefixFingerprint,
    prefixTokens: base.prefixTokens,
    promptStructureVersion: base.promptStructureVersion,
    toolSchemaVersion: base.toolSchemaVersion,
    cacheInvalidationReason: base.cacheInvalidationReason,
    durationMs: base.durationMs,
  };
}

interface UsageFields {
  inputTokens?: unknown; promptTokens?: unknown; outputTokens?: unknown; completionTokens?: unknown;
  candidatesTokens?: unknown; totalTokens?: unknown; cachedInputTokens?: unknown;
  cacheCreationTokens?: unknown; reasoningTokens?: unknown;
}

function extractFields(providerId: string, modelId: string, protocol: string, raw: Record<string, unknown>): UsageFields {
  const usage = (raw.usage ?? raw) as Record<string, unknown>;
  const details = (usage.prompt_tokens_details ?? usage.input_tokens_details ?? usage.cached_tokens_details ?? {}) as Record<string, unknown>;
  // OpenAI Chat Completions / Responses.
  const openai: UsageFields = {
    promptTokens: usage.prompt_tokens ?? usage.input_tokens,
    completionTokens: usage.completion_tokens ?? usage.output_tokens,
    totalTokens: usage.total_tokens,
    cachedInputTokens: details.cached_tokens ?? details.cached_tokens ?? usage.cached_tokens,
    cacheCreationTokens: details.cache_creation_input_tokens ?? usage.cache_creation_input_tokens,
    reasoningTokens: usage.reasoning_tokens ?? details.reasoning_tokens,
  };
  // Anthropic Messages API. Preserve its semantics; cached tokens are separate from fresh input.
  const anthropic = /claude|anthropic/i.test(`${providerId} ${modelId}`);
  if (anthropic) {
    const input = firstNumber(usage.input_tokens);
    const cacheRead = firstNumber(usage.cache_read_input_tokens);
    const cacheWrite = firstNumber(usage.cache_creation_input_tokens);
    return {
      inputTokens: input,
      outputTokens: usage.output_tokens,
      totalTokens: usage.total_tokens ?? (input !== undefined && firstNumber(usage.output_tokens) !== undefined ? input + Number(usage.output_tokens) : undefined),
      cachedInputTokens: cacheRead,
      cacheCreationTokens: cacheWrite,
    };
  }
  // Gemini / Google ADK usage metadata.
  const gemini = /gemini|google/i.test(`${providerId} ${modelId}`);
  if (gemini) {
    return {
      inputTokens: usage.promptTokenCount ?? usage.prompt_token_count,
      outputTokens: usage.candidatesTokenCount ?? usage.candidates_token_count,
      totalTokens: usage.totalTokenCount ?? usage.total_token_count,
      cachedInputTokens: usage.cachedContentTokenCount ?? usage.cached_content_token_count,
    };
  }
  void protocol;
  return openai;
}

function firstNumber(...values: unknown[]): number | undefined {
  for (const value of values) if (typeof value === 'number' && Number.isFinite(value)) return value;
  return undefined;
}

function sanitizeRaw(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object') return {};
  try {
    const cleaned = JSON.parse(redactSecrets(JSON.stringify(value))) as Record<string, unknown>;
    return cleaned && typeof cleaned === 'object' ? cleaned : {};
  } catch { return {}; }
}

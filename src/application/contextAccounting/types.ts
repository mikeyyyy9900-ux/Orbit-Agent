import type { CacheStatus, Mode, RequestCompletionStatus, UsageSource } from '../../shared/protocol';

export interface ContextUsageRecord {
  requestId: string;
  conversationId: string;
  sessionId: string;
  executionId: string;
  parentExecutionId?: string;
  providerId: string;
  modelId: string;
  protocol: string;
  mode: Mode;
  agentId: string;
  timestamp: number;
  estimatedInputTokens?: number;
  reportedInputTokens?: number;
  uncachedInputTokens?: number;
  cachedInputTokens?: number;
  cacheCreationTokens?: number;
  outputTokens?: number;
  reasoningTokens?: number;
  totalTokens?: number;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  contextUtilization?: number;
  usageSource: UsageSource;
  cacheStatus: CacheStatus;
  completionStatus: RequestCompletionStatus;
  raw?: Record<string, unknown>;
  prefixFingerprint?: string;
  previousPrefixFingerprint?: string;
  prefixTokens?: number;
  promptStructureVersion: number;
  toolSchemaVersion?: string;
  cacheInvalidationReason?: string;
  durationMs?: number;
}

export interface ContextTotals {
  estimatedInputTokens: number;
  reportedInputTokens: number;
  uncachedInputTokens: number;
  cachedInputTokens: number;
  cacheCreationTokens: number;
  outputTokens: number;
  reasoningTokens: number;
  totalTokens: number;
  requests: number;
}

export interface ContextSnapshotView {
  current: ContextTotals;
  conversation: ContextTotals;
  execution: ContextTotals;
  byAgent: Record<string, ContextTotals>;
  byModel: Record<string, ContextTotals>;
  byProvider: Record<string, ContextTotals>;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  utilization?: number;
  remainingInputTokens?: number;
  usageSource: UsageSource;
  cacheStatus: CacheStatus;
  cacheHitRate?: number;
  requestCacheHitRate?: number;
  records: ContextUsageRecord[];
  warnings: string[];
}

export interface PromptCacheCapability {
  providerId: string;
  modelId: string;
  protocol: string;
  support: 'supported' | 'unsupported' | 'unknown';
  strategy: 'automatic-prefix' | 'explicit' | 'none' | 'unknown';
  includeStreamUsage: boolean;
  promptCacheKey: boolean;
  minCacheableTokens?: number;
  ttlSeconds?: number;
  source: 'user-configured' | 'provider-configured' | 'model-configured' | 'adapter-known' | 'unknown';
  notes: string[];
}

export interface PrefixFingerprint {
  fingerprint: string;
  tokens: number;
  structureVersion: number;
  toolSchemaVersion: string;
  stableLength: number;
  dynamicLength: number;
}

export interface ContextBudgetThresholds {
  warning: number;
  pressure: number;
  critical: number;
}

import type { TokenUsage } from '../../shared/protocol';
import type { ContextSnapshotView, ContextTotals, ContextUsageRecord, PromptCacheCapability } from './types';
import { usageToRecord, type UsageRecordBase } from './usageNormalizer';

const MAX_RECORDS = 2000;

/** Single authoritative store for all model invocations, including subagents. */
export class ContextAccountingService {
  private readonly records = new Map<string, ContextUsageRecord>();
  private readonly capabilities = new Map<string, PromptCacheCapability>();
  private lastPrefix?: string;

  registerCapability(capability: PromptCacheCapability): void { this.capabilities.set(`${capability.providerId}:${capability.modelId}`, capability); }

  getCapability(providerId: string, modelId: string): PromptCacheCapability | undefined { return this.capabilities.get(`${providerId}:${modelId}`); }

  record(usage: TokenUsage, base: UsageRecordBase): ContextUsageRecord {
    const record = usageToRecord(usage, base);
    this.records.set(record.requestId, record);
    if (record.prefixFingerprint) this.lastPrefix = record.prefixFingerprint;
    if (this.records.size > MAX_RECORDS) {
      const oldest = [...this.records.values()].sort((a, b) => a.timestamp - b.timestamp).slice(0, this.records.size - MAX_RECORDS);
      for (const item of oldest) this.records.delete(item.requestId);
    }
    return record;
  }

  snapshot(options: { conversationId?: string; executionId?: string; currentTokens?: number; modelContextWindow?: number; maxOutputTokens?: number; warnings?: string[] } = {}): ContextSnapshotView {
    const all = [...this.records.values()].sort((a, b) => a.timestamp - b.timestamp);
    const scoped = all.filter((record) =>
      (!options.conversationId || record.conversationId === options.conversationId) &&
      (!options.executionId || record.executionId === options.executionId || record.parentExecutionId === options.executionId));
    const current = scoped.filter((record) => !options.executionId || record.executionId === options.executionId || record.parentExecutionId === options.executionId).slice(-20);
    const conversation = scoped.filter((record) => record.conversationId === options.conversationId || !options.conversationId);
    const execution = scoped.filter((record) => options.executionId ? record.executionId === options.executionId || record.parentExecutionId === options.executionId : true);

    const latest = scoped.at(-1);
    const cached = sum(conversation, (record) => record.cachedInputTokens);
    const uncached = sum(conversation, (record) => record.uncachedInputTokens);
    const eligible = cached + uncached;
    const hitRequests = conversation.filter((record) => record.cacheStatus === 'hit').length;
    const capacity = options.modelContextWindow ?? latest?.contextWindowTokens;
    const currentTokens = options.currentTokens ??
      (latest?.contextUtilization !== undefined && capacity ? Math.round(latest.contextUtilization * capacity) : undefined);
    return {
      current: total(current),
      conversation: total(conversation),
      execution: total(execution),
      byAgent: groupBy(conversation, (record) => record.agentId),
      byModel: groupBy(conversation, (record) => `${record.providerId}/${record.modelId}`),
      byProvider: groupBy(conversation, (record) => record.providerId),
      contextWindowTokens: capacity,
      maxOutputTokens: options.maxOutputTokens ?? latest?.maxOutputTokens,
      utilization: capacity && currentTokens !== undefined ? currentTokens / capacity : latest?.contextUtilization,
      remainingInputTokens: capacity && currentTokens !== undefined ? Math.max(0, capacity - currentTokens) : undefined,
      usageSource: dominantSource(conversation),
      cacheStatus: dominantCacheStatus(conversation),
      cacheHitRate: eligible > 0 ? cached / eligible : undefined,
      requestCacheHitRate: conversation.length > 0 ? hitRequests / conversation.length : undefined,
      records: scoped.slice(-200),
      warnings: options.warnings ?? [],
    };
  }

  clearConversation(conversationId: string): void { for (const record of [...this.records.values()]) if (record.conversationId === conversationId) this.records.delete(record.requestId); }
  clear(): void { this.records.clear(); this.capabilities.clear(); this.lastPrefix = undefined; }
  get lastPrefixFingerprint(): string | undefined { return this.lastPrefix; }
}

function zero(): ContextTotals { return { estimatedInputTokens: 0, reportedInputTokens: 0, uncachedInputTokens: 0, cachedInputTokens: 0, cacheCreationTokens: 0, outputTokens: 0, reasoningTokens: 0, totalTokens: 0, requests: 0 }; }
function sum(records: ContextUsageRecord[], get: (record: ContextUsageRecord) => number | undefined): number { return records.reduce((total, record) => total + (get(record) ?? 0), 0); }
function total(records: ContextUsageRecord[]): ContextTotals {
  const result = zero();
  result.requests = records.length;
  result.estimatedInputTokens = sum(records, (record) => record.estimatedInputTokens);
  result.reportedInputTokens = sum(records, (record) => record.reportedInputTokens);
  result.uncachedInputTokens = sum(records, (record) => record.uncachedInputTokens);
  result.cachedInputTokens = sum(records, (record) => record.cachedInputTokens);
  result.cacheCreationTokens = sum(records, (record) => record.cacheCreationTokens);
  result.outputTokens = sum(records, (record) => record.outputTokens);
  result.reasoningTokens = sum(records, (record) => record.reasoningTokens);
  result.totalTokens = sum(records, (record) => record.totalTokens);
  return result;
}
function groupBy(records: ContextUsageRecord[], key: (record: ContextUsageRecord) => string): Record<string, ContextTotals> {
  const out: Record<string, ContextTotals> = {};
  for (const record of records) { const k = key(record); out[k] = out[k] ?? zero(); const t = total([record]); for (const field of Object.keys(t) as Array<keyof ContextTotals>) (out[k][field] as number) += t[field] as number; }
  return out;
}
function dominantSource(records: ContextUsageRecord[]): 'reported' | 'estimated' | 'partial' | 'unavailable' {
  if (records.length === 0) return 'unavailable';
  if (records.every((record) => record.usageSource === 'reported')) return 'reported';
  if (records.some((record) => record.usageSource === 'reported')) return 'partial';
  if (records.some((record) => record.usageSource === 'estimated')) return 'estimated';
  return 'unavailable';
}
function dominantCacheStatus(records: ContextUsageRecord[]): 'hit' | 'write' | 'miss' | 'unsupported' | 'unknown' {
  if (records.some((record) => record.cacheStatus === 'hit')) return 'hit';
  if (records.some((record) => record.cacheStatus === 'write')) return 'write';
  if (records.every((record) => record.cacheStatus === 'unsupported')) return 'unsupported';
  if (records.every((record) => record.cacheStatus === 'miss')) return 'miss';
  return 'unknown';
}

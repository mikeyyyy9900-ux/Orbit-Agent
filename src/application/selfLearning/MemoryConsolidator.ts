import type { ConsolidationReport, SelfLearningMemory } from './types';
import { normalizeText, stableId } from './sanitize';
import { ConfidenceEvaluator } from './ConfidenceEvaluator';
import { MemoryConflictResolutionEngine } from './MemoryConflictResolutionEngine';
import { SemanticSearchEngine } from './SemanticSearchEngine';

export class MemoryConsolidator {
  constructor(private readonly confidence = new ConfidenceEvaluator(), private readonly semantic = new SemanticSearchEngine()) {}

  async consolidate(memories: SelfLearningMemory[], dryRun = false, now = Date.now(), retentionMs?: number): Promise<{ memories: SelfLearningMemory[]; report: ConsolidationReport }> {
    const importantPreserved = memories.filter((item) => this.confidence.isImportant(item)).length;
    let preservedEvidence = 0;
    let duplicateGroupsMerged = 0;
    let memoriesConsolidated = 0;
    let outdatedRemoved = 0;
    let contradictionsFlagged = 0;

    // Group duplicates by canonical content + scope + kind. Preserve evidence/source ids.
    const groups = new Map<string, SelfLearningMemory[]>();
    for (const memory of memories) {
      const key = `${memory.kind}:${memory.scope.type}:${memory.scope.repositoryId ?? memory.scope.workspaceId ?? memory.scope.taskId ?? ''}:${canonicalContent(memory.content)}`;
      const list = groups.get(key) ?? []; list.push(memory); groups.set(key, list);
    }
    const output: SelfLearningMemory[] = [];
    for (const group of groups.values()) {
      if (group.length === 1) { output.push(this.applyExpiration(group[0], now)); continue; }
      // Semantic near-duplicate within same kind/scope when canonical differs slightly.
      const merged = mergeGroup(group, now);
      preservedEvidence += merged.evidence.length;
      duplicateGroupsMerged += 1;
      memoriesConsolidated += group.length - 1;
      output.push(merged);
    }

    // Semantic near-duplicates across remaining output (don't merge different scopes/projects).
    const semanticMerged: SelfLearningMemory[] = [];
    for (const memory of output) {
      const duplicate = semanticMerged.find((existing) =>
        existing.kind === memory.kind &&
        sameScope(existing.scope, memory.scope) &&
        normalizeText(existing.content) !== normalizeText(memory.content) &&
        tokenSimilarity(existing.content, memory.content) >= 0.85,
      );
      if (duplicate && !this.confidence.isImportant(memory) && !this.confidence.isImportant(duplicate)) {
        mergeInto(duplicate, memory, now); memoriesConsolidated += 1; preservedEvidence += memory.evidence.length;
      } else semanticMerged.push(memory);
    }

    const conflicts = new MemoryConflictResolutionEngine();
    for (const memory of semanticMerged) {
      if (conflicts.detect(memory, semanticMerged).length > 0) contradictionsFlagged += 1;
    }

    const filtered = semanticMerged.filter((memory) => {
      const expired = memory.expiresAt !== undefined && memory.expiresAt < now || (retentionMs !== undefined && memory.updatedAt + retentionMs < now && !memory.expiresAt);
      const obsolete = memory.verificationStatus === 'rejected';
      const outdated = memory.confidence <= 0.05 && !this.confidence.isImportant(memory);
      if ((expired || obsolete || outdated) && !this.confidence.isImportant(memory)) { outdatedRemoved += 1; return false; }
      return true;
    });

    const report: ConsolidationReport = { duplicateGroupsMerged, memoriesConsolidated, outdatedRemoved, contradictionsFlagged, preservedEvidence, importantPreserved, dryRun, timestamp: now };
    return { memories: dryRun ? memories : filtered, report };
  }

  /** Periodic scheduling support. */
  shouldConsolidate(lastConsolidatedAt: number | undefined, intervalMs: number, now = Date.now()): boolean { return !lastConsolidatedAt || now - lastConsolidatedAt >= intervalMs; }

  private applyExpiration(memory: SelfLearningMemory, now: number): SelfLearningMemory {
    if (memory.verificationStatus === 'unverified' && memory.confidenceDecayHalfLifeMs && !memory.expiresAt) {
      return { ...memory, expiresAt: now + memory.confidenceDecayHalfLifeMs * 4 };
    }
    return memory;
  }
}

function mergeGroup(group: SelfLearningMemory[], now: number): SelfLearningMemory {
  const sorted = [...group].sort((a, b) => authority(b) - authority(a) || b.updatedAt - a.updatedAt);
  const base = sorted[0];
  const merged: SelfLearningMemory = { ...base, id: stableId('mem', `merged:${group.map((item) => item.id).sort().join(':')}`), updatedAt: now };
  for (const item of sorted.slice(1)) mergeInto(merged, item, now);
  return merged;
}
function mergeInto(target: SelfLearningMemory, source: SelfLearningMemory, now: number): void {
  target.evidence = [...target.evidence, ...source.evidence].slice(0, 50);
  target.sourceMemoryIds = [...new Set([...(target.sourceMemoryIds ?? []), source.id, ...(source.sourceMemoryIds ?? [])])];
  target.relatedMemoryIds = [...new Set([...target.relatedMemoryIds, ...source.relatedMemoryIds])];
  target.versions = [...target.versions, ...source.versions].slice(-50);
  target.confidence = Math.max(target.confidence, source.confidence);
  target.importance = Math.max(target.importance, source.importance);
  target.updatedAt = now;
}
function authority(memory: SelfLearningMemory): number { return (memory.verificationStatus === 'explicit' ? 4 : memory.verificationStatus === 'verified' ? 3 : memory.verificationStatus === 'observed' ? 2 : 1) + memory.confidence; }
function canonicalContent(content: string): string { return normalizeText(content).replace(/\b(always|never|please|prefer|use)\b/g, '').trim(); }
function sameScope(a: SelfLearningMemory['scope'], b: SelfLearningMemory['scope']): boolean { return a.type === b.type && (a.repositoryId ?? a.workspaceId ?? a.taskId ?? '') === (b.repositoryId ?? b.workspaceId ?? b.taskId ?? ''); }
function tokenSimilarity(a: string, b: string): number { const ta = new Set(a.toLowerCase().split(/\W+/).filter(Boolean)); const tb = new Set(b.toLowerCase().split(/\W+/).filter(Boolean)); const inter = [...ta].filter((token) => tb.has(token)).length; return inter / Math.max(1, Math.max(ta.size, tb.size)); }

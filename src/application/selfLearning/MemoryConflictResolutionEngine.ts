import type { MemoryConflict, MemoryScope, MemorySourceClass, SelfLearningMemory } from './types';
import { normalizeText, stableId } from './sanitize';

const PRIORITY: Record<string, number> = {
  'current-explicit-user': 100,
  'explicit-developer': 95,
  'developer-approved-correction': 94,
  'explicit-project': 92,
  'explicit-workspace': 88,
  'explicit-global': 80,
  'verified-task-outcome': 70,
  'repeated-verified': 68,
  'project-config-evidence': 62,
  'single-observed': 45,
  'observed-coding-pattern': 42,
  'third-party-tool-output': 20,
  'external-documentation': 18,
  'untrusted-project-file': 10,
  'agent-inference': 5,
};
const TEMP_MARKERS = /\b(for this task|this task only|just this time|only this time|temporary|temporarily)\b/i;
const UPDATE_MARKERS = /\b(instead|no longer|update|changed|change this|switch to|from now on|new rule)\b/i;
const NEGATION = /\b(never|don'?t|don\s+t|do not|not|no longer|avoid|must not|without asking)\b/i;

export class MemoryConflictResolutionEngine {
  detect(memory: SelfLearningMemory, existing: SelfLearningMemory[]): MemoryConflict[] {
    const conflicts: MemoryConflict[] = [];
    for (const other of existing) {
      if (other.id === memory.id || other.verificationStatus === 'rejected' || other.securityStatus === 'blocked') continue;
      if (!sameProject(memory.scope, other.scope)) continue;
      if (memory.scope.type === 'task' && other.scope.type === 'task' && memory.scope.taskId !== other.scope.taskId) continue;
      const topic = topicFor(memory.content) || topicFor(other.content) || 'memory';
      if (conflictsWith(memory.content, other.content, topic)) {
        const canAutoResolve = canAutoResolvePair(memory, other);
        conflicts.push({
          id: stableId('conflict', `${memory.id}:${other.id}:${topic}`),
          memoryIds: [memory.id, other.id],
          topic,
          description: `Conflicting memories for ${topic}.`,
          scope: memory.scope,
          detectedAt: Date.now(),
          status: 'unresolved',
          canAutoResolve,
          requiresClarification: !canAutoResolve,
          originalSources: [memory.source.reference ?? memory.source.provenance, other.source.reference ?? other.source.provenance],
        });
      }
    }
    return conflicts;
  }

  /** Priority order. Current explicit user instruction always wins. Never silently discard architecture. */
  resolve(conflict: MemoryConflict, memories: SelfLearningMemory[], currentExplicitUserInstruction?: string): MemoryConflict {
    if (currentExplicitUserInstruction) {
      return { ...conflict, status: 'resolved', resolution: currentExplicitUserInstruction, resolutionMethod: 'automatic', canAutoResolve: true, requiresClarification: false, resolvedAt: Date.now() };
    }
    const candidates = memories.filter((item) => conflict.memoryIds.includes(item.id));
    if (candidates.length < 2) return { ...conflict, status: 'deferred', requiresClarification: true, resolutionMethod: 'deferred' };
    // Cross-project memories never conflict.
    if (new Set(candidates.map((item) => projectKey(item.scope))).size > 1 && candidates.every((item) => item.scope.type !== 'global')) {
      return { ...conflict, status: 'resolved', resolution: 'Different projects; no cross-project conflict.', resolutionMethod: 'automatic', requiresClarification: false, resolvedAt: Date.now() };
    }
    if (!canAutoResolvePair(candidates[0], candidates[1])) return { ...conflict, status: 'deferred', requiresClarification: true, resolutionMethod: 'deferred' };
    const sorted = [...candidates].sort((a, b) => authorityScore(b) - authorityScore(a) || scopeSpecificity(b) - scopeSpecificity(a) || b.updatedAt - a.updatedAt);
    const winner = sorted[0];
    const loser = sorted[1];
    // Older architecture must not be silently discarded; prefer explicit newer only for instructions.
    if (winner.kind === 'decision' && loser.kind === 'decision' && !UPDATE_MARKERS.test(winner.content)) {
      return { ...conflict, status: 'deferred', requiresClarification: true, resolutionMethod: 'deferred', canAutoResolve: false };
    }
    return {
      ...conflict,
      status: 'resolved',
      resolution: winner.content,
      resolutionMethod: 'automatic',
      canAutoResolve: true,
      requiresClarification: false,
      resolvedAt: Date.now(),
    };
  }

  /** Versioned update. Keeps previous value + source + reason. */
  buildVersion(previous: SelfLearningMemory, updatedValue: string, sourceOfChange: string, reason?: string, resolutionMethod?: string): SelfLearningMemory['versions'][number] {
    return {
      version: (previous.versions.at(-1)?.version ?? 0) + 1,
      previousValue: previous.content,
      updatedValue,
      changedAt: Date.now(),
      sourceOfChange,
      reason,
      resolutionMethod,
    };
  }
}

function conflictsWith(a: string, b: string, topic: string): boolean {
  const na = normalizeText(a); const nb = normalizeText(b);
  if (na === nb) return false;
  // Same topic with negation difference.
  if (NEGATION.test(na) !== NEGATION.test(nb)) {
    const wordsA = new Set(na.split(' ')); const wordsB = new Set(nb.split(' '));
    const shared = [...wordsA].filter((word) => wordsB.has(word) && word.length > 3);
    if (shared.length >= 1 || na.includes(topic) || nb.includes(topic)) return true;
  }
  // Contradictory scope tokens on same topic.
  {
    if (/\breact\b/.test(na) !== /\breact\b/.test(nb) || /\bvue\b/.test(na) !== /\bvue\b/.test(nb)) return true;
    if (/\baxios\b/.test(na) !== /\baxios\b/.test(nb)) return true;
    if (/\bvitest\b/.test(na) !== /\bvitest\b/.test(nb) || /\bjest\b/.test(na) !== /\bjest\b/.test(nb)) return true;
    if (/\bcustom api client\b/.test(na) !== /\bcustom api client\b/.test(nb)) return true;
  }
  return false;
}

function canAutoResolvePair(a: SelfLearningMemory, b: SelfLearningMemory): boolean {
  if (TEMP_MARKERS.test(a.content) || TEMP_MARKERS.test(b.content)) return true;
  if (a.source.sourceClass === 'agent-inference' && isExplicit(b)) return true;
  if (b.source.sourceClass === 'agent-inference' && isExplicit(a)) return true;
  if (authorityScore(a) === authorityScore(b)) {
    // Same scope + same authority + newer explicit update. Otherwise ask.
    return isExplicit(a) && isExplicit(b) && (UPDATE_MARKERS.test(a.content) || UPDATE_MARKERS.test(b.content));
  }
  return true;
}

function isExplicit(memory: SelfLearningMemory): boolean {
  return memory.source.sourceClass === 'explicit-developer' || memory.source.sourceClass === 'developer-approved-correction' || memory.trust === 'trusted';
}
function authorityScore(memory: SelfLearningMemory): number {
  const base = PRIORITY[memory.source.sourceClass] ?? 0;
  if (memory.verificationStatus === 'explicit') return base + 8;
  if (memory.verificationStatus === 'verified') return base + 5;
  if (memory.trust === 'suspicious') return 0;
  return base;
}
function scopeSpecificity(memory: SelfLearningMemory): number {
  return memory.scope.type === 'task' ? 4 : memory.scope.type === 'repository' ? 3 : memory.scope.type === 'workspace' ? 2 : 1;
}
function sameProject(a: MemoryScope, b: MemoryScope): boolean {
  if (a.type === 'global' || b.type === 'global') return true;
  const pa = projectKey(a); const pb = projectKey(b);
  return pa === pb || !pa || !pb;
}
function projectKey(scope: MemoryScope): string { return scope.repositoryId ?? scope.workspaceId ?? scope.projectRoot ?? ''; }
function topicFor(text: string): string {
  const words = normalizeText(text).split(' ').filter((word) => word.length > 3 && !['this','that','with','from','project','always','never','don','not','use','using','without','asking','modify','module'].includes(word));
  return words.slice(0, 3).join(' ');
}

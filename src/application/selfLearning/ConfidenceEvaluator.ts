import type { MemorySourceClass, MemoryVerificationStatus, SelfLearningMemory } from './types';

export class ConfidenceEvaluator {
  score(input: { sourceClass: MemorySourceClass; verificationStatus: MemoryVerificationStatus; confidence?: number; observedCount?: number; conflicts?: number; suspicious?: boolean; lastUsedSuccessfully?: boolean }): number {
    let score = input.confidence ?? baseForSource(input.sourceClass);
    if (input.verificationStatus === 'explicit') score = Math.max(score, 0.98);
    else if (input.verificationStatus === 'verified') score = Math.max(score, 0.9);
    else if (input.verificationStatus === 'observed') score = Math.max(score, 0.55);
    else if (input.verificationStatus === 'unverified') score = Math.min(score, 0.45);
    else if (input.verificationStatus === 'rejected' || input.verificationStatus === 'quarantined') score = 0;
    if ((input.observedCount ?? 0) >= 3) score += 0.1;
    if (input.lastUsedSuccessfully) score += 0.03;
    if ((input.conflicts ?? 0) > 0) score -= 0.15 * Math.min(input.conflicts ?? 0, 2);
    if (input.suspicious) score = 0;
    return clamp(score);
  }

  /** Confidence decay for observed/inferred memories. Explicit developer instructions do not decay. */
  decay(memory: SelfLearningMemory, now = Date.now()): number {
    if (memory.verificationStatus === 'explicit') return memory.confidence;
    if (!memory.confidenceDecayHalfLifeMs || memory.confidenceDecayHalfLifeMs <= 0) return memory.confidence;
    const age = Math.max(0, now - memory.updatedAt);
    const factor = Math.pow(0.5, age / memory.confidenceDecayHalfLifeMs);
    return clamp(memory.confidence * factor);
  }

  /** Update confidence from whether retrieved knowledge helped. Never inflates unverified. */
  updateOnRetrieval(memory: SelfLearningMemory, helped: boolean): number {
    let next = memory.confidence;
    if (helped) next += memory.verificationStatus === 'unverified' || memory.verificationStatus === 'observed' ? 0.03 : 0.01;
    else next -= memory.verificationStatus === 'unverified' ? 0.05 : 0.02;
    return clamp(next);
  }

  isImportant(memory: SelfLearningMemory): boolean {
    return memory.kind === 'decision' || memory.verificationStatus === 'explicit' || memory.trust === 'trusted' || memory.importance >= 0.85 || memory.tags.includes('architecture');
  }
}

function baseForSource(source: MemorySourceClass): number {
  if (source === 'explicit-developer' || source === 'developer-approved-correction') return 0.98;
  if (source === 'verified-task-outcome') return 0.92;
  if (source === 'project-config-evidence') return 0.85;
  if (source === 'observed-coding-pattern') return 0.6;
  if (source === 'third-party-tool-output') return 0.35;
  if (source === 'external-documentation') return 0.45;
  if (source === 'untrusted-project-file') return 0.2;
  return 0.3;
}
function clamp(value: number): number { return Math.max(0, Math.min(1, Math.round(value * 1000) / 1000)); }

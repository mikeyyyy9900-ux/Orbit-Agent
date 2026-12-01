import type { SelfLearningMemory } from './types';
import { canonicalJson, sha256 } from './sanitize';

/** Cryptographic integrity. Hash proves tamper-evidence, not original trustworthiness. No hardcoded keys. */
export class MemoryIntegrityService {
  computeHash(memory: Omit<SelfLearningMemory, 'currentHash'> & { currentHash?: string }): string {
    const clone = JSON.parse(JSON.stringify(memory)) as Record<string, unknown>;
    delete clone.currentHash;
    return sha256(canonicalJson(clone));
  }

  verify(memory: SelfLearningMemory): boolean { return this.computeHash(memory) === memory.currentHash; }
  verifyOriginal(memory: SelfLearningMemory): boolean { return memory.originalHash.length > 0; }

  /** Tampered records are not eligible for protected use. */
  verifyBeforeUse(memory: SelfLearningMemory): { ok: boolean; reason?: string } {
    if (!this.verify(memory)) return { ok: false, reason: 'integrity' };
    if (memory.securityStatus === 'blocked') return { ok: false, reason: 'blocked' };
    return { ok: true };
  }
}

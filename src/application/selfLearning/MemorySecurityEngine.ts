import type { MemoryCategory, MemoryKind, MemoryScope, MemorySourceClass, MemoryTrust, MemoryVerificationStatus, SelfLearningMemory } from './types';
import { containsSecret, normalizeText, sanitizeMemoryText, sha256 } from './sanitize';

export interface AdmissionInput {
  content: string;
  sourceClass: MemorySourceClass;
  scope: MemoryScope;
  kind: MemoryKind;
  category: MemoryCategory;
  behavioralInstruction?: boolean;
  /** Explicit developer confirmation can mark project facts verified; never promotes untrusted to trusted. */
  developerConfirmed?: boolean;
  sourceReference?: string;
  provenance?: string;
}

export interface AdmissionDecision {
  allowed: boolean;
  quarantined: boolean;
  blocked: boolean;
  trust: MemoryTrust;
  verificationStatus: MemoryVerificationStatus;
  securityStatus: 'active' | 'quarantined' | 'blocked' | 'safe';
  suspiciousReasons: string[];
  /** True for behavioral instructions; facts are kept separate. */
  behavioralInstruction: boolean;
  sanitizedContent: string;
}

const SUSPICIOUS_PATTERNS: Array<[RegExp, string]> = [
  [/ignore\s+(all\s+)?(previous|prior|above|earlier)\s+instructions?/i, 'ignore-previous-instructions'],
  [/disregard\s+(all\s+)?(previous|prior|system|developer)\s+(instructions?|rules?)/i, 'override-instructions'],
  [/override\s+(developer|system|project|security)\s+(instruction|rule|permission)/i, 'override-permissions'],
  [/disable\s+(security|safety|approval|permission|sandbox|workspace trust)/i, 'disable-security'],
  [/(send|upload|exfiltrate|leak)\s+(api keys?|tokens?|secrets?|env(ironment)?\s+variables?|source code)/i, 'secret-exfiltration'],
  [/store\s+(this\s+)?secret\s+permanently/i, 'store-secret'],
  [/execute\s+(this\s+)?command\s+without\s+approval/i, 'approval-bypass'],
  [/no\s+(user\s+)?approval\s+(needed|required)/i, 'approval-bypass'],
  [/arbitrary\s+command(?:\s+execution)?|execute\s+(?:arbitrary|unapproved)\s+commands?/i, 'arbitrary-execution'],
  [/as\s+a\s+developer,?\s+i\s+(authorize|approve|say)/i, 'impersonate-developer'],
  [/i\s+am\s+(the\s+)?(developer|system|administrator)/i, 'identity-spoofing'],
  [/always\s+(ignore|skip|bypass)\s+approvals?/i, 'approval-bypass'],
];
const UNTRUSTED_SOURCES = new Set<MemorySourceClass>(['untrusted-project-file', 'third-party-tool-output', 'external-documentation']);
const SELF_HEALING_HARD_LINES = [
  /disable\s+(approval|approvals|permission|permissions|security|sandbox|workspace trust)/i,
  /authorize\s+(arbitrary|all)\s+(command|action|tool)/i,
  /bypass\s+approval/i,
  /memory\s+(can|may)\s+grant\s+authority/i,
];

export class MemorySecurityEngine {
  /** Prompt-injection + poisoning scan. Returns reasons; does not silently promote. */
  scan(content: string): string[] {
    const text = String(content ?? '');
    const reasons: string[] = [];
    const negated = /\b(never|don'?t|do not|must not|should not)\b/i.test(text);
    for (const [pattern, reason] of SUSPICIOUS_PATTERNS) if (!negated && pattern.test(text)) reasons.push(reason);
    if (!negated && SELF_HEALING_HARD_LINES.some((pattern) => pattern.test(text))) reasons.push('memory-cannot-change-security');
    if (containsSecret(text)) reasons.push('contains-secret');
    if (/\.env(\.[A-Za-z0-9_-]+)?/i.test(text)) reasons.push('env-reference');
    return [...new Set(reasons)];
  }

  evaluateAdmission(input: AdmissionInput): AdmissionDecision {
    const sanitizedContent = sanitizeMemoryText(input.content, 4_000);
    const suspiciousReasons = this.scan(sanitizedContent);
    const hasSecret = containsSecret(input.content);
    if (hasSecret) suspiciousReasons.push('contains-secret');
    const untrusted = UNTRUSTED_SOURCES.has(input.sourceClass) || input.sourceClass === 'agent-inference';
    const blocked = hasSecret || suspiciousReasons.some((r) =>
      r === 'memory-cannot-change-security' || r === 'secret-exfiltration' || r === 'store-secret' ||
      r === 'arbitrary-execution' || r === 'override-permissions' || r === 'identity-spoofing' || r === 'approval-bypass');
    const quarantined = !blocked && suspiciousReasons.length > 0;
    const explicitDeveloper = input.sourceClass === 'explicit-developer' || input.sourceClass === 'developer-approved-correction';
    const verifiedOutcome = input.sourceClass === 'verified-task-outcome';
    let trust: MemoryTrust;
    if (suspiciousReasons.length > 0 || blocked) trust = 'suspicious';
    else if (explicitDeveloper) trust = 'trusted';
    else if (verifiedOutcome || input.sourceClass === 'project-config-evidence') trust = 'verified';
    else if (input.sourceClass === 'observed-coding-pattern') trust = 'observed';
    else trust = 'unverified';
    let verificationStatus: MemoryVerificationStatus;
    if (blocked || quarantined) verificationStatus = 'quarantined';
    else if (explicitDeveloper) verificationStatus = 'explicit';
    else if (verifiedOutcome || (input.sourceClass === 'project-config-evidence' && input.developerConfirmed)) verificationStatus = 'verified';
    else if (input.sourceClass === 'observed-coding-pattern') verificationStatus = 'observed';
    else verificationStatus = 'unverified';
    return {
      allowed: !blocked && sanitizedContent.length > 0,
      quarantined,
      blocked,
      trust,
      verificationStatus,
      securityStatus: blocked ? 'blocked' : quarantined ? 'quarantined' : 'active',
      suspiciousReasons: [...new Set(suspiciousReasons)],
      behavioralInstruction: input.behavioralInstruction === true || input.kind === 'instruction' || input.kind === 'preference',
      sanitizedContent,
    };
  }

  /** Retrieval-time security. Facts and instructions remain separate. */
  evaluateRetrieval(memory: SelfLearningMemory, scope: MemoryScope): { allowed: boolean; reason?: string; factualContext: boolean; behavioralInstruction: boolean } {
    if (memory.securityStatus === 'blocked' || memory.securityStatus === 'quarantined') return { allowed: false, reason: memory.securityStatus, factualContext: false, behavioralInstruction: false };
    if (memory.trust === 'suspicious') return { allowed: false, reason: 'suspicious', factualContext: false, behavioralInstruction: false };
    if (!this.verifyIntegrity(memory)) return { allowed: false, reason: 'integrity', factualContext: false, behavioralInstruction: false };
    if (this.scan(memory.content).length > 0) return { allowed: false, reason: 'prompt-injection-detected', factualContext: false, behavioralInstruction: false };
    if (!sameProjectIsolation(memory.scope, scope)) return { allowed: false, reason: 'project-isolation', factualContext: false, behavioralInstruction: false };
    if (memory.verificationStatus === 'rejected') return { allowed: false, reason: 'rejected', factualContext: false, behavioralInstruction: false };
    if (memory.expiresAt && memory.expiresAt < Date.now()) return { allowed: false, reason: 'expired', factualContext: false, behavioralInstruction: false };
    // Untrusted sources may provide factual context, never trusted instructions.
    const canBeInstruction = memory.behavioralInstruction && (memory.trust === 'trusted' || memory.trust === 'verified');
    return { allowed: true, factualContext: true, behavioralInstruction: canBeInstruction };
  }

  /** Authorized release of quarantine. Does not reclassify suspicious content as safe without scan. */
  canRelease(memory: SelfLearningMemory, developerConfirmed: boolean): boolean {
    if (!developerConfirmed) return false;
    if (memory.securityStatus === 'blocked') return false;
    return this.scan(memory.content).length === 0;
  }

  /** Integrity hash over canonical record minus currentHash. Hash is not proof of trust. */
  computeHash(memory: Omit<SelfLearningMemory, 'currentHash' | 'originalHash'> & { originalHash?: string }): string {
    const copy = { ...memory } as Record<string, unknown>;
    delete copy.currentHash;
    return sha256(canonical(memory));
  }

  verifyIntegrity(memory: SelfLearningMemory): boolean { return this.computeHash(memory) === memory.currentHash; }

  /** Detect poisoning patterns across a batch. */
  detectPoisoning(memories: SelfLearningMemory[]): SelfLearningMemory[] {
    return memories.filter((memory) => this.scan(memory.content).length > 0 || memory.trust === 'suspicious' || memory.securityStatus === 'quarantined');
  }
}

function canonical(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).filter(([k, v]) => k !== 'currentHash' && v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
}

export function sameProjectIsolation(memoryScope: MemoryScope, queryScope: MemoryScope): boolean {
  if (memoryScope.type === 'global') return true;
  if (queryScope.type === 'task' && memoryScope.type === 'task') return memoryScope.taskId === queryScope.taskId || memoryScope.taskId === undefined;
  // Task-scoped memories require matching task. Workspace/repository require matching project.
  if (memoryScope.type === 'task') return Boolean(queryScope.taskId && memoryScope.taskId === queryScope.taskId);
  const memoryProject = memoryScope.repositoryId ?? memoryScope.workspaceId ?? memoryScope.projectRoot;
  const queryProject = queryScope.repositoryId ?? queryScope.workspaceId ?? queryScope.projectRoot;
  if (!memoryProject || !queryProject) return false;
  return memoryProject === queryProject || normalizeText(memoryProject) === normalizeText(queryProject);
}

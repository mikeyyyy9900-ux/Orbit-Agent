import { ConfidenceEvaluator } from './ConfidenceEvaluator';
import { MemoryConflictResolutionEngine } from './MemoryConflictResolutionEngine';
import type { MemoryStorage } from './MemoryStorage';
import { MemoryRetriever, type RetrievalOptions, type RetrievalResult } from './MemoryRetriever';
import { MemorySecurityEngine } from './MemorySecurityEngine';
import { sanitizeMemoryText, stableId } from './sanitize';
import { TaskOutcomeAnalyzer } from './TaskOutcomeAnalyzer';
import { UserCorrectionAnalyzer } from './UserCorrectionAnalyzer';
import type {
  MemoryCategory,
  MemoryKind,
  MemoryScope,
  MemorySourceClass,
  SelfLearningMemory,
  TaskOutcome,
} from './types';

export interface RememberInput {
  content: string;
  statement?: string;
  category?: MemoryCategory;
  kind?: MemoryKind;
  scope?: MemoryScope;
  sourceClass?: MemorySourceClass;
  sourceReference?: string;
  provenance?: string;
  behavioralInstruction?: boolean;
  developerConfirmed?: boolean;
  confidence?: number;
  importance?: number;
  tags?: string[];
  evidence?: SelfLearningMemory['evidence'];
  expiresAt?: number;
  confidenceDecayHalfLifeMs?: number;
  taskId?: string;
  sourceEventId?: string;
}

export class MemoryManager {
  constructor(
    readonly store: MemoryStorage,
    private readonly security = new MemorySecurityEngine(),
    private readonly confidence = new ConfidenceEvaluator(),
    private readonly retriever = new MemoryRetriever(),
    private readonly conflicts = new MemoryConflictResolutionEngine(),
    private readonly correctionAnalyzer = new UserCorrectionAnalyzer(),
    private readonly outcomeAnalyzer = new TaskOutcomeAnalyzer(),
  ) {}

  /** General admission. Untrusted content cannot become trusted instructions. */
  async remember(input: RememberInput): Promise<SelfLearningMemory | undefined> {
    const scope = input.scope ?? { type: 'workspace' };
    const kind = input.kind ?? 'fact';
    const sourceClass = input.sourceClass ?? 'agent-inference';
    const decision = this.security.evaluateAdmission({
      content: input.content,
      sourceClass,
      scope,
      kind,
      category: input.category ?? 'project-memory',
      behavioralInstruction: input.behavioralInstruction,
      developerConfirmed: input.developerConfirmed,
      sourceReference: input.sourceReference,
      provenance: input.provenance,
    });
    if (!decision.allowed || !decision.sanitizedContent) return undefined;
    const now = Date.now();
    const base: Omit<SelfLearningMemory, 'currentHash'> = {
      id: stableId('mem', `${input.content}:${sourceClass}:${scope.type}:${scope.repositoryId ?? scope.workspaceId ?? scope.projectRoot ?? ''}:${scope.taskId ?? ''}`),
      schemaVersion: 1,
      category: input.category ?? 'project-memory',
      kind,
      content: decision.sanitizedContent,
      statement: sanitizeMemoryText(input.statement ?? decision.sanitizedContent, 500),
      scope,
      source: { sourceClass, reference: input.sourceReference, provenance: input.provenance ?? sourceClass, observedAt: now, sourceEventId: input.sourceEventId },
      createdAt: now,
      updatedAt: now,
      confidence: this.confidence.score({ sourceClass, verificationStatus: decision.verificationStatus, confidence: input.confidence, suspicious: decision.trust === 'suspicious' }),
      verificationStatus: decision.verificationStatus,
      trust: decision.trust,
      securityStatus: decision.securityStatus,
      behavioralInstruction: decision.behavioralInstruction && decision.trust !== 'suspicious',
      canAuthorizeActions: false,
      importance: clamp01(input.importance ?? (kind === 'decision' || kind === 'instruction' ? 0.8 : 0.5)),
      tags: (input.tags ?? []).map((tag) => sanitizeMemoryText(tag, 100)).filter(Boolean).slice(0, 30),
      relatedMemoryIds: [],
      projectFingerprint: scope.repositoryId ?? scope.workspaceId ?? scope.projectRoot,
      evidence: input.evidence ?? [{ id: stableId('evidence', `${input.content}:${now}`), type: 'source', reference: input.sourceReference, detail: input.provenance ?? sourceClass, timestamp: now, verified: decision.verificationStatus === 'explicit' || decision.verificationStatus === 'verified' }],
      expiresAt: input.expiresAt,
      confidenceDecayHalfLifeMs: input.confidenceDecayHalfLifeMs,
      versions: [],
      suspiciousReasons: decision.suspiciousReasons,
      originalHash: '',
    };
    // exact duplicate detection + contradiction detection before save
    const existing = this.store.list();
    const duplicate = existing.find((item) => item.content === base.content && sameScope(item.scope, base.scope) && item.kind === base.kind && item.securityStatus !== 'blocked');
    if (duplicate) return this.reinforce(duplicate, base.evidence);
    const candidate = { ...base, originalHash: '' } as SelfLearningMemory;
    const conflicts = this.conflicts.detect(candidate as SelfLearningMemory, existing);
    const resolved = conflicts.map((conflict) => this.conflicts.resolve(conflict, [candidate as SelfLearningMemory, ...existing]));
    // Conflicts don't block saving factual memory; unresolved behavioral instructions lose instruction authority.
    if (conflicts.length > 0 && !resolved.every((conflict) => conflict.status === 'resolved')) candidate.behavioralInstruction = false;
    candidate.originalHash = this.security.computeHash(candidate);
    candidate.currentHash = this.security.computeHash(candidate);
    await this.store.save(candidate);
    await this.store.appendAudit({ action: 'memory-admitted', memoryId: candidate.id, actor: sourceClass === 'explicit-developer' || sourceClass === 'developer-approved-correction' ? 'developer' : 'system', detail: `category=${candidate.category}; trust=${candidate.trust}; security=${candidate.securityStatus}`, timestamp: now });
    return candidate;
  }

  /** Explicit developer memory. */
  rememberExplicit(content: string, scope: MemoryScope, options: Partial<RememberInput> = {}): Promise<SelfLearningMemory | undefined> {
    return this.remember({ content, statement: content, scope, sourceClass: 'explicit-developer', developerConfirmed: true, behavioralInstruction: true, importance: 0.9, ...options });
  }

  async recordCorrection(text: string, scope: MemoryScope, sourceEventId?: string): Promise<SelfLearningMemory | undefined> {
    const analysis = this.correctionAnalyzer.analyze(text, scope);
    if (!analysis.isCorrection || analysis.suspicious || analysis.requiresClarification || !analysis.explicit) {
      // Casual corrections are not automatically permanent. Suspicious/ambiguous ones are not stored.
      if (analysis.suspicious || analysis.requiresClarification) return undefined;
      if (!analysis.isCorrection) return undefined;
      // Explicit scope is required for persistent learning; ask the caller to clarify otherwise.
      if (!analysis.explicit) return undefined;
    }
    const kind: MemoryKind = analysis.correctionType === 'protection-rule' ? 'instruction' : 'preference';
    const scoped = analysis.scope;
    return this.remember({
      content: analysis.statement,
      statement: analysis.preference ? `Preference: ${analysis.preference}` : analysis.protectionRule ? `Protection rule: ${analysis.protectionRule}` : analysis.statement,
      category: scoped.type === 'global' ? 'global-preference' : 'project-memory',
      kind,
      scope: scoped,
      sourceClass: analysis.sourceClass === 'developer-approved-correction' ? 'developer-approved-correction' : 'agent-inference',
      developerConfirmed: analysis.explicit,
      behavioralInstruction: analysis.explicit,
      importance: 0.9,
      tags: analysis.rejectedBehavior ? [`rejected:${analysis.rejectedBehavior}`] : undefined,
      sourceEventId,
      provenance: 'user-correction',
    });
  }

  async recordTaskOutcome(outcome: TaskOutcome): Promise<SelfLearningMemory[]> {
    const analyzed = this.outcomeAnalyzer.analyze(outcome);
    const scope: MemoryScope = { type: 'task', taskId: analyzed.taskId, projectRoot: analyzed.workspaceRoot };
    const sourceClass: MemorySourceClass = analyzed.verifiedSuccess ? 'verified-task-outcome' : 'agent-inference';
    const created: SelfLearningMemory[] = [];
    await this.store.saveTaskOutcome(analyzed);
    const episode = await this.remember({
      content: `Task outcome ${analyzed.outcome}: ${analyzed.taskRequest}. ${(analyzed.verificationEvidence ?? []).join('; ')}`,
      statement: `${analyzed.verifiedSuccess ? 'Verified' : 'Unverified'} ${analyzed.outcome} task: ${analyzed.taskRequest}`,
      category: 'episodic-memory', kind: 'experience', scope, sourceClass,
      provenance: 'task-outcome', importance: 0.6, tags: ['task-outcome', analyzed.outcome],
      evidence: (analyzed.verificationEvidence ?? []).map((detail, index) => ({ id: `evidence-${index}`, type: 'verification', detail, timestamp: analyzed.timestamp, verified: analyzed.verifiedSuccess })),
      taskId: analyzed.taskId,
    });
    if (episode) created.push(episode);
    for (const approach of analyzed.failedApproaches ?? []) {
      const lesson = await this.remember({ content: `Avoid known failed approach for similar tasks: ${approach}`, statement: `Known failed approach: ${approach}`, category: 'task-memory', kind: 'lesson', scope, sourceClass: 'agent-inference', provenance: 'failed-approach', importance: 0.7, tags: ['failed-approach'] });
      if (lesson) created.push(lesson);
    }
    if (analyzed.verifiedSuccess) {
      for (const approach of analyzed.successfulApproaches ?? []) {
        const semantic = await this.remember({ content: approach, statement: approach, category: 'semantic-memory', kind: 'semantic', scope, sourceClass: 'verified-task-outcome', provenance: 'verified-success', importance: 0.75, tags: ['verified-success'] });
        if (semantic) created.push(semantic);
      }
    }
    return created;
  }

  async recordToolUsage(usage: import('./types').ToolUsage): Promise<SelfLearningMemory | undefined> {
    return this.remember({
      content: `Tool ${usage.toolName} ${usage.success ? 'succeeded' : 'failed'}${usage.errorCategory ? ` (${usage.errorCategory})` : ''}${usage.operation ? ` for ${usage.operation}` : ''}${usage.retryOutcome ? `; retry: ${usage.retryOutcome}` : ''}`,
      statement: `Tool ${usage.toolName} ${usage.success ? 'succeeded' : 'failed'}${usage.errorCategory ? `: ${usage.errorCategory}` : ''}`,
      category: 'episodic-memory', kind: 'experience', scope: { type: 'task', taskId: usage.taskId, projectRoot: usage.workspaceRoot }, sourceClass: 'third-party-tool-output', provenance: 'tool-usage', importance: 0.35, tags: ['tool-usage', usage.toolName, usage.success ? 'success' : 'failure'],
    });
  }

  async retrieve(query: string, scope: MemoryScope, options: RetrievalOptions = {}): Promise<RetrievalResult> {
    const candidates = this.store.search(query, scope, Math.max(100, (options.limit ?? 8) * 8));
    return this.retriever.retrieve(query, candidates, scope, options);
  }

  async recordUsage(memoryId: string, helped: boolean): Promise<void> {
    const memory = this.store.get(memoryId); if (!memory) return;
    const patch: Partial<SelfLearningMemory> = { lastUsedAt: Date.now(), lastUsedSuccessfullyAt: helped ? Date.now() : memory.lastUsedSuccessfullyAt, lastUsedSuccessfully: helped, confidence: this.confidence.updateOnRetrieval(memory, helped) };
    await this.store.update(memoryId, patch, 'system');
  }

  async updateMemory(id: string, patch: { content?: string; statement?: string; tags?: string[]; importance?: number; scope?: MemoryScope; verificationStatus?: SelfLearningMemory['verificationStatus'] }, actor: 'developer' | 'system' = 'developer'): Promise<SelfLearningMemory | undefined> {
    const current = this.store.get(id); if (!current) return undefined;
    const merged = { ...current, ...patch, updatedAt: Date.now() };
    // Editing cannot inject instructions from untrusted source or enable authority.
    const admission = this.security.evaluateAdmission({ content: merged.content, sourceClass: merged.source.sourceClass, scope: merged.scope, kind: merged.kind, category: merged.category, behavioralInstruction: merged.behavioralInstruction, developerConfirmed: actor === 'developer' });
    if (!admission.allowed) return undefined;
    merged.content = admission.sanitizedContent;
    merged.securityStatus = admission.securityStatus;
    merged.trust = admission.trust;
    merged.verificationStatus = patch.verificationStatus ?? admission.verificationStatus;
    merged.canAuthorizeActions = false;
    const version = { version: (current.versions.at(-1)?.version ?? 0) + 1, previousValue: current.content, updatedValue: merged.content, changedAt: Date.now(), sourceOfChange: actor, reason: 'manual-edit' };
    merged.versions = [...current.versions, version].slice(-50);
    merged.currentHash = this.security.computeHash(merged);
    const updated = await this.store.update(id, merged, actor); await this.store.appendAudit({ action: 'memory-edit', memoryId: id, actor, detail: `v${version.version}`, timestamp: Date.now() }); return updated;
  }

  async deleteMemory(id: string): Promise<boolean> { return this.store.delete(id, 'developer'); }

  async quarantine(id: string, reason: string): Promise<SelfLearningMemory | undefined> {
    const current = this.store.get(id); if (!current) return undefined;
    const updated = await this.store.update(id, { securityStatus: 'quarantined', verificationStatus: 'quarantined', trust: 'suspicious', behavioralInstruction: false, suspiciousReasons: [...(current.suspiciousReasons ?? []), reason], quarantineReason: reason }, 'system');
    await this.store.appendAudit({ action: 'memory-quarantined', memoryId: id, actor: 'system', detail: reason, timestamp: Date.now() }); return updated;
  }

  async releaseQuarantine(id: string, developerConfirmed: boolean): Promise<SelfLearningMemory | undefined> {
    const current = this.store.get(id); if (!current || !this.security.canRelease(current, developerConfirmed)) return undefined;
    const updated = await this.store.update(id, { securityStatus: 'safe', verificationStatus: current.source.sourceClass === 'explicit-developer' ? 'explicit' : 'unverified', trust: current.source.sourceClass === 'explicit-developer' ? 'trusted' : 'unverified', behavioralInstruction: current.source.sourceClass === 'explicit-developer' }, 'developer');
    await this.store.appendAudit({ action: 'memory-released', memoryId: id, actor: 'developer', detail: 'Released from quarantine after scan.', timestamp: Date.now() }); return updated;
  }

  async restoreVersion(id: string, versionNumber: number): Promise<SelfLearningMemory | undefined> {
    const current = this.store.get(id); const version = current?.versions.find((item) => item.version === versionNumber); if (!current || !version || version.previousValue === undefined) return undefined;
    return this.updateMemory(id, { content: version.previousValue, statement: version.previousValue }, 'developer');
  }

  list(): SelfLearningMemory[] { return this.store.list(); }
  get(id: string): SelfLearningMemory | undefined { return this.store.get(id); }
  history() { return this.store.audit(); }

  /** Reinforce duplicate without creating noise. */
  private async reinforce(existing: SelfLearningMemory, evidence: SelfLearningMemory['evidence']): Promise<SelfLearningMemory> {
    const mergedEvidence = [...existing.evidence, ...evidence].slice(0, 50);
    const updated = { ...existing, evidence: mergedEvidence, confidence: Math.min(1, existing.confidence + 0.01), updatedAt: Date.now() };
    updated.currentHash = this.security.computeHash(updated);
    await this.store.update(existing.id, updated, 'system'); return updated;
  }
}

function sameScope(a: MemoryScope, b: MemoryScope): boolean { return a.type === b.type && (a.repositoryId ?? a.workspaceId ?? a.taskId ?? a.projectRoot ?? '') === (b.repositoryId ?? b.workspaceId ?? b.taskId ?? b.projectRoot ?? ''); }
function clamp01(value: number): number { return Math.max(0, Math.min(1, value)); }

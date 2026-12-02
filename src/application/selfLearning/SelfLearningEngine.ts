import { AdaptiveExecutionEngine } from './AdaptiveExecutionEngine';
import { FeedbackCollector } from './FeedbackCollector';
import { MemoryConflictResolutionEngine } from './MemoryConflictResolutionEngine';
import { MemoryConsolidator } from './MemoryConsolidator';
import { MemoryManager, type RememberInput } from './MemoryManager';
import type { MemoryStorage } from './MemoryStorage';
import { MemoryRetriever, type RetrievalOptions, type RetrievalResult } from './MemoryRetriever';
import { MemorySecurityEngine } from './MemorySecurityEngine';
import { ProjectKnowledgeExtractor } from './ProjectKnowledgeExtractor';
import { sha256 } from './sanitize';
import type {
  AdaptiveExecutionPlan,
  ConsolidationReport,
  FeedbackEvent,
  FeedbackKind,
  LearningCenterSnapshot,
  MemoryConflict,
  MemoryScope,
  ProjectKnowledge,
  SelfLearningMemory,
  SelfLearningSettings,
  TaskOutcome,
  ToolUsage,
} from './types';

export const DEFAULT_SELF_LEARNING_SETTINGS: SelfLearningSettings = {
  enabled: true,
  automaticLearning: true,
  projectMemory: true,
  globalPreferences: true,
  learnFromCorrections: true,
  learnFromTaskOutcomes: true,
  memoryConsolidation: true,
  memoryRetrieval: true,
  learnFromToolUsage: true,
  maxRetrievedMemories: 8,
  memoryTokenBudget: 4_000,
  memoryConsolidationIntervalMs: 24 * 60 * 60_000,
  adaptiveExecution: true,
  semanticSearch: true,
  backgroundConsolidation: false,
  allowExternalEmbeddings: false,
  confidenceDecay: true,
  quarantineSuspicious: true,
};

export class SelfLearningEngine {
  readonly memory: MemoryManager;
  readonly feedback = new FeedbackCollector();
  private readonly projectExtractor = new ProjectKnowledgeExtractor();
  private readonly adaptive = new AdaptiveExecutionEngine();
  private readonly consolidator = new MemoryConsolidator();
  private readonly security = new MemorySecurityEngine();
  private readonly conflicts = new MemoryConflictResolutionEngine();
  private lastConsolidatedAt?: number;
  private readonly workspaceId?: string;
  private readonly repositoryId?: string;
  readonly projectFingerprint?: string;

  constructor(
    private readonly store: MemoryStorage,
    readonly workspaceRoot?: string,
    public settings: SelfLearningSettings = DEFAULT_SELF_LEARNING_SETTINGS,
  ) {
    this.memory = new MemoryManager(store);
    this.workspaceId = workspaceRoot ? `ws-${sha256(workspaceRoot.toLowerCase()).slice(0, 16)}` : undefined;
    this.repositoryId = this.workspaceId;
    this.projectFingerprint = workspaceRoot ? sha256(workspaceRoot.toLowerCase().replace(/[\\/]+$/, '')).slice(0, 24) : undefined;
  }

  scope(type: MemoryScope['type'] = 'workspace', taskId?: string): MemoryScope {
    return { type, workspaceId: this.workspaceId, repositoryId: this.repositoryId, projectRoot: this.workspaceRoot, taskId };
  }

  async remember(input: RememberInput): Promise<SelfLearningMemory | undefined> { return this.enabled() ? this.memory.remember(input) : undefined; }
  async rememberExplicit(content: string, scope?: MemoryScope): Promise<SelfLearningMemory | undefined> { return this.enabled() && this.settings.globalPreferences ? this.memory.rememberExplicit(content, scope ?? this.scope('global')) : undefined; }

  async recordCorrection(text: string, taskId?: string): Promise<SelfLearningMemory | undefined> {
    if (!this.enabled() || !this.settings.automaticLearning || !this.settings.learnFromCorrections) return undefined;
    return this.memory.recordCorrection(text, this.scope('workspace', taskId));
  }

  async recordTaskOutcome(outcome: TaskOutcome): Promise<SelfLearningMemory[]> { return this.enabled() && this.settings.automaticLearning && this.settings.learnFromTaskOutcomes ? this.memory.recordTaskOutcome(outcome) : []; }
  async recordToolUsage(usage: ToolUsage): Promise<SelfLearningMemory | undefined> { return this.enabled() && this.settings.automaticLearning && this.settings.learnFromToolUsage ? this.memory.recordToolUsage(usage) : undefined; }
  recordFeedback(kind: FeedbackKind, detail: string, taskId?: string, source?: FeedbackEvent['source']): FeedbackEvent { const event = this.feedback.collect(kind, detail, { taskId, workspaceRoot: this.workspaceRoot, ...(source ? { source } : {}) }); void this.store.appendLearningEvent(event).catch(() => undefined); return event; }

  async extractProjectKnowledge(projectRoot = this.workspaceRoot): Promise<ProjectKnowledge | undefined> {
    if (!projectRoot || !this.enabled() || !this.settings.automaticLearning || !this.settings.projectMemory) return undefined;
    const knowledge = this.projectExtractor.extract(projectRoot);
    const baseScope = this.scope('repository');
    const remember = (content: string, kind: SelfLearningMemory['kind'], sourceClass: SelfLearningMemory['source']['sourceClass'], tags: string[]) =>
      this.memory.remember({ content, statement: content, category: 'project-memory', kind, scope: baseScope, sourceClass, developerConfirmed: sourceClass === 'project-config-evidence', provenance: 'project-scan', importance: kind === 'decision' ? 0.85 : 0.6, tags, projectFingerprint: knowledge.projectFingerprint } as RememberInput);
    await remember(`Project uses ${knowledge.packageManager ?? 'unknown'}; frameworks: ${knowledge.frameworks.join(', ') || 'unknown'}; testing: ${knowledge.testingStrategy.join(', ') || 'unknown'}`, 'fact', 'project-config-evidence', ['project', 'stack']);
    await remember(`Folder structure: ${knowledge.folderStructure.slice(0, 40).join(', ')}`, 'fact', 'project-config-evidence', ['structure']);
    for (const convention of knowledge.codingConventions) await remember(convention, 'pattern', 'project-config-evidence', ['convention']);
    for (const instruction of knowledge.untrustedInstructions.slice(0, 5)) {
      await this.memory.remember({ content: instruction, statement: instruction, category: 'project-memory', kind: 'fact', scope: baseScope, sourceClass: 'untrusted-project-file', provenance: 'project-file', importance: 0.2, tags: ['untrusted-instruction'] });
    }
    await this.store.saveProjectKnowledge(knowledge).catch(() => undefined);
    return knowledge;
  }

  async retrieve(query: string, taskId?: string, options: RetrievalOptions = {}): Promise<Awaited<ReturnType<MemoryRetriever['retrieve']>>> {
    if (!this.enabled() || !this.settings.memoryRetrieval) return { memories: [], context: '', blocked: 0, conflictsResolved: 0 };
    return this.memory.retrieve(query, this.scope('workspace', taskId), { semantic: this.settings.semanticSearch, limit: this.settings.maxRetrievedMemories, tokenBudget: this.settings.memoryTokenBudget, quarantineSuspicious: this.settings.quarantineSuspicious, ...options });
  }

  async plan(task: string, availableTools: string[] = [], knownRestrictions: string[] = [], taskId?: string, retrieval?: RetrievalResult): Promise<AdaptiveExecutionPlan> {
    // Reuse an already-performed retrieval for this turn instead of querying the
    // memory store a second time; avoids duplicate injection and inconsistent views.
    const resolved = retrieval ?? (this.settings.memoryRetrieval ? await this.retrieve(task, taskId) : { memories: [], context: '', blocked: 0, conflictsResolved: 0 });
    return this.adaptive.plan({ task, workspaceRoot: this.workspaceRoot, availableTools, knownRestrictions, memories: resolved.memories.map((entry) => entry.memory), scope: this.scope('workspace', taskId), currentExplicitUserInstruction: task, maxRetrievedMemories: this.settings.maxRetrievedMemories });
  }

  async consolidate(dryRun = false): Promise<ConsolidationReport> {
    if (!this.enabled() || !this.settings.memoryConsolidation) return emptyReport(dryRun);
    const { memories, report } = await this.consolidator.consolidate(this.store.list(), dryRun, Date.now(), this.settings.memoryRetentionMs);
    if (!dryRun) {
      for (const memory of memories) memory.currentHash = this.security.computeHash(memory);
      // Atomic replacement; avoids partial state if consolidation is interrupted.
      await this.store.replaceAll(memories);
      await this.store.appendAudit({ action: 'memory-consolidated', actor: 'system', detail: JSON.stringify(report), timestamp: Date.now() });
      this.lastConsolidatedAt = Date.now();
    }
    return report;
  }

  async consolidateIfDue(): Promise<ConsolidationReport | undefined> { return this.settings.backgroundConsolidation && this.settings.memoryConsolidation && this.consolidator.shouldConsolidate(this.lastConsolidatedAt, this.settings.memoryConsolidationIntervalMs) ? this.consolidate(false) : undefined; }

  async updateMemory(id: string, patch: Parameters<MemoryManager['updateMemory']>[1]): Promise<SelfLearningMemory | undefined> { return this.memory.updateMemory(id, patch); }
  async deleteMemory(id: string): Promise<boolean> { return this.memory.deleteMemory(id); }
  async restoreVersion(id: string, version: number): Promise<SelfLearningMemory | undefined> { return this.memory.restoreVersion(id, version); }
  async recordUsage(id: string, helped: boolean): Promise<void> { await this.memory.recordUsage(id, helped); }
  async quarantine(id: string, reason: string): Promise<SelfLearningMemory | undefined> { return this.memory.quarantine(id, reason); }
  async releaseQuarantine(id: string, developerConfirmed: boolean): Promise<SelfLearningMemory | undefined> { return this.memory.releaseQuarantine(id, developerConfirmed); }

  async resolveConflict(conflict: MemoryConflict, memories?: SelfLearningMemory[], currentExplicitUserInstruction?: string): Promise<MemoryConflict> {
    const all = memories ?? this.store.list();
    const resolved = this.conflicts.resolve(conflict, all, currentExplicitUserInstruction);
    if (resolved.status === 'resolved' && !currentExplicitUserInstruction) {
      const involved = all.filter((item) => conflict.memoryIds.includes(item.id));
      const winnerText = resolved.resolution ?? '';
      const losers = involved.filter((item) => item.content !== winnerText);
      for (const loser of losers) {
        const version = { version: (loser.versions.at(-1)?.version ?? 0) + 1, previousValue: loser.content, updatedValue: loser.content, changedAt: Date.now(), sourceOfChange: 'memory-conflict-resolution', reason: resolved.description, resolutionMethod: resolved.resolutionMethod ?? 'automatic' };
        const updated = { ...loser, verificationStatus: 'rejected' as const, trust: 'unverified' as const, behavioralInstruction: false, versions: [...loser.versions, version].slice(-50) };
        updated.currentHash = this.security.computeHash(updated);
        await this.store.update(loser.id, updated, 'system');
      }
    }
    await this.store.saveConflict(resolved);
    await this.store.appendAudit({ action: 'memory-conflict-resolution', actor: 'system', detail: JSON.stringify(resolved), timestamp: Date.now() }); return resolved;
  }

  /** Clear only the currently selected project/workspace. Global memory is never touched. */
  async clearProject(): Promise<number> {
    const projectIds = new Set([this.workspaceId, this.repositoryId, this.projectFingerprint, this.workspaceRoot].filter(Boolean) as string[]);
    if (projectIds.size === 0) return 0;
    return this.store.clear((memory) => {
      if (memory.scope.type === 'global') return false;
      const scopeIds = [memory.scope.workspaceId, memory.scope.repositoryId, memory.projectFingerprint, memory.scope.projectRoot].filter(Boolean) as string[];
      return scopeIds.some((id) => projectIds.has(id));
    }, 'developer');
  }
  async clearAll(): Promise<number> { return this.store.clear(() => true, 'developer'); }

  snapshot(): LearningCenterSnapshot {
    const memories = this.store.list(); const suspicious = this.security.detectPoisoning(memories); const conflicts: MemoryConflict[] = [];
    for (const memory of memories.filter((item) => item.verificationStatus !== 'rejected' && item.securityStatus !== 'blocked')) conflicts.push(...this.conflicts.detect(memory, memories));
    const history = this.store.audit();
    return {
      totalMemories: memories.length,
      projectMemories: memories.filter((item) => item.scope.type !== 'global').length,
      globalPreferences: memories.filter((item) => item.category === 'global-preference' || item.scope.type === 'global').length,
      learnedPatterns: memories.filter((item) => item.kind === 'pattern' || item.category === 'semantic-memory').length,
      successfulExperiences: memories.filter((item) => item.verificationStatus === 'verified' && item.category === 'episodic-memory').length,
      recentCorrections: memories.filter((item) => item.source.sourceClass === 'developer-approved-correction').slice(0, 10).length,
      knowledgeUpdates: history.filter((item) => item.action.includes('memory')).length,
      suspiciousMemories: suspicious.length,
      quarantinedMemories: memories.filter((item) => item.securityStatus === 'quarantined').length,
      integrityVerified: memories.filter((item) => this.security.verifyIntegrity(item)).length,
      integrityFailed: memories.filter((item) => !this.security.verifyIntegrity(item)).length,
      conflicts,
      memories,
      history,
      projectFingerprint: this.projectFingerprint,
      workspaceRoot: this.workspaceRoot,
    };
  }

  history() { return this.store.audit(); }
  close(): void { this.store.close?.(); }
  updateSettings(settings: SelfLearningSettings): void { this.settings = settings; }
  private enabled(): boolean { return this.settings.enabled; }
}

function emptyReport(dryRun: boolean): ConsolidationReport { return { duplicateGroupsMerged: 0, memoriesConsolidated: 0, outdatedRemoved: 0, contradictionsFlagged: 0, preservedEvidence: 0, importantPreserved: 0, dryRun, timestamp: Date.now() }; }

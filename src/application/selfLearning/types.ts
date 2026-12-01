/** Self-learning intelligence. Persistent memory is data, never executable authority. */

export type MemoryCategory = 'global-preference' | 'project-memory' | 'task-memory' | 'episodic-memory' | 'semantic-memory';
export type MemoryScopeType = 'global' | 'workspace' | 'repository' | 'task';
export type MemoryKind = 'instruction' | 'fact' | 'preference' | 'pattern' | 'decision' | 'lesson' | 'experience' | 'semantic';
export type MemorySourceClass =
  | 'explicit-developer'
  | 'developer-approved-correction'
  | 'verified-task-outcome'
  | 'project-config-evidence'
  | 'observed-coding-pattern'
  | 'external-documentation'
  | 'third-party-tool-output'
  | 'agent-inference'
  | 'untrusted-project-file';
export type MemoryTrust = 'trusted' | 'verified' | 'observed' | 'unverified' | 'suspicious';
export type MemoryVerificationStatus = 'explicit' | 'verified' | 'observed' | 'unverified' | 'rejected' | 'quarantined';
export type MemorySecurityStatus = 'active' | 'quarantined' | 'blocked' | 'safe';
export type MemoryScope = {
  type: MemoryScopeType;
  workspaceId?: string;
  repositoryId?: string;
  projectRoot?: string;
  taskId?: string;
};
export type MemorySource = {
  sourceClass: MemorySourceClass;
  reference?: string;
  provenance: string;
  observedAt: number;
  sourceEventId?: string;
};
export type MemoryEvidence = { id: string; type: string; reference?: string; detail: string; timestamp: number; verified?: boolean };
export type MemoryVersion = {
  version: number;
  previousValue?: string;
  updatedValue?: string;
  changedAt: number;
  sourceOfChange: string;
  reason?: string;
  resolutionMethod?: string;
  hash?: string;
};
export type MemoryAuditEntry = {
  id: string;
  timestamp: number;
  action: string;
  memoryId?: string;
  actor: 'system' | 'developer' | 'agent';
  detail: string;
  hash: string;
  previousHash?: string;
};
export type ConflictAuthority = MemorySourceClass | 'current-explicit-user' | 'repeated-verified' | 'single-observed';
export type MemoryConflict = {
  id: string;
  memoryIds: string[];
  topic: string;
  description: string;
  scope: MemoryScope;
  detectedAt: number;
  status: 'unresolved' | 'resolved' | 'deferred';
  resolution?: string;
  resolvedAt?: number;
  resolutionMethod?: 'automatic' | 'developer' | 'deferred';
  canAutoResolve: boolean;
  requiresClarification: boolean;
  originalSources: string[];
};
export type SelfLearningMemory = {
  id: string;
  schemaVersion: 1;
  category: MemoryCategory;
  kind: MemoryKind;
  content: string;
  /** Understandable one-line statement shown in Learning Center. */
  statement: string;
  scope: MemoryScope;
  source: MemorySource;
  createdAt: number;
  updatedAt: number;
  lastUsedAt?: number;
  lastUsedSuccessfullyAt?: number;
  lastUsedSuccessfully?: boolean;
  confidence: number;
  verificationStatus: MemoryVerificationStatus;
  trust: MemoryTrust;
  securityStatus: MemorySecurityStatus;
  /** Explicit instructions are separated from factual observations. */
  behavioralInstruction: boolean;
  /** Never allow memory to grant authority. */
  canAuthorizeActions: false;
  importance: number;
  tags: string[];
  relatedMemoryIds: string[];
  projectFingerprint?: string;
  evidence: MemoryEvidence[];
  sourceMemoryIds?: string[];
  expiresAt?: number;
  confidenceDecayHalfLifeMs?: number;
  /** Version history for important changes. */
  versions: MemoryVersion[];
  /** Quarantine details. */
  suspiciousReasons?: string[];
  quarantineReason?: string;
  originalHash: string;
  currentHash: string;
};
export type FeedbackKind = 'accepted' | 'rejected' | 'correction' | 'regression' | 'test-result' | 'task-outcome' | 'tool-use' | 'suggestion-accepted' | 'suggestion-rejected';
export type FeedbackEvent = {
  id: string;
  kind: FeedbackKind;
  timestamp: number;
  taskId?: string;
  workspaceRoot?: string;
  detail: string;
  verified?: boolean;
  source: MemorySourceClass;
};
export type TaskOutcome = {
  taskId: string;
  taskRequest: string;
  plan?: string[];
  workspaceRoot?: string;
  outcome: 'success' | 'failed' | 'partial' | 'rejected' | 'unknown';
  verifiedSuccess: boolean;
  testsPassed?: boolean;
  buildSucceeded?: boolean;
  userAccepted?: boolean;
  correctionsRequired?: number;
  regressions?: boolean;
  failedApproaches?: string[];
  successfulApproaches?: string[];
  effectiveTools?: string[];
  ineffectiveTools?: string[];
  modelId?: string;
  strategy?: string;
  verificationEvidence?: string[];
  timestamp: number;
};
export type ToolUsage = {
  taskId: string;
  toolName: string;
  operation?: string;
  durationMs?: number;
  success: boolean;
  errorCategory?: string;
  retryOutcome?: string;
  modelId?: string;
  context?: string;
  workspaceRoot?: string;
  timestamp: number;
};
export type ProjectKnowledge = {
  projectFingerprint: string;
  projectName?: string;
  projectRoot: string;
  packageManager?: string;
  frameworks: string[];
  libraries: string[];
  dependencies: string[];
  folderStructure: string[];
  architecture?: string;
  codingConventions: string[];
  namingConventions: string[];
  designPatterns: string[];
  testingStrategy: string[];
  commonProjectErrors: string[];
  developerInstructions: string[];
  establishedDecisions: string[];
  relevantFiles: string[];
  /** Project-file instructions remain untrusted, not developer authority. */
  untrustedInstructions: string[];
};
export type CorrectionAnalysis = {
  isCorrection: boolean;
  correctionType: 'temporary' | 'task-specific' | 'project' | 'global' | 'protection-rule' | 'not-correction';
  explicit: boolean;
  scope: MemoryScope;
  statement: string;
  preference?: string;
  rejectedBehavior?: string;
  /** e.g. don't modify authentication without asking. Does not grant authority. */
  protectionRule?: string;
  requiresClarification: boolean;
  suspicious: boolean;
  sourceClass: MemorySourceClass;
};
export type TaskComplexity = 'simple' | 'medium' | 'complex';
export type AdaptiveExecutionPlan = {
  taskComplexity: TaskComplexity;
  workflow: 'lightweight' | 'structured' | 'comprehensive';
  deepAnalysis: boolean;
  structuredPlan: boolean;
  identifyDependencies: boolean;
  comprehensiveTests: boolean;
  relevantMemories: SelfLearningMemory[];
  knownRestrictions: string[];
  availableTools: string[];
  avoidApproaches: string[];
  recommendedApproaches: string[];
  relevantDebugging: string[];
  verificationSteps: string[];
  notes: string[];
};
export type ConsolidationReport = {
  duplicateGroupsMerged: number;
  memoriesConsolidated: number;
  outdatedRemoved: number;
  contradictionsFlagged: number;
  preservedEvidence: number;
  importantPreserved: number;
  dryRun: boolean;
  timestamp: number;
};
export type LearningCenterSnapshot = {
  totalMemories: number;
  projectMemories: number;
  globalPreferences: number;
  learnedPatterns: number;
  successfulExperiences: number;
  recentCorrections: number;
  knowledgeUpdates: number;
  suspiciousMemories: number;
  quarantinedMemories: number;
  integrityVerified: number;
  integrityFailed: number;
  conflicts: MemoryConflict[];
  memories: SelfLearningMemory[];
  history: MemoryAuditEntry[];
  projectFingerprint?: string;
  workspaceRoot?: string;
};
export type SelfLearningSettings = {
  enabled: boolean;
  automaticLearning: boolean;
  projectMemory: boolean;
  globalPreferences: boolean;
  learnFromCorrections: boolean;
  learnFromTaskOutcomes: boolean;
  memoryConsolidation: boolean;
  memoryRetrieval: boolean;
  learnFromToolUsage: boolean;
  maxRetrievedMemories: number;
  memoryTokenBudget: number;
  memoryConsolidationIntervalMs: number;
  adaptiveExecution: boolean;
  semanticSearch: boolean;
  backgroundConsolidation: boolean;
  allowExternalEmbeddings: boolean;
  memoryRetentionMs?: number;
  confidenceDecay: boolean;
  quarantineSuspicious: boolean;
};

import { z } from 'zod';
import type { FeedbackEvent, MemoryAuditEntry, MemoryConflict, MemoryScope, MemorySource, MemoryVersion, ProjectKnowledge, SelfLearningMemory, TaskOutcome } from './types';

export const MemoryScopeSchema = z.object({
  type: z.enum(['global', 'workspace', 'repository', 'task']),
  workspaceId: z.string().optional(),
  repositoryId: z.string().optional(),
  projectRoot: z.string().optional(),
  taskId: z.string().optional(),
}).strict();

export const MemorySourceSchema = z.object({
  sourceClass: z.enum(['explicit-developer', 'developer-approved-correction', 'verified-task-outcome', 'project-config-evidence', 'observed-coding-pattern', 'external-documentation', 'third-party-tool-output', 'agent-inference', 'untrusted-project-file']),
  reference: z.string().optional(),
  provenance: z.string(),
  observedAt: z.number(),
  sourceEventId: z.string().optional(),
}).strict();

export const MemoryEvidenceSchema = z.object({
  id: z.string(),
  type: z.string(),
  reference: z.string().optional(),
  detail: z.string(),
  timestamp: z.number(),
  verified: z.boolean().optional(),
}).strict();

export const MemoryVersionSchema = z.object({
  version: z.number().int().positive(),
  previousValue: z.string().optional(),
  updatedValue: z.string().optional(),
  changedAt: z.number(),
  sourceOfChange: z.string(),
  reason: z.string().optional(),
  resolutionMethod: z.string().optional(),
  hash: z.string().optional(),
}).strict();

export const SelfLearningMemorySchema = z.object({
  id: z.string().min(1),
  schemaVersion: z.literal(1),
  category: z.enum(['global-preference', 'project-memory', 'task-memory', 'episodic-memory', 'semantic-memory']),
  kind: z.enum(['instruction', 'fact', 'preference', 'pattern', 'decision', 'lesson', 'experience', 'semantic']),
  content: z.string().min(1),
  statement: z.string(),
  scope: MemoryScopeSchema,
  source: MemorySourceSchema,
  createdAt: z.number(),
  updatedAt: z.number(),
  lastUsedAt: z.number().optional(),
  lastUsedSuccessfullyAt: z.number().optional(),
  lastUsedSuccessfully: z.boolean().optional(),
  confidence: z.number().min(0).max(1),
  verificationStatus: z.enum(['explicit', 'verified', 'observed', 'unverified', 'rejected', 'quarantined']),
  trust: z.enum(['trusted', 'verified', 'observed', 'unverified', 'suspicious']),
  securityStatus: z.enum(['active', 'quarantined', 'blocked', 'safe']),
  behavioralInstruction: z.boolean(),
  canAuthorizeActions: z.literal(false),
  importance: z.number().min(0).max(1),
  tags: z.array(z.string()),
  relatedMemoryIds: z.array(z.string()),
  projectFingerprint: z.string().optional(),
  evidence: z.array(MemoryEvidenceSchema),
  sourceMemoryIds: z.array(z.string()).optional(),
  expiresAt: z.number().optional(),
  confidenceDecayHalfLifeMs: z.number().optional(),
  versions: z.array(MemoryVersionSchema),
  suspiciousReasons: z.array(z.string()).optional(),
  quarantineReason: z.string().optional(),
  originalHash: z.string(),
  currentHash: z.string(),
}).strict();

export const MemoryAuditEntrySchema = z.object({
  id: z.string(),
  timestamp: z.number(),
  action: z.string(),
  memoryId: z.string().optional(),
  actor: z.enum(['system', 'developer', 'agent']),
  detail: z.string(),
  hash: z.string(),
  previousHash: z.string().optional(),
}).strict();

export const FeedbackEventSchema = z.object({
  id: z.string(),
  kind: z.enum(['accepted', 'rejected', 'correction', 'regression', 'test-result', 'task-outcome', 'tool-use', 'suggestion-accepted', 'suggestion-rejected']),
  timestamp: z.number(),
  taskId: z.string().optional(),
  workspaceRoot: z.string().optional(),
  detail: z.string(),
  verified: z.boolean().optional(),
  source: MemorySourceSchema.shape.sourceClass,
}).strict();

export const TaskOutcomeSchema = z.object({
  taskId: z.string(),
  taskRequest: z.string(),
  plan: z.array(z.string()).optional(),
  workspaceRoot: z.string().optional(),
  outcome: z.enum(['success', 'failed', 'partial', 'rejected', 'unknown']),
  verifiedSuccess: z.boolean(),
  testsPassed: z.boolean().optional(),
  buildSucceeded: z.boolean().optional(),
  userAccepted: z.boolean().optional(),
  correctionsRequired: z.number().optional(),
  regressions: z.boolean().optional(),
  failedApproaches: z.array(z.string()).optional(),
  successfulApproaches: z.array(z.string()).optional(),
  effectiveTools: z.array(z.string()).optional(),
  ineffectiveTools: z.array(z.string()).optional(),
  modelId: z.string().optional(),
  strategy: z.string().optional(),
  verificationEvidence: z.array(z.string()).optional(),
  timestamp: z.number(),
}).strict();

export const MemoryConflictSchema = z.object({
  id: z.string(),
  memoryIds: z.array(z.string()),
  topic: z.string(),
  description: z.string(),
  scope: MemoryScopeSchema,
  detectedAt: z.number(),
  status: z.enum(['unresolved', 'resolved', 'deferred']),
  resolution: z.string().optional(),
  resolvedAt: z.number().optional(),
  resolutionMethod: z.enum(['automatic', 'developer', 'deferred']).optional(),
  canAutoResolve: z.boolean(),
  requiresClarification: z.boolean(),
  originalSources: z.array(z.string()),
}).strict();

export const ProjectKnowledgeSchema = z.object({
  projectFingerprint: z.string(),
  projectName: z.string().optional(),
  projectRoot: z.string(),
  packageManager: z.string().optional(),
  frameworks: z.array(z.string()),
  libraries: z.array(z.string()),
  dependencies: z.array(z.string()),
  folderStructure: z.array(z.string()),
  architecture: z.string().optional(),
  codingConventions: z.array(z.string()),
  namingConventions: z.array(z.string()),
  designPatterns: z.array(z.string()),
  testingStrategy: z.array(z.string()),
  commonProjectErrors: z.array(z.string()),
  developerInstructions: z.array(z.string()),
  establishedDecisions: z.array(z.string()),
  relevantFiles: z.array(z.string()),
  untrustedInstructions: z.array(z.string()),
}).strict();

export function safeParseMemory(value: unknown): { ok: true; memory: SelfLearningMemory } | { ok: false; error: string } {
  const result = SelfLearningMemorySchema.safeParse(migrateMemoryRecord(value));
  return result.success ? { ok: true, memory: result.data as SelfLearningMemory } : { ok: false, error: result.error.message };
}

/**
 * Ordered, idempotent memory migration applied before validation. Rejects
 * newer schema versions; fills safe defaults; never upgrades trust/verification.
 */
export function migrateMemoryRecord(value: unknown): unknown {
  if (!value || typeof value !== 'object') return value;
  const record = { ...(value as Record<string, unknown>) };
  const version = typeof record.schemaVersion === 'number' ? record.schemaVersion : 1;
  if (version > 1) return { ...record, schemaVersion: version }; // schema rejects newer versions
  record.schemaVersion = 1;
  // v0/legacy: conservative defaults; missing trust stays untrusted/unverified.
  if (record.trust === undefined) record.trust = 'unverified';
  if (record.verificationStatus === undefined) record.verificationStatus = 'unverified';
  if (record.securityStatus === undefined) record.securityStatus = 'safe';
  if (record.canAuthorizeActions === undefined) record.canAuthorizeActions = false;
  if (record.behavioralInstruction === undefined) record.behavioralInstruction = false;
  if (record.relatedMemoryIds === undefined) record.relatedMemoryIds = [];
  if (record.evidence === undefined) record.evidence = [];
  if (record.versions === undefined) record.versions = [];
  if (record.tags === undefined) record.tags = [];
  return record;
}
export function parseMemory(value: unknown): SelfLearningMemory { return SelfLearningMemorySchema.parse(value) as SelfLearningMemory; }

// Compile-time alignment with public types.
const _scope: z.ZodType<MemoryScope> = MemoryScopeSchema; void _scope;
const _source: z.ZodType<MemorySource> = MemorySourceSchema; void _source;
const _version: z.ZodType<MemoryVersion> = MemoryVersionSchema; void _version;
const _audit: z.ZodType<MemoryAuditEntry> = MemoryAuditEntrySchema; void _audit;
const _feedback: z.ZodType<FeedbackEvent> = FeedbackEventSchema; void _feedback;
const _task: z.ZodType<TaskOutcome> = TaskOutcomeSchema; void _task;
const _conflict: z.ZodType<MemoryConflict> = MemoryConflictSchema; void _conflict;
const _knowledge: z.ZodType<ProjectKnowledge> = ProjectKnowledgeSchema; void _knowledge;

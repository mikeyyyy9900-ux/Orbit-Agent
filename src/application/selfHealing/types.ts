/** Structured self-healing environment diagnostics. No raw secrets. */

export type EnvironmentIssueSeverity = 'low' | 'medium' | 'high' | 'critical';
export type EnvironmentIssueStatus =
  | 'detected'
  | 'diagnosing'
  | 'awaiting-approval'
  | 'repairing'
  | 'verified'
  | 'failed'
  | 'dismissed';

export type EnvironmentIssueCategory =
  | 'terminal'
  | 'path'
  | 'runtime'
  | 'package'
  | 'git'
  | 'port'
  | 'permission'
  | 'network'
  | 'project'
  | 'agent-tool'
  | 'unknown';

export type EnvironmentRiskClass = 'read-only' | 'low' | 'requires-approval' | 'high-risk';

export type EnvironmentHealthStatus = 'healthy' | 'warning' | 'critical' | 'diagnosing' | 'awaiting-approval' | 'repairing' | 'verified' | 'failed';

export interface DiagnosticEvidence {
  source: string;
  description: string;
  timestamp: number;
  confidence: number;
  details?: Record<string, unknown>;
}

export interface SafeCommand {
  executable: string;
  args: string[];
  cwd?: string;
  /** Output limit in bytes. */
  outputLimit?: number;
  timeoutMs?: number;
  /** Read-only verification commands may run automatically. */
  readOnly?: boolean;
}

export interface EnvironmentIssue {
  id: string;
  category: EnvironmentIssueCategory;
  title: string;
  description: string;
  rootCause?: string;
  severity: EnvironmentIssueSeverity;
  /** 0..1 evidence confidence; never invented as 1 without evidence. */
  confidence: number;
  evidence: DiagnosticEvidence[];
  detectedAt: number;
  status: EnvironmentIssueStatus;
  affectedTool?: string;
  recommendedSolution?: string;
  fingerprint: string;
}

export type RepairAction =
  | { type: 'refresh-diagnostics'; description: string }
  | { type: 'reopen-terminal'; description: string; cwd?: string; name?: string }
  | { type: 'retry-read-only'; description: string; command: SafeCommand }
  | { type: 'set-user-path-entry'; description: string; mode: 'add' | 'remove'; entry: string }
  | { type: 'restore-user-path'; description: string; value: string }
  /** Structured approved command. Not arbitrary shell. Validated; no shell. */
  | { type: 'approved-command'; description: string; command: SafeCommand; risk: EnvironmentRiskClass }
  | { type: 'manual'; description: string; suggestedCommands?: string[] };

export interface VerificationStep {
  type: 'command' | 'executable' | 'path-entry' | 'port-free' | 'original-command' | 'manual';
  description: string;
  command?: SafeCommand;
  executable?: string;
  pathEntry?: string;
  port?: number;
  host?: string;
  /** For original-command, re-run only if readOnly. */
  requireReadOnly?: boolean;
  expectedExitCode?: number;
}

export interface RepairProposal {
  id: string;
  issueId: string;
  description: string;
  actions: RepairAction[];
  risk: EnvironmentRiskClass;
  requiresApproval: boolean;
  expectedOutcome: string;
  verificationSteps: VerificationStep[];
  rollbackPlan?: RepairAction[];
  /** Concrete copy-paste commands for users who prefer manual repair. */
  suggestedCommands?: string[];
}

export interface ApprovalDecision {
  approved: boolean;
  approvedByUser?: boolean;
  proposalId?: string;
  issueId?: string;
  highRiskConfirmed?: boolean;
  choice?: 'apply' | 'technical' | 'copy' | 'ignore' | 'dismiss';
}

export interface RepairAttempt {
  id: string;
  issueId: string;
  proposalId: string;
  startedAt: number;
  endedAt?: number;
  success: boolean;
  verified: boolean;
  message: string;
  before?: unknown;
  after?: unknown;
  output?: string;
  rollbackPerformed?: boolean;
  approvedByUser: boolean;
  actions: RepairAction[];
}

export interface VerificationResult {
  verified: boolean;
  evidence: DiagnosticEvidence[];
  message: string;
  manualVerificationRequired?: boolean;
}

export interface RepairResult {
  issueId: string;
  proposalId: string;
  success: boolean;
  verified: boolean;
  message: string;
  before?: unknown;
  after?: unknown;
  output?: string;
  restartRequired?: boolean;
  manualActionRequired?: boolean;
  rollbackPerformed?: boolean;
  attempt?: RepairAttempt;
}

export type EnvironmentEventType =
  | 'manual-scan'
  | 'command-failed'
  | 'executable-not-found'
  | 'agent-tool-failed'
  | 'workspace-changed'
  | 'project-config-changed'
  | 'extension-activated'
  | 'port-conflict'
  | 'permission-denied'
  | 'network-error'
  | 'original-operation-failed';

export interface EnvironmentEvent {
  type: EnvironmentEventType;
  timestamp: number;
  message?: string;
  /** Original failed operation. Sanitized by the engine before storage. */
  command?: SafeCommand & { exitCode?: number; stdout?: string; stderr?: string; durationMs?: number };
  tool?: {
    name: string;
    operation?: string;
    error?: string;
    exitCode?: number;
    cwd?: string;
    timestamp?: number;
    retrySafe?: boolean;
    args?: Record<string, unknown>;
  };
  path?: string;
  port?: number;
  host?: string;
  workspaceRoot?: string;
}

export interface ExecutableInfo {
  name: string;
  found: boolean;
  path?: string;
  version?: string;
  /** Where it was found, e.g. PATH or known-install-location. */
  source?: string;
  /** File exists AND is discoverable on PATH. */
  onPath?: boolean;
  error?: string;
}

export interface PathAnalysis {
  currentPath: string[];
  userPath?: string[];
  machinePath?: string[];
  duplicateEntries: string[];
  invalidEntries: string[];
  missingEntries: string[];
  staleProcessEntries: string[];
}

export interface TerminalShellInfo {
  kind: 'powershell' | 'cmd' | 'git-bash' | 'bash' | 'zsh' | 'sh' | 'fish' | 'other';
  executable?: string;
  /** VS Code configured profile, not proof it launched. */
  configuredProfile?: string;
  exists?: boolean;
  notes: string[];
}

export interface ProjectInfo {
  root?: string;
  trusted?: boolean;
  files: string[];
  packageManager?: 'npm' | 'pnpm' | 'yarn' | 'bun' | 'unknown';
  /** Names of scripts, not values. */
  packageScripts?: string[];
  /** Env keys only; values are never read into diagnostics. */
  envKeys?: string[];
  gitRepository?: boolean;
  gitDetachedHead?: boolean;
  gitHasConflicts?: boolean;
}

export interface EnvironmentSnapshot {
  scannedAt: number;
  platform: NodeJS.Platform;
  osRelease?: string;
  arch: string;
  workspaceRoot?: string;
  workspaceTrusted?: boolean;
  shell: TerminalShellInfo;
  terminalProfiles: string[];
  path: PathAnalysis;
  executables: ExecutableInfo[];
  project: ProjectInfo;
  /** Not supported/unverified fields are omitted, never fabricated. */
  unsupported?: string[];
}

export interface EnvironmentHealthSnapshot {
  status: EnvironmentHealthStatus;
  overview: {
    os: string;
    arch: string;
    shell?: string;
    workspaceRoot?: string;
    nodeVersion?: string;
    pythonVersion?: string;
    gitVersion?: string;
    packageManagers: string[];
    projectStatus?: string;
    lastDiagnosticAt?: number;
  };
  issues: EnvironmentIssue[];
  proposals: RepairProposal[];
  history: EnvironmentHistoryEntry[];
  timeline: EnvironmentHistoryEntry[];
}

export interface EnvironmentHistoryEntry {
  id: string;
  timestamp: number;
  kind: 'issue' | 'repair' | 'dismissed' | 'cleared' | 'scan';
  title: string;
  detail?: string;
  issueId?: string;
  success?: boolean;
  verified?: boolean;
  category?: string;
  severity?: EnvironmentIssueSeverity;
  /** Previously verified fix, used cautiously in future recommendations. */
  verifiedFixId?: string;
  workspaceRoot?: string;
}

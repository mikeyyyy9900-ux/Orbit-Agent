import { ApprovalManager } from './ApprovalManager';
import { DiagnosticEngine } from './DiagnosticEngine';
import { DiagnosticHistoryStore } from './DiagnosticHistoryStore';
import { EnvironmentScanner } from './EnvironmentScanner';
import { RecommendationEngine } from './RecommendationEngine';
import { RepairExecutor } from './RepairExecutor';
import { RootCauseAnalyzer } from './RootCauseAnalyzer';
import { VerificationEngine } from './VerificationEngine';
import type {
  ApprovalDecision,
  EnvironmentEvent,
  EnvironmentHealthSnapshot,
  EnvironmentHealthStatus,
  EnvironmentHistoryEntry,
  EnvironmentIssue,
  EnvironmentSnapshot,
  RepairProposal,
  RepairResult,
} from './types';

export class SelfHealingEngine {
  private readonly issues = new Map<string, EnvironmentIssue>();
  private readonly proposals = new Map<string, RepairProposal>();
  private readonly eventsByIssue = new Map<string, EnvironmentEvent>();
  private lastDiagnosticAt?: number;
  private lastSnapshot?: EnvironmentSnapshot;

  constructor(
    private readonly scanner: EnvironmentScanner,
    private readonly diagnostics: DiagnosticEngine,
    private readonly rootCauseAnalyzer: RootCauseAnalyzer,
    private readonly recommendations: RecommendationEngine,
    private readonly approvals: ApprovalManager,
    private readonly repairs: RepairExecutor,
    private readonly verification: VerificationEngine,
    private readonly history: DiagnosticHistoryStore,
    private readonly workspaceRoot?: string,
  ) {}

  async scan(): Promise<EnvironmentHealthSnapshot> {
    const event: EnvironmentEvent = { type: 'manual-scan', timestamp: Date.now(), workspaceRoot: this.workspaceRoot };
    const snapshot = await this.scanner.scan(this.workspaceRoot, true);
    this.lastSnapshot = snapshot;
    const issues = await this.diagnostics.diagnose(event, snapshot);
    this.mergeIssues(issues, event);
    await this.refreshProposals(snapshot);
    this.lastDiagnosticAt = Date.now();
    await this.history.append({ id: `scan-${this.lastDiagnosticAt}`, timestamp: this.lastDiagnosticAt, kind: 'scan', title: 'Environment scan', detail: `${issues.length} issue(s)`, workspaceRoot: this.workspaceRoot });
    return this.snapshot();
  }

  async handleEvent(event: EnvironmentEvent): Promise<EnvironmentIssue[]> {
    const snapshot = this.lastSnapshot ?? await this.scanner.scan(event.workspaceRoot ?? this.workspaceRoot, true);
    this.lastSnapshot = snapshot;
    const issues = await this.diagnostics.diagnose({ ...event, workspaceRoot: event.workspaceRoot ?? this.workspaceRoot }, snapshot);
    const merged = this.mergeIssues(issues, event);
    await this.refreshProposals(snapshot);
    this.lastDiagnosticAt = Date.now();
    for (const issue of merged) {
      await this.history.append({ id: `issue-${issue.id}-${Date.now()}`, timestamp: Date.now(), kind: 'issue', title: issue.title, detail: issue.description, issueId: issue.id, category: issue.category, severity: issue.severity, workspaceRoot: this.workspaceRoot });
    }
    return merged;
  }

  async applyRepair(issueId: string, proposalId: string, approval: ApprovalDecision, event?: EnvironmentEvent): Promise<RepairResult> {
    const issue = this.issues.get(issueId);
    const proposal = this.proposals.get(proposalId);
    if (!issue || !proposal) throw new Error('Unknown issue or repair proposal.');
    if (!this.approvals.authorize(approval, proposal)) throw new Error('Explicit user approval is required; silence/dismissal is not approval.');
    if (proposal.actions.length === 0 || proposal.actions.every((action) => action.type === 'manual')) {
      return { issueId, proposalId, success: false, verified: false, message: 'No automatic repair; manual verification required.', manualActionRequired: true };
    }

    issue.status = 'repairing';
    proposal.requiresApproval = true;
    const sourceEvent = event ?? this.eventsByIssue.get(issueId);
    const started = Date.now();
    const applied = await this.repairs.execute(proposal);
    const verification = await this.verification.verify(proposal, sourceEvent, this.workspaceRoot);
    const success = applied.success && verification.verified;
    const result: RepairResult = {
      ...applied,
      success,
      verified: verification.verified,
      message: success ? `Repair verified. ${verification.message}` : `Repair not verified. ${applied.message} ${verification.message}`,
      manualActionRequired: applied.manualActionRequired || verification.manualVerificationRequired || !verification.verified,
      attempt: {
        id: `attempt-${started}`,
        issueId,
        proposalId,
        startedAt: started,
        endedAt: Date.now(),
        success,
        verified: verification.verified,
        message: verification.message,
        before: applied.before,
        after: applied.after,
        output: applied.output,
        rollbackPerformed: applied.rollbackPerformed,
        approvedByUser: true,
        actions: proposal.actions,
      },
    };
    issue.status = success ? 'verified' : 'failed';
    await this.history.append({
      id: `repair-${started}`,
      timestamp: Date.now(),
      kind: 'repair',
      title: issue.title,
      detail: result.message,
      issueId,
      success,
      verified: verification.verified,
      category: issue.category,
      severity: issue.severity,
      verifiedFixId: success ? proposalId : undefined,
      workspaceRoot: this.workspaceRoot,
    });
    return result;
  }

  async dismiss(issueId: string): Promise<void> {
    const issue = this.issues.get(issueId);
    if (issue) issue.status = 'dismissed';
    await this.history.append({ id: `dismissed-${issueId}-${Date.now()}`, timestamp: Date.now(), kind: 'dismissed', title: issue?.title ?? issueId, issueId, workspaceRoot: this.workspaceRoot });
  }

  async clearHistory(): Promise<void> { await this.history.clear(); }

  snapshot(): EnvironmentHealthSnapshot {
    const issues = [...this.issues.values()].sort((a, b) => severityRank(b.severity) - severityRank(a.severity) || b.detectedAt - a.detectedAt);
    const proposals = [...this.proposals.values()];
    const entries = this.history.list(this.workspaceRoot);
    return {
      status: healthStatus(issues),
      overview: {
        os: this.lastSnapshot ? `${this.lastSnapshot.platform} ${this.lastSnapshot.osRelease ?? ''}`.trim() : process.platform,
        arch: this.lastSnapshot?.arch ?? process.arch,
        shell: this.lastSnapshot?.shell.executable ?? this.lastSnapshot?.shell.kind,
        workspaceRoot: this.workspaceRoot,
        nodeVersion: this.lastSnapshot?.executables.find((item) => item.name === 'node')?.version,
        pythonVersion: this.lastSnapshot?.executables.find((item) => item.name === 'python')?.version,
        gitVersion: this.lastSnapshot?.executables.find((item) => item.name === 'git')?.version,
        packageManagers: this.lastSnapshot ? [...new Set(this.lastSnapshot.executables.filter((item) => ['npm','pnpm','yarn','uv','poetry'].includes(item.name) && item.found).map((item) => item.name))] : [],
        projectStatus: this.lastSnapshot?.project.gitRepository ? 'git-repository' : this.lastSnapshot?.workspaceRoot ? 'workspace' : undefined,
        lastDiagnosticAt: this.lastDiagnosticAt,
      },
      issues,
      proposals,
      history: entries,
      timeline: entries,
    };
  }

  private mergeIssues(issues: EnvironmentIssue[], event: EnvironmentEvent): EnvironmentIssue[] {
    const merged: EnvironmentIssue[] = [];
    for (const issue of issues.map((item) => this.rootCauseAnalyzer.analyze(item))) {
      const previous = this.issues.get(issue.id);
      const combined: EnvironmentIssue = { ...issue, status: previous?.status === 'dismissed' ? 'dismissed' : issue.status, evidence: [...(previous?.evidence ?? []), ...issue.evidence].slice(-20) };
      this.issues.set(issue.id, combined);
      this.eventsByIssue.set(issue.id, event);
      merged.push(combined);
    }
    return merged;
  }

  private async refreshProposals(snapshot: EnvironmentSnapshot): Promise<void> {
    const history = this.history.list(this.workspaceRoot);
    for (const issue of this.issues.values()) {
      if (issue.status === 'dismissed' || issue.status === 'verified') continue;
      const proposal = this.recommendations.createProposal(issue, snapshot, history);
      this.proposals.set(proposal.id, proposal);
    }
  }
}

function healthStatus(issues: EnvironmentIssue[]): EnvironmentHealthStatus {
  const active = issues.filter((item) => item.status !== 'dismissed');
  if (active.some((item) => item.status === 'repairing')) return 'repairing';
  if (active.some((item) => item.status === 'awaiting-approval')) return 'awaiting-approval';
  if (active.some((item) => item.status === 'failed')) return 'failed';
  if (active.some((item) => item.severity === 'critical')) return 'critical';
  if (active.some((item) => item.severity === 'high' || item.severity === 'medium')) return 'warning';
  if (active.every((item) => item.status === 'verified') && active.length > 0) return 'verified';
  return active.length === 0 ? 'healthy' : 'warning';
}

function severityRank(severity: EnvironmentIssue['severity']): number { return severity === 'critical' ? 4 : severity === 'high' ? 3 : severity === 'medium' ? 2 : 1; }

import * as vscode from 'vscode';
import type { ApprovalDecision, RepairProposal } from './types';

export class ApprovalManager {
  authorize(decision: ApprovalDecision | undefined, proposal: RepairProposal): boolean {
    const preference = vscode.workspace.getConfiguration('orbit.selfHealing').get<string>('approvalPreference', 'always-for-system-changes');
    if (preference === 'always' && decision?.approvedByUser !== true) return false;
    if (!decision || decision.approved !== true || decision.approvedByUser !== true) return false;
    if (decision.proposalId && decision.proposalId !== proposal.id) return false;
    if (decision.issueId && decision.issueId !== proposal.issueId) return false;
    if (!proposal.requiresApproval) return true;
    if (proposal.risk === 'high-risk' && decision.highRiskConfirmed !== true) return false;
    return true;
  }

  /** VS Code native approval UI. Silence/dismissal is not approval. */
  async requestApproval(proposal: RepairProposal): Promise<ApprovalDecision> {
    const actions = proposal.actions.map((action) => action.description).join('\n');
    const message = `${proposal.description}\n\nRisk: ${proposal.risk}. Approval required: ${proposal.requiresApproval}.\n\nActions:\n${actions || '(no automatic actions)'}\n\nExpected: ${proposal.expectedOutcome}`;
    const choice = await vscode.window.showWarningMessage(message, { modal: true }, 'Apply Fix', 'Show Technical Details', 'Copy Suggested Commands', 'Ignore This Issue', 'Dismiss');
    if (choice === 'Apply Fix') {
      return { approved: true, approvedByUser: true, proposalId: proposal.id, issueId: proposal.issueId, choice: 'apply' };
    }
    if (choice === 'Show Technical Details') {
      await vscode.window.showInformationMessage(JSON.stringify(proposal, null, 2).slice(0, 4_000));
      return { approved: false, approvedByUser: false, choice: 'technical' };
    }
    if (choice === 'Copy Suggested Commands') {
      await vscode.env.clipboard.writeText((proposal.suggestedCommands ?? []).join('\n'));
      return { approved: false, approvedByUser: false, choice: 'copy' };
    }
    if (choice === 'Ignore This Issue') return { approved: false, approvedByUser: false, choice: 'ignore' };
    return { approved: false, approvedByUser: false, choice: 'dismiss' };
  }
}

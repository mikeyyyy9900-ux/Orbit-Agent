import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { RepairAction, RepairProposal, RepairResult } from './types';
import { isSafeCommand, normalizeCommand, runSafeCommand } from './safeCommand';
import { PathRepair } from './PathRepair';
import { RollbackManager } from './RollbackManager';

export class RepairExecutor {
  constructor(private readonly pathRepair = new PathRepair(), private readonly rollbackManager = new RollbackManager(), private readonly workspaceRoot?: string) {}

  async execute(proposal: RepairProposal): Promise<Omit<RepairResult, 'verified'>> {
    const started = Date.now();
    const outputs: string[] = [];
    let before: unknown;
    let after: unknown;
    let restartRequired = false;
    let appliedAny = false;
    let rollbackPerformed = false;

    for (const action of proposal.actions) {
      try {
        const result = await this.executeAction(action, proposal);
        appliedAny = appliedAny || result.applied;
        restartRequired = restartRequired || result.restartRequired;
        before = result.before ?? before;
        after = result.after ?? after;
        if (result.output) outputs.push(result.output);
      } catch (error) {
        // Safe rollback for state changes we can undo.
        rollbackPerformed = await this.rollbackManager.rollback(action, before);
        return {
          issueId: proposal.issueId,
          proposalId: proposal.id,
          success: false,
          message: `Repair failed: ${error instanceof Error ? error.message : String(error)}${rollbackPerformed ? ' Rolled back.' : ' No rollback performed.'}`,
          before, after,
          output: outputs.join('\n'),
          restartRequired,
          manualActionRequired: true,
          rollbackPerformed,
          attempt: { id: `attempt-${started}`, issueId: proposal.issueId, proposalId: proposal.id, startedAt: started, endedAt: Date.now(), success: false, verified: false, message: 'Repair action failed.', approvedByUser: true, actions: proposal.actions, before, after, output: outputs.join('\n'), rollbackPerformed },
        };
      }
    }

    return {
      issueId: proposal.issueId,
      proposalId: proposal.id,
      success: appliedAny || proposal.actions.every((action) => action.type === 'manual' || action.type === 'refresh-diagnostics'),
      message: appliedAny ? 'Repair action applied; verification pending.' : 'No automatic state change; verification pending.',
      before, after,
      output: outputs.join('\n'),
      restartRequired,
      manualActionRequired: proposal.actions.some((action) => action.type === 'manual'),
    };
  }

  private async executeAction(action: RepairAction, _proposal: RepairProposal): Promise<{ applied: boolean; restartRequired: boolean; before?: unknown; after?: unknown; output?: string }> {
    switch (action.type) {
      case 'refresh-diagnostics':
        return { applied: false, restartRequired: false };
      case 'reopen-terminal': {
        const cwd = action.cwd ?? this.workspaceRoot;
        vscode.window.createTerminal({ name: action.name ?? 'Orbit Environment', cwd }).show();
        return { applied: true, restartRequired: false };
      }
      case 'retry-read-only': {
        const command = normalizeCommand(action.command);
        if (!command.readOnly) throw new Error('retry-read-only action command is not marked readOnly.');
        const result = await runSafeCommand(command, this.workspaceRoot ?? process.cwd());
        return { applied: false, restartRequired: false, output: `${result.stdout}\n${result.stderr}`, after: result.exitCode };
      }
      case 'set-user-path-entry': {
        const result = await this.pathRepair.setUserPathEntry(action.mode, action.entry);
        return { applied: result.ok, restartRequired: result.restartRequired, before: result.before, after: result.after, output: result.message };
      }
      case 'restore-user-path': {
        const result = await this.pathRepair.restoreUserPath(action.value);
        return { applied: result.ok, restartRequired: result.restartRequired, before: result.before, after: result.after, output: result.message };
      }
      case 'approved-command': {
        if (!isSafeCommand(action.command)) throw new Error('Unsafe approved command rejected.');
        const command = normalizeCommand(action.command);
        if (command.cwd) await assertCwdInsideWorkspace(command.cwd, this.workspaceRoot);
        const result = await runSafeCommand(command, this.workspaceRoot ?? process.cwd());
        if (result.exitCode !== 0) throw new Error(`approved command exited ${result.exitCode}: ${result.stderr || result.stdout}`);
        return { applied: true, restartRequired: false, output: `${result.stdout}\n${result.stderr}` };
      }
      case 'manual':
        return { applied: false, restartRequired: false, output: action.suggestedCommands?.join('\n') };
    }
  }
}

async function assertCwdInsideWorkspace(cwd: string, workspaceRoot?: string): Promise<void> {
  const resolved = path.resolve(cwd);
  const stat = await fs.stat(resolved).catch(() => undefined);
  if (!stat?.isDirectory()) throw new Error('cwd does not exist or is not a directory.');
  if (workspaceRoot) {
    const root = path.resolve(workspaceRoot);
    const rel = path.relative(root, resolved);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('cwd escapes workspace root.');
  }
}

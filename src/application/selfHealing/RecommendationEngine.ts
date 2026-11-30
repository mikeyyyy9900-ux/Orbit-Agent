import * as path from 'node:path';
import type { EnvironmentHistoryEntry, EnvironmentIssue, EnvironmentSnapshot, RepairProposal, VerificationStep } from './types';

export class RecommendationEngine {
  createProposal(issue: EnvironmentIssue, snapshot: EnvironmentSnapshot, history: EnvironmentHistoryEntry[] = []): RepairProposal {
    const previousVerified = history.find((item) => item.kind === 'repair' && item.success && item.verified && item.category === issue.category);
    const base = {
      issueId: issue.id,
      requiresApproval: true,
      risk: 'requires-approval' as const,
    };

    // PATH: add only the directory containing the found executable; never rewrite all PATH.
    if (issue.category === 'path' && /installed but not discoverable on PATH/i.test(issue.title)) {
      const exePath = executablePathFromEvidence(issue);
      const exe = snapshot.executables.find((item) => item.name === issue.affectedTool);
      const dir = exePath ? path.dirname(exePath) : undefined;
      if (dir && snapshot.platform === 'win32') {
        const verificationSteps: VerificationStep[] = [
          { type: 'path-entry', description: `Verify ${dir} is on user PATH.`, pathEntry: dir },
          { type: 'executable', description: `Verify ${issue.affectedTool ?? 'tool'} is discoverable.`, executable: issue.affectedTool },
        ];
        if (exe?.name) verificationSteps.push({ type: 'command', description: `Check ${exe.name} version.`, command: { executable: exe.name, args: [exe.name === 'java' ? '-version' : '--version'], readOnly: true, timeoutMs: 5_000 } });
        return {
          ...base,
          id: `prop-${issue.id}`,
          description: `Add ${dir} to user PATH only. All existing entries are preserved; machine PATH is untouched.`,
          actions: [{ type: 'set-user-path-entry', description: `Add ${dir} to user PATH.`, mode: 'add', entry: dir }],
          expectedOutcome: `${issue.affectedTool ?? 'Tool'} becomes discoverable after restarting VS Code/terminal.`,
          verificationSteps,
          suggestedCommands: [`Set-ItemProperty HKCU:\\Environment Path '<existing-PATH>;${dir}'`],
        };
      }
    }

    if (issue.category === 'terminal' && /cannot be opened|executable.*not.*exist/i.test(issue.title)) {
      return {
        ...base,
        id: `prop-${issue.id}`,
        description: 'Open a fresh integrated terminal after correcting profile path.',
        actions: [{ type: 'reopen-terminal', description: 'Create a new terminal; does not kill processes.', name: 'Orbit Environment', cwd: snapshot.workspaceRoot }],
        risk: 'low',
        requiresApproval: true,
        expectedOutcome: 'New terminal uses current environment.',
        verificationSteps: [{ type: 'command', description: 'Check shell version.', command: { executable: snapshot.shell.executable ?? 'echo', args: [], readOnly: true, timeoutMs: 5_000 } }],
      };
    }

    return {
      ...base,
      id: `prop-${issue.id}`,
      description: issue.recommendedSolution ?? 'Review evidence; no automatic system change is proposed.',
      actions: [{ type: 'manual', description: issue.recommendedSolution ?? 'Manual investigation required.', suggestedCommands: suggestedCommands(issue) }],
      risk: 'read-only',
      requiresApproval: false,
      expectedOutcome: 'User reviews safe manual steps; Orbit does not claim an automatic repair.',
      verificationSteps: [{ type: 'manual', description: 'Re-run original operation and confirm no error.' }],
      suggestedCommands: suggestedCommands(issue),
      ...(previousVerified?.verifiedFixId ? { description: `${issue.recommendedSolution ?? ''} Previously verified fix id ${previousVerified.verifiedFixId}; re-verify in this environment.` } : {}),
    };
  }
}

function executablePathFromEvidence(issue: EnvironmentIssue): string | undefined {
  for (const item of issue.evidence) {
    const value = item.details?.path;
    if (typeof value === 'string') return value;
  }
  return undefined;
}

function suggestedCommands(issue: EnvironmentIssue): string[] {
  switch (issue.category) {
    case 'git': return ['git status', 'git rev-parse --show-toplevel'];
    case 'port': return ['netstat -ano'];
    case 'path': return ['where.exe node', 'where.exe npm', '$env:PATH'];
    case 'runtime': return ['node --version', 'python --version', 'git --version'];
    case 'package': return ['npm install', 'npm run build', 'npm test'];
    default: return [];
  }
}

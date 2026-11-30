import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText } from '../sanitize';
import { runSafeCommand } from '../safeCommand';

export class GitDoctor implements DiagnosticModule {
  readonly id = 'git-doctor';
  readonly name = 'Git Doctor';
  readonly category = 'git' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'manual-scan' || event.type === 'workspace-changed';
  }

  async diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const text = sanitizeDiagnosticText([event.message, event.command?.stderr, event.tool?.error].filter(Boolean).join('\n'), 3_000);
    const lower = text.toLowerCase();
    const git = snapshot.executables.find((item) => item.name === 'git');
    const root = snapshot.workspaceRoot;

    if (!git?.found) {
      issues.push(makeIssue({ category: 'git', title: 'Git executable missing', description: 'git was not found on PATH or known install locations.', rootCause: 'Git not installed or inaccessible.', severity: 'high', confidence: 0.85, recommendedSolution: 'Install Git or add its directory to PATH. Orbit does not run destructive Git repairs.', evidence: [evidence('git', 'git not found.', 0.85)] }));
      return issues;
    }
    if (/not a git repository|not inside a work tree/i.test(lower)) {
      issues.push(makeIssue({ category: 'git', title: 'Not a Git repository', description: text.slice(0, 500), rootCause: 'Current directory is not inside a Git work tree.', severity: 'medium', confidence: 0.8, recommendedSolution: 'Run git init after approval, or open a repository. Never auto-discard changes.', evidence: [evidence('git', 'Not a repo output.', 0.8)] }));
    }
    if (/authentication|permission denied|could not read from remote|403|401/i.test(lower)) {
      issues.push(makeIssue({ category: 'git', title: 'Git authentication/remote access problem', description: text.slice(0, 500), rootCause: 'Credentials or remote permissions.', severity: 'high', confidence: 0.7, recommendedSolution: 'Re-authenticate via credential manager; do not paste tokens into logs. No force push.', evidence: [evidence('git', 'Auth output.', 0.7)] }));
    }
    if (/merge conflict|unmerged|fix conflicts/i.test(lower) || snapshot.project.gitHasConflicts) {
      issues.push(makeIssue({ category: 'git', title: 'Merge conflicts present', description: 'Git reported conflicts or unmerged paths.', rootCause: 'Merge/rebase conflict.', severity: 'high', confidence: 0.85, recommendedSolution: 'Resolve conflicts manually. Orbit will not run reset/clean/force.', evidence: [evidence('git', 'Conflict output.', 0.85)] }));
    }

    if (root) {
      const status = await runSafeCommand({ executable: git.path ?? 'git', args: ['status', '--porcelain=v1', '-z'], cwd: root, timeoutMs: 10_000, outputLimit: 8_000, readOnly: true }, root);
      if (status.exitCode === 0) {
        const unmerged = status.stdout.split('\u0000').some((line) => /^(DD|AU|UD|UA|DU|AA|UU)/.test(line));
        const detached = snapshot.project.gitDetachedHead === true;
        if (unmerged) issues.push(makeIssue({ category: 'git', title: 'Unmerged paths', description: 'git status reports unmerged entries.', rootCause: 'Merge conflict.', severity: 'high', confidence: 0.9, recommendedSolution: 'Resolve conflicts; no destructive reset.', evidence: [evidence('git status', 'Unmerged status.', 0.9)] }));
        if (detached) issues.push(makeIssue({ category: 'git', title: 'Detached HEAD', description: 'Repository is not on a branch.', rootCause: 'HEAD points to a commit, not a branch.', severity: 'low', confidence: 0.9, recommendedSolution: 'Create or checkout a branch if needed; no automatic branch changes.', evidence: [evidence('git', 'HEAD is not ref.', 0.9)] }));
      }
    }
    return issues;
  }
}

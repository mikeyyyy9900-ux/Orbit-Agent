import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText } from '../sanitize';

export class PermissionDoctor implements DiagnosticModule {
  readonly id = 'permission-doctor';
  readonly name = 'Permission Doctor';
  readonly category = 'permission' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'permission-denied' || event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'manual-scan';
  }

  async diagnose(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const text = sanitizeDiagnosticText([event.message, event.command?.stderr, event.tool?.error].filter(Boolean).join('\n'), 2_000);
    const lower = text.toLowerCase();
    const issues: EnvironmentIssue[] = [];
    if (/eacces|eperm|access denied|permission denied|operation not permitted|readonly|read-only/i.test(lower) || event.type === 'permission-denied') {
      issues.push(makeIssue({
        category: 'permission',
        title: 'File or process access denied',
        description: text.slice(0, 800) || 'Permission denied.',
        rootCause: 'Insufficient user rights, read-only file, or organizational policy.',
        severity: 'high',
        confidence: 0.8,
        recommendedSolution: 'Grant minimum required permission; do not run agent as administrator; do not change ownership broadly.',
        evidence: [evidence('os', 'Permission error.', 0.8, { path: event.path })],
      }));
    }
    if (/cwd|working directory|not a folder|ENOENT.*directory/i.test(lower)) {
      issues.push(makeIssue({ category: 'terminal', title: 'Invalid working directory', description: text.slice(0, 500), rootCause: 'cwd does not exist or is not a directory.', severity: 'medium', confidence: 0.8, recommendedSolution: 'Use an existing directory inside workspace.', evidence: [evidence('terminal', 'cwd error.', 0.8, { path: event.command?.cwd })] }));
    }
    return issues;
  }
}

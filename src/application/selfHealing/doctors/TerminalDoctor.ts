import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText } from '../sanitize';

export class TerminalDoctor implements DiagnosticModule {
  readonly id = 'terminal-doctor';
  readonly name = 'Terminal Doctor';
  readonly category = 'terminal' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'command-failed' || event.type === 'executable-not-found' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'manual-scan';
  }

  async diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const shell = snapshot.shell;
    const command = event.command;
    const stderr = sanitizeDiagnosticText(command?.stderr ?? '', 1_000);
    const message = sanitizeDiagnosticText(event.message ?? event.tool?.error ?? '', 1_000);
    const combined = `${stderr}\n${message}`;

    if (!shell.executable && shell.kind !== 'other') {
      issues.push(makeIssue({ category: 'terminal', title: 'Shell executable not verified', description: `${shell.kind} shell is configured but its executable was not found.`, rootCause: 'Shell executable missing or misconfigured.', severity: 'high', confidence: 0.7, recommendedSolution: 'Check VS Code terminal profile path. Orbit will not weaken security restrictions.', evidence: [evidence('vscode', 'Shell executable not verified.', 0.7, { kind: shell.kind })] }));
    }
    if (shell.exists === false) {
      issues.push(makeIssue({ category: 'terminal', title: 'Configured shell cannot be opened', description: `Shell executable ${shell.executable ?? ''} does not exist.`, rootCause: 'terminal.integrated default profile points to a missing executable.', severity: 'high', confidence: 0.85, recommendedSolution: 'Choose a valid shell profile or correct its executable path.', evidence: [evidence('vscode', 'Configured shell path does not exist.', 0.85, { executable: shell.executable })] }));
    }
    // cwd validation failures are reported by PermissionDoctor/runSafeCommand.
    if (/EPERM|EACCES|access denied|operation not permitted/i.test(combined)) {
      issues.push(makeIssue({ category: 'permission', title: 'Terminal execution permission denied', description: combined.slice(0, 500), rootCause: 'Operating system or policy blocked process creation.', severity: 'high', confidence: 0.75, recommendedSolution: 'Do not disable security. Ask administrator; use a trusted workspace/user scope.', evidence: [evidence('terminal', 'Permission error.', 0.75)] }));
    }
    if (/blocked|policy|AppLocker|WDAC|SmartScreen|Defender/i.test(combined)) {
      issues.push(makeIssue({ category: 'terminal', title: 'Execution restricted by security policy', description: combined.slice(0, 500), rootCause: 'Antivirus, SmartScreen, AppLocker, WDAC or organizational policy.', severity: 'high', confidence: 0.6, recommendedSolution: 'Explain restriction; request administrator-approved alternative. Orbit will not disable protections.', evidence: [evidence('terminal', 'Security policy mention.', 0.6)] }));
    }
    if (/timed out|ETIMEDOUT/i.test(combined)) {
      issues.push(makeIssue({ category: 'terminal', title: 'Terminal process timed out', description: combined.slice(0, 500), rootCause: 'Process exceeded timeout.', severity: 'medium', confidence: 0.8, recommendedSolution: 'Use bounded retry only if operation is safe; check for hangs.', evidence: [evidence('terminal', 'Timeout.', 0.8, { durationMs: command?.durationMs })] }));
    }
    if (/quote|quoting|unexpected token|unterminated/i.test(combined)) {
      issues.push(makeIssue({ category: 'terminal', title: 'Incorrect command quoting', description: combined.slice(0, 500), rootCause: 'Arguments were not passed as a structured array.', severity: 'medium', confidence: 0.7, recommendedSolution: 'Use argument arrays; no shell string. Orbit always runs shell:false.', evidence: [evidence('terminal', 'Quoting error.', 0.7)] }));
    }
    return issues;
  }
}

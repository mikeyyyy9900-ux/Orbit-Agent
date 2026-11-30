import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';

export class PathDoctor implements DiagnosticModule {
  readonly id = 'path-doctor';
  readonly name = 'PATH Doctor';
  readonly category = 'path' as const;

  appliesTo(_event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean { return true; }

  async diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const path = snapshot.path;
    const text = [event.message, event.command?.stderr, event.command?.stdout, event.tool?.error].filter(Boolean).join('\n');

    if (path.staleProcessEntries.length > 0) {
      issues.push(makeIssue({
        category: 'path',
        title: 'Current process has stale PATH entries',
        description: `${path.staleProcessEntries.length} persisted PATH entr${path.staleProcessEntries.length === 1 ? 'y is' : 'ies are'} not present in this VS Code process.`,
        rootCause: 'User/machine PATH was changed after VS Code or this process started.',
        severity: 'medium',
        confidence: 0.85,
        recommendedSolution: 'Restart VS Code and any terminal to inherit the updated environment. No PATH values were overwritten.',
        evidence: [evidence('PATH', 'Persisted entries missing from current process PATH.', 0.85, { count: path.staleProcessEntries.length })],
      }));
    }

    if (path.duplicateEntries.length > 0) {
      issues.push(makeIssue({
        category: 'path',
        title: 'Duplicate PATH entries',
        description: `Duplicate entries detected: ${path.duplicateEntries.slice(0, 5).join(', ')}`,
        rootCause: 'The same directory appears multiple times in PATH.',
        severity: 'low',
        confidence: 0.9,
        recommendedSolution: 'Review duplicates; harmless duplicates do not need automatic removal.',
        evidence: [evidence('PATH', 'Duplicate normalized entries.', 0.9, { duplicates: path.duplicateEntries.slice(0, 10) })],
      }));
    }

    if (path.invalidEntries.length > 0) {
      issues.push(makeIssue({
        category: 'path',
        title: 'Invalid or missing PATH directories',
        description: `${path.invalidEntries.length} PATH entr${path.invalidEntries.length === 1 ? 'y does' : 'ies do'} not point to an existing directory.`,
        rootCause: 'Stale PATH entry or directory removed.',
        severity: 'medium',
        confidence: 0.8,
        recommendedSolution: 'Remove stale entries only after confirming they are unnecessary. Orbit does not rewrite all of PATH.',
        evidence: [evidence('PATH', 'Entries failed directory check.', 0.8, { count: path.invalidEntries.length })],
      }));
    }

    for (const exe of snapshot.executables) {
      if (exe.found && exe.onPath === false) {
        issues.push(makeIssue({
          category: 'path',
          title: `${exe.name} is installed but not discoverable on PATH`,
          description: `${exe.name} exists at ${exe.path ?? 'a known location'} but that directory is not on PATH.`,
          rootCause: 'Tool installed outside current PATH entries.',
          severity: 'high',
          confidence: 0.9,
          affectedTool: exe.name,
          recommendedSolution: `Add only ${exe.path ?? ''}'s directory to user PATH; preserve existing entries. Restart VS Code.`,
          evidence: [evidence('executable-locator', `${exe.name} found but not on PATH.`, 0.9, { path: exe.path })],
        }));
      } else if (!exe.found) {
        issues.push(makeIssue({
          category: 'path',
          title: `${exe.name} not found`,
          description: `${exe.name} was not found on PATH or known install locations.`,
          rootCause: 'Tool is not installed, or installed in an unknown location.',
          severity: exe.name === 'node' || exe.name === 'git' ? 'high' : 'medium',
          confidence: 0.75,
          affectedTool: exe.name,
          recommendedSolution: `Install ${exe.name} through an approved channel, or add its directory to PATH if already installed. Orbit does not install software automatically.`,
          evidence: [evidence('executable-locator', `${exe.name} not found.`, 0.75)],
        }));
      }
    }

    const lowered = text.toLowerCase();
    if (/command not found|not recognized|'[^']*' is not recognized|is not recognized as an internal|enoent/.test(lowered)) {
      // Avoid duplicating per-executable findings when we already emitted them.
      if (!issues.some((item) => item.title.includes('not found'))) {
        issues.push(makeIssue({
          category: 'path',
          title: 'Executable not found for failed command',
          description: sanitizeFallback(text),
          rootCause: 'The command was not found on PATH or the executable name is incorrect.',
          severity: 'high',
          confidence: 0.7,
          affectedTool: event.command?.executable ?? event.tool?.name,
          recommendedSolution: 'Verify the executable name, check PATH, and confirm the tool is installed.',
          evidence: [evidence('terminal', 'Command-not-found output.', 0.7, { executable: event.command?.executable })],
        }));
      }
    }

    return issues;
  }
}

function sanitizeFallback(text: string): string { return text.replace(/\s+/g, ' ').trim().slice(0, 500); }

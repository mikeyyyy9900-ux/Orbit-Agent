import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';

export class RuntimeDoctor implements DiagnosticModule {
  readonly id = 'runtime-doctor';
  readonly name = 'Runtime Doctor';
  readonly category = 'runtime' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'manual-scan' || event.type === 'project-config-changed';
  }

  async diagnose(_event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const node = snapshot.executables.find((item) => item.name === 'node');
    const python = snapshot.executables.find((item) => item.name === 'python');
    const git = snapshot.executables.find((item) => item.name === 'git');
    const project = snapshot.project;
    const files = new Set(project.files);

    if (files.has('package.json') && !node?.found) {
      issues.push(makeIssue({ category: 'runtime', title: 'Node.js project but Node.js missing', description: 'package.json exists but node executable was not found.', rootCause: 'Node.js not installed or not in PATH.', severity: 'high', confidence: 0.85, recommendedSolution: 'Install Node.js through an approved channel or add its directory to PATH. No auto-install.', evidence: [evidence('project', 'package.json present; node not found.', 0.85)] }));
    }
    if ((files.has('requirements.txt') || files.has('pyproject.toml')) && !python?.found) {
      issues.push(makeIssue({ category: 'runtime', title: 'Python project but Python missing', description: 'Python project markers exist but python was not found.', rootCause: 'Python not installed or not in PATH.', severity: 'high', confidence: 0.85, recommendedSolution: 'Install Python or select the correct interpreter. No global package install.', evidence: [evidence('project', 'Python project marker; python not found.', 0.85)] }));
    }
    if (project.gitRepository && !git?.found) {
      issues.push(makeIssue({ category: 'git', title: 'Git repository but Git missing', description: '.git exists but git executable was not found.', rootCause: 'Git not installed or not in PATH.', severity: 'high', confidence: 0.85, recommendedSolution: 'Install Git or add its directory to PATH.', evidence: [evidence('project', '.git present; git not found.', 0.85)] }));
    }
    return issues;
  }
}

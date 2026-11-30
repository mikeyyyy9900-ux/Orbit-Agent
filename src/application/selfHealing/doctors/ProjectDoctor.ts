import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';

export class ProjectDoctor implements DiagnosticModule {
  readonly id = 'project-doctor';
  readonly name = 'Project Doctor';
  readonly category = 'project' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'manual-scan' || event.type === 'workspace-changed' || event.type === 'project-config-changed' || event.type === 'command-failed' || event.type === 'original-operation-failed';
  }

  async diagnose(_event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const project = snapshot.project;
    const files = new Set(project.files);
    if (!project.root) return issues;

    if (files.has('package.json')) {
      if (!project.packageScripts || project.packageScripts.length === 0) {
        issues.push(makeIssue({ category: 'project', title: 'No package scripts defined', description: 'package.json has no scripts.', rootCause: 'Project scripts not configured.', severity: 'low', confidence: 0.7, recommendedSolution: 'Add build/test/lint scripts. Orbit does not invent commands.', evidence: [evidence('package.json', 'No scripts.', 0.7)] }));
      }
      if (!(files.has('package-lock.json') || files.has('pnpm-lock.yaml') || files.has('yarn.lock') || files.has('bun.lockb'))) {
        issues.push(makeIssue({ category: 'project', title: 'No lockfile present', description: 'Node project has no recognized lockfile.', rootCause: 'Dependency reproducibility reduced.', severity: 'medium', confidence: 0.7, recommendedSolution: 'Commit a lockfile after approval.', evidence: [evidence('project', 'No lockfile.', 0.7)] }));
      }
    }
    if ((files.has('requirements.txt') || files.has('pyproject.toml')) && !files.has('.python-version')) {
      issues.push(makeIssue({ category: 'project', title: 'No pinned Python version', description: 'Python project does not declare .python-version.', rootCause: 'Runtime reproducibility.', severity: 'low', confidence: 0.6, recommendedSolution: 'Add .python-version if desired.', evidence: [evidence('project', 'No .python-version.', 0.6)] }));
    }
    if (files.has('pnpm-lock.yaml') && project.packageManager !== 'pnpm') {
      issues.push(makeIssue({ category: 'package', title: 'Package manager mismatch', description: 'pnpm-lock.yaml exists but packageManager is not pnpm.', rootCause: 'Wrong package manager may be used.', severity: 'medium', confidence: 0.7, recommendedSolution: 'Use pnpm consistently; no auto change.', evidence: [evidence('project', 'Lockfile/packageManager mismatch.', 0.7)] }));
    }
    return issues;
  }
}

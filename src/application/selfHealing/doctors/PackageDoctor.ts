import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText } from '../sanitize';

export class PackageDoctor implements DiagnosticModule {
  readonly id = 'package-doctor';
  readonly name = 'Package Doctor';
  readonly category = 'package' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'project-config-changed' || event.type === 'manual-scan';
  }

  async diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const text = sanitizeDiagnosticText([event.message, event.command?.stderr, event.command?.stdout, event.tool?.error].filter(Boolean).join('\n'), 4_000);
    const lower = text.toLowerCase();
    const files = new Set(snapshot.project.files);
    const pm = snapshot.project.packageManager ?? 'unknown';

    if (lower.includes('lockfile') || lower.includes('package-lock') || lower.includes('npm ci') || lower.includes('lock file')) {
      issues.push(makeIssue({ category: 'package', title: 'Lockfile inconsistency', description: text.slice(0, 800), rootCause: 'package.json and lockfile are out of sync or package manager differs.', severity: 'medium', confidence: 0.75, recommendedSolution: 'Regenerate lockfile with the project package manager after approval. Do not silently upgrade dependencies.', evidence: [evidence('package-manager', 'Lockfile error output.', 0.75, { packageManager: pm })] }));
    }
    if (/module not found|cannot find module|no matching distribution|missing dependency|peer dep/i.test(lower)) {
      issues.push(makeIssue({ category: 'package', title: 'Missing or incompatible dependency', description: text.slice(0, 800), rootCause: 'Dependency not installed or version incompatible.', severity: 'high', confidence: 0.8, recommendedSolution: 'Install project dependencies in the correct environment after approval; not globally.', evidence: [evidence('package-manager', 'Missing module output.', 0.8, { packageManager: pm })] }));
    }
    if (/network|econnrefused|enotfound|eai_again|registry|tunnel|proxy|tls|certificate/i.test(lower)) {
      issues.push(makeIssue({ category: 'network', title: 'Package registry connectivity problem', description: text.slice(0, 800), rootCause: 'Registry/network/proxy/TLS issue.', severity: 'medium', confidence: 0.65, recommendedSolution: 'Check bounded registry connectivity and proxy/TLS. Do not disable TLS verification.', evidence: [evidence('package-manager', 'Registry error.', 0.65)] }));
    }
    if (/EPERM|EACCES|permission|readonly|read-only/i.test(lower)) {
      issues.push(makeIssue({ category: 'permission', title: 'Package installation permission error', description: text.slice(0, 800), rootCause: 'Insufficient permissions for package manager.', severity: 'medium', confidence: 0.75, recommendedSolution: 'Use a user-local/project virtual environment; not admin.', evidence: [evidence('package-manager', 'Permission output.', 0.75)] }));
    }
    if (/pnpm-lock|yarn.lock|package-lock/i.test(text) && !(files.has('pnpm-lock.yaml') || files.has('yarn.lock') || files.has('package-lock.json'))) {
      issues.push(makeIssue({ category: 'package', title: 'Referenced lockfile missing', description: 'Package manager referenced a lockfile that is not present.', rootCause: 'Missing lockfile.', severity: 'medium', confidence: 0.7, recommendedSolution: 'Restore lockfile or use frozen-lockfile=false after approval.', evidence: [evidence('package-manager', 'Lockfile referenced but missing.', 0.7)] }));
    }
    return issues;
  }
}

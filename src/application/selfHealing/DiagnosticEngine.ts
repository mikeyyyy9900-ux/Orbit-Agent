import type { DiagnosticModule } from './DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from './types';

export class DiagnosticEngine {
  constructor(private readonly modules: DiagnosticModule[], private readonly enabledModules?: Set<string>) {}

  listModules(): Array<{ id: string; name: string; category: string }> { return this.modules.map((module) => ({ id: module.id, name: module.name, category: module.category })); }

  async diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const applicable = this.modules.filter((module) => (!this.enabledModules || this.enabledModules.has(module.id)) && module.appliesTo(event, snapshot));
    const results = await Promise.allSettled(applicable.map((module) => module.diagnose(event, snapshot)));
    const issues: EnvironmentIssue[] = [];
    for (const result of results) {
      if (result.status === 'fulfilled') issues.push(...result.value);
    }
    return dedupe(issues);
  }
}

function dedupe(issues: EnvironmentIssue[]): EnvironmentIssue[] {
  const seen = new Set<string>(); const out: EnvironmentIssue[] = [];
  for (const issue of issues) {
    if (seen.has(issue.fingerprint)) continue;
    seen.add(issue.fingerprint); out.push(issue);
  }
  return out;
}

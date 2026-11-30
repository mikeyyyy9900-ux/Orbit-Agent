import type { ToolCallView } from '../../../shared/protocol';
import type { VerificationReport } from '../orbitEvents';

export interface AcceptanceCriterion { id: string; description: string; verification: string; persisted: boolean; status: 'pending' | 'passed' | 'failed' | 'unverified'; evidence?: string; }

export function extractAcceptanceCriteria(userRequest: string): AcceptanceCriterion[] {
  const bullets = userRequest.split(/\n|;/).map((line) => line.trim()).filter((line) => line.length > 0).slice(0, 20);
  return (bullets.length > 0 ? bullets : [userRequest]).map((description, index) => ({
    id: `criterion-${index + 1}`,
    description: description.replace(/^[-*\d.)\s]+/, ''),
    verification: 'Inspect evidence and run relevant checks; never infer from model prose.',
    persisted: true,
    status: 'pending',
  }));
}

export class VerificationController {
  private readonly criteria = new Map<string, AcceptanceCriterion>();

  constructor(userRequest: string) {
    for (const criterion of extractAcceptanceCriteria(userRequest)) this.criteria.set(criterion.id, criterion);
  }

  list(): AcceptanceCriterion[] { return [...this.criteria.values()]; }

  markPassed(id: string, evidence: string): void { const c = this.criteria.get(id); if (c) { c.status = 'passed'; c.evidence = evidence; } }
  markFailed(id: string, evidence: string): void { const c = this.criteria.get(id); if (c) { c.status = 'failed'; c.evidence = evidence; } }
  markUnverified(id: string, evidence?: string): void { const c = this.criteria.get(id); if (c) { c.status = 'unverified'; c.evidence = evidence; } }

  verify(tools: ToolCallView[], diagnostics: string[] = [], reviewedFiles: string[] = []): VerificationReport {
    const failed = this.list().filter((criterion) => criterion.status === 'failed');
    const passed = this.list().filter((criterion) => criterion.status === 'passed');
    const unverified = this.list().filter((criterion) => criterion.status !== 'passed');
    return {
      passedCriteria: passed.map((criterion) => criterion.description),
      failedCriteria: failed.map((criterion) => criterion.description),
      testsExecuted: tools.filter((tool) => /test|vitest|jest|pytest/i.test(tool.name)).map((tool) => tool.summary ?? tool.name),
      diagnostics,
      reviewedFiles,
      remainingRisks: failed.length > 0 ? ['Failed acceptance criteria remain.'] : [],
      unverifiedBehavior: unverified.filter((criterion) => criterion.status !== 'failed').map((criterion) => criterion.description),
    };
  }

  canComplete(report: VerificationReport): boolean { return report.failedCriteria.length === 0 && report.diagnostics.length === 0; }
}

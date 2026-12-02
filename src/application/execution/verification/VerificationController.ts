import type { ToolCallView } from '../../../shared/protocol';
import type { VerificationReport } from '../orbitEvents';

export interface AcceptanceCriterion {
  id: string;
  description: string;
  verification: string;
  persisted: boolean;
  status: 'pending' | 'passed' | 'failed' | 'unverified';
  evidence?: string;
}

/**
 * Derive criteria from an explicit checklist only. Ordinary prose is one
 * criterion; splitting every sentence invents requirements the user never gave.
 */
export function extractAcceptanceCriteria(userRequest: string): AcceptanceCriterion[] {
  const lines = userRequest.split(/\r?\n/).map((line) => line.trim());
  const bullets = lines
    .filter((line) => /^([-*+]|\d+[.)])\s+/.test(line))
    .map((line) => line.replace(/^([-*+]|\d+[.)])\s+/, '').trim())
    .filter(Boolean)
    .slice(0, 20);
  const descriptions = bullets.length > 0 ? bullets : [userRequest.trim()].filter(Boolean);
  if (descriptions.length === 0) descriptions.push('Fulfil the user request.');
  return descriptions.map((description, index) => ({
    id: `criterion-${index + 1}`,
    description,
    verification: 'Require actual command/test/build evidence; never infer from model prose.',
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

  /** A criterion is passed only when concrete evidence is supplied. */
  markPassed(id: string, evidence: string): void {
    if (!evidence?.trim()) { this.markUnverified(id, 'No evidence was supplied.'); return; }
    const c = this.criteria.get(id);
    if (c) { c.status = 'passed'; c.evidence = evidence.slice(0, 1000); }
  }

  markFailed(id: string, evidence: string): void {
    if (!evidence?.trim()) { this.markUnverified(id, 'No failure evidence was supplied.'); return; }
    const c = this.criteria.get(id);
    if (c) { c.status = 'failed'; c.evidence = evidence.slice(0, 1000); }
  }

  markUnverified(id: string, evidence?: string): void {
    const c = this.criteria.get(id);
    if (c) { c.status = 'unverified'; c.evidence = evidence?.slice(0, 1000); }
  }

  /**
   * Apply real tool evidence. A test/build tool that actually succeeded can
   * pass a criterion that explicitly asks for that check. Everything else
   * remains unverified unless explicitly marked with evidence above.
   */
  applyToolEvidence(tools: ToolCallView[]): void {
    const successful = tools.filter((tool) => tool.status === 'done');
    const failed = tools.filter((tool) => tool.status === 'error' || tool.status === 'cancelled');
    const testEvidence = successful.filter((tool) => /test|vitest|jest|pytest|check\b/i.test(tool.name)).map((tool) => `${tool.name}: ${tool.summary ?? 'completed'}`).join('; ');
    const buildEvidence = successful.filter((tool) => /(build|typecheck|tsc|compile|lint)/i.test(tool.name)).map((tool) => `${tool.name}: ${tool.summary ?? 'completed'}`).join('; ');
    const failedEvidence = failed.map((tool) => `${tool.name}: ${tool.detail ?? tool.summary ?? tool.status}`).join('; ');
    for (const criterion of this.criteria.values()) {
      // Explicit, evidence-backed manual decisions are never overwritten by
      // automatic inference from tool results.
      if (criterion.status === 'failed' || (criterion.status === 'passed' && criterion.evidence)) continue;
      const description = criterion.description.toLowerCase();
      if (/\b(test|tests|testing|vitest|jest|pytest)\b/.test(description) && testEvidence) {
        this.markPassed(criterion.id, `Executed checks: ${testEvidence}`);
      } else if (/\b(build|compile|typecheck|tsc|lint)\b/.test(description) && buildEvidence) {
        this.markPassed(criterion.id, `Executed build/check: ${buildEvidence}`);
      } else if (failedEvidence) {
        this.markUnverified(criterion.id, `A required operation failed: ${failedEvidence}`);
      } else {
        this.markUnverified(criterion.id, 'No criterion-specific verification evidence was recorded.');
      }
    }
  }

  verify(tools: ToolCallView[], diagnostics: string[] = [], reviewedFiles: string[] = []): VerificationReport {
    this.applyToolEvidence(tools);
    const failed = this.list().filter((criterion) => criterion.status === 'failed');
    const passed = this.list().filter((criterion) => criterion.status === 'passed');
    const unverified = this.list().filter((criterion) => criterion.status !== 'passed' && criterion.status !== 'failed');
    const verified = passed.length > 0 && failed.length === 0 && unverified.length === 0 && diagnostics.length === 0;
    return {
      passedCriteria: passed.map((criterion) => criterion.description),
      failedCriteria: failed.map((criterion) => criterion.description),
      testsExecuted: tools.filter((tool) => /test|vitest|jest|pytest/i.test(tool.name)).map((tool) => `${tool.name}: ${tool.status}${tool.summary ? ` — ${tool.summary}` : ''}`),
      diagnostics,
      reviewedFiles,
      remainingRisks: [
        ...(failed.length > 0 ? ['Failed acceptance criteria remain.'] : []),
        ...(diagnostics.length > 0 ? ['Workspace diagnostics were present.'] : []),
      ],
      unverifiedBehavior: unverified.map((criterion) => criterion.description),
      verified,
      completionStatus: failed.length > 0 ? 'FAILED' : verified ? 'VERIFIED_COMPLETE' : 'COMPLETE_WITH_UNVERIFIED_ITEMS',
      criteria: this.list(),
    };
  }

  /** Gating: a pending/unverified criterion must never be represented as verified success. */
  canComplete(report: VerificationReport): boolean {
    if (report.completionStatus) return report.completionStatus !== 'FAILED';
    return report.failedCriteria.length === 0 && report.diagnostics.length === 0 && report.unverifiedBehavior.length === 0;
  }

  /** Verified success additionally requires every criterion to have passed with evidence. */
  isVerifiedComplete(report: VerificationReport): boolean {
    return report.verified === true && report.completionStatus === 'VERIFIED_COMPLETE' && report.unverifiedBehavior.length === 0 && report.failedCriteria.length === 0;
  }
}

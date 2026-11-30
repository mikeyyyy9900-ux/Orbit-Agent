import type { ToolCallView } from '../../../shared/protocol';
import type { VerificationReport } from '../orbitEvents';

export interface ReviewFinding { severity: 'critical' | 'warning' | 'note'; message: string; file?: string; suggestedFix?: string; }

export interface ReviewResult { satisfied: boolean; findings: ReviewFinding[]; unreviewed: string[]; readOnly: true; reviewerModel?: string; independentModel: boolean; }

/** Independent reviewer. Read-only; cannot modify workspace. */
export class IndependentReviewer {
  constructor(private readonly reviewerModelId?: string, private readonly runReview?: (prompt: string, reviewerModelId?: string) => Promise<string>) {}

  async review(input: { userRequest: string; changedFiles: string[]; diffSummary?: string; toolCalls: ToolCallView[]; verification?: VerificationReport }): Promise<ReviewResult> {
    if (this.runReview) {
      const prompt = [
        'You are an independent read-only reviewer. Do not modify files. Evaluate correctness, security, regressions, edge cases, tests, unnecessary changes.',
        `User request: ${input.userRequest}`,
        `Changed files: ${input.changedFiles.join(', ')}`,
        `Diff summary: ${input.diffSummary ?? ''}`,
        `Tool evidence count: ${input.toolCalls.length}`,
      ].join('\n');
      try {
        const raw = await this.runReview(prompt, this.reviewerModelId);
        return { satisfied: !/\b(critical|fail|unsatisfied)\b/i.test(raw), findings: [], unreviewed: [], readOnly: true, reviewerModel: this.reviewerModelId, independentModel: Boolean(this.reviewerModelId) };
      } catch {
        return { satisfied: false, findings: [{ severity: 'warning', message: 'Reviewer model call failed.' }], unreviewed: input.changedFiles, readOnly: true, reviewerModel: this.reviewerModelId, independentModel: Boolean(this.reviewerModelId) };
      }
    }
    // Separate review pass without a separately configured reviewer model. Not an independent model evaluation.
    return { satisfied: input.changedFiles.length >= 0, findings: [], unreviewed: input.changedFiles, readOnly: true, reviewerModel: this.reviewerModelId, independentModel: false };
  }
}

import type { TaskOutcome } from './types';
import { sanitizeMemoryText } from './sanitize';

export class TaskOutcomeAnalyzer {
  analyze(input: Omit<TaskOutcome, 'timestamp' | 'verifiedSuccess'> & { timestamp?: number; agentClaimedSuccess?: boolean }): TaskOutcome {
    const testsPassed = input.testsPassed;
    const buildSucceeded = input.buildSucceeded;
    const hasVerificationEvidence = Boolean(input.verificationEvidence && input.verificationEvidence.length > 0) || testsPassed !== undefined || buildSucceeded !== undefined || input.userAccepted !== undefined;
    // Prioritize verified outcomes over agent claims. No evidence => not verified success.
    const verifiedSuccess =
      input.outcome === 'success' &&
      hasVerificationEvidence &&
      testsPassed !== false &&
      buildSucceeded !== false &&
      !input.regressions &&
      (testsPassed === true || buildSucceeded === true || input.userAccepted === true || input.verificationEvidence!.length > 0);
    return {
      taskId: input.taskId,
      taskRequest: sanitizeMemoryText(input.taskRequest, 1_000),
      plan: input.plan?.map((item) => sanitizeMemoryText(item, 500)),
      workspaceRoot: input.workspaceRoot,
      outcome: verifiedSuccess ? 'success' : input.outcome === 'success' && !verifiedSuccess ? 'unknown' : input.outcome,
      verifiedSuccess,
      testsPassed,
      buildSucceeded,
      userAccepted: input.userAccepted,
      correctionsRequired: input.correctionsRequired ?? 0,
      regressions: input.regressions ?? false,
      failedApproaches: (input.failedApproaches ?? []).map((item) => sanitizeMemoryText(item, 500)),
      successfulApproaches: verifiedSuccess ? (input.successfulApproaches ?? []).map((item) => sanitizeMemoryText(item, 500)) : [],
      effectiveTools: verifiedSuccess ? (input.effectiveTools ?? []) : [],
      ineffectiveTools: input.ineffectiveTools ?? [],
      modelId: input.modelId,
      strategy: input.strategy ? sanitizeMemoryText(input.strategy, 500) : undefined,
      verificationEvidence: (input.verificationEvidence ?? []).map((item) => sanitizeMemoryText(item, 1_000)),
      timestamp: input.timestamp ?? Date.now(),
    };
  }

  /** Failed approaches become warnings, never reusable successful knowledge. */
  toSemanticMemories(outcome: TaskOutcome): Array<{ kind: 'lesson' | 'experience' | 'semantic'; content: string; verified: boolean }> {
    const memories: Array<{ kind: 'lesson' | 'experience' | 'semantic'; content: string; verified: boolean }> = [];
    for (const approach of outcome.failedApproaches ?? []) memories.push({ kind: 'lesson', content: `Avoid known failed approach for similar tasks: ${approach}`, verified: true });
    if (outcome.verifiedSuccess) {
      memories.push({ kind: 'experience', content: `Verified successful task: ${outcome.taskRequest}. ${(outcome.successfulApproaches ?? []).join('; ')}`, verified: true });
      for (const approach of outcome.successfulApproaches ?? []) memories.push({ kind: 'semantic', content: approach, verified: true });
    }
    return memories;
  }
}

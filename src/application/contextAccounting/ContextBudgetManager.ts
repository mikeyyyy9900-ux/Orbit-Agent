import type { ModelDefinition } from '../../shared/protocol';
import { computeContextBudget } from '../../context/tokenBudget';
import type { ContextBudgetThresholds } from './types';

export const DEFAULT_CONTEXT_THRESHOLDS: ContextBudgetThresholds = { warning: 0.7, pressure: 0.85, critical: 0.95 };

export interface ContextBudgetView {
  known: boolean;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  inputBudget?: number;
  safetyTokens?: number;
  reservedTokens?: number;
  utilization?: number;
  remainingInputTokens?: number;
  level: 'unknown' | 'normal' | 'warning' | 'pressure' | 'critical';
}

export class ContextBudgetManager {
  constructor(private thresholds: ContextBudgetThresholds = DEFAULT_CONTEXT_THRESHOLDS) {}

  updateThresholds(thresholds: Partial<ContextBudgetThresholds>): void { this.thresholds = { ...this.thresholds, ...thresholds }; }

  calculate(model: ModelDefinition | undefined, currentTokens: number, safetyMargin: number): ContextBudgetView {
    if (!model || !Number.isFinite(model.contextWindowTokens) || model.contextWindowTokens <= 0) {
      return { known: false, level: 'unknown' };
    }
    const maxOutputTokens = Math.max(1, Math.min(model.maxOutputTokens, model.contextWindowTokens - 1));
    const budget = computeContextBudget({ contextWindowTokens: model.contextWindowTokens, maxOutputTokens, safetyMargin });
    const utilization = Math.max(0, currentTokens / budget.inputBudget);
    const level = utilization >= this.thresholds.critical ? 'critical'
      : utilization >= this.thresholds.pressure ? 'pressure'
        : utilization >= this.thresholds.warning ? 'warning' : 'normal';
    return {
      known: true,
      contextWindowTokens: model.contextWindowTokens,
      maxOutputTokens,
      inputBudget: budget.inputBudget,
      safetyTokens: budget.safetyTokens,
      reservedTokens: budget.reservedTokens,
      utilization,
      remainingInputTokens: Math.max(0, budget.inputBudget - currentTokens),
      level,
    };
  }
}

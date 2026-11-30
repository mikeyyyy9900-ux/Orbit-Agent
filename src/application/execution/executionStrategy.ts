/** Adaptive execution strategies. The runtime validates; model suggestions are not authoritative. */
export type ExecutionStrategy =
  | 'ANSWER'
  | 'SIMPLE_CHANGE'
  | 'BUG_FIX'
  | 'FEATURE'
  | 'LARGE_ARCHITECTURE'
  | 'RESEARCH'
  | 'GENERAL';

export function selectExecutionStrategy(text: string, mode: 'ask' | 'plan' | 'agent'): ExecutionStrategy {
  const t = text.toLowerCase();

  if (mode === 'ask') return 'ANSWER';

  if (/\bbug|fix|error|crash|failing test|regression|broken\b/.test(t)) return 'BUG_FIX';
  if (/\brefactor|architecture|redesign|restructure|migration|subagent|mcp\b/.test(t)) return 'LARGE_ARCHITECTURE';
  if (/\badd|implement|feature|create|build|support\b/.test(t)) return 'FEATURE';
  if (mode === 'agent' && /\brename|tweak|small|typo|format|adjust|update\b/.test(t)) return 'SIMPLE_CHANGE';
  if (/\bdocs|research|explain|investigate\b/.test(t)) return 'RESEARCH';

  return 'GENERAL';
}

export function isExecutionStrategy(value: string): value is ExecutionStrategy {
  return ['ANSWER', 'SIMPLE_CHANGE', 'BUG_FIX', 'FEATURE', 'LARGE_ARCHITECTURE', 'RESEARCH', 'GENERAL'].includes(value);
}

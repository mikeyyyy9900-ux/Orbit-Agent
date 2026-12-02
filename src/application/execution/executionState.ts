/** Explicit, durable execution states. Model text is never used to infer state. */
export type ExecutionState =
  | 'CREATED'
  | 'CLASSIFYING'
  | 'PLANNING'
  | 'READY'
  | 'RUNNING'
  | 'WAITING_FOR_APPROVAL'
  | 'PAUSED'
  | 'VERIFYING'
  | 'RECOVERING'
  | 'COMPLETED'
  | 'COMPLETED_VERIFIED'
  | 'COMPLETED_UNVERIFIED'
  | 'FAILED'
  | 'CANCELLED'
  | 'BLOCKED';

export const EXECUTION_STATES: readonly ExecutionState[] = [
  'CREATED',
  'CLASSIFYING',
  'PLANNING',
  'READY',
  'RUNNING',
  'WAITING_FOR_APPROVAL',
  'PAUSED',
  'VERIFYING',
  'RECOVERING',
  'COMPLETED',
  'COMPLETED_VERIFIED',
  'COMPLETED_UNVERIFIED',
  'FAILED',
  'CANCELLED',
  'BLOCKED',
];

const TRANSITIONS: Record<ExecutionState, readonly ExecutionState[]> = {
  CREATED: ['CLASSIFYING', 'PLANNING', 'READY', 'CANCELLED'],
  CLASSIFYING: ['PLANNING', 'READY', 'WAITING_FOR_APPROVAL', 'BLOCKED', 'FAILED', 'CANCELLED'],
  PLANNING: ['READY', 'WAITING_FOR_APPROVAL', 'PAUSED', 'BLOCKED', 'FAILED', 'CANCELLED'],
  READY: ['RUNNING', 'PAUSED', 'CANCELLED', 'BLOCKED'],
  RUNNING: ['WAITING_FOR_APPROVAL', 'PAUSED', 'VERIFYING', 'RECOVERING', 'COMPLETED', 'FAILED', 'CANCELLED', 'BLOCKED'],
  WAITING_FOR_APPROVAL: ['RUNNING', 'PAUSED', 'CANCELLED', 'BLOCKED', 'FAILED'],
  PAUSED: ['READY', 'RUNNING', 'CANCELLED'],
  VERIFYING: ['RECOVERING', 'COMPLETED', 'COMPLETED_VERIFIED', 'COMPLETED_UNVERIFIED', 'FAILED', 'CANCELLED', 'BLOCKED'],
  RECOVERING: ['RUNNING', 'VERIFYING', 'FAILED', 'CANCELLED', 'BLOCKED', 'PAUSED'],
  COMPLETED: [],
  COMPLETED_VERIFIED: [],
  COMPLETED_UNVERIFIED: [],
  FAILED: [],
  CANCELLED: [],
  BLOCKED: ['READY', 'RUNNING', 'CANCELLED', 'FAILED'],
};

export function canTransition(from: ExecutionState, to: ExecutionState): boolean {
  if (from === to) return false;
  return TRANSITIONS[from].includes(to);
}

export class InvalidExecutionTransitionError extends Error {
  constructor(readonly from: ExecutionState, readonly to: ExecutionState) {
    super(`Invalid execution transition: ${from} -> ${to}`);
    this.name = 'InvalidExecutionTransitionError';
  }
}

export class ExecutionStateMachine {
  private current: ExecutionState;

  constructor(initial: ExecutionState = 'CREATED') {
    this.current = initial;
  }

  get state(): ExecutionState {
    return this.current;
  }

  can(to: ExecutionState): boolean {
    return canTransition(this.current, to);
  }

  transition(to: ExecutionState): ExecutionState {
    if (!canTransition(this.current, to)) throw new InvalidExecutionTransitionError(this.current, to);
    this.current = to;
    return this.current;
  }
}

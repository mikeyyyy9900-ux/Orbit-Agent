import { describe, expect, it } from 'vitest';
import { canTransition, ExecutionStateMachine, InvalidExecutionTransitionError } from './executionState';

describe('execution state machine', () => {
  it('starts CREATED and allows only defined transitions', () => {
    const machine = new ExecutionStateMachine('CREATED');
    expect(machine.state).toBe('CREATED');
    expect(machine.can('RUNNING')).toBe(false);
    expect(() => machine.transition('RUNNING')).toThrowError(InvalidExecutionTransitionError);
    expect(machine.transition('CLASSIFYING')).toBe('CLASSIFYING');
    expect(machine.transition('READY')).toBe('READY');
    expect(machine.transition('RUNNING')).toBe('RUNNING');
    expect(machine.transition('VERIFYING')).toBe('VERIFYING');
    expect(machine.transition('COMPLETED')).toBe('COMPLETED');
    expect(machine.can('RUNNING')).toBe(false);
  });

  it('supports approval suspension, pause/resume, recovery, blocked and cancellation', () => {
    expect(canTransition('RUNNING', 'WAITING_FOR_APPROVAL')).toBe(true);
    expect(canTransition('WAITING_FOR_APPROVAL', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'PAUSED')).toBe(true);
    expect(canTransition('PAUSED', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'RECOVERING')).toBe(true);
    expect(canTransition('RECOVERING', 'RUNNING')).toBe(true);
    expect(canTransition('RUNNING', 'BLOCKED')).toBe(true);
    expect(canTransition('BLOCKED', 'CANCELLED')).toBe(true);
  });
});

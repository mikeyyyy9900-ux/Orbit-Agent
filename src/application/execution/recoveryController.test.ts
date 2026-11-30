import { describe, expect, it } from 'vitest';
import { classifyFailure, RecoveryController } from './recoveryController';

describe('recovery controller', () => {
  it('classifies failures', () => {
    expect(classifyFailure(new Error('HTTP 429 rate limit'))).toBe('RATE_LIMIT');
    expect(classifyFailure(new Error('ETIMEDOUT'))).toBe('NETWORK');
    expect(classifyFailure(new Error('malformed arguments for tool'))).toBe('TOOL_ARGUMENT');
    expect(classifyFailure(new Error('mode-forbidden: denied'))).toBe('PERMISSION_DENIED');
    expect(classifyFailure(new Error('cancelled'))).toBe('IRRECOVERABLE');
  });

  it('never retries permission denials or irrecoverable failures', () => {
    const recovery = new RecoveryController(3, 2);
    expect(recovery.canAttempt('PERMISSION_DENIED')).toBe(false);
    expect(recovery.canAttempt('IRRECOVERABLE')).toBe(false);
  });

  it('bounds recovery attempts per category and overall', () => {
    const recovery = new RecoveryController(2, 1);
    expect(recovery.canAttempt('TRANSIENT')).toBe(true);
    recovery.record('TRANSIENT');
    expect(recovery.canAttempt('TRANSIENT')).toBe(false);
    expect(recovery.attemptCount).toBe(1);
  });
});

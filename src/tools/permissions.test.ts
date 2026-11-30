import { describe, expect, it } from 'vitest';
import { OrbitError } from '../shared/errors';
import { assertCanModifyWorkspace, assertCanRunTerminal, assertCanUseNetwork, assertMode } from './permissions';
import { normalizeToolResult } from './toolHelpers';
import type { ToolRuntime } from './types';

function runtime(overrides: Partial<ToolRuntime> = {}): ToolRuntime {
  return {
    mode: 'agent',
    workspaceTrusted: true,
    enableTerminal: true,
    enableNetworkTools: true,
    ...overrides,
  } as ToolRuntime;
}

describe('tool-layer permission enforcement', () => {
  it('rejects terminal execution in ASK and PLAN mode', () => {
    expect(() => assertCanRunTerminal(runtime({ mode: 'ask' }))).toThrowError(OrbitError);
    expect(() => assertCanRunTerminal(runtime({ mode: 'plan' }))).toThrowError(OrbitError);
    expect(() => assertCanRunTerminal(runtime({ mode: 'ask' }))).toThrow(/not permitted/i);
  });

  it('rejects terminal when workspace trust or configuration prohibits it', () => {
    expect(() => assertCanRunTerminal(runtime({ workspaceTrusted: false }))).toThrow(/trusted workspace/i);
    expect(() => assertCanRunTerminal(runtime({ enableTerminal: false }))).toThrow(/disabled/i);
  });

  it('allows terminal only in trusted AGENT mode with terminal enabled', () => {
    expect(() => assertCanRunTerminal(runtime({ mode: 'agent', workspaceTrusted: true, enableTerminal: true }))).not.toThrow();
  });

  it('rejects file modification outside AGENT mode or untrusted workspaces', () => {
    expect(() => assertCanModifyWorkspace(runtime({ mode: 'ask' }), 'File editing')).toThrow(/not permitted/i);
    expect(() => assertCanModifyWorkspace(runtime({ mode: 'plan' }), 'File editing')).toThrow(/not permitted/i);
    expect(() => assertCanModifyWorkspace(runtime({ workspaceTrusted: false }), 'File editing')).toThrow(/trusted workspace/i);
  });

  it('rejects network when disabled', () => {
    expect(() => assertCanUseNetwork(runtime({ enableNetworkTools: false }))).toThrow(/disabled/i);
  });

  it('enforces mode-specific tools', () => {
    expect(() => assertMode(runtime({ mode: 'agent' }), 'plan', 'update_plan')).toThrow(OrbitError);
    expect(() => assertMode(runtime({ mode: 'plan' }), 'plan', 'update_plan')).not.toThrow();
  });
});

describe('structured ToolResult', () => {
  it('wraps raw success output consistently', () => {
    expect(normalizeToolResult({ ok: true, count: 1 })).toEqual({ success: true, data: { ok: true, count: 1 } });
  });

  it('maps raw failures to error.code/message/retryable', () => {
    expect(normalizeToolResult({ ok: false, error: 'nope' })).toEqual({
      success: false,
      data: { ok: false, error: 'nope' },
      error: { code: 'tool-error', message: 'nope', retryable: false },
    });
  });

  it('marks rejected approvals as requiresApproval and not retryable', () => {
    expect(normalizeToolResult({ ok: false, rejected: true, message: 'The user rejected this patch.' })).toMatchObject({
      success: false,
      requiresApproval: true,
      error: { code: 'approval-rejected', retryable: false },
    });
  });
});

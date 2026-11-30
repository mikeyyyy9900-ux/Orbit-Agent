import { OrbitError } from '../shared/errors';
import type { Mode } from '../shared/protocol';
import type { ToolRuntime } from './types';

/** Host-enforced permission checks. These run inside the tool layer; the model cannot bypass them. */
export function assertCanModifyWorkspace(runtime: ToolRuntime, operation: string): void {
  if (runtime.mode !== 'agent') {
    throw new OrbitError(
      'mode-forbidden',
      `${operation} is not permitted in ${runtime.mode.toUpperCase()} mode.`,
      'File modification is only allowed in AGENT mode.',
    );
  }
  assertTrustedWorkspace(runtime, operation);
}

export function assertCanRunTerminal(runtime: ToolRuntime): void {
  if (runtime.mode !== 'agent') {
    throw new OrbitError(
      'mode-forbidden',
      'Terminal execution is not permitted in ASK or PLAN mode.',
      'run_terminal_command is only available in AGENT mode.',
    );
  }
  assertTrustedWorkspace(runtime, 'Terminal execution');
  if (!runtime.enableTerminal) {
    throw new OrbitError('terminal-disabled', 'Terminal execution is disabled in Orbit settings.');
  }
}

export function assertCanUseNetwork(runtime: ToolRuntime): void {
  if (!runtime.enableNetworkTools) {
    throw new OrbitError('network-disabled', 'Network tools are disabled. Enable orbit.enableNetworkTools.');
  }
}

export function assertTrustedWorkspace(runtime: ToolRuntime, operation: string): void {
  if (!runtime.workspaceTrusted) {
    throw new OrbitError(
      'workspace-trust',
      `${operation} requires a trusted workspace.`,
      'Trust the workspace before Orbit Agent can inspect or change files or run commands.',
    );
  }
}

export function assertMode(runtime: ToolRuntime, mode: Mode, operation: string): void {
  if (runtime.mode !== mode) {
    throw new OrbitError(
      'mode-forbidden',
      `${operation} is only permitted in ${mode.toUpperCase()} mode.`,
      `Active mode is ${runtime.mode.toUpperCase()}.`,
    );
  }
}

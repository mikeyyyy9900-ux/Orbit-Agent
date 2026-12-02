import type { ToolRuntime } from './types';
import type { ToolPermissionRegistry } from '../security/ToolPermissionRegistry';

export interface AdmissionResult { allowed: boolean; reason?: string; deniedBy?: 'budget' | 'skill' | 'permission' | 'mode' | 'cancelled'; }

/**
 * Single admission boundary applied before any tool side effect. Ordered:
 * cancellation -> pre-op budget -> skill disallow -> host permission registry.
 * Permission registry remains authoritative; this never grants anything.
 */
export class ToolExecutionGateway {
  constructor(private readonly registry?: ToolPermissionRegistry) {}

  admit(toolName: string, runtime: ToolRuntime): AdmissionResult {
    if (runtime.signal.aborted) return { allowed: false, reason: 'The request was cancelled before the tool ran.', deniedBy: 'cancelled' };
    const budgetDenial = runtime.canStartToolCall?.(toolName);
    if (budgetDenial) return { allowed: false, reason: budgetDenial, deniedBy: 'budget' };
    if (runtime.disallowedTools?.includes(toolName)) return { allowed: false, reason: `Tool ${toolName} is disabled by the active skill.`, deniedBy: 'skill' };
    if (runtime.toolPermissions) {
      const decision = runtime.toolPermissions.check(toolName, {
        mode: runtime.mode,
        workspaceTrusted: runtime.workspaceTrusted,
        terminalEnabled: runtime.enableTerminal,
        networkEnabled: runtime.enableNetworkTools,
      });
      if (!decision.allowed) return { allowed: false, reason: decision.reason ?? `Tool ${toolName} is not permitted.`, deniedBy: 'permission' };
    }
    return { allowed: true };
  }
}

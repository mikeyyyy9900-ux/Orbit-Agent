import { z } from 'zod';
import { OrbitError } from '../shared/errors';
import { bindTool } from './toolHelpers';
import type { ToolRuntime } from './types';

const ROLES = ['EXPLORER', 'IMPLEMENTER', 'DEBUGGER', 'REVIEWER', 'TESTER', 'RESEARCHER'] as const;

/**
 * Host-dispatched specialist subagent. The model may request a scoped task, but
 * the host owns the child runtime, tool permissions, budgets, and cancellation.
 */
export function createSubagentTool(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'delegate_task',
      label: 'Delegating to a specialist',
      description:
        'Delegate one scoped task to a specialist subagent. EXPLORER, REVIEWER, DEBUGGER, TESTER and RESEARCHER are read-only. IMPLEMENTER may edit files under the same permissions and approvals as the main agent. The host enforces budgets and cancellation. Use for independent review or focused exploration, not to bypass permissions.',
      parameters: z.object({
        role: z.enum(ROLES).describe('Specialist role.'),
        prompt: z.string().min(1).max(4000).describe('The exact scoped task for the specialist.'),
        context: z.string().max(12_000).optional().describe('Relevant context, file paths, or findings.'),
        timeoutMs: z.number().int().min(10_000).max(600_000).optional(),
      }),
      runtime,
      run: async (args) => {
        if (!runtime.delegateTask) {
          throw new OrbitError('subagents-unavailable', 'Subagent dispatch is not available in this runtime.');
        }
        const result = await runtime.delegateTask({
          role: args.role,
          prompt: args.prompt,
          context: args.context ?? '',
          timeoutMs: args.timeoutMs,
        }, runtime);
        return { ok: result.completed, result };
      },
    }),
  ];
}

import type { FunctionTool } from '@google/adk';
import type { Mode } from '../shared/protocol';
import { createAgentTools } from './index';
import type { ToolRuntime } from './types';

/**
 * The execution engine owns permissions and tool availability. The agent model
 * only receives the resulting `FunctionTool`s and cannot construct or override
 * tools, mutate the policy, or bypass approval/workspace checks.
 */
export interface ExecutionEngine {
  createTools(runtime: ToolRuntime, mode: Mode): FunctionTool[];
}

export class LocalExecutionEngine implements ExecutionEngine {
  createTools(runtime: ToolRuntime, mode: Mode): FunctionTool[] {
    return createAgentTools(runtime, mode);
  }
}

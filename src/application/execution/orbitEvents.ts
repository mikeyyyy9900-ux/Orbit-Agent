import type { Mode, PlanStep, TodoItem, ToolCallView } from '../../shared/protocol';
import type { ExecutionState } from './executionState';
import type { ExecutionStrategy } from './executionStrategy';

/** Correlated events for the UI. No event is inferred from model prose. */
export type OrbitEvent =
  | { type: 'TASK_CREATED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'TASK_STATE_CHANGED'; taskId: string; conversationId: string; executionId: string; timestamp: number; from: ExecutionState; to: ExecutionState; reason?: string; relatedOperation?: string; checkpointId?: string }
  | { type: 'TASK_TRANSITION_REJECTED'; taskId: string; conversationId: string; executionId: string; timestamp: number; from: ExecutionState; to: ExecutionState; reason: string }
  | { type: 'PLAN_UPDATED'; taskId: string; conversationId: string; executionId: string; timestamp: number; plan: PlanStep[] }
  | { type: 'TODO_UPDATED'; taskId: string; conversationId: string; executionId: string; timestamp: number; todos: TodoItem[] }
  | { type: 'MODEL_REQUEST_STARTED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'MODEL_REQUEST_COMPLETED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'TOOL_STARTED'; taskId: string; conversationId: string; executionId: string; timestamp: number; toolInvocationId: string; tool: ToolCallView }
  | { type: 'TOOL_COMPLETED'; taskId: string; conversationId: string; executionId: string; timestamp: number; toolInvocationId: string; tool: ToolCallView }
  | { type: 'APPROVAL_REQUESTED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'APPROVAL_RESOLVED'; taskId: string; conversationId: string; executionId: string; timestamp: number; approved: boolean }
  | { type: 'FILE_CHANGED'; taskId: string; conversationId: string; executionId: string; timestamp: number; path?: string }
  | { type: 'SUBAGENT_STARTED'; taskId: string; conversationId: string; executionId: string; timestamp: number; subagentId: string }
  | { type: 'SUBAGENT_COMPLETED'; taskId: string; conversationId: string; executionId: string; timestamp: number; subagentId: string }
  | { type: 'RECOVERY_STARTED'; taskId: string; conversationId: string; executionId: string; timestamp: number; category: string; detail?: string }
  | { type: 'CHECKPOINT_CREATED'; taskId: string; conversationId: string; executionId: string; timestamp: number; checkpointId: string }
  | { type: 'VERIFICATION_STARTED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'VERIFICATION_COMPLETED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'TASK_COMPLETED'; taskId: string; conversationId: string; executionId: string; timestamp: number }
  | { type: 'TASK_FAILED'; taskId: string; conversationId: string; executionId: string; timestamp: number; error: string }
  | { type: 'TASK_CANCELLED'; taskId: string; conversationId: string; executionId: string; timestamp: number };

export interface ExecutionCheckpoint {
  id: string;
  executionId: string;
  taskId: string;
  state: ExecutionState;
  activeStep?: string;
  planSnapshot?: PlanStep[];
  todos?: TodoItem[];
  createdAt: number;
  workspaceVerified: boolean;
  /** Do not automatically repeat destructive operations on resume. */
  pendingDestructiveOperations: string[];
  note?: string;
}

export interface VerificationReport {
  passedCriteria: string[];
  failedCriteria: string[];
  testsExecuted: string[];
  diagnostics: string[];
  reviewedFiles: string[];
  remainingRisks: string[];
  unverifiedBehavior: string[];
  /** True only when every criterion has criterion-specific evidence and no failures remain. */
  verified?: boolean;
  completionStatus?: 'VERIFIED_COMPLETE' | 'COMPLETE_WITH_UNVERIFIED_ITEMS' | 'FAILED';
  criteria?: Array<{ id: string; description: string; status: 'pending' | 'passed' | 'failed' | 'unverified'; evidence?: string }>;
}

export interface ExecutionRecord {
  schemaVersion: 1;
  taskId: string;
  executionId: string;
  conversationId: string;
  workspaceRoot?: string;
  userRequest: string;
  mode: Mode;
  modelId?: string;
  providerId?: string;
  state: ExecutionState;
  strategy: ExecutionStrategy;
  activeStep?: string;
  plan?: PlanStep[];
  todos?: TodoItem[];
  events: OrbitEvent[];
  toolCalls: ToolCallView[];
  approvals: Array<{ id?: string; kind?: string; approved?: boolean; at: number }>;
  recoveryAttempts: number;
  verification?: VerificationReport;
  createdFileRefs: string[];
  modifiedFileRefs: string[];
  deletedFileRefs: string[];
  createdAt: number;
  updatedAt: number;
}

export type ExecutionEvent = OrbitEvent;

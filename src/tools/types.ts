import type {
  ApprovalMode,
  Mode,
  PlanStep,
  QuestionConfig,
  QuestionAnswer,
  TodoItem,
  ToolCallView,
} from '../shared/protocol';
import type { ApprovalService } from '../application/approvalService';
import type { PathGuard } from '../security/pathGuard';
import type { ToolPermissionRegistry } from '../security/ToolPermissionRegistry';
import type { SkillRegistry, SkillHookEvent } from '../application/skills/SkillRegistry';
import type { TestingIntegration } from '../application/testing/TestingIntegration';
import type { McpManager } from '../application/mcp/McpManager';
import type { SpecialistRole, SubagentResult } from '../application/subagents/SubagentOrchestrator';
import type { ContextAccountingService, ContextBudgetManager, PromptCacheRegistry } from '../application/contextAccounting';
import type { CommandRunner } from '../security/sandbox/types';
import type { RagService } from '../application/rag/RagService';

/**
 * Read-only capabilities plus host-controlled side effects. Nothing here is
 * exposed to the model as raw authority: tool implementations enforce
 * permissions themselves before acting.
 */
export interface ToolRuntime {
  /** Set by the extension/runtime from validated host state. Never parsed from model output or workspace content. */
  readonly mode: Mode;
  readonly conversationId: string;
  readonly messageId: string;
  readonly approvalMode: ApprovalMode;
  readonly signal: AbortSignal;
  readonly pathGuard: PathGuard;
  readonly approvals: ApprovalService;
  readonly enableTerminal: boolean;
  readonly enableNetworkTools: boolean;
  readonly workspaceTrusted: boolean;
  readonly workspaceRoot: string;
  readonly emitTool: (tool: ToolCallView) => void;
  readonly setPlan: (plan: PlanStep[]) => void;
  readonly getPlan: () => PlanStep[];
  readonly openFile: (absolutePath: string) => Promise<void>;
  readonly refreshDiagnostics: (absolutePath: string) => Promise<void>;
  readonly remember: (text: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  readonly setTodos: (todos: TodoItem[]) => void;
  readonly getTodos: () => TodoItem[];
  readonly askQuestion: (questions: QuestionConfig[]) => Promise<QuestionAnswer[]>;
  /** Central permission registry; when present every tool is gated by it. */
  readonly toolPermissions?: ToolPermissionRegistry;
  /** Central token/cache accounting. Never mutated by tools directly. */
  readonly contextAccounting?: ContextAccountingService;
  readonly contextBudget?: ContextBudgetManager;
  readonly promptCacheRegistry?: PromptCacheRegistry;
  readonly executionId?: string;
  readonly parentExecutionId?: string;
  /** Persistent lessons from past failures; can block exact repeated mistakes. */
  readonly learningGuard?: (toolName: string, argsFingerprint: string, args?: Record<string, unknown>) => { blocked?: string; warning?: string };
  /** Runtime budget for child processes. */
  readonly commandTimeoutMs?: number;
  /** Host-owned command execution boundary. Defaults to unsandboxed `runProcess` when absent. */
  readonly runCommand?: CommandRunner['run'];
  readonly skills?: SkillRegistry;
  /** Tools listed by an active skill are denied even if the registry permits them. */
  readonly disallowedTools?: string[];
  /** Host budget admission check, called before the tool does any work. */
  readonly canStartToolCall?: (name: string) => string | undefined;
  /** Per-tool wall-clock timeout in ms (commands/process tools also enforce their own). */
  readonly maxToolDurationMs?: number;
  /** Fires hooks declared by the active skill around tool execution. */
  readonly skillHook?: (event: SkillHookEvent, toolName: string, toolArgs?: Record<string, unknown>, toolResult?: unknown) => Promise<string[]>;
  readonly testing?: TestingIntegration;
  readonly mcp?: McpManager;
  /** Host-owned retrieval index. Read-only; never grants authority. */
  readonly rag?: RagService;
  /** Host-owned subagent dispatch. The model can request it but cannot run agents itself. */
  readonly delegateTask?: (input: { role: SpecialistRole; prompt: string; context: string; timeoutMs?: number }, runtime: ToolRuntime) => Promise<SubagentResult>;
}

export interface ToolError {
  code: string;
  message: string;
  retryable: boolean;
}

/**
 * Consistent result envelope returned to the model by every tool. `data` holds
 * tool-specific output; success/failure and retry policy are never ambiguous.
 */
export interface ToolResult<T = unknown> {
  success: boolean;
  data?: T;
  error?: ToolError;
  requiresApproval?: boolean;
}

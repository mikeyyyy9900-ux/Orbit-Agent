import * as crypto from 'node:crypto';
import { FunctionTool } from '@google/adk';
import { z } from 'zod';
import type { ApprovalRequest } from '../shared/protocol';
import type { ToolCallView } from '../shared/protocol';
import { isRetryableError, OrbitError, ProviderError } from '../shared/errors';
import { redactSecrets } from '../security/redaction';
import type { ApprovalService } from '../application/approvalService';
import { toolArgsFingerprint } from '../application/learning/LearningEngine';
import type { ToolError, ToolResult, ToolRuntime } from './types';

export interface ToolProgress {
  view: ToolCallView;
  update: (patch: Partial<ToolCallView>) => void;
}

type AnyZodObject = z.ZodObject<z.ZodRawShape>;

/**
 * Builds a FunctionTool bound to one agent run. Each request gets fresh tool
 * instances so approvals, cancellation, and conversation state never leak
 * between runs. Every tool returns the same {@link ToolResult} envelope.
 */
export function bindTool<S extends AnyZodObject>(options: {
  name: string;
  description: string;
  parameters: S;
  label: string;
  runtime: ToolRuntime;
  run: (args: z.infer<S>, progress: ToolProgress, runtime: ToolRuntime) => Promise<unknown>;
}): FunctionTool {
  return new FunctionTool({
    name: options.name,
    description: options.description,
    parameters: options.parameters,
    execute: async (input: z.infer<S>, adkContext?: { functionCallId?: string }): Promise<ToolResult> => {
      const baseRuntime = options.runtime;
      const approvals = approvalsForTool(baseRuntime.approvals, options.name);
      const runtime: ToolRuntime = { ...baseRuntime, approvals };
      const id = adkContext?.functionCallId ?? `tool-${crypto.randomBytes(4).toString('hex')}`;
      const view: ToolCallView = {
        id,
        name: options.name,
        label: options.label,
        status: 'running',
        args: input as Record<string, unknown>,
        startedAt: Date.now(),
      };
      let requiresApproval = false;
      const hookNotes: string[] = [];
      const update = (patch: Partial<ToolCallView>) => {
        if (patch.status === 'awaiting-approval') requiresApproval = true;
        Object.assign(view, patch);
        runtime.emitTool({ ...view });
      };
      runtime.emitTool({ ...view });
      const progress: ToolProgress = { view, update };

      try {
        if (runtime.signal.aborted) {
          throw new ProviderError('cancelled', 'The request was cancelled before the tool ran.');
        }
        // Pre-execution host budget admission. A rejected invocation is still
        // reported as a tool event, but it never performs filesystem/process work.
        const budgetDenial = runtime.canStartToolCall?.(options.name);
        if (budgetDenial) {
          update({ status: 'error', endedAt: Date.now(), detail: budgetDenial, summary: 'Budget denied' });
          return { success: false, error: { code: 'budget-exceeded', message: budgetDenial, retryable: false } };
        }
        // Skill restrictions are an upper bound; host permission checks below
        // remain authoritative.
        if (runtime.disallowedTools?.includes(options.name)) {
          const reason = `Tool ${options.name} is disabled by the active skill.`;
          update({ status: 'error', endedAt: Date.now(), detail: reason, summary: 'Denied' });
          return { success: false, error: { code: 'permission-denied', message: reason, retryable: false } };
        }
        const pre = runtime.skillHook
          ? await runtime.skillHook('PreToolUse', options.name, input as Record<string, unknown>)
          : [];
        if (pre.length) {
          hookNotes.push(...pre);
          update({ detail: hookNotes.join('\n') });
        }
        // Host-enforced capability gate. Approval is still requested by the
        // tool implementation that performs the side effect.
        if (runtime.toolPermissions) {
          const decision = runtime.toolPermissions.check(options.name, {
            mode: runtime.mode,
            workspaceTrusted: runtime.workspaceTrusted,
            terminalEnabled: runtime.enableTerminal,
            networkEnabled: runtime.enableNetworkTools,
          });
          if (!decision.allowed) {
            throw new OrbitError('permission-denied', decision.reason ?? `Tool ${options.name} is not permitted.`);
          }
        }
        // Persistent lessons from earlier runs. Blocks exact repeats of
        // rejected/cancelled/looped actions; warnings stay advisory.
        if (runtime.learningGuard) {
          const args = input as Record<string, unknown>;
          const decision = runtime.learningGuard(options.name, toolArgsFingerprint(options.name, args), args);
          if (decision.blocked) throw new OrbitError('learning-blocked', decision.blocked);
          if (decision.warning) {
            hookNotes.push(decision.warning);
            update({ detail: hookNotes.join('\n') });
          }
        }
        const permissionNotes = runtime.skillHook
          ? await runtime.skillHook('PermissionRequest', options.name, input as Record<string, unknown>)
          : [];
        if (permissionNotes.length) {
          hookNotes.push(...permissionNotes);
          update({ detail: hookNotes.join('\n') });
        }
        const result = await runWithTimeout(options.name, () => options.run(input as z.infer<S>, progress, runtime), runtime.maxToolDurationMs);
        const toolResult = normalizeToolResult(result, requiresApproval);
        if (view.status === 'running' || view.status === 'awaiting-approval' || view.status === 'pending') {
          update({
            status: toolResult.success ? 'done' : 'error',
            endedAt: Date.now(),
            summary: summarizeResult(options.name, toolResult),
          });
        }
        const post = runtime.skillHook
          ? await runtime.skillHook(toolResult.success ? 'PostToolUse' : 'PostToolUseFailure', options.name, input as Record<string, unknown>, toolResult)
          : [];
        if (post.length) {
          hookNotes.push(...post);
          view.detail = hookNotes.join('\n');
          runtime.emitTool({ ...view });
        }
        return sanitizeToolOutput(toolResult);
      } catch (error) {
        if (error instanceof ProviderError && error.category === 'cancelled') {
          update({ status: 'cancelled', endedAt: Date.now(), summary: 'Cancelled' });
          throw error;
        }
        const message = redactSecrets(error instanceof Error ? error.message : String(error)).slice(0, 2000);
        update({
          status: 'error',
          endedAt: Date.now(),
          summary: 'Failed',
          detail: message,
        });
        const post = runtime.skillHook
          ? await runtime.skillHook('PostToolUseFailure', options.name, input as Record<string, unknown>, message)
          : [];
        if (post.length) {
          hookNotes.push(...post);
          view.detail = hookNotes.join('\n');
          runtime.emitTool({ ...view });
        }
        return {
          success: false,
          error: {
            code: errorCode(error),
            message,
            retryable: isRetryableError(error),
          },
          requiresApproval: requiresApproval || undefined,
        };
      }
    },
  } as never) as FunctionTool;
}

/** Universal output boundary: redact secrets and cap size before results re-enter model context. */
export function sanitizeToolOutput<T extends ToolResult>(result: T): T {
  if (!result || typeof result !== 'object') return result;
  const out: T = { ...result };
  if ('data' in out) (out as { data?: unknown }).data = sanitizeValue(out.data);
  if (out.error?.message) out.error = { ...out.error, message: redactSecrets(out.error.message).slice(0, 2000) };
  return out;
}

function sanitizeValue(value: unknown, depth = 0): unknown {
  if (depth > 6 || value == null) return value;
  if (typeof value === 'string') return redactSecrets(value).slice(0, 30_000);
  if (Array.isArray(value)) return value.slice(0, 500).map((item) => sanitizeValue(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>).slice(0, 200)) out[key] = sanitizeValue(val, depth + 1);
    return out;
  }
  return value;
}

/** Bound wall-clock time for any tool. Underlying process tools still enforce their own kills. */
async function runWithTimeout<T>(name: string, run: () => Promise<T>, timeoutMs?: number): Promise<T> {
  if (!timeoutMs || !Number.isFinite(timeoutMs) || timeoutMs <= 0) return run();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      run(),
      new Promise<T>((_, reject) => { timer = setTimeout(() => reject(new OrbitError('timeout', `Tool ${name} timed out after ${timeoutMs}ms.`)), timeoutMs); }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Normalize raw tool output into a consistent `ToolResult`. */
export function normalizeToolResult(raw: unknown, requiresApproval = false): ToolResult {
  if (isToolResult(raw)) {
    const approval = raw.requiresApproval || requiresApproval || undefined;
    return approval === undefined ? raw : { ...raw, requiresApproval: approval };
  }

  const record = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : undefined;
  const rejected = record?.rejected === true;
  const success = record?.ok !== false && record?.success !== false && !rejected;

  let error: ToolError | undefined;
  if (!success) {
    error = {
      code: typeof record?.code === 'string' ? record.code : rejected ? 'approval-rejected' : 'tool-error',
      message: String(record?.error ?? record?.message ?? 'Tool failed.'),
      retryable: false,
    };
  }

  return {
    success,
    data: raw,
    ...(error ? { error } : {}),
    ...(requiresApproval || rejected || record?.requiresApproval === true ? { requiresApproval: true } : {}),
  };
}

export function summarizeResult(name: string, result: unknown): string {
  const toolResult = isToolResult(result) ? result : normalizeToolResult(result);
  if (!toolResult.success) {
    return String(toolResult.error?.message ?? 'Failed').slice(0, 140);
  }

  const raw = toolResult.data;
  if (!raw || typeof raw !== 'object') return String(raw ?? '').slice(0, 140);
  const record = raw as Record<string, unknown>;
  if (record.rejected === true) return 'Rejected by user';
  if (record.ok === false || record.success === false) return String(record.error ?? 'Failed').slice(0, 140);
  switch (name) {
    case 'read_file': {
      const lines = typeof record.lines === 'number' ? record.lines : undefined;
      return `${record.path ?? 'file'}${lines ? ` · ${lines} lines` : ''}`;
    }
    case 'search_workspace':
      return `${record.matches ?? 0} match${record.matches === 1 ? '' : 'es'}${record.truncated ? ' · truncated' : ''}`;
    case 'list_workspace_files':
      return `${record.count ?? 0} file${record.count === 1 ? '' : 's'}`;
    case 'create_or_edit_file':
      return `${record.path ?? 'file'} · +${record.additions ?? 0} −${record.deletions ?? 0}`;
    case 'apply_patch':
      return `${record.path ?? 'file'} · ${record.applied ?? 0} edit${record.applied === 1 ? '' : 's'}`;
    case 'run_terminal_command':
      return `exit ${record.exitCode ?? '?'}${record.durationMs ? ` · ${Math.round(Number(record.durationMs) / 100) / 10}s` : ''}`;
    case 'update_plan':
      return `${record.steps ?? 0} steps`;
    case 'web_search':
      return `${record.count ?? 0} result${record.count === 1 ? '' : 's'}`;
    case 'git_status':
      return record.clean ? 'Working tree clean' : 'Changes detected';
    case 'git_diff':
      return record.empty ? 'No diff' : 'Diff ready';
    case 'get_diagnostics':
      return `${record.count ?? 0} diagnostic${record.count === 1 ? '' : 's'}`;
    case 'read_editor_context':
      return String(record.activeFile ?? 'Editor context');
    default:
      return 'Done';
  }
}

export function countDiff(diff: string): { additions: number; deletions: number } {
  let additions = 0;
  let deletions = 0;
  for (const line of diff.split('\n')) {
    if (line.startsWith('+') && !line.startsWith('+++')) additions += 1;
    if (line.startsWith('-') && !line.startsWith('---')) deletions += 1;
  }
  return { additions, deletions };
}

export function toolLabel(name: string): string {
  const labels: Record<string, string> = {
    list_workspace_files: 'Listing workspace files',
    search_workspace: 'Searching workspace',
    read_file: 'Reading file',
    read_editor_context: 'Reading editor context',
    get_diagnostics: 'Checking diagnostics',
    update_plan: 'Updating plan',
    create_or_edit_file: 'Editing file',
    apply_patch: 'Applying patch',
    run_terminal_command: 'Running command',
    git_status: 'Reading Git status',
    git_diff: 'Reading Git diff',
    remember: 'Saving to memory',
    update_todos: 'Updating tasks',
    ask_question: 'Asking a question',
    web_search: 'Searching the web',
  };
  return labels[name] ?? name.replace(/_/g, ' ');
}

function approvalsForTool(base: ApprovalService, tool: string): ApprovalService {
  return {
    get current() { return base.current; },
    request: (input: Omit<ApprovalRequest, 'id' | 'createdAt'>, signal?: AbortSignal) => base.request({ ...input, tool }, signal),
    resolve: (id: string, approved: boolean) => base.resolve(id, approved),
    cancelAll: () => base.cancelAll(),
    allowTools: (tools: string[]) => base.allowTools(tools),
    clearAllowedTools: () => base.clearAllowedTools(),
  } as unknown as ApprovalService;
}

function isToolResult(value: unknown): value is ToolResult {
  return Boolean(value) && typeof value === 'object' && typeof (value as { success?: unknown }).success === 'boolean';
}

function errorCode(error: unknown): string {
  if (error instanceof OrbitError) return error.code;
  if (error instanceof ProviderError) return error.category;
  return 'unknown';
}

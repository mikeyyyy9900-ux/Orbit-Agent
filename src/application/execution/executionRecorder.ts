import type { Mode, PlanStep, TodoItem, ToolCallView } from '../../shared/protocol';
import { canTransition, type ExecutionState } from './executionState';
import { selectExecutionStrategy } from './executionStrategy';
import type { ExecutionRecord, OrbitEvent, VerificationReport } from './orbitEvents';
import type { ExecutionStore } from './executionStore';
import * as crypto from 'node:crypto';

const MAX_IN_MEMORY_EVENTS = 400;

export class ExecutionRecorder {
  readonly record: ExecutionRecord;
  private persistTimer?: ReturnType<typeof setTimeout>;

  constructor(
    private readonly store: ExecutionStore,
    input: {
      conversationId: string;
      userRequest: string;
      mode: Mode;
      workspaceRoot?: string;
      modelId?: string;
      providerId?: string;
      maxSteps?: number;
    },
  ) {
    const now = Date.now();
    const taskId = `task-${crypto.randomBytes(6).toString('hex')}`;
    const executionId = `exec-${crypto.randomBytes(6).toString('hex')}`;
    this.record = {
      schemaVersion: 1,
      taskId,
      executionId,
      conversationId: input.conversationId,
      workspaceRoot: input.workspaceRoot,
      userRequest: input.userRequest.slice(0, 4000),
      mode: input.mode,
      modelId: input.modelId,
      providerId: input.providerId,
      state: 'CREATED',
      strategy: selectExecutionStrategy(input.userRequest, input.mode),
      events: [],
      toolCalls: [],
      approvals: [],
      recoveryAttempts: 0,
      createdFileRefs: [],
      modifiedFileRefs: [],
      deletedFileRefs: [],
      createdAt: now,
      updatedAt: now,
    };
    this.emit({ type: 'TASK_CREATED', ...this.correlation(), timestamp: now });
  }

  get state(): ExecutionState { return this.record.state; }

  /**
   * Coalesces high-frequency UI updates into one durable write. Tool progress
   * can fire several times per second; writing the whole record each time
   * blocks the extension host on large runs.
   */
  persistSoon(): void {
    if (this.persistTimer) return;
    this.persistTimer = setTimeout(() => {
      this.persistTimer = undefined;
      void this.persist().catch(() => undefined);
    }, 500);
    this.persistTimer.unref?.();
  }

  async persist(): Promise<void> {
    if (this.persistTimer) {
      clearTimeout(this.persistTimer);
      this.persistTimer = undefined;
    }
    this.record.updatedAt = Date.now();
    await this.store.save(this.record);
  }

  dispose(): void {
    if (this.persistTimer) clearTimeout(this.persistTimer);
    this.persistTimer = undefined;
  }

  canTransition(to: ExecutionState): boolean { return canTransition(this.record.state, to); }

  transition(to: ExecutionState, reason?: string, relatedOperation?: string, checkpointId?: string): void {
    if (!canTransition(this.record.state, to)) throw new Error(`Invalid execution transition: ${this.record.state} -> ${to}`);
    const from = this.record.state;
    this.record.state = to;
    this.emit({
      type: 'TASK_STATE_CHANGED',
      ...this.correlation(),
      timestamp: Date.now(),
      from,
      to,
      ...(reason ? { reason: reason.slice(0, 500) } : {}),
      ...(relatedOperation ? { relatedOperation: relatedOperation.slice(0, 200) } : {}),
      ...(checkpointId ? { checkpointId } : {}),
    });
    if (to === 'COMPLETED' || to === 'COMPLETED_VERIFIED' || to === 'COMPLETED_UNVERIFIED') this.emit({ type: 'TASK_COMPLETED', ...this.correlation(), timestamp: Date.now() });
    if (to === 'CANCELLED') this.emit({ type: 'TASK_CANCELLED', ...this.correlation(), timestamp: Date.now() });
  }

  /** Record a rejected transition instead of silently changing nothing. */
  emitRejectedTransition(to: ExecutionState, reason = 'Transition is not valid from the current state.'): void {
    this.emit({ type: 'TASK_TRANSITION_REJECTED', ...this.correlation(), timestamp: Date.now(), from: this.record.state, to, reason });
    this.persistSoon();
  }

  recordRecovery(category: string, detail?: string): void {
    this.emit({
      type: 'RECOVERY_STARTED',
      ...this.correlation(),
      timestamp: Date.now(),
      category,
      ...(detail ? { detail: detail.slice(0, 1000) } : {}),
    });
    this.persistSoon();
  }

  setPlan(plan: PlanStep[]): void {
    this.record.plan = plan;
    this.emit({ type: 'PLAN_UPDATED', ...this.correlation(), timestamp: Date.now(), plan });
  }

  setTodos(todos: TodoItem[]): void {
    this.record.todos = todos;
    this.emit({ type: 'TODO_UPDATED', ...this.correlation(), timestamp: Date.now(), todos });
  }

  recordTool(tool: ToolCallView): void {
    const index = this.record.toolCalls.findIndex((item) => item.id === tool.id);
    if (index >= 0) this.record.toolCalls[index] = tool;
    else this.record.toolCalls.push(tool);

    if (tool.status === 'running') {
      this.emit({ type: 'TOOL_STARTED', ...this.correlation(), timestamp: Date.now(), toolInvocationId: tool.id, tool });
    } else if (tool.status === 'done' || tool.status === 'error' || tool.status === 'cancelled' || tool.status === 'rejected') {
      this.emit({ type: 'TOOL_COMPLETED', ...this.correlation(), timestamp: Date.now(), toolInvocationId: tool.id, tool });
    }
    if (tool.status === 'awaiting-approval') {
      this.emit({ type: 'APPROVAL_REQUESTED', ...this.correlation(), timestamp: Date.now() });
    }

    if (tool.status === 'done') {
      if (tool.name === 'create_or_edit_file' || tool.name === 'apply_patch') {
        const path = typeof tool.args?.path === 'string' ? tool.args.path : undefined;
        if (path && !this.record.modifiedFileRefs.includes(path)) this.record.modifiedFileRefs.push(path);
        this.emit({ type: 'FILE_CHANGED', ...this.correlation(), timestamp: Date.now(), path });
      }
    }
  }

  recordApproval(id: string | undefined, kind: string | undefined, approved: boolean): void {
    this.record.approvals.push({ id, kind, approved, at: Date.now() });
    this.emit({ type: 'APPROVAL_RESOLVED', ...this.correlation(), timestamp: Date.now(), approved });
  }

  async checkpoint(note?: string): Promise<string> {
    const id = `cp-${crypto.randomBytes(5).toString('hex')}`;
    // Persist a checkpoint without claiming the workspace was re-verified.
    this.emit({ type: 'CHECKPOINT_CREATED', ...this.correlation(), timestamp: Date.now(), checkpointId: id });
    await this.persist();
    void note;
    return id;
  }

  setVerification(verification: VerificationReport): void { this.record.verification = verification; }

  private correlation(): { taskId: string; conversationId: string; executionId: string } {
    return { taskId: this.record.taskId, conversationId: this.record.conversationId, executionId: this.record.executionId };
  }

  private emit(event: OrbitEvent): void {
    this.record.events.push(event);
    if (this.record.events.length > MAX_IN_MEMORY_EVENTS) {
      this.record.events.splice(0, this.record.events.length - MAX_IN_MEMORY_EVENTS);
    }
  }
}

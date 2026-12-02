import type * as vscode from 'vscode';
import { compactStoredToolView } from '../toolViewCompaction';
import type { ExecutionRecord, OrbitEvent } from './orbitEvents';
import { canTransition } from './executionState';

const KEY = 'orbit.execution.v1';
const MAX_RECORDS = 50;
const MAX_EVENTS_PER_RECORD = 300;
const MAX_TOOL_CALLS_PER_RECORD = 60;
const MAX_RECORD_BYTES = 250_000;
const MAX_STORED_BYTES = 2_000_000;

/** Durable execution records. Never stores API keys or credentials. Versioned for backward compatibility. */
export class ExecutionStore {
  constructor(private readonly state: vscode.Memento | undefined) {}

  list(): ExecutionRecord[] {
    const raw = this.state?.get<ExecutionRecord[]>(KEY);
    return Array.isArray(raw) ? raw.filter(isExecutionRecord) : [];
  }

  get(executionId: string): ExecutionRecord | undefined {
    return this.list().find((record) => record.executionId === executionId);
  }

  resumable(conversationId?: string): ExecutionRecord[] {
    return this.list().filter((record) =>
      !['COMPLETED','COMPLETED_VERIFIED','COMPLETED_UNVERIFIED','FAILED','CANCELLED'].includes(record.state) &&
      (!conversationId || record.conversationId === conversationId),
    );
  }

  latestForConversation(conversationId: string): ExecutionRecord | undefined {
    return this.list().find((record) => record.conversationId === conversationId);
  }

  /**
   * Called at activation. A process that died mid-run leaves a non-terminal
   * record; it is marked PAUSED so it can be reviewed and safely resumed instead
   * of appearing to still be running. No provider request is replayed.
   */
  async recoverInterrupted(): Promise<number> {
    const stale = this.list().filter((record) => !['COMPLETED','COMPLETED_VERIFIED','COMPLETED_UNVERIFIED','FAILED','CANCELLED','PAUSED','BLOCKED'].includes(record.state));
    if (stale.length === 0) return 0;
    const now = Date.now();
    for (const record of stale) {
      const from = record.state;
      const to = canTransition(from, 'PAUSED')
        ? 'PAUSED'
        : canTransition(from, 'CANCELLED') ? 'CANCELLED' : undefined;
      if (!to) continue;
      record.state = to;
      record.updatedAt = now;
      record.events.push({
        type: 'TASK_STATE_CHANGED',
        taskId: record.taskId,
        conversationId: record.conversationId,
        executionId: record.executionId,
        timestamp: now,
        from,
        to,
        reason: 'Interrupted run recovered at activation.',
      });
      await this.save(record);
    }
    return stale.length;
  }

  /** Serialize writes to avoid lost updates across concurrent async saves. */
  private writeQueue: Promise<unknown> = Promise.resolve();

  async save(record: ExecutionRecord): Promise<ExecutionRecord> {
    const sanitized = sanitizeRecord(record);
    const run = this.writeQueue.then(async () => {
      let records = this.list().filter((item) => item.executionId !== record.executionId);
      records.unshift(sanitized);
      records = records.slice(0, MAX_RECORDS);
      let serialized = JSON.stringify(records);
      // Keep the whole memento value bounded. The newest records are kept;
      // older history is dropped rather than letting state grow without limit.
      while (records.length > 1 && serialized.length > MAX_STORED_BYTES) {
        records = records.slice(0, Math.max(1, records.length - 1));
        serialized = JSON.stringify(records);
      }
      await this.state?.update(KEY, records);
      return sanitized;
    });
    this.writeQueue = run.catch(() => undefined);
    return run;
  }

  /**
   * Compacts records written by older versions, which embedded complete tool
   * arguments in every event. A one-time rewrite keeps activation reads small.
   */
  async compact(): Promise<void> {
    const records = this.list();
    if (records.length === 0) return;
    const before = JSON.stringify(records).length;
    const compacted = records.map(sanitizeRecord);
    let bounded = compacted.slice(0, MAX_RECORDS);
    while (bounded.length > 1 && JSON.stringify(bounded).length > MAX_STORED_BYTES) {
      bounded = bounded.slice(0, Math.max(1, bounded.length - 1));
    }
    const after = JSON.stringify(bounded).length;
    if (after >= before * 0.9) return;
    const run = this.writeQueue.then(async () => {
      await this.state?.update(KEY, bounded);
    });
    this.writeQueue = run.catch(() => undefined);
    await run;
  }

  async branch(executionId: string, branchTaskId?: string): Promise<ExecutionRecord | undefined> {
    const original = this.get(executionId);
    if (!original) return undefined;
    const now = Date.now();
    const branched: ExecutionRecord = {
      ...original,
      taskId: branchTaskId ?? `task-${cryptoBranchId()}`,
      executionId: `exec-${cryptoBranchId()}`,
      createdAt: now,
      updatedAt: now,
      events: [...original.events],
    };
    await this.save(branched);
    return branched;
  }

  async delete(executionId: string): Promise<void> {
    await this.state?.update(KEY, this.list().filter((item) => item.executionId !== executionId));
  }
}

function cryptoBranchId(): string {
  // Not cryptographic security; just a unique branch identifier.
  return `branch-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

function sanitizeRecord(record: ExecutionRecord): ExecutionRecord {
  let events = record.events.slice(-MAX_EVENTS_PER_RECORD).map(compactEvent);
  let toolCalls = record.toolCalls.slice(-MAX_TOOL_CALLS_PER_RECORD).map(compactStoredToolView);
  let sanitized: ExecutionRecord = {
    ...record,
    schemaVersion: 1,
    userRequest: record.userRequest.slice(0, 4000),
    events,
    toolCalls,
    // Explicitly strip anything credential-like if callers accidentally attach it.
    modelId: safeIdentifier(record.modelId),
    providerId: safeIdentifier(record.providerId),
    workspaceRoot: record.workspaceRoot,
  };
  // Drop the oldest diagnostics until this one record is bounded. The newest
  // events are the useful ones when inspecting a failed run.
  while (events.length > 1 && JSON.stringify(sanitized).length > MAX_RECORD_BYTES) {
    events = events.slice(Math.max(1, Math.floor(events.length * 0.2)));
    sanitized = { ...sanitized, events };
  }
  while (toolCalls.length > 1 && JSON.stringify(sanitized).length > MAX_RECORD_BYTES) {
    toolCalls = toolCalls.slice(Math.max(1, Math.floor(toolCalls.length * 0.2)));
    sanitized = { ...sanitized, toolCalls };
  }
  return sanitized;
}

function compactEvent(event: OrbitEvent): OrbitEvent {
  switch (event.type) {
    case 'TOOL_STARTED':
    case 'TOOL_COMPLETED':
      return { ...event, tool: compactStoredToolView(event.tool) };
    case 'PLAN_UPDATED':
      return { ...event, plan: event.plan.slice(0, 100) };
    case 'TODO_UPDATED':
      return { ...event, todos: event.todos.slice(0, 100) };
    case 'TASK_FAILED':
      return { ...event, error: event.error.slice(0, 2000) };
    default:
      return event;
  }
}

function safeIdentifier(value: string | undefined): string | undefined {
  return value && !/key|secret|token|password/i.test(value) ? value : undefined;
}

function isExecutionRecord(value: unknown): value is ExecutionRecord {
  if (!value || typeof value !== 'object') return false;
  const candidate = value as Partial<ExecutionRecord>;
  return candidate.schemaVersion === 1 &&
    typeof candidate.executionId === 'string' &&
    typeof candidate.taskId === 'string' &&
    typeof candidate.conversationId === 'string' &&
    typeof candidate.state === 'string';
}

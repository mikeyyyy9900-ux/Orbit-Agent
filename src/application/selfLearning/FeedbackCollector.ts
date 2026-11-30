import type { FeedbackEvent, FeedbackKind, ToolUsage } from './types';
import { sanitizeMemoryText, stableId } from './sanitize';

export class FeedbackCollector {
  private readonly events: FeedbackEvent[] = [];
  private readonly toolUsage: ToolUsage[] = [];

  collect(kind: FeedbackKind, detail: string, fields: Partial<FeedbackEvent> = {}): FeedbackEvent {
    const event: FeedbackEvent = {
      id: stableId('feedback', `${kind}:${Date.now()}:${Math.random()}`),
      kind,
      timestamp: Date.now(),
      detail: sanitizeMemoryText(detail, 1_000),
      verified: fields.verified,
      taskId: fields.taskId,
      workspaceRoot: fields.workspaceRoot,
      source: fields.source ?? 'agent-inference',
    };
    this.events.push(event); return event;
  }

  collectToolUsage(usage: ToolUsage): void { this.toolUsage.push({ ...usage, context: sanitizeMemoryText(usage.context, 500) }); }

  correction(detail: string, fields: Partial<FeedbackEvent> = {}): FeedbackEvent { return this.collect('correction', detail, { ...fields, source: 'developer-approved-correction' }); }
  accepted(detail: string, fields: Partial<FeedbackEvent> = {}): FeedbackEvent { return this.collect('accepted', detail, { ...fields, verified: true, source: 'developer-approved-correction' }); }
  rejected(detail: string, fields: Partial<FeedbackEvent> = {}): FeedbackEvent { return this.collect('rejected', detail, { ...fields, verified: true, source: 'developer-approved-correction' }); }
  regression(detail: string, fields: Partial<FeedbackEvent> = {}): FeedbackEvent { return this.collect('regression', detail, { ...fields, verified: true, source: 'verified-task-outcome' }); }
  testResult(detail: string, passed: boolean, fields: Partial<FeedbackEvent> = {}): FeedbackEvent { return this.collect('test-result', detail, { ...fields, verified: true, source: 'verified-task-outcome', detail }); }

  list(): FeedbackEvent[] { return [...this.events].sort((a, b) => b.timestamp - a.timestamp); }
  tools(): ToolUsage[] { return [...this.toolUsage].sort((a, b) => b.timestamp - a.timestamp); }
}

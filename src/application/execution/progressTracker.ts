/** Meaningful progress signals. Model-generated "I am progressing" is not evidence. */
export type ProgressSignal =
  | 'RELEVANT_FILES_DISCOVERED'
  | 'PATCH_APPLIED'
  | 'PREVIOUSLY_FAILING_TEST_PASSES'
  | 'DIAGNOSTIC_RESOLVED'
  | 'ACCEPTANCE_CRITERION_SATISFIED'
  | 'APPROVED_OPERATION_COMPLETED';

export interface ProgressEvent {
  signal: ProgressSignal;
  detail?: string;
  at: number;
}

export class ProgressTracker {
  private readonly events: ProgressEvent[] = [];

  record(signal: ProgressSignal, detail?: string): ProgressEvent {
    const event = { signal, detail, at: Date.now() };
    this.events.push(event);
    return event;
  }

  get snapshot(): readonly ProgressEvent[] { return this.events; }
  get count(): number { return this.events.length; }
}

import { stableFingerprint } from './fingerprint';

export interface ToolCallRecord {
  id?: string;
  name: string;
  args?: Record<string, unknown>;
  status?: string;
  output?: unknown;
  errorSignature?: string;
  fileChangesBefore?: string;
  fileChangesAfter?: string;
  at: number;
}

export interface LoopAssessment {
  isLoop: boolean;
  fingerprint: string;
  repeatedCount: number;
  reason?: string;
  recommendedAction: 'CONTINUE' | 'ADAPT_STRATEGY' | 'REQUIRE_USER_INPUT' | 'STOP';
}

/** Fingerprint-based loop detection with workspace/state change awareness. */
export class LoopDetector {
  private readonly completed: ToolCallRecord[] = [];
  private readonly failedTests = new Map<string, number>();
  private readonly outputs = new Map<string, number>();
  private workspaceVersion = 0;
  private lastProgressAt = Date.now();

  constructor(private readonly maxRepeated = 3) {}

  registerCompleted(call: ToolCallRecord): LoopAssessment {
    const normalizedArgs = call.args ? normalizeArgs(call.args) : {};
    const fingerprint = stableFingerprint({ name: call.name, args: normalizedArgs });
    const errorSignature = call.errorSignature ?? '';
    const sameCall = this.completed.filter((item) =>
      stableFingerprint({ name: item.name, args: item.args ? normalizeArgs(item.args) : {} }) === fingerprint &&
      item.status === call.status &&
      (item.errorSignature ?? '') === errorSignature &&
      item.fileChangesBefore === call.fileChangesBefore &&
      item.fileChangesAfter === call.fileChangesAfter,
    );
    const repeatedCount = sameCall.length + 1;

    const outputFingerprint = stableFingerprint({ name: call.name, output: call.output, fingerprint });
    const outputCount = (this.outputs.get(outputFingerprint) ?? 0) + 1;
    this.outputs.set(outputFingerprint, outputCount);

    if (/test|vitest|jest|pytest|go test|cargo test/i.test(call.name)) {
      const failed = call.status === 'error' || /fail|failure|error/i.test(errorSignature);
      if (failed) {
        const key = `${fingerprint}:${call.fileChangesBefore ?? ''}`;
        const count = (this.failedTests.get(key) ?? 0) + 1;
        this.failedTests.set(key, count);
        if (count >= this.maxRepeated) {
          return { isLoop: true, fingerprint, repeatedCount: count, reason: 'Repeated failed test with no intervening file change.', recommendedAction: 'ADAPT_STRATEGY' };
        }
      } else {
        for (const key of [...this.failedTests.keys()].filter((k) => k.startsWith(fingerprint))) this.failedTests.delete(key);
      }
    }

    this.completed.push({ ...call, fileChangesBefore: call.fileChangesBefore, fileChangesAfter: call.fileChangesAfter });

    if (repeatedCount >= this.maxRepeated) {
      return {
        isLoop: true,
        fingerprint,
        repeatedCount,
        reason: `Identical ${call.name} call repeated ${repeatedCount} times with no workspace/state change.`,
        recommendedAction: 'ADAPT_STRATEGY',
      };
    }

    if (outputCount >= this.maxRepeated) {
      return { isLoop: true, fingerprint: outputFingerprint, repeatedCount: outputCount, reason: 'Repeated identical output without measurable progress.', recommendedAction: 'ADAPT_STRATEGY' };
    }

    return { isLoop: false, fingerprint, repeatedCount, recommendedAction: 'CONTINUE' };
  }

  noteFileChanged(path?: string): void {
    this.workspaceVersion += 1;
    this.completed.length = 0;
    this.outputs.clear();
    this.failedTests.clear();
    this.lastProgressAt = Date.now();
    void path;
  }

  noteProgress(signal: string): void {
    this.outputs.clear();
    this.lastProgressAt = Date.now();
    void signal;
  }

  get currentWorkspaceVersion(): number { return this.workspaceVersion; }
  get idleMs(): number { return Date.now() - this.lastProgressAt; }
}

function normalizeArgs(args: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const key of Object.keys(args).sort()) out[key] = args[key];
  return out;
}

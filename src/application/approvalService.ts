import * as crypto from 'node:crypto';
import type { ApprovalRequest, HostEvent } from '../shared/protocol';
import { ProviderError } from '../shared/errors';

interface PendingApproval {
  request: ApprovalRequest;
  resolve: (approved: boolean) => void;
  settled: boolean;
  cleanup: () => void;
}

export class ApprovalService {
  private readonly pending = new Map<string, PendingApproval>();

  /**
   * Retained for API compatibility only. A skill's `allowed-tools` is an
   * upper-bound allowlist, never a grant of host permission or approval: the
   * model and skill text must not be able to approve their own actions.
   */
  allowTools(_tools: string[]): void { /* intentionally no-op */ }
  clearAllowedTools(): void { /* intentionally no-op */ }

  constructor(
    private readonly send: (event: HostEvent) => void,
    private readonly onPendingChange?: (request: ApprovalRequest | null) => void,
  ) {}

  get current(): ApprovalRequest | null {
    const first = this.pending.values().next();
    return first.done ? null : first.value.request;
  }

  async request(
    input: Omit<ApprovalRequest, 'id' | 'createdAt'>,
    signal?: AbortSignal,
  ): Promise<boolean> {
    if (signal?.aborted) throw new ProviderError('cancelled', 'The request was cancelled.');
    const id = `approval-${crypto.randomBytes(5).toString('hex')}`;
    const request: ApprovalRequest = { ...input, id, createdAt: Date.now() };
    this.send({ type: 'approval', request });
    this.onPendingChange?.(request);

    return new Promise<boolean>((resolve) => {
      let abortHandler: (() => void) | undefined;
      const settle = (approved: boolean) => {
        const entry = this.pending.get(id);
        if (!entry || entry.settled) return;
        entry.settled = true;
        this.pending.delete(id);
        if (abortHandler) signal?.removeEventListener('abort', abortHandler);
        entry.cleanup();
        this.send({ type: 'approvalResolved', approvalId: id, approved });
        this.onPendingChange?.(this.current);
        resolve(approved);
      };

      const entry: PendingApproval = {
        request,
        resolve: settle,
        settled: false,
        cleanup: () => {
          if (abortHandler) signal?.removeEventListener('abort', abortHandler);
        },
      };
      this.pending.set(id, entry);

      abortHandler = () => settle(false);
      signal?.addEventListener('abort', abortHandler, { once: true });
    });
  }

  resolve(id: string, approved: boolean): boolean {
    const entry = this.pending.get(id);
    if (!entry) return false;
    entry.resolve(approved);
    return true;
  }

  cancelAll(): void {
    for (const entry of [...this.pending.values()]) {
      entry.resolve(false);
    }
  }
}

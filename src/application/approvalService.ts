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
  private readonly autoApproveTools = new Set<string>();

  /** Scope-limited pre-approval declared by an active skill. Never removes permission checks. */
  allowTools(tools: string[]): void { for (const tool of tools) if (tool.trim()) this.autoApproveTools.add(tool.trim()); }
  clearAllowedTools(): void { this.autoApproveTools.clear(); }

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
    if (request.tool && this.autoApproveTools.has(request.tool)) return true;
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

import type { HostMessage, RpcMethod } from '@shared/protocol';

interface VsCodeApi {
  postMessage(message: unknown): void;
  getState(): unknown;
  setState(state: unknown): void;
}

declare function acquireVsCodeApi(): VsCodeApi;

const api = acquireVsCodeApi();

type Listener = (message: HostMessage) => void;
const listeners = new Set<Listener>();
const pending = new Map<
  string,
  { resolve: (value: unknown) => void; reject: (error: Error) => void; timer: number }
>();
let sequence = 0;

window.addEventListener('message', (event: MessageEvent<HostMessage>) => {
  const message = event.data;
  if (!message || typeof message !== 'object') return;
  if (message.type === 'rpcResponse') {
    const entry = pending.get(message.id);
    if (!entry) return;
    pending.delete(message.id);
    window.clearTimeout(entry.timer);
    if (message.error) {
      const error = new Error(message.error.message) as Error & { code?: string };
      error.code = message.error.code;
      entry.reject(error);
    } else {
      entry.resolve(message.result);
    }
    return;
  }
  for (const listener of listeners) listener(message);
});

export function rpc<T = unknown>(method: RpcMethod, params?: unknown): Promise<T> {
  const id = `rpc-${Date.now().toString(36)}-${(sequence += 1)}`;
  return new Promise<T>((resolve, reject) => {
    const timer = window.setTimeout(() => {
      pending.delete(id);
      reject(new Error('The extension host did not respond in time.'));
    }, 120_000);
    pending.set(id, { resolve: resolve as (value: unknown) => void, reject, timer });
    api.postMessage({ type: 'rpc', id, method, params });
  });
}

export function onHostMessage(listener: Listener): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function ready(): void {
  api.postMessage({ type: 'ready' });
}

export function saveUiState(state: unknown): void {
  api.setState(state);
}

export function loadUiState<T>(): T | undefined {
  return api.getState() as T | undefined;
}

import type { HostEvent, HostMessage } from '../shared/protocol';

export interface WebviewSink {
  postMessage(message: unknown): void | PromiseLike<boolean>;
}

/**
 * Broadcasts host events to every open Orbit webview (side panel and editor
 * tab) and queues events that arrive before the first webview is ready.
 */
export class UiBridge {
  private readonly sinks = new Set<WebviewSink>();
  private pending: HostEvent[] = [];

  register(sink: WebviewSink): { dispose: () => void } {
    this.sinks.add(sink);
    const queued = this.pending;
    this.pending = [];
    for (const event of queued) {
      void sink.postMessage(event);
    }
    return {
      dispose: () => {
        this.sinks.delete(sink);
      },
    };
  }

  broadcast(event: HostEvent): void {
    if (this.sinks.size === 0) {
      this.pending.push(event);
      if (this.pending.length > 30) this.pending.shift();
      return;
    }
    for (const sink of this.sinks) {
      void sink.postMessage(event);
    }
  }

  send(sink: WebviewSink, message: HostMessage): void {
    void sink.postMessage(message);
  }

  hasSinks(): boolean {
    return this.sinks.size > 0;
  }
}

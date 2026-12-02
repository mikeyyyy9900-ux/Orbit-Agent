import { describe, expect, it } from 'vitest';
import * as vscode from 'vscode';
import { activate } from './extension';

function memento() {
  const map = new Map<string, unknown>();
  return { get: (key: string, fallback?: unknown) => map.get(key) ?? fallback, update: async (key: string, value: unknown) => { map.set(key, value); }, keys: () => [...map.keys()] };
}

function context(): vscode.ExtensionContext {
  const secrets = new Map<string, string>();
  return {
    subscriptions: [],
    globalState: memento(),
    workspaceState: memento(),
    globalStorageUri: { fsPath: '/tmp/orbit-smoke', scheme: 'file', path: '/tmp/orbit-smoke', toString: () => '/tmp/orbit-smoke' },
    extensionUri: { fsPath: '/ext', scheme: 'file', path: '/ext', toString: () => '/ext' },
    extensionPath: '/ext',
    secrets: { get: async (key: string) => secrets.get(key), store: async (key: string, value: string) => { secrets.set(key, value); }, delete: async (key: string) => { secrets.delete(key); }, onDidChange: () => ({ dispose: () => undefined }) },
    storagePath: '/tmp', globalStoragePath: '/tmp/orbit-smoke', logPath: '/tmp', logUri: { fsPath: '/tmp', scheme: 'file', path: '/tmp' },
    extensionMode: 3,
  } as unknown as vscode.ExtensionContext;
}

describe('extension host smoke', () => {
  it('activates without throwing and registers disposables', async () => {
    const ctx = context();
    let threw: unknown;
    try { activate(ctx); } catch (error) { threw = error; }
    // activate returns void; async inside is fire-and-forget. Wait a tick.
    await new Promise((resolve) => setImmediate(resolve));
    expect(threw).toBeUndefined();
    expect(ctx.subscriptions.length).toBeGreaterThan(0);
    for (const disposable of ctx.subscriptions) { expect(typeof disposable.dispose).toBe('function'); }
  });
});

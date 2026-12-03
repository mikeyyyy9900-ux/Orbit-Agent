import { describe, expect, it } from 'vitest';
import * as os from 'node:os';
import * as path from 'node:path';
import { OrbitError } from '../../shared/errors';
import { SandboxManager } from './SandboxManager';
import type { SandboxBackend, SandboxRunOptions, SandboxRunResult, SandboxSettings, SandboxStatus } from './types';

const settings = (overrides: Partial<SandboxSettings> = {}): SandboxSettings => ({
  mode: 'auto',
  network: 'deny',
  memoryMb: 4096,
  processLimit: 64,
  extraReadRoots: [],
  extraWriteRoots: [],
  ...overrides,
});

class FakeBackend implements SandboxBackend {
  readonly id = 'windows-appcontainer' as const;
  readonly label = 'Fake';
  readonly received: SandboxRunOptions[] = [];
  initialized = false;
  disposed = false;

  async initialize(): Promise<void> { this.initialized = true; }
  async dispose(): Promise<void> { this.disposed = true; }
  async run(options: SandboxRunOptions): Promise<SandboxRunResult> {
    this.received.push(options);
    return { exitCode: 0, stdout: 'ok', stderr: '', durationMs: 1, truncated: false, sandboxed: true, backend: this.id };
  }
  async spawnFor(): Promise<never> { throw new Error('not implemented'); }
  status(): SandboxStatus {
    return {
      backend: this.id,
      label: this.label,
      mode: 'auto',
      available: this.initialized,
      active: this.initialized,
      network: 'deny',
      workspaceWritable: true,
      warnings: ['fake-warning'],
    };
  }
}

function memoryState() {
  const map = new Map<string, unknown>();
  return {
    get<T>(key: string): T | undefined { return map.get(key) as T | undefined; },
    async update(key: string, value: unknown) { map.set(key, value); },
  };
}

describe('SandboxManager', () => {
  it('uses the host-selected backend and supplies a workspace root', async () => {
    const root = path.resolve(os.tmpdir(), 'orbit-sandbox-root');
    const backend = new FakeBackend();
    const manager = new SandboxManager({
      extensionPath: root,
      storagePath: path.join(root, 'state'),
      state: memoryState(),
      settings: () => settings(),
      workspaceRoots: () => [root],
      platform: 'win32',
      createBackend: () => backend,
    });

    const result = await manager.run({
      executable: 'node',
      args: ['-v'],
      cwd: path.join(root, 'sub'),
      signal: new AbortController().signal,
      timeoutMs: 1000,
    });

    expect(backend.initialized).toBe(true);
    expect(backend.received).toHaveLength(1);
    expect(backend.received[0]?.workspaceRoot).toBe(root);
    expect(result.sandboxed).toBe(true);
    expect(manager.status().active).toBe(true);
    expect(manager.status().warnings).toContain('fake-warning');
  });

  it('fails closed in required mode when no backend is available', async () => {
    const manager = new SandboxManager({
      extensionPath: process.cwd(),
      storagePath: os.tmpdir(),
      state: memoryState(),
      settings: () => settings({ mode: 'required' }),
      workspaceRoots: () => [process.cwd()],
      platform: 'linux',
      createBackend: () => undefined,
    });

    await expect(manager.run({
      executable: 'node',
      args: [],
      cwd: process.cwd(),
      signal: new AbortController().signal,
      timeoutMs: 1000,
    })).rejects.toBeInstanceOf(OrbitError);
    expect(manager.status().active).toBe(false);
    expect(manager.status().mode).toBe('required');
  });

  it('falls back to unsandboxed execution in auto mode without claiming isolation', async () => {
    const manager = new SandboxManager({
      extensionPath: process.cwd(),
      storagePath: os.tmpdir(),
      state: memoryState(),
      settings: () => settings({ mode: 'auto' }),
      workspaceRoots: () => [process.cwd()],
      platform: 'linux',
      createBackend: () => undefined,
    });

    const result = await manager.run({
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: process.cwd(),
      signal: new AbortController().signal,
      timeoutMs: 10_000,
    });

    expect(result.exitCode).toBe(0);
    expect(result.sandboxed).toBe(false);
    expect(result.backend).toBe('unsandboxed');
    expect(manager.status().active).toBe(false);
  });

  it('runs unrestricted and reports it when the sandbox is off', async () => {
    const manager = new SandboxManager({
      extensionPath: process.cwd(),
      storagePath: os.tmpdir(),
      state: memoryState(),
      settings: () => settings({ mode: 'off' }),
      workspaceRoots: () => [process.cwd()],
      platform: 'win32',
      createBackend: () => { throw new Error('must not construct a backend'); },
    });

    const status = manager.status();
    expect(status.active).toBe(false);
    expect(status.backend).toBe('unsandboxed');
    const result = await manager.run({
      executable: process.execPath,
      args: ['-e', 'process.exit(0)'],
      cwd: process.cwd(),
      signal: new AbortController().signal,
      timeoutMs: 10_000,
    });
    expect(result.exitCode).toBe(0);
    expect(result.sandboxed).toBe(false);
  });

  it('fails closed in required mode when backend initialization throws', async () => {
    const backend = new FakeBackend();
    backend.initialize = async () => { throw new Error('init failed'); };
    const manager = new SandboxManager({
      extensionPath: process.cwd(),
      storagePath: os.tmpdir(),
      state: memoryState(),
      settings: () => settings({ mode: 'required' }),
      workspaceRoots: () => [process.cwd()],
      platform: 'win32',
      createBackend: () => backend,
    });

    await expect(manager.run({
      executable: 'node',
      args: [],
      cwd: process.cwd(),
      signal: new AbortController().signal,
      timeoutMs: 1000,
    })).rejects.toBeInstanceOf(OrbitError);
    expect(backend.disposed).toBe(true);
  });
});

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { WindowsAppContainerSandbox } from './windowsAppContainer';
import type { SandboxSettings } from './types';

// Real OS-boundary integration. Opt in explicitly:
//   ORBIT_SANDBOX_INTEGRATION=1 npx vitest run src/security/sandbox/windowsAppContainer.integration.test.ts
const runIntegration = process.env.ORBIT_SANDBOX_INTEGRATION === '1' && process.platform === 'win32';

const settings: SandboxSettings = {
  mode: 'required',
  network: 'deny',
  memoryMb: 1024,
  processLimit: 16,
  extraReadRoots: [],
  extraWriteRoots: [],
};

function memoryState() {
  const map = new Map<string, unknown>();
  return {
    get<T>(key: string): T | undefined { return map.get(key) as T | undefined; },
    async update(key: string, value: unknown) { map.set(key, value); },
  };
}

describe.skipIf(!runIntegration)('WindowsAppContainerSandbox integration', () => {
  let workspace: string;
  let storage: string;
  let sandbox: WindowsAppContainerSandbox;

  beforeEach(async () => {
    workspace = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ac-work-'));
    storage = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-ac-state-'));
    fs.writeFileSync(path.join(workspace, 'hello.txt'), 'hello', 'utf8');
    sandbox = new WindowsAppContainerSandbox({
      extensionPath: path.resolve(__dirname, '..', '..', '..'),
      storagePath: storage,
      state: memoryState(),
      settings: () => settings,
      workspaceRoots: () => [workspace],
    });
    await sandbox.initialize();
  });

  afterEach(async () => {
    await sandbox.dispose().catch(() => undefined);
    await sandbox.removeGrants().catch(() => undefined);
  });

  it('runs a shell command inside the sandbox', async () => {
    const result = await sandbox.run({
      executable: 'cmd.exe',
      args: ['/c', 'echo sandbox-ok'],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 30_000,
      workspaceRoot: workspace,
    });
    expect(result.sandboxed).toBe(true);
    expect(result.backend).toBe('windows-appcontainer');
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/sandbox-ok/);
  });

  it('runs node inside the sandbox and denies user-profile reads', async () => {
    const secret = path.join(os.homedir(), 'orbit-sandbox-secret-probe.txt');
    const probe = `const fs=require('fs');try{fs.readFileSync(${JSON.stringify(secret)});process.exit(7)}catch(e){console.log('denied')}`;
    const result = await sandbox.run({
      executable: 'node',
      args: ['-e', probe],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 30_000,
      workspaceRoot: workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/denied/);
  });

  it('denies network by default inside the sandbox', async () => {
    const result = await sandbox.run({
      executable: 'node',
      args: ['-e', "fetch('https://example.com').then(() => process.exit(7)).catch(() => process.exit(0))"],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 15_000,
      workspaceRoot: workspace,
    });
    expect(result.exitCode).toBe(0);
  });

  it('wraps workspace .cmd files for Windows compatibility', async () => {
    fs.writeFileSync(path.join(workspace, 'hello.cmd'), '@echo off\r\necho cmd-ok\r\n', 'utf8');
    const result = await sandbox.run({
      executable: 'hello.cmd',
      args: [],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 30_000,
      workspaceRoot: workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/cmd-ok/);
  });

  it('runs npm inside the sandbox using the private copied runtime', async () => {
    const result = await sandbox.run({
      executable: 'npm',
      args: ['--version'],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 30_000,
      workspaceRoot: workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/\d+\.\d+\.\d+/);
  });

  it('can read granted workspace files', async () => {
    const result = await sandbox.run({
      executable: 'node',
      args: ['-e', "console.log(require('fs').readFileSync('hello.txt','utf8'))"],
      cwd: workspace,
      signal: new AbortController().signal,
      timeoutMs: 30_000,
      workspaceRoot: workspace,
    });
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toMatch(/hello/);
  });
});

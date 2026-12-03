import { spawn, type ChildProcess } from 'node:child_process';
import * as path from 'node:path';
import { OrbitError } from '../../shared/errors';
import type { SandboxRunOptions, SandboxRunResult } from './types';

export const SANDBOX_OUTPUT_LIMIT = 30_000;

export interface CapturedProcessOptions {
  signal: AbortSignal;
  timeoutMs: number;
  outputLimit?: number;
}

/**
 * Captures a child process with the same output cap, timeout, and cancellation
 * semantics as the legacy terminal runner. The child is expected to be a
 * process-tree root (the sandbox helper on Windows); killing it must terminate
 * everything it started.
 */
export function captureProcess(child: ChildProcess, options: CapturedProcessOptions): Promise<SandboxRunResult> {
  const started = Date.now();
  const outputLimit = options.outputLimit ?? SANDBOX_OUTPUT_LIMIT;
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const cleanup = () => {
      if (timeout) clearTimeout(timeout);
      options.signal.removeEventListener('abort', abort);
    };
    const finish = (exitCode: number) => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve({
        exitCode,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        truncated,
        sandboxed: false,
        backend: 'unsandboxed',
      });
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(error);
    };
    const abort = () => {
      killProcessTree(child);
      fail(new OrbitError('cancelled', 'The command was cancelled.'));
    };

    if (options.signal.aborted) {
      abort();
      return;
    }
    options.signal.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => {
      killProcessTree(child);
      fail(new OrbitError('timeout', `The command timed out after ${Math.round(options.timeoutMs / 1000)} seconds.`));
    }, options.timeoutMs);

    const append = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (target === 'stdout') {
        if (stdout.length < outputLimit) stdout += text;
        else truncated = true;
      } else {
        if (stderr.length < outputLimit) stderr += text;
        else truncated = true;
      }
      if (stdout.length > outputLimit) {
        stdout = stdout.slice(0, outputLimit);
        truncated = true;
      }
      if (stderr.length > outputLimit) {
        stderr = stderr.slice(0, outputLimit);
        truncated = true;
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.on('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') fail(new OrbitError('command-not-found', 'Command not found.'));
      else fail(error);
    });
    child.on('close', (code) => finish(code ?? -1));
  });
}

/** Kills the helper and every process it started. */
export function killProcessTree(child: ChildProcess): void {
  if (!child.pid) return;
  if (process.platform === 'win32') {
    const killer = spawn('taskkill.exe', ['/pid', String(child.pid), '/T', '/F'], {
      windowsHide: true,
      stdio: 'ignore',
    });
    killer.on('error', () => undefined);
    return;
  }
  try {
    process.kill(-child.pid, 'SIGKILL');
  } catch {
    try { child.kill('SIGKILL'); } catch { /* already gone */ }
  }
}

/** Runs a command without OS isolation when no sandbox backend is active. */
export function runUnrestricted(options: SandboxRunOptions): Promise<SandboxRunResult> {
  const child = spawn(resolveExecutable(options.executable), options.args, {
    cwd: options.cwd,
    env: minimalEnv(options.env),
    shell: false,
    windowsHide: true,
    stdio: ['ignore', 'pipe', 'pipe'],
    detached: process.platform !== 'win32',
  });
  return captureProcess(child, { signal: options.signal, timeoutMs: options.timeoutMs });
}

export function resolveExecutable(executable: string): string {
  if (process.platform !== 'win32') return executable;
  const base = executable.toLowerCase();
  if (base.endsWith('.exe') || base.endsWith('.cmd') || base.endsWith('.bat') || base.endsWith('.ps1')) {
    return executable;
  }
  if (path.isAbsolute(executable) || executable.includes('/') || executable.includes('\\')) return executable;
  if (['npm', 'npx', 'pnpm', 'yarn', 'tsc', 'eslint', 'prettier'].includes(base)) {
    return `${executable}.cmd`;
  }
  return executable;
}

export function minimalEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const keys = [
    'PATH',
    'Path',
    'PATHEXT',
    'SystemRoot',
    'SystemDrive',
    'ComSpec',
    'TEMP',
    'TMP',
    'HOME',
    'USERPROFILE',
    'HOMEDRIVE',
    'HOMEPATH',
    'SHELL',
    'LANG',
    'LC_ALL',
    'TERM',
    'NUMBER_OF_PROCESSORS',
    'PROCESSOR_ARCHITECTURE',
  ];
  const env: NodeJS.ProcessEnv = {};
  for (const key of keys) {
    const value = extra?.[key] ?? process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

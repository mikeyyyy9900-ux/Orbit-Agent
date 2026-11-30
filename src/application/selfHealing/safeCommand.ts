import { runProcess } from '../../tools/terminalTool';
import type { SafeCommand } from './types';

const BLOCKED_EXECUTABLES = new Set([
  'cmd', 'cmd.exe', 'powershell', 'powershell.exe', 'pwsh', 'pwsh.exe',
  'sh', 'bash', 'zsh', 'fish', 'wscript', 'wscript.exe', 'cscript', 'cscript.exe', 'mshta', 'mshta.exe',
]);
const BLOCKED_ARG_FLAGS = new Set(['-c', '/c', '-command', '-e', '--eval', 'eval', '-encodedcommand', '-enc']);
const DESTRUCTIVE_PATTERNS = [
  /rm\s+-rf/i, /rmdir\s+\/s/i, /rd\s+\/s/i, /del\s+\/s/i, /remove-item\s+-recurse\s+-force/i,
  /git\s+reset\s+--hard/i, /git\s+clean\s+-fd/i, /git\s+push\s+--force/i, /push\s+-f/i,
  /format\s+[a-z]:/i, /mkfs/i, /dd\s+if=/i, /drop\s+(table|database)/i,
];

export const MAX_COMMAND_TIMEOUT_MS = 120_000;
export const MAX_COMMAND_OUTPUT = 32_000;

export function isSafeCommand(command: unknown): command is SafeCommand {
  if (!command || typeof command !== 'object') return false;
  const c = command as SafeCommand;
  if (typeof c.executable !== 'string' || c.executable.trim().length === 0) return false;
  if (c.executable.length > 260) return false;
  if (BLOCKED_EXECUTABLES.has(baseName(c.executable).toLowerCase())) return false;
  if (!Array.isArray(c.args) || c.args.length > 64) return false;
  if (!c.args.every((arg) => typeof arg === 'string' && arg.length <= 2_000)) return false;
  const joined = [c.executable, ...c.args].join(' ');
  if (c.args.some((arg) => BLOCKED_ARG_FLAGS.has(arg.toLowerCase()))) return false;
  if (DESTRUCTIVE_PATTERNS.some((pattern) => pattern.test(joined))) return false;
  if (c.cwd !== undefined && (typeof c.cwd !== 'string' || c.cwd.length === 0 || c.cwd.length > 1_000)) return false;
  if (c.timeoutMs !== undefined && (!Number.isFinite(c.timeoutMs) || c.timeoutMs < 1 || c.timeoutMs > MAX_COMMAND_TIMEOUT_MS)) return false;
  if (c.outputLimit !== undefined && (!Number.isFinite(c.outputLimit) || c.outputLimit < 1 || c.outputLimit > MAX_COMMAND_OUTPUT)) return false;
  return true;
}

export function normalizeCommand(command: SafeCommand): SafeCommand {
  if (!isSafeCommand(command)) throw new Error('Unsafe command rejected.');
  return {
    executable: command.executable.trim(),
    args: command.args.map((arg) => arg),
    cwd: command.cwd?.trim(),
    timeoutMs: Math.max(1, Math.min(command.timeoutMs ?? 30_000, MAX_COMMAND_TIMEOUT_MS)),
    outputLimit: Math.max(1, Math.min(command.outputLimit ?? 8_000, MAX_COMMAND_OUTPUT)),
    readOnly: command.readOnly === true,
  };
}

function baseName(value: string): string {
  return value.split(/[\\/]/).pop() ?? value;
}

export interface SafeCommandResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  error?: string;
}

/** Run a structured command with no shell. Never inherits credentials. */
export async function runSafeCommand(command: SafeCommand, fallbackCwd = process.cwd(), env?: NodeJS.ProcessEnv): Promise<SafeCommandResult> {
  const normalized = normalizeCommand(command);
  const cwd = normalized.cwd ?? fallbackCwd;
  try {
    const stat = await import('node:fs/promises').then((fs) => fs.stat(cwd));
    if (!stat.isDirectory()) return { exitCode: -1, stdout: '', stderr: 'working directory is not a folder', durationMs: 0, truncated: false, error: 'invalid-cwd' };
  } catch {
    return { exitCode: -1, stdout: '', stderr: `working directory not found: ${cwd}`, durationMs: 0, truncated: false, error: 'invalid-cwd' };
  }
  const started = Date.now();
  try {
    const result = await runProcess({
      executable: normalized.executable,
      args: normalized.args,
      cwd,
      signal: new AbortController().signal,
      timeoutMs: normalized.timeoutMs ?? 30_000,
      env,
    });
    return {
      exitCode: result.exitCode,
      stdout: result.stdout.slice(0, normalized.outputLimit ?? 8_000),
      stderr: result.stderr.slice(0, normalized.outputLimit ?? 8_000),
      durationMs: result.durationMs,
      truncated: result.truncated || result.stdout.length > (normalized.outputLimit ?? 8_000) || result.stderr.length > (normalized.outputLimit ?? 8_000),
    };
  } catch (error) {
    return {
      exitCode: -1,
      stdout: '',
      stderr: error instanceof Error ? error.message : String(error),
      durationMs: Date.now() - started,
      truncated: false,
      error: error instanceof Error ? error.name : 'spawn-error',
    };
  }
}

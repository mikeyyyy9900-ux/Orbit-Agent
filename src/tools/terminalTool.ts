import { spawn } from 'node:child_process';
import * as path from 'node:path';
import { z } from 'zod';
import { OrbitError } from '../shared/errors';
import { classifyCommand, riskLabel, shouldAutoRun, summarizeCommand } from '../security/commandPolicy';
import { bindTool } from './toolHelpers';
import { assertCanRunTerminal } from './permissions';
import type { ToolRuntime } from './types';

const OUTPUT_LIMIT = 30_000;
const DEFAULT_TIMEOUT_MS = 120_000;

export function createTerminalTool(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'run_terminal_command',
      label: 'Running command',
      description:
        'Run a program with an argument array in the workspace. Do not pass a shell string. The user must approve risky or state-changing commands. Use for builds, tests, lint, and diagnostics. Never use this to read credentials or to install packages unless the user asked.',
      parameters: z.object({
        executable: z.string().min(1).describe('Program to run, such as "npm", "npx", "node", "git", or "python".'),
        args: z.array(z.string()).optional().describe('Arguments passed directly to the program.'),
        cwd: z.string().optional().describe('Workspace-relative working directory. Defaults to the workspace root.'),
        reason: z.string().min(1).max(500).describe('Why this command is needed.'),
      }),
      runtime,
      run: async (args, progress) => {
        // Host-enforced: terminal is rejected in ASK/PLAN mode, when workspace
        // trust is restricted, or when configuration prohibits it. The model
        // cannot bypass this check.
        assertCanRunTerminal(runtime);
        const commandArgs = args.args ?? [];
        const cwd = args.cwd
          ? await runtime.pathGuard.resolveSafe(args.cwd)
          : runtime.workspaceRoot;
        const cwdInfo = await import('node:fs/promises').then((fs) => fs.stat(cwd));
        if (!cwdInfo.isDirectory()) throw new OrbitError('invalid-cwd', 'The working directory is not a folder.');

        const classification = classifyCommand(args.executable, commandArgs);
        const command = summarizeCommand(args.executable, commandArgs);
        progress.update({
          summary: command,
          detail: `${riskLabel(classification.risk)} · ${cwd}`,
        });

        const auto = shouldAutoRun(args.executable, commandArgs, runtime.approvalMode, classification.risk);
        if (!auto) {
          progress.update({ status: 'awaiting-approval', summary: command });
          const approved = await runtime.approvals.request(
            {
              kind: 'command',
              title: 'Run this command?',
              description: `${riskLabel(classification.risk)}. ${classification.reasons.join(' ')}`,
              command: args.executable,
              args: commandArgs,
              cwd,
              risk: classification.risk,
              reason: args.reason,
            },
            runtime.signal,
          );
          if (runtime.signal.aborted) throw new OrbitError('cancelled', 'The request was cancelled.');
          if (!approved) {
            progress.update({ status: 'rejected', summary: 'Rejected by user' });
            return { ok: false, rejected: true, message: 'The user rejected this command. Do not retry it unless asked.' };
          }
        }

        progress.update({ status: 'running', summary: command });
        const result = await runProcess({
          executable: args.executable,
          args: commandArgs,
          cwd,
          signal: runtime.signal,
          timeoutMs: runtime.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
        });
        progress.update({
          summary: `exit ${result.exitCode} · ${(result.durationMs / 1000).toFixed(1)}s`,
          detail: truncate(result.stdout || result.stderr || '(no output)', 2000),
        });
        return {
          ok: result.exitCode === 0,
          exitCode: result.exitCode,
          stdout: result.stdout,
          stderr: result.stderr,
          durationMs: result.durationMs,
          truncated: result.truncated,
          risk: classification.risk,
          command,
          cwd,
        };
      },
    }),
  ];
}

interface ProcessResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
}

export function runProcess(options: {
  executable: string;
  args: string[];
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
}): Promise<ProcessResult> {
  const executable = resolveExecutable(options.executable);
  const started = Date.now();
  return new Promise((resolve, reject) => {
    let stdout = '';
    let stderr = '';
    let truncated = false;
    let settled = false;
    let timeout: NodeJS.Timeout | undefined;

    const child = spawn(executable, options.args, {
      cwd: options.cwd,
      env: minimalEnv(options.env),
      shell: false,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const finish = (result: ProcessResult) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal.removeEventListener('abort', abort);
      resolve(result);
    };
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      if (timeout) clearTimeout(timeout);
      options.signal.removeEventListener('abort', abort);
      reject(error);
    };
    const kill = () => {
      if (!child.pid) return;
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore',
        });
        killer.on('error', () => undefined);
      } else {
        child.kill('SIGKILL');
      }
    };
    const abort = () => {
      kill();
      fail(new OrbitError('cancelled', 'The command was cancelled.'));
    };

    if (options.signal.aborted) {
      abort();
      return;
    }
    options.signal.addEventListener('abort', abort, { once: true });
    timeout = setTimeout(() => {
      kill();
      fail(new OrbitError('timeout', `The command timed out after ${Math.round(options.timeoutMs / 1000)} seconds.`));
    }, options.timeoutMs);

    const append = (target: 'stdout' | 'stderr', chunk: Buffer) => {
      const text = chunk.toString('utf8');
      if (target === 'stdout') {
        if (stdout.length < OUTPUT_LIMIT) stdout += text;
        else truncated = true;
      } else {
        if (stderr.length < OUTPUT_LIMIT) stderr += text;
        else truncated = true;
      }
      if (stdout.length > OUTPUT_LIMIT) {
        stdout = stdout.slice(0, OUTPUT_LIMIT);
        truncated = true;
      }
      if (stderr.length > OUTPUT_LIMIT) {
        stderr = stderr.slice(0, OUTPUT_LIMIT);
        truncated = true;
      }
    };

    child.stdout?.on('data', (chunk: Buffer) => append('stdout', chunk));
    child.stderr?.on('data', (chunk: Buffer) => append('stderr', chunk));
    child.on('error', (error) => {
      const code = (error as NodeJS.ErrnoException).code;
      if (code === 'ENOENT') {
        fail(new OrbitError('command-not-found', `Command not found: ${options.executable}`));
      } else {
        fail(error);
      }
    });
    child.on('close', (code) => {
      finish({
        exitCode: code ?? -1,
        stdout,
        stderr,
        durationMs: Date.now() - started,
        truncated,
      });
    });
  });
}

function resolveExecutable(executable: string): string {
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

function minimalEnv(extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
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

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n… truncated` : value;
}

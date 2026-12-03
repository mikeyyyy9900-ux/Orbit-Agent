import { z } from 'zod';
import { OrbitError } from '../shared/errors';
import { classifyCommand, riskLabel, shouldAutoRun, summarizeCommand } from '../security/commandPolicy';
import { runUnrestricted } from '../security/sandbox/run';
import type { SandboxRunOptions, SandboxRunResult } from '../security/sandbox/types';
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
        const result = await (runtime.runCommand ?? runProcess)({
          executable: args.executable,
          args: commandArgs,
          cwd,
          signal: runtime.signal,
          timeoutMs: runtime.commandTimeoutMs ?? DEFAULT_TIMEOUT_MS,
          workspaceRoot: runtime.workspaceRoot,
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
          sandboxed: result.sandboxed ?? false,
          sandboxBackend: result.backend ?? 'unsandboxed',
        };
      },
    }),
  ];
}

export function runProcess(options: {
  executable: string;
  args: string[];
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  workspaceRoot?: string;
}): Promise<SandboxRunResult> {
  const sandboxOptions: SandboxRunOptions = {
    executable: options.executable,
    args: options.args,
    cwd: options.cwd,
    signal: options.signal,
    timeoutMs: options.timeoutMs,
    env: options.env,
    workspaceRoot: options.workspaceRoot,
  };
  return runUnrestricted(sandboxOptions);
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n… truncated` : value;
}

// Kept for callers that need the old output cap constant.
export const TERMINAL_OUTPUT_LIMIT = OUTPUT_LIMIT;

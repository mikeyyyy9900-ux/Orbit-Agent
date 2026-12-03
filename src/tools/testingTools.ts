import * as path from 'node:path';
import { z } from 'zod';
import { OrbitError } from '../shared/errors';
import { TestingIntegration, assertAllowedTestCommand, commandFor } from '../application/testing/TestingIntegration';
import { bindTool } from './toolHelpers';
import { assertCanRunTerminal } from './permissions';
import type { ToolRuntime } from './types';
import { runProcess } from './terminalTool';

const TEST_OUTPUT_LIMIT = 6000;

function testing(runtime: ToolRuntime): TestingIntegration {
  return runtime.testing ?? new TestingIntegration();
}

async function approveTestRun(runtime: ToolRuntime, command: string, reason: string): Promise<boolean> {
  if (runtime.approvalMode === 'trusted') return true;
  const approved = await runtime.approvals.request(
    {
      kind: 'command',
      title: 'Run tests?',
      description: `Orbit will run ${command}.`,
      command,
      reason,
      risk: 'safe',
    },
    runtime.signal,
  );
  return approved;
}

async function executeTestCommand(
  runtime: ToolRuntime,
  executable: string,
  args: string[],
  reason: string,
): Promise<{ exitCode: number; stdout: string; stderr: string; durationMs: number }> {
  assertCanRunTerminal(runtime);
  assertAllowedTestCommand(executable);
  const command = `${executable} ${args.join(' ')}`.trim();
  if (!(await approveTestRun(runtime, command, reason))) {
    throw new OrbitError('approval-rejected', 'The user rejected the test run.');
  }
  if (runtime.signal.aborted) throw new OrbitError('cancelled', 'The request was cancelled.');
  const result = await (runtime.runCommand ?? runProcess)({
    executable,
    args,
    cwd: runtime.workspaceRoot,
    signal: runtime.signal,
    timeoutMs: runtime.commandTimeoutMs ?? 180_000,
    workspaceRoot: runtime.workspaceRoot,
  });
  return {
    exitCode: result.exitCode,
    stdout: result.stdout.slice(0, TEST_OUTPUT_LIMIT),
    stderr: result.stderr.slice(0, TEST_OUTPUT_LIMIT),
    durationMs: result.durationMs,
  };
}

export function createTestingTools(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'discover_tests',
      label: 'Discovering tests',
      description:
        'Discover the project test framework, test files, and the conventional test command. Read-only. Use before claiming tests exist or pass.',
      parameters: z.object({}),
      runtime,
      run: async () => {
        const discovery = await testing(runtime).discoverTests(runtime.workspaceRoot);
        return {
          ok: true,
          framework: discovery.framework,
          command: discovery.command,
          count: discovery.tests.length,
          tests: discovery.tests.slice(0, 120).map((test) => ({
            name: test.name,
            file: path.relative(runtime.workspaceRoot, test.file).replace(/\\/g, '/'),
          })),
        };
      },
    }),
    bindTool({
      name: 'run_test',
      label: 'Running tests',
      description:
        'Run the project test suite or a specific test file. The host requires terminal permission and may ask the user for approval. Never claim a test passed without the returned exit code.',
      parameters: z.object({
        executable: z.string().min(1).optional().describe('Test runner executable. Defaults to the discovered framework command.'),
        args: z.array(z.string()).optional().describe('Arguments passed directly to the test runner.'),
        file: z.string().optional().describe('Optional test file to run.'),
        reason: z.string().min(1).max(500).describe('Why the test run is needed.'),
      }),
      runtime,
      run: async (args) => {
        const discovery = await testing(runtime).discoverTests(runtime.workspaceRoot);
        const conventional = commandFor(discovery.framework, args.file);
        const executable = args.executable ?? conventional.executable;
        const commandArgs = args.args ?? conventional.args;
        const result = await executeTestCommand(runtime, executable, commandArgs, args.reason);
        const testResult = {
          name: `${executable} ${commandArgs.join(' ')}`.trim(),
          passed: result.exitCode === 0,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          message: `${result.stdout}\n${result.stderr}`.trim().slice(0, TEST_OUTPUT_LIMIT),
        };
        testing(runtime).recordRun(discovery.framework, [testResult]);
        return {
          ok: result.exitCode === 0,
          framework: discovery.framework,
          exitCode: result.exitCode,
          durationMs: result.durationMs,
          stdout: result.stdout,
          stderr: result.stderr,
        };
      },
    }),
    bindTool({
      name: 'run_related_tests',
      label: 'Running related tests',
      description:
        'Discover and run tests related to the files that were changed. The host requires terminal permission and may ask for approval. Use this to verify an edit.',
      parameters: z.object({
        files: z.array(z.string()).min(1).max(30).describe('Workspace-relative changed files.'),
        reason: z.string().min(1).max(500),
      }),
      runtime,
      run: async (args) => {
        assertCanRunTerminal(runtime);
        const command = `related tests for ${args.files.slice(0, 5).join(', ')}`;
        if (!(await approveTestRun(runtime, command, args.reason))) {
          throw new OrbitError('approval-rejected', 'The user rejected the test run.');
        }
        const results = await testing(runtime).runRelatedTests(args.files, runtime.workspaceRoot, (executable, testArgs, cwd) =>
          (runtime.runCommand ?? runProcess)({
            executable,
            args: testArgs,
            cwd,
            signal: runtime.signal,
            timeoutMs: runtime.commandTimeoutMs ?? 180_000,
            workspaceRoot: runtime.workspaceRoot,
          }),
        );
        return {
          ok: results.every((result) => result.passed),
          count: results.length,
          passed: results.filter((result) => result.passed).length,
          failed: results.filter((result) => !result.passed).length,
          results: results.map((result) => ({
            name: result.name,
            passed: result.passed,
            exitCode: result.exitCode,
            durationMs: result.durationMs,
            message: result.message,
          })),
        };
      },
    }),
    bindTool({
      name: 'get_test_results',
      label: 'Reading test results',
      description: 'Return the most recent test run recorded by Orbit in this session. Read-only.',
      parameters: z.object({}),
      runtime,
      run: async () => {
        const last = testing(runtime).getLastRun();
        if (!last) return { ok: true, available: false, message: 'No test run has been recorded in this session.' };
        return { ok: true, available: true, ...last };
      },
    }),
    bindTool({
      name: 'get_test_failures',
      label: 'Reading test failures',
      description: 'Return failures from the most recent recorded test run. Read-only. Do not invent failures.',
      parameters: z.object({}),
      runtime,
      run: async () => {
        const failures = await testing(runtime).getTestFailures();
        return { ok: true, count: failures.length, failures };
      },
    }),
    bindTool({
      name: 'get_active_stack_trace',
      label: 'Reading stack trace',
      description: 'Read the active VS Code debug session stack trace, if a debugger is running. Read-only.',
      parameters: z.object({}),
      runtime,
      run: async () => {
        const stack = await testing(runtime).getActiveStackTrace();
        if (!stack) return { ok: true, available: false, message: 'No active debug session or stack trace is available.' };
        return { ok: true, available: true, stack };
      },
    }),
  ];
}

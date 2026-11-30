import * as path from 'node:path';
import * as vscode from 'vscode';

export type TestFramework = 'vitest' | 'jest' | 'mocha' | 'pytest' | 'unittest' | 'playwright' | 'cypress' | 'go-test' | 'cargo-test' | 'unknown';

export interface DiscoveredTest { name: string; file: string; line?: number; framework: TestFramework; }
export interface TestResult { name: string; file?: string; passed: boolean; message?: string; exitCode?: number; durationMs?: number; }

export interface TestCommand { executable: string; args: string[]; }

export interface TestRunSummary {
  at: number;
  framework: TestFramework;
  results: TestResult[];
  passed: number;
  failed: number;
  command: string;
}

const ALLOWED_TEST_EXECUTABLES = new Set([
  'npm', 'npx', 'pnpm', 'yarn', 'node', 'bun',
  'python', 'python3', 'pytest', 'py.test',
  'go', 'cargo', 'dotnet', 'java', 'mvn', 'gradle', 'gradlew', 'php', 'ruby', 'rspec', 'mix', 'deno',
]);

/**
 * Test discovery and execution helpers. Execution is delegated to the caller
 * so the terminal permission and approval policy remain host-owned.
 */
export class TestingIntegration {
  private lastRun?: TestRunSummary;

  async discoverTests(root: string): Promise<{ framework: TestFramework; tests: DiscoveredTest[]; command?: string }> {
    const pkg = await readPackage(root);
    const deps = { ...(pkg?.dependencies ?? {}), ...(pkg?.devDependencies ?? {}) } as Record<string, string>;
    const scripts = (pkg?.scripts ?? {}) as Record<string, string>;
    const framework: TestFramework =
      'vitest' in deps ? 'vitest'
        : 'jest' in deps ? 'jest'
          : 'mocha' in deps ? 'mocha'
            : 'playwright' in deps ? 'playwright'
              : 'cypress' in deps ? 'cypress'
                : scripts.test?.includes('vitest') ? 'vitest'
                  : scripts.test?.includes('jest') ? 'jest'
                    : 'unknown';
    const tests: DiscoveredTest[] = [];
    const files = await vscode.workspace.findFiles('**/*.{test,spec}.{ts,tsx,js,jsx,py,go,rs}', '**/node_modules/**', 300);
    for (const file of files) {
      tests.push({ name: path.basename(file.fsPath), file: file.fsPath, framework });
    }
    // Non-JS ecosystems commonly use `_test.go` / `test_*.py`.
    if (tests.length === 0) {
      const extra = await vscode.workspace.findFiles('**/{*_test.go,test_*.py,tests/**/*.py}', '**/node_modules/**', 200);
      for (const file of extra) tests.push({ name: path.basename(file.fsPath), file: file.fsPath, framework });
    }
    return { framework, tests, command: commandFor(framework).executable + ' ' + commandFor(framework).args.join(' ') };
  }

  async runTest(
    executable: string,
    args: string[],
    cwd: string,
    run: (executable: string, args: string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
  ): Promise<TestResult> {
    assertAllowedTestCommand(executable);
    const started = Date.now();
    const result = await run(executable, args, cwd);
    return {
      name: `${executable} ${args.join(' ')}`.trim(),
      passed: result.exitCode === 0,
      exitCode: result.exitCode,
      durationMs: Date.now() - started,
      message: (result.stdout + '\n' + result.stderr).trim().slice(0, 6000),
    };
  }

  async runRelatedTests(
    files: string[],
    root: string,
    run: (executable: string, args: string[], cwd: string) => Promise<{ exitCode: number; stdout: string; stderr: string }>,
  ): Promise<TestResult[]> {
    const discovery = await this.discoverTests(root);
    const bases = files.map((file) => path.basename(file).replace(/\.(ts|tsx|js|jsx|py|go|rs)$/, '').toLowerCase());
    const related = discovery.tests.filter((test) => {
      const testName = path.basename(test.file).toLowerCase();
      return bases.some((base) => base.length > 2 && testName.includes(base));
    });
    const selected = related.length > 0 ? related : discovery.tests.slice(0, 10);
    const results: TestResult[] = [];
    for (const test of selected) {
      const command = commandFor(discovery.framework, test.file);
      results.push(await this.runTest(command.executable, command.args, root, run));
    }
    this.recordRun(discovery.framework, results);
    return results;
  }

  recordRun(framework: TestFramework, results: TestResult[]): TestRunSummary {
    this.lastRun = {
      at: Date.now(),
      framework,
      results,
      passed: results.filter((result) => result.passed).length,
      failed: results.filter((result) => !result.passed).length,
      command: results.map((result) => result.name).join('; ').slice(0, 600),
    };
    return this.lastRun;
  }

  getLastRun(): TestRunSummary | undefined { return this.lastRun; }

  async getTestFailures(): Promise<Array<{ name: string; message: string }>> {
    return (this.lastRun?.results ?? [])
      .filter((result) => !result.passed)
      .map((result) => ({ name: result.name, message: result.message ?? 'Failed' }));
  }

  async getActiveStackTrace(): Promise<unknown> {
    const session = vscode.debug?.activeDebugSession;
    if (!session) return undefined;
    try {
      return await session.customRequest('stackTrace', { threadId: 1 });
    } catch {
      return undefined;
    }
  }
}

export function commandFor(framework: TestFramework, file?: string): TestCommand {
  const target = file ? [file] : [];
  switch (framework) {
    case 'vitest': return { executable: 'npx', args: ['vitest', 'run', ...target] };
    case 'jest': return { executable: 'npx', args: ['jest', ...target] };
    case 'mocha': return { executable: 'npx', args: ['mocha', ...target] };
    case 'pytest': return { executable: 'python', args: ['-m', 'pytest', ...target] };
    case 'unittest': return { executable: 'python', args: ['-m', 'unittest', ...target] };
    case 'playwright': return { executable: 'npx', args: ['playwright', 'test', ...target] };
    case 'cypress': return { executable: 'npx', args: ['cypress', 'run', ...target] };
    case 'go-test': return { executable: 'go', args: ['test', ...(file ? [`./${path.dirname(file)}`] : ['./...'])] };
    case 'cargo-test': return { executable: 'cargo', args: ['test', ...target] };
    default: return { executable: 'npm', args: ['test', ...(file ? ['--', file] : [])] };
  }
}

export function assertAllowedTestCommand(executable: string): void {
  const base = path.basename(executable).replace(/\.(exe|cmd|bat)$/i, '').toLowerCase();
  if (!ALLOWED_TEST_EXECUTABLES.has(base)) {
    throw new Error(`Refusing to run "${executable}" as a test command. Use a supported test runner.`);
  }
}

async function readPackage(root: string): Promise<Record<string, unknown> | undefined> {
  try {
    const fs = await import('node:fs/promises');
    return JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as Record<string, unknown>;
  } catch {
    return undefined;
  }
}

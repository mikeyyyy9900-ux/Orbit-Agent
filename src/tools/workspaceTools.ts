import { execFile } from 'node:child_process';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';
import * as vscode from 'vscode';
import { z } from 'zod';
import type { PlanStep } from '../shared/protocol';
import { OrbitError } from '../shared/errors';
import { isBinaryExtension, isSensitivePath } from '../security/pathGuard';
import { bindTool, type ToolProgress } from './toolHelpers';
import { assertMode } from './permissions';
import type { ToolRuntime } from './types';

const execFileAsync = promisify(execFile);
const EXCLUDE_GLOB = '**/{node_modules,.git,dist,out,build,coverage,.next,.turbo,vendor,target,bin,obj}/**';
const MAX_READ_BYTES = 320_000;

export function createWorkspaceTools(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'list_workspace_files',
      label: 'Listing workspace files',
      description:
        'List files under the workspace root. Use this to orient yourself before reading. Excludes dependency, build, and VCS directories.',
      parameters: z.object({
        path: z.string().optional().describe('Optional workspace-relative folder or file prefix to list.'),
        limit: z.number().int().min(1).max(500).optional().describe('Maximum number of paths to return (default 200).'),
      }),
      runtime,
      run: async (args, progress) => {
        const limit = args.limit ?? 200;
        progress.update({ summary: args.path ? `in ${args.path}` : 'workspace root' });
        const files = await vscode.workspace.findFiles('**/*', EXCLUDE_GLOB, 5000);
        const roots = runtime.pathGuard.workspaceRoots;
        const prefix = args.path?.replace(/\\/g, '/').replace(/^\.\//, '').replace(/\/+$/, '');
        const results: string[] = [];
        for (const uri of files) {
          const relative = path.relative(roots[0], uri.fsPath).replace(/\\/g, '/');
          if (prefix && relative !== prefix && !relative.startsWith(`${prefix}/`)) continue;
          if (isSensitivePath(uri.fsPath)) continue;
          results.push(relative);
          if (results.length >= limit) break;
        }
        return { ok: true, count: results.length, files: results, truncated: results.length >= limit };
      },
    }),
    bindTool({
      name: 'search_workspace',
      label: 'Searching workspace',
      description:
        'Search text across workspace files. Returns file paths, line numbers, and matching lines. Prefer this over reading many files blindly.',
      parameters: z.object({
        query: z.string().min(1).describe('Text or regular expression to find.'),
        glob: z.string().optional().describe('Optional glob such as "src/**/*.ts".'),
        regex: z.boolean().optional().describe('Treat query as a regular expression.'),
        caseSensitive: z.boolean().optional().describe('Match case exactly.'),
        maxResults: z.number().int().min(1).max(100).optional().describe('Maximum matches to return (default 50).'),
      }),
      runtime,
      run: async (args, progress) => {
        progress.update({ summary: `"${args.query.slice(0, 60)}"` });
        const maxResults = args.maxResults ?? 50;
        let matcher: (line: string) => boolean;
        try {
          if (args.regex) {
            const expression = new RegExp(args.query, args.caseSensitive ? '' : 'i');
            matcher = (line) => expression.test(line);
          } else {
            const needle = args.caseSensitive ? args.query : args.query.toLowerCase();
            matcher = (line) => (args.caseSensitive ? line : line.toLowerCase()).includes(needle);
          }
        } catch (error) {
          throw new OrbitError('invalid-regex', 'The search expression is not a valid regular expression.', String(error));
        }

        const uris = await vscode.workspace.findFiles(args.glob ?? '**/*', EXCLUDE_GLOB, 600);
        const matches: Array<{ path: string; line: number; text: string }> = [];
        const root = runtime.pathGuard.workspaceRoots[0];
        let scanned = 0;
        const queue = [...uris];
        const workers = Array.from({ length: Math.min(6, queue.length) }, async () => {
          while (queue.length > 0 && matches.length < maxResults) {
            if (runtime.signal.aborted) return;
            const uri = queue.shift();
            if (!uri) return;
            if (isBinaryExtension(uri.fsPath) || isSensitivePath(uri.fsPath)) continue;
            scanned += 1;
            if (scanned > 500) return;
            let stat: fs.FileHandle | undefined;
            try {
              const info = await fs.stat(uri.fsPath);
              if (info.size > MAX_READ_BYTES) continue;
              const text = await fs.readFile(uri.fsPath, 'utf8');
              if (text.includes('\0')) continue;
              const lines = text.split(/\r?\n/);
              for (let index = 0; index < lines.length; index += 1) {
                if (matches.length >= maxResults) break;
                if (matcher(lines[index])) {
                  matches.push({
                    path: path.relative(root, uri.fsPath).replace(/\\/g, '/'),
                    line: index + 1,
                    text: lines[index].trim().slice(0, 300),
                  });
                }
              }
            } catch {
              // Unreadable file: skip it rather than failing the whole search.
            } finally {
              await stat?.close().catch(() => undefined);
            }
          }
        });
        await Promise.all(workers);
        progress.update({ summary: `${matches.length} match${matches.length === 1 ? '' : 'es'}` });
        return {
          ok: true,
          matches: matches.length,
          results: matches,
          truncated: matches.length >= maxResults,
          scanned,
        };
      },
    }),
    bindTool({
      name: 'read_file',
      label: 'Reading file',
      description:
        'Read a text file inside the workspace. Returns raw content so edits can be exact. Reads are capped; use startLine/endLine for large files.',
      parameters: z.object({
        path: z.string().min(1).describe('Workspace-relative path.'),
        startLine: z.number().int().min(1).optional().describe('1-based first line (inclusive).'),
        endLine: z.number().int().min(1).optional().describe('1-based last line (inclusive).'),
      }),
      runtime,
      run: async (args, progress) => {
        const absolute = await runtime.pathGuard.resolveSafe(args.path);
        const relative = runtime.pathGuard.relative(absolute);
        progress.update({ summary: relative });
        if (isBinaryExtension(absolute)) throw new OrbitError('binary-file', `${relative} is a binary file.`);
        const info = await fs.stat(absolute);
        if (!info.isFile()) throw new OrbitError('not-a-file', `${relative} is not a file.`);
        const raw = await readText(absolute, MAX_READ_BYTES);
        if (raw.text.includes('\0')) throw new OrbitError('binary-file', `${relative} looks like a binary file.`);
        const allLines = raw.text.split(/\r?\n/);
        const start = Math.max(1, args.startLine ?? 1);
        const end = Math.min(allLines.length, args.endLine ?? start + 599, start + 799);
        if (start > allLines.length) {
          return { ok: false, error: `Start line ${start} is past the end of ${relative} (${allLines.length} lines).` };
        }
        const selected = allLines.slice(start - 1, end);
        return {
          ok: true,
          path: relative,
          startLine: start,
          endLine: end,
          lines: selected.length,
          totalLines: allLines.length,
          content: selected.join('\n'),
          truncated: raw.truncated || end < allLines.length,
        };
      },
    }),
    bindTool({
      name: 'read_editor_context',
      label: 'Reading editor context',
      description:
        'Read the active editor file, current selection, cursor position, open tabs, and diagnostics. Use when the user refers to "this file" or "my selection".',
      parameters: z.object({}),
      runtime,
      run: async (_args, progress) => {
        const editor = vscode.window.activeTextEditor;
        const openTabs = collectOpenTabs();
        if (!editor) {
          progress.update({ summary: 'No active editor' });
          return { ok: true, activeFile: null, openTabs, note: 'No active text editor.' };
        }
        const document = editor.document;
        const relative = vscode.workspace.asRelativePath(document.uri, false);
        progress.update({ summary: relative });
        const selection = editor.selection;
        const selectedText = selection.isEmpty ? '' : document.getText(selection).slice(0, 20_000);
        const inWorkspace = Boolean(vscode.workspace.getWorkspaceFolder(document.uri));
        const sensitive = isSensitivePath(document.uri.fsPath);
        const diagnostics = vscode.languages.getDiagnostics(document.uri).slice(0, 30).map(toDiagnostic);
        return {
          ok: true,
          activeFile: relative,
          absolutePath: document.uri.fsPath,
          languageId: document.languageId,
          inWorkspace,
          sensitive,
          selection: selectedText || null,
          selectionRange: selection.isEmpty
            ? null
            : {
                startLine: selection.start.line + 1,
                startCharacter: selection.start.character + 1,
                endLine: selection.end.line + 1,
                endCharacter: selection.end.character + 1,
              },
          cursor: { line: selection.active.line + 1, character: selection.active.character + 1 },
          lineCount: document.lineCount,
          openTabs,
          diagnostics,
          note: sensitive
            ? 'The active file looks credential-like; its content was not included.'
            : !inWorkspace
              ? 'The active file is outside the workspace; its content was not included.'
              : undefined,
        };
      },
    }),
    bindTool({
      name: 'get_diagnostics',
      label: 'Checking diagnostics',
      description:
        'Read VS Code diagnostics (errors, warnings) for a file or the whole workspace. Use after edits to verify the result.',
      parameters: z.object({
        path: z.string().optional().describe('Optional workspace-relative file. Omit for all workspace diagnostics.'),
      }),
      runtime,
      run: async (args, progress) => {
        let filter: string | undefined;
        if (args.path) {
          filter = await runtime.pathGuard.resolveSafe(args.path);
          progress.update({ summary: args.path });
        } else {
          progress.update({ summary: 'workspace' });
        }
        const roots = runtime.pathGuard.workspaceRoots;
        const entries: Array<{ path: string; severity: string; line: number; character: number; message: string; source?: string; code?: string }> = [];
        for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
          if (filter && path.resolve(uri.fsPath) !== path.resolve(filter)) continue;
          if (!filter && !roots.some((root) => uri.fsPath.startsWith(root))) continue;
          for (const diagnostic of diagnostics) {
            entries.push({ path: vscode.workspace.asRelativePath(uri, false), ...toDiagnostic(diagnostic) });
            if (entries.length >= 150) break;
          }
          if (entries.length >= 150) break;
        }
        return { ok: true, count: entries.length, diagnostics: entries, truncated: entries.length >= 150 };
      },
    }),
    bindTool({
      name: 'update_plan',
      label: 'Updating plan',
      description:
        'Publish the implementation plan for Plan mode. Call once with the complete ordered plan so the user can review and approve it before execution. Keep every step pending until execution begins.',
      parameters: z.object({
        steps: z
          .array(
            z.object({
              title: z.string().min(1).max(160).describe('Short, concrete step description.'),
              status: z.enum(['pending', 'in_progress', 'done']).optional(),
            }),
          )
          .min(1)
          .max(12)
          .describe('Ordered plan steps.'),
      }),
      runtime,
      run: async (args, progress) => {
        // Host-enforced: plan mutation is only permitted in PLAN mode.
        assertMode(runtime, 'plan', 'update_plan');
        const previous = runtime.getPlan();
        const plan: PlanStep[] = args.steps.map((step, index) => {
          const existing = previous.find((item) => item.title === step.title);
          return {
            id: existing?.id ?? `step-${index + 1}`,
            title: step.title.trim(),
            status: step.status ?? 'pending',
          };
        });
        runtime.setPlan(plan);
        progress.update({ summary: `${plan.length} steps` });
        return { ok: true, steps: plan.length };
      },
    }),
    bindTool({
      name: 'git_status',
      label: 'Reading Git status',
      description: 'Show the current Git branch and working-tree status. Read-only.',
      parameters: z.object({}),
      runtime,
      run: async (_args, progress) => {
        progress.update({ summary: 'git status' });
        const output = await runGit(runtime, ['status', '--short', '--branch']);
        const lines = output.split(/\r?\n/).filter(Boolean);
        const clean = lines.length <= 1;
        return { ok: true, clean, status: output || '(clean)', branch: lines[0] ?? '' };
      },
    }),
    bindTool({
      name: 'git_diff',
      label: 'Reading Git diff',
      description: 'Show the current unstaged Git diff, optionally limited to one path. Read-only.',
      parameters: z.object({
        path: z.string().optional().describe('Optional workspace-relative path.'),
        staged: z.boolean().optional().describe('Show staged changes instead of unstaged changes.'),
      }),
      runtime,
      run: async (args, progress) => {
        const gitArgs = ['diff', '--no-color'];
        if (args.staged) gitArgs.push('--cached');
        if (args.path) {
          const absolute = await runtime.pathGuard.resolveSafe(args.path);
          gitArgs.push('--', runtime.pathGuard.relative(absolute));
          progress.update({ summary: args.path });
        } else {
          progress.update({ summary: args.staged ? 'staged' : 'working tree' });
        }
        const output = await runGit(runtime, gitArgs);
        return { ok: true, empty: output.trim().length === 0, diff: output.slice(0, 40_000), truncated: output.length > 40_000 };
      },
    }),
  ];
}

async function readText(absolute: string, maxBytes: number): Promise<{ text: string; truncated: boolean }> {
  const handle = await fs.open(absolute, 'r');
  try {
    const buffer = Buffer.alloc(maxBytes + 1);
    const { bytesRead } = await handle.read(buffer, 0, maxBytes + 1, 0);
    const truncated = bytesRead > maxBytes;
    return { text: buffer.subarray(0, Math.min(bytesRead, maxBytes)).toString('utf8'), truncated };
  } finally {
    await handle.close();
  }
}

function collectOpenTabs(): string[] {
  const tabs: string[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputText) {
        tabs.push(vscode.workspace.asRelativePath(tab.input.uri, false));
      }
    }
  }
  return tabs.slice(0, 20);
}

function toDiagnostic(diagnostic: vscode.Diagnostic): {
  severity: string;
  line: number;
  character: number;
  message: string;
  source?: string;
  code?: string;
} {
  return {
    severity: ['error', 'warning', 'info', 'hint'][diagnostic.severity] ?? 'info',
    line: diagnostic.range.start.line + 1,
    character: diagnostic.range.start.character + 1,
    message: diagnostic.message.slice(0, 500),
    source: diagnostic.source,
    code: typeof diagnostic.code === 'object' ? String(diagnostic.code.value) : diagnostic.code?.toString(),
  };
}

async function runGit(runtime: ToolRuntime, args: string[]): Promise<string> {
  try {
    const { stdout, stderr } = await execFileAsync('git', args, {
      cwd: runtime.workspaceRoot,
      timeout: 20_000,
      maxBuffer: 4 * 1024 * 1024,
      windowsHide: true,
    });
    return `${stdout}${stderr ? `\n${stderr}` : ''}`.trim();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    if (/not a git repository/i.test(message)) {
      throw new OrbitError('not-a-repo', 'This workspace is not a Git repository.');
    }
    throw new OrbitError('git-failed', 'Git command failed.', message);
  }
}

// Keeps the unused-import checker quiet while documenting the expected progress type.
export type { ToolProgress };

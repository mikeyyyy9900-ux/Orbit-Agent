import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { createHash } from 'node:crypto';
import { createTwoFilesPatch } from 'diff';
import { z } from 'zod';
import type { ApprovalRequest } from '../shared/protocol';
import { OrbitError } from '../shared/errors';
import { isBinaryExtension } from '../security/pathGuard';
import { bindTool, countDiff, type ToolProgress } from './toolHelpers';
import { assertCanModifyWorkspace } from './permissions';
import type { ToolRuntime } from './types';

const MAX_FILE_BYTES = 1_500_000;

function diffHash(diff: string): string { return createHash('sha256').update(diff).digest('hex'); }
const MAX_DIFF_CHARS = 16_000;

export function createFileTools(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'create_or_edit_file',
      label: 'Editing file',
      description:
        'Create or replace a text file in the workspace. Provide the complete new content. The user may be asked to review a diff before it is written. Read the file first before making a targeted change.',
      parameters: z.object({
        path: z.string().min(1).describe('Workspace-relative file path.'),
        content: z.string().describe('Complete new file content.'),
        reason: z.string().min(1).max(500).describe('Brief explanation of why this change is needed.'),
      }),
      runtime,
      run: async (args, progress) => {
        assertCanModifyWorkspace(runtime, 'File editing');
        if (args.content.length > MAX_FILE_BYTES) {
          throw new OrbitError('file-too-large', 'The proposed file is too large (over 1.5 MB).');
        }
        const absolute = await runtime.pathGuard.resolveSafe(args.path, { forWrite: true });
        const relative = runtime.pathGuard.relative(absolute);
        if (isBinaryExtension(absolute)) {
          throw new OrbitError('binary-file', 'Orbit Agent will not overwrite a binary file.');
        }
        const existing = await readIfExists(absolute);
        const eol = existing?.includes('\r\n') ? '\r\n' : workspaceEol();
        const hasBom = existing?.charCodeAt(0) === 0xfeff;
        const normalized = args.content.replace(/\r\n/g, '\n').replace(/\n/g, eol);
        const nextContent = hasBom ? `\ufeff${normalized}` : normalized;
        const diff = createDiff(relative, existing ?? '', nextContent);
        const { additions, deletions } = countDiff(diff);
        progress.update({
          summary: `${relative} · +${additions} -${deletions}`,
          detail: truncate(diff, MAX_DIFF_CHARS),
          diff: truncate(diff, MAX_DIFF_CHARS),
          path: relative,
        });

        const approved = await requestWriteApproval(runtime, progress, {
          title: existing === undefined ? `Create ${relative}?` : `Edit ${relative}?`,
          description:
            existing === undefined
              ? `Create a new file with ${nextContent.split(/\r?\n/).length} lines.`
              : `Replace ${relative} with ${nextContent.split(/\r?\n/).length} lines (+${additions} −${deletions}).`,
          path: relative,
          diff: truncate(diff, 40_000),
          reason: args.reason,
        });
        if (!approved) {
          progress.update({ status: 'rejected', summary: 'Rejected by user' });
          return { ok: false, rejected: true, message: 'The user rejected this edit. Do not retry the same change unless asked.' };
        }

        await fs.mkdir(path.dirname(absolute), { recursive: true });
        await fs.writeFile(absolute, nextContent, 'utf8');
        progress.update({ status: 'running', summary: `${relative} · +${additions} −${deletions}` });
        void runtime.refreshDiagnostics(absolute);
        return {
          ok: true,
          path: relative,
          created: existing === undefined,
          additions,
          deletions,
          lines: nextContent.split(/\r?\n/).length,
        };
      },
    }),
    bindTool({
      name: 'apply_patch',
      label: 'Applying patch',
      description:
        'Apply one or more exact text replacements to a workspace file. Each oldText must match exactly once unless replaceAll is true. Prefer this for targeted edits instead of rewriting a whole file.',
      parameters: z.object({
        path: z.string().min(1).describe('Workspace-relative file path.'),
        edits: z
          .array(
            z.object({
              oldText: z.string().min(1).describe('Exact existing text to replace.'),
              newText: z.string().describe('Replacement text.'),
              replaceAll: z.boolean().optional().describe('Replace every occurrence (default false).'),
            }),
          )
          .min(1)
          .max(20),
        reason: z.string().min(1).max(500).describe('Brief explanation of the change.'),
      }),
      runtime,
      run: async (args, progress) => {
        assertCanModifyWorkspace(runtime, 'Patching files');
        const absolute = await runtime.pathGuard.resolveSafe(args.path, { forWrite: true });
        const relative = runtime.pathGuard.relative(absolute);
        if (isBinaryExtension(absolute)) throw new OrbitError('binary-file', 'Cannot patch a binary file.');
        const existing = await readIfExists(absolute);
        if (existing === undefined) throw new OrbitError('missing-file', `${relative} does not exist. Use create_or_edit_file to create it.`);
        let next = existing;
        for (const edit of args.edits) {
          const occurrences = countOccurrences(next, edit.oldText);
          if (occurrences === 0) {
            throw new OrbitError(
              'patch-no-match',
              `Patch failed: oldText was not found in ${relative}. Re-read the file and try again.`,
            );
          }
          if (occurrences > 1 && !edit.replaceAll) {
            throw new OrbitError(
              'patch-ambiguous',
              `Patch failed: oldText occurs ${occurrences} times in ${relative}. Include more context or set replaceAll.`,
            );
          }
          next = edit.replaceAll ? next.split(edit.oldText).join(edit.newText) : next.replace(edit.oldText, edit.newText);
        }
        const diff = createDiff(relative, existing, next);
        const { additions, deletions } = countDiff(diff);
        progress.update({
          summary: `${relative} · ${args.edits.length} edit${args.edits.length === 1 ? '' : 's'}`,
          detail: truncate(diff, MAX_DIFF_CHARS),
          diff: truncate(diff, MAX_DIFF_CHARS),
          path: relative,
        });
        const approved = await requestWriteApproval(runtime, progress, {
          title: `Apply ${args.edits.length} edit${args.edits.length === 1 ? '' : 's'} to ${relative}?`,
          description: `Proposed change: +${additions} −${deletions}.`,
          path: relative,
          diff: truncate(diff, 40_000),
          reason: args.reason,
          diffHash: diffHash(diff),
          functionCallId: progress.view.id,
          executionId: runtime.executionId,
          workspaceRoot: runtime.workspaceRoot,
        });
        if (!approved) {
          progress.update({ status: 'rejected', summary: 'Rejected by user' });
          return { ok: false, rejected: true, message: 'The user rejected this patch. Do not retry the same change unless asked.' };
        }
        // Invalidate approval if the file changed while we were waiting.
        const current = await readIfExists(absolute);
        if (current !== existing) {
          throw new OrbitError('approval-stale', `${relative} changed since approval was requested; re-read and re-apply.`);
        }
        await fs.writeFile(absolute, next, 'utf8');
        progress.update({ status: 'running', summary: `${relative} · +${additions} −${deletions}` });
        void runtime.refreshDiagnostics(absolute);
        return { ok: true, path: relative, applied: args.edits.length, additions, deletions };
      },
    }),
  ];
}

async function requestWriteApproval(
  runtime: ToolRuntime,
  progress: ToolProgress,
  input: Omit<ApprovalRequest, 'id' | 'createdAt' | 'kind'>,
): Promise<boolean> {
  if (runtime.signal.aborted) throw new OrbitError('cancelled', 'The request was cancelled.');
  if (runtime.approvalMode !== 'ask') {
    // Review and trusted modes apply edits automatically; the diff is still
    // visible in the tool card and conversation.
    return true;
  }
  progress.update({ status: 'awaiting-approval' });
  const approved = await runtime.approvals.request({ ...input, kind: 'edit' }, runtime.signal);
  if (runtime.signal.aborted) throw new OrbitError('cancelled', 'The request was cancelled.');
  progress.update({ status: approved ? 'running' : 'rejected' });
  return approved;
}

async function readIfExists(absolute: string): Promise<string | undefined> {
  try {
    const info = await fs.stat(absolute);
    if (!info.isFile()) throw new OrbitError('not-a-file', 'The target path is not a file.');
    if (info.size > MAX_FILE_BYTES) throw new OrbitError('file-too-large', 'The existing file is too large to edit safely.');
    const text = await fs.readFile(absolute, 'utf8');
    if (text.includes('\0')) throw new OrbitError('binary-file', 'The existing file looks binary.');
    return text;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined;
    throw error;
  }
}

function createDiff(fileName: string, oldText: string, newText: string): string {
  return createTwoFilesPatch(fileName, fileName, oldText, newText, 'before', 'after', { context: 3 });
}

function countOccurrences(haystack: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let index = 0;
  while (true) {
    const found = haystack.indexOf(needle, index);
    if (found < 0) break;
    count += 1;
    index = found + needle.length;
  }
  return count;
}

function workspaceEol(): string {
  const configured = vscodeEol();
  return configured ?? '\n';
}

function vscodeEol(): string | undefined {
  try {
    // Imported lazily to keep the pure diff helpers testable.
    const vscode = require('vscode') as typeof import('vscode');
    const value = vscode.workspace.getConfiguration('files').get<string>('eol');
    return value === '\r\n' ? '\r\n' : value === '\n' ? '\n' : undefined;
  } catch {
    return undefined;
  }
}

function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max)}\n… truncated` : value;
}

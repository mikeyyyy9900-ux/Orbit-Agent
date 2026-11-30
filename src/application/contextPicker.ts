import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { AttachmentKind, ContextAttachment } from '../shared/protocol';
import { estimateTokens } from '../context/tokenBudget';
import { OrbitError } from '../shared/errors';
import { isBinaryExtension, isSensitivePath } from '../security/pathGuard';

const MAX_TEXT_BYTES = 200_000;
const MAX_IMAGE_BYTES = 4_000_000;
const MAX_ATTACHMENT_CHARS = 60_000;

export async function pickContext(kind: AttachmentKind): Promise<ContextAttachment[]> {
  switch (kind) {
    case 'active-file':
      return pickActiveFile();
    case 'selection':
      return pickSelection();
    case 'open-tabs':
      return pickOpenTabs();
    case 'diagnostics':
      return pickDiagnostics();
    case 'folder':
      return pickFolder();
    case 'image':
      return pickImages();
    case 'file':
      return pickFiles();
    default:
      return [];
  }
}

async function pickActiveFile(): Promise<ContextAttachment[]> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) throw new OrbitError('no-editor', 'Open a file in the editor first.');
  const document = editor.document;
  if (isSensitivePath(document.uri.fsPath)) {
    throw new OrbitError('sensitive-path', 'Refusing to attach a credential-like file. Select the text manually if you really need it.');
  }
  const content = cap(document.getText());
  return [
    {
      id: `ctx-${Date.now()}`,
      kind: 'active-file',
      label: vscode.workspace.asRelativePath(document.uri, false),
      path: document.uri.fsPath,
      languageId: document.languageId,
      content: content.text,
      truncated: content.truncated,
      estimatedTokens: estimateTokens(content.text),
    },
  ];
}

async function pickSelection(): Promise<ContextAttachment[]> {
  const editor = vscode.window.activeTextEditor;
  if (!editor) throw new OrbitError('no-editor', 'Open a file in the editor first.');
  if (editor.selection.isEmpty) throw new OrbitError('empty-selection', 'Select some text in the editor first.');
  if (isSensitivePath(editor.document.uri.fsPath)) {
    throw new OrbitError('sensitive-path', 'Refusing to attach a selection from a credential-like file.');
  }
  const content = cap(editor.document.getText(editor.selection));
  const start = editor.selection.start.line + 1;
  const end = editor.selection.end.line + 1;
  return [
    {
      id: `ctx-${Date.now()}`,
      kind: 'selection',
      label: `${vscode.workspace.asRelativePath(editor.document.uri, false)}:${start}-${end}`,
      path: editor.document.uri.fsPath,
      languageId: editor.document.languageId,
      content: content.text,
      truncated: content.truncated,
      estimatedTokens: estimateTokens(content.text),
    },
  ];
}

async function pickOpenTabs(): Promise<ContextAttachment[]> {
  const tabs: string[] = [];
  for (const group of vscode.window.tabGroups.all) {
    for (const tab of group.tabs) {
      if (tab.input instanceof vscode.TabInputText) {
        tabs.push(vscode.workspace.asRelativePath(tab.input.uri, false));
      }
    }
  }
  if (tabs.length === 0) throw new OrbitError('no-tabs', 'There are no open text tabs.');
  const content = `Open editor tabs:\n${tabs.map((tab) => `- ${tab}`).join('\n')}`;
  return [
    {
      id: `ctx-${Date.now()}`,
      kind: 'open-tabs',
      label: `${tabs.length} open tab${tabs.length === 1 ? '' : 's'}`,
      content,
      estimatedTokens: estimateTokens(content),
    },
  ];
}

async function pickDiagnostics(): Promise<ContextAttachment[]> {
  const root = vscode.workspace.workspaceFolders?.[0]?.uri.fsPath;
  if (!root) throw new OrbitError('no-workspace', 'Open a workspace first.');
  const lines: string[] = [];
  for (const [uri, diagnostics] of vscode.languages.getDiagnostics()) {
    if (!uri.fsPath.startsWith(root)) continue;
    for (const diagnostic of diagnostics) {
      if (diagnostic.severity > vscode.DiagnosticSeverity.Warning) continue;
      const severity = diagnostic.severity === vscode.DiagnosticSeverity.Error ? 'error' : 'warning';
      lines.push(
        `${vscode.workspace.asRelativePath(uri, false)}:${diagnostic.range.start.line + 1} ${severity}: ${diagnostic.message}`,
      );
      if (lines.length >= 120) break;
    }
    if (lines.length >= 120) break;
  }
  if (lines.length === 0) throw new OrbitError('no-diagnostics', 'No errors or warnings were found.');
  const content = lines.join('\n');
  return [
    {
      id: `ctx-${Date.now()}`,
      kind: 'diagnostics',
      label: `${lines.length} diagnostic${lines.length === 1 ? '' : 's'}`,
      content,
      estimatedTokens: estimateTokens(content),
    },
  ];
}

async function pickFiles(): Promise<ContextAttachment[]> {
  const picked = await vscode.window.showOpenDialog({
    title: 'Attach files to Orbit',
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    openLabel: 'Attach',
  });
  if (!picked || picked.length === 0) return [];
  const attachments: ContextAttachment[] = [];
  for (const uri of picked.slice(0, 12)) {
    if (isBinaryExtension(uri.fsPath)) continue;
    const info = await fs.stat(uri.fsPath).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_TEXT_BYTES) continue;
    const content = cap(await fs.readFile(uri.fsPath, 'utf8'));
    attachments.push({
      id: `ctx-${Date.now()}-${attachments.length}`,
      kind: 'file',
      label: vscode.workspace.asRelativePath(uri, false),
      path: uri.fsPath,
      content: content.text,
      truncated: content.truncated,
      estimatedTokens: estimateTokens(content.text),
    });
  }
  if (attachments.length === 0) {
    throw new OrbitError('no-readable-files', 'No readable text files were selected.');
  }
  return attachments;
}

async function pickFolder(): Promise<ContextAttachment[]> {
  const picked = await vscode.window.showOpenDialog({
    title: 'Attach a folder index to Orbit',
    canSelectMany: false,
    canSelectFiles: false,
    canSelectFolders: true,
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    openLabel: 'Attach folder index',
  });
  if (!picked || picked.length === 0) return [];
  const folder = picked[0];
  const pattern = new vscode.RelativePattern(folder, '**/*');
  const files = await vscode.workspace.findFiles(
    pattern,
    '**/{node_modules,.git,dist,out,build,coverage,.next,.turbo,vendor,target}/**',
    300,
  );
  const listing = files
    .map((uri) => vscode.workspace.asRelativePath(uri, false))
    .filter((relative) => !isSensitivePath(relative))
    .slice(0, 250);
  const content = `Folder index for ${folder.fsPath}:\n${listing.map((file) => `- ${file}`).join('\n')}`;
  return [
    {
      id: `ctx-${Date.now()}`,
      kind: 'folder',
      label: vscode.workspace.asRelativePath(folder, false) || folder.fsPath,
      path: folder.fsPath,
      content: cap(content).text,
      estimatedTokens: estimateTokens(content),
    },
  ];
}

async function pickImages(): Promise<ContextAttachment[]> {
  const picked = await vscode.window.showOpenDialog({
    title: 'Attach an image to Orbit',
    canSelectMany: true,
    canSelectFiles: true,
    canSelectFolders: false,
    filters: { Images: ['png', 'jpg', 'jpeg', 'webp', 'gif'] },
    defaultUri: vscode.workspace.workspaceFolders?.[0]?.uri,
    openLabel: 'Attach image',
  });
  if (!picked || picked.length === 0) return [];
  const attachments: ContextAttachment[] = [];
  for (const uri of picked.slice(0, 4)) {
    const info = await fs.stat(uri.fsPath).catch(() => undefined);
    if (!info?.isFile() || info.size > MAX_IMAGE_BYTES) continue;
    const buffer = await fs.readFile(uri.fsPath);
    const extension = path.extname(uri.fsPath).toLowerCase().replace('.', '');
    const mimeType = extension === 'jpg' ? 'image/jpeg' : `image/${extension}`;
    attachments.push({
      id: `ctx-${Date.now()}-${attachments.length}`,
      kind: 'image',
      label: path.basename(uri.fsPath),
      path: uri.fsPath,
      mimeType,
      dataUrl: `data:${mimeType};base64,${buffer.toString('base64')}`,
    });
  }
  if (attachments.length === 0) {
    throw new OrbitError('no-images', 'No images under 4 MB were selected.');
  }
  return attachments;
}

function cap(text: string): { text: string; truncated: boolean } {
  if (text.length <= MAX_ATTACHMENT_CHARS) return { text, truncated: false };
  return { text: `${text.slice(0, MAX_ATTACHMENT_CHARS)}\n… truncated`, truncated: true };
}

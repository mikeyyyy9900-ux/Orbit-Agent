import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { DependencyGraph, isTestFile } from './DependencyGraph';
import { discoverWorkspace, SymbolIntelligence, type ProjectDiscovery } from './WorkspaceDiscovery';

const EXCLUDE = /(^|[/\\])(node_modules|\.git|dist|out|build|coverage|\.next|target|bin|obj)([/\\]|$)/;
const SOURCE = /\.(ts|tsx|js|jsx|py|go|rs|java|kt|cs|vue|svelte)$/i;

export class CodebaseIndex {
  readonly graph = new DependencyGraph();
  readonly symbols = new SymbolIntelligence();
  private disposables: vscode.Disposable[] = [];
  private discovery?: ProjectDiscovery;

  async initialize(root: string, workspaceFolder?: vscode.WorkspaceFolder): Promise<void> {
    this.discovery = await discoverWorkspace(root);
    await this.indexWorkspace(root);
    if (workspaceFolder) {
      const watcher = vscode.workspace.createFileSystemWatcher(new vscode.RelativePattern(workspaceFolder, '**/*'));
      this.disposables.push(
        watcher.onDidCreate((uri) => void this.indexFile(uri.fsPath)),
        watcher.onDidChange((uri) => void this.indexFile(uri.fsPath)),
        watcher.onDidDelete((uri) => { this.graph.removeFile(uri.fsPath); }),
        vscode.workspace.onDidRenameFiles((event) => { for (const file of event.files) this.graph.rename(file.oldUri.fsPath, file.newUri.fsPath); }),
        vscode.workspace.onDidChangeWorkspaceFolders(() => void this.indexWorkspace(root)),
      );
    }
  }

  dispose(): void { for (const disposable of this.disposables) disposable.dispose(); this.disposables = []; }

  async indexWorkspace(root: string): Promise<void> {
    await walk(root, async (file) => { if (!EXCLUDE.test(file) && SOURCE.test(file)) await this.indexFile(file); });
  }

  async indexFile(file: string): Promise<void> {
    if (EXCLUDE.test(file) || !SOURCE.test(file)) return;
    let content: string;
    try { content = await fs.readFile(file, 'utf8'); } catch { return; }
    if (content.includes('\0')) return;
    const stat = await fs.stat(file).catch(() => undefined);
    const imports = extractImports(content).map((spec) => resolveImport(file, spec));
    const tests = imports.filter(isTestFile);
    this.graph.addEntity({ file, symbol: path.basename(file), dependencies: imports, references: [], relevantTests: tests, lastModified: stat?.mtimeMs ?? Date.now(), language: path.extname(file), project: this.discovery?.projectType.join(',') });
    this.graph.removeOutgoing(file);
    for (const dep of imports) this.graph.addDependency(file, dep, 'import');
  }

  projectMap(): { discovery?: ProjectDiscovery; files: number; dependencies: number } {
    return { discovery: this.discovery, files: this.graph.entityCount, dependencies: this.graph.edgeCount };
  }

  async searchSymbols(query: string): Promise<vscode.SymbolInformation[]> { return this.symbols.workspaceSymbols(query); }
  analyzeImpact(file: string): { directDependents: string[]; transitiveDependents: string[]; relevantTests: string[] } { return this.graph.analyzeImpact(file); }
  relatedTests(file: string): string[] { return this.graph.relevantTests(file); }
}

async function walk(root: string, visit: (file: string) => Promise<void>): Promise<void> {
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const full = path.join(root, entry.name);
    if (EXCLUDE.test(full)) continue;
    if (entry.isDirectory()) await walk(full, visit);
    else await visit(full);
  }
}

function extractImports(content: string): string[] {
  const out = new Set<string>();
  const patterns = [/from\s+['"]([^'"]+)['"]/g, /import\s+['"]([^'"]+)['"]/g, /require\(\s*['"]([^'"]+)['"]\s*\)/g];
  for (const pattern of patterns) { let match; while ((match = pattern.exec(content))) out.add(match[1]); }
  return [...out];
}

function resolveImport(fromFile: string, spec: string): string {
  if (!spec.startsWith('.')) return spec;
  return path.resolve(path.dirname(fromFile), spec);
}

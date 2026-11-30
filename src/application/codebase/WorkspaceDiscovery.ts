import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

export interface ProjectDiscovery {
  projectType: string[];
  languages: string[];
  frameworks: string[];
  packageManagers: string[];
  buildSystems: string[];
  testFrameworks: string[];
  entryPoints: string[];
  configFiles: string[];
  importantDirectories: string[];
}

export async function discoverWorkspace(root: string): Promise<ProjectDiscovery> {
  const entries = await safeReaddir(root);
  const has = (name: string) => entries.includes(name);
  const readJson = async (name: string) => { try { return JSON.parse(await fs.readFile(path.join(root, name), 'utf8')) as Record<string, unknown>; } catch { return undefined; } };
  const pkg = await readJson('package.json');
  const deps = { ...(pkg?.dependencies as object ?? {}), ...(pkg?.devDependencies as object ?? {}) } as Record<string, string>;
  const frameworks = ['react', 'next', 'vue', 'svelte', 'angular', 'express', 'fastify', 'nestjs', 'google-adk'].filter((name) => name in deps || `@google/${name}` in deps);
  const testFrameworks = ['vitest', 'jest', 'mocha', 'playwright', 'cypress', 'pytest'].filter((name) => name in deps || name === 'pytest' && has('pytest.ini'));
  const packageManagers = ['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock'].filter(has);
  return {
    projectType: [has('package.json') ? 'node' : '', has('Cargo.toml') ? 'rust' : '', has('go.mod') ? 'go' : '', has('pyproject.toml') ? 'python' : ''].filter(Boolean),
    languages: ['ts', 'tsx', 'js', 'jsx', 'py', 'go', 'rs', 'java', 'kt', 'cs'].filter((ext) => entries.some((entry) => entry.endsWith(`.${ext}`))),
    frameworks,
    packageManagers,
    buildSystems: ['vite', 'esbuild', 'webpack', 'tsc', 'cargo', 'go'].filter((name) => name in deps || has(`${name}.json`)),
    testFrameworks,
    entryPoints: ['src/extension.ts', 'src/main.ts', 'src/index.ts', 'index.ts', 'main.py'].filter((name) => has(name) || name.startsWith('src/') && has(name)),
    configFiles: entries.filter((entry) => /\.(json|ya?ml|toml|config\.ts)$/.test(entry)),
    importantDirectories: entries.filter((entry) => ['src', 'test', 'tests', 'webview', 'packages', 'apps'].includes(entry)),
  };
}

async function safeReaddir(root: string): Promise<string[]> { try { return await fs.readdir(root); } catch { return []; } }

export class SymbolIntelligence {
  async documentSymbols(uri: vscode.Uri): Promise<vscode.SymbolInformation[] | vscode.DocumentSymbol[]> {
    return (await vscode.commands.executeCommand('vscode.executeDocumentSymbolProvider', uri)) ?? [];
  }
  async workspaceSymbols(query: string): Promise<vscode.SymbolInformation[]> {
    return (await vscode.commands.executeCommand('vscode.executeWorkspaceSymbolProvider', query)) ?? [];
  }
  async definition(uri: vscode.Uri, position: vscode.Position): Promise<vscode.Location[] | vscode.LocationLink[]> {
    return (await vscode.commands.executeCommand('vscode.executeDefinitionProvider', uri, position)) ?? [];
  }
  async references(uri: vscode.Uri, position: vscode.Position): Promise<vscode.Location[]> {
    return (await vscode.commands.executeCommand('vscode.executeReferenceProvider', uri, position, { includeDeclaration: true })) ?? [];
  }
}

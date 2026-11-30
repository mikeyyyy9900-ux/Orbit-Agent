import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import * as vscode from 'vscode';
import type { EnvironmentSnapshot, PathAnalysis, ProjectInfo, TerminalShellInfo } from './types';
import { inspectExecutables } from './executableLocator';
import { duplicatePathEntries, invalidPathEntries, normalizeEntry, PathRepair } from './PathRepair';

const PROJECT_FILES = [
  'package.json', 'package-lock.json', 'npm-shrinkwrap.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb',
  'tsconfig.json', 'vite.config.ts', 'next.config.js', '.nvmrc', 'requirements.txt', 'pyproject.toml', '.python-version',
  'Pipfile', 'Pipfile.lock', 'poetry.lock', 'uv.lock', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'gradle.properties',
  'global.json', 'Directory.Build.props', '.gitignore', '.env.example', '.env.template',
];

export class EnvironmentScanner {
  constructor(private readonly pathRepair = new PathRepair()) {}

  async scan(workspaceRoot?: string, workspaceTrusted = true): Promise<EnvironmentSnapshot> {
    const shell = await readShell();
    const pathAnalysis = await this.analyzePath();
    const executables = await inspectExecutables();
    const project = await readProject(workspaceRoot, workspaceTrusted);
    return {
      scannedAt: Date.now(),
      platform: process.platform,
      osRelease: os.release(),
      arch: process.arch,
      workspaceRoot,
      workspaceTrusted,
      shell,
      terminalProfiles: await readTerminalProfiles(),
      path: pathAnalysis,
      executables,
      project,
      unsupported: unsupportedFeatures(),
    };
  }

  async analyzePath(): Promise<PathAnalysis> {
    const current = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).map((item) => item.trim()).filter(Boolean);
    const userPath = process.platform === 'win32' ? (await this.pathRepair.readUserPath()).split(';').map((item) => item.trim()).filter(Boolean) : [];
    const machinePath = process.platform === 'win32' ? (await this.pathRepair.readMachinePath()).split(';').map((item) => item.trim()).filter(Boolean) : [];
    const currentKeys = new Set(current.map((item) => normalizeEntry(item).toLowerCase()));
    const persistent = [...userPath, ...machinePath];
    const invalid = await invalidPathEntries([...current, ...userPath, ...machinePath]);
    return {
      currentPath: current,
      userPath,
      machinePath,
      duplicateEntries: duplicatePathEntries(current),
      invalidEntries: invalid,
      missingEntries: persistent.filter((item) => !currentKeys.has(normalizeEntry(item).toLowerCase())),
      staleProcessEntries: persistent.filter((item) => !currentKeys.has(normalizeEntry(item).toLowerCase())),
    };
  }
}

async function readShell(): Promise<TerminalShellInfo> {
  const terminal = vscode.workspace.getConfiguration('terminal.integrated');
  const key = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
  const profiles = terminal.get<Record<string, { path?: string; source?: string }>>(`profiles.${key}`, {});
  const configuredProfile = terminal.get<string>(`defaultProfile.${key}`);
  const profile = configuredProfile ? profiles[configuredProfile] : undefined;
  const executable = profile?.path ?? process.env.SHELL ?? process.env.ComSpec;
  const kind = shellKind(executable ?? configuredProfile ?? '');
  let exists: boolean | undefined;
  if (executable) { try { await fs.access(executable); exists = true; } catch { exists = undefined; } }
  return {
    kind,
    executable,
    configuredProfile,
    exists,
    notes: exists === undefined ? ['Configured shell executable could not be verified; not proof it launched.'] : [],
  };
}

async function readTerminalProfiles(): Promise<string[]> {
  const terminal = vscode.workspace.getConfiguration('terminal.integrated');
  const key = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'osx' : 'linux';
  const profiles = terminal.get<Record<string, unknown>>(`profiles.${key}`, {});
  return Object.keys(profiles ?? {});
}

function shellKind(value: string): TerminalShellInfo['kind'] {
  const lower = value.toLowerCase();
  if (lower.includes('powershell') || lower.includes('pwsh')) return 'powershell';
  if (lower.includes('cmd.exe') || lower === 'cmd') return 'cmd';
  if (lower.includes('git') && lower.includes('bash')) return 'git-bash';
  if (lower.endsWith('/bash') || lower.includes('\\bash')) return 'bash';
  if (lower.includes('zsh')) return 'zsh';
  if (lower.includes('fish')) return 'fish';
  if (lower.endsWith('/sh') || lower.includes('\\sh')) return 'sh';
  return 'other';
}

async function readProject(root?: string, trusted = true): Promise<ProjectInfo> {
  const info: ProjectInfo = { root, trusted, files: [], packageManager: 'unknown' };
  if (!root) return info;
  for (const file of PROJECT_FILES) {
    try { await fs.access(path.join(root, file)); info.files.push(file); } catch { /* absent */ }
  }
  info.gitRepository = await pathExists(path.join(root, '.git'));
  try {
    const head = await fs.readFile(path.join(root, '.git', 'HEAD'), 'utf8');
    info.gitDetachedHead = !head.startsWith('ref:');
  } catch { /* not a git repo or no HEAD */ }
  try {
    const pkg = JSON.parse(await fs.readFile(path.join(root, 'package.json'), 'utf8')) as { packageManager?: string; scripts?: Record<string, unknown> };
    info.packageScripts = Object.keys(pkg.scripts ?? {});
    info.packageManager = pkg.packageManager?.toLowerCase().startsWith('pnpm') ? 'pnpm'
      : pkg.packageManager?.toLowerCase().startsWith('yarn') ? 'yarn'
      : pkg.packageManager?.toLowerCase().startsWith('bun') ? 'bun'
      : 'npm';
  } catch { /* not a node project */ }
  if (info.files.includes('pnpm-lock.yaml')) info.packageManager = 'pnpm';
  else if (info.files.includes('yarn.lock')) info.packageManager = 'yarn';
  else if (info.files.includes('package-lock.json')) info.packageManager = 'npm';
  return info;
}

async function pathExists(target: string): Promise<boolean> { try { await fs.access(target); return true; } catch { return false; } }

function unsupportedFeatures(): string[] {
  const unsupported: string[] = [];
  if (process.platform !== 'win32') unsupported.push('windows-user-machine-path', 'powershell-profiles');
  if (!vscode.workspace.workspaceFolders?.length) unsupported.push('workspace');
  return unsupported;
}

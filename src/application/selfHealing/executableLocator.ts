import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import type { ExecutableInfo } from './types';
import { runSafeCommand } from './safeCommand';
import { sanitizeDiagnosticText } from './sanitize';

const KNOWN_EXECUTABLES = ['node', 'npm', 'pnpm', 'yarn', 'python', 'pip', 'git', 'java', 'dotnet', 'npx', 'uv', 'poetry'] as const;

/** Known development tools checked against PATH; no full-computer scan. */
export async function inspectExecutables(): Promise<ExecutableInfo[]> {
  return Promise.all(KNOWN_EXECUTABLES.map((name) => inspectExecutable(name)));
}

export async function inspectExecutable(name: string): Promise<ExecutableInfo> {
  const executablePath = await findExecutable(name);
  const onPath = executablePath ? isOnPath(executablePath) : false;
  const info: ExecutableInfo = {
    name,
    found: Boolean(executablePath),
    onPath,
    path: executablePath,
    source: executablePath ? (onPath ? 'PATH' : 'known-install-location') : undefined,
  };
  if (!executablePath) return info;
  const versionArg = versionArgFor(name);
  const result = await runSafeCommand({ executable: executablePath, args: [versionArg], timeoutMs: 5_000, outputLimit: 2_000, readOnly: true }, process.cwd());
  if (result.exitCode === 0) {
    info.version = sanitizeDiagnosticText((result.stdout || result.stderr).split(/\r?\n/).find(Boolean) ?? '', 200);
  } else {
    info.error = sanitizeDiagnosticText(result.stderr || result.stdout || `version check exited ${result.exitCode}`, 500);
  }
  return info;
}

export async function findExecutable(name: string, extraDirs: string[] = []): Promise<string | undefined> {
  if (!name || name.includes('/') || name.includes('\\')) {
    return (await isExecutable(name)) ? name : undefined;
  }
  const pathDirs = [...extraDirs, ...(process.env.PATH ?? process.env.Path ?? '').split(path.delimiter), ...(process.env.Path ?? '').split(path.delimiter)];
  const exts = executableExtensions();
  const base = name.toLowerCase();
  for (const dir of unique(pathDirs.filter(Boolean))) {
    for (const ext of exts) {
      const candidate = path.join(dir, `${name}${ext}`);
      if (await isExecutable(candidate)) return candidate;
    }
    // On Windows npm ships as npm.cmd; prefer .cmd for node tools when extensionless not found.
    if (process.platform === 'win32' && ['npm', 'npx', 'pnpm', 'yarn', 'tsc', 'eslint'].includes(base)) {
      const cmd = path.join(dir, `${name}.cmd`);
      if (await isExecutable(cmd)) return cmd;
    }
  }
  return findKnownInstall(name);
}

export async function isExecutable(file: string): Promise<boolean> {
  try {
    const stat = await fs.stat(file);
    if (!stat.isFile()) return false;
    if (process.platform === 'win32') return true;
    await fs.access(file, 1); // X_OK
    return true;
  } catch { return false; }
}

async function findKnownInstall(name: string): Promise<string | undefined> {
  const home = process.env.USERPROFILE ?? process.env.HOME ?? '';
  const programFiles = process.env.ProgramFiles ?? 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] ?? 'C:\\Program Files (x86)';
  const localAppData = process.env.LOCALAPPDATA ?? path.join(home, 'AppData', 'Local');
  const appData = process.env.APPDATA ?? path.join(home, 'AppData', 'Roaming');
  const known: Record<string, string[]> = {
    node: [path.join(programFiles, 'nodejs', 'node.exe'), path.join(programFilesX86, 'nodejs', 'node.exe'), path.join(localAppData, 'Programs', 'nodejs', 'node.exe')],
    npm: [path.join(programFiles, 'nodejs', 'npm.cmd'), path.join(localAppData, 'Programs', 'nodejs', 'npm.cmd'), path.join(appData, 'npm', 'npm.cmd')],
    npx: [path.join(programFiles, 'nodejs', 'npx.cmd'), path.join(appData, 'npm', 'npx.cmd')],
    python: [path.join(programFiles, 'Python312', 'python.exe'), path.join(programFiles, 'Python311', 'python.exe'), path.join(localAppData, 'Programs', 'Python', 'Python312', 'python.exe'), path.join(localAppData, 'Programs', 'Python', 'Python311', 'python.exe')],
    pip: [path.join(programFiles, 'Python312', 'Scripts', 'pip.exe'), path.join(programFiles, 'Python311', 'Scripts', 'pip.exe'), path.join(localAppData, 'Programs', 'Python', 'Python312', 'Scripts', 'pip.exe')],
    git: [path.join(programFiles, 'Git', 'cmd', 'git.exe'), path.join(programFilesX86, 'Git', 'cmd', 'git.exe'), path.join(localAppData, 'Programs', 'Git', 'cmd', 'git.exe')],
    java: [path.join(programFiles, 'Java', 'bin', 'java.exe')],
    dotnet: [path.join(programFiles, 'dotnet', 'dotnet.exe')],
  };
  for (const candidate of known[name] ?? []) {
    if (await isExecutable(candidate)) return candidate;
  }
  return undefined;
}

function executableExtensions(): string[] {
  if (process.platform !== 'win32') return [''];
  const pathext = (process.env.PATHEXT ?? '.COM;.EXE;.BAT;.CMD;.PS1').split(';').map((item) => item.trim()).filter(Boolean);
  return ['', ...pathext.map((item) => item.startsWith('.') ? item : `.${item}`)];
}

function isOnPath(executable: string): boolean {
  const dir = path.dirname(executable);
  const entries = (process.env.PATH ?? process.env.Path ?? '').split(path.delimiter).map((item) => item.toLowerCase());
  return entries.includes(dir.toLowerCase());
}

function versionArgFor(name: string): string {
  if (name === 'java') return '-version';
  if (name === 'dotnet') return '--info';
  return '--version';
}

function unique(values: string[]): string[] { return [...new Set(values)]; }

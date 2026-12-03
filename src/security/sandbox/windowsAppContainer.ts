import { execFile, spawn, type ChildProcess, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as crypto from 'node:crypto';
import * as fs from 'node:fs';
import * as fsp from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { promisify } from 'node:util';
import { OrbitError } from '../../shared/errors';
import { captureProcess, killProcessTree } from './run';
import type {
  SandboxBackend,
  SandboxBackendId,
  SandboxRunOptions,
  SandboxRunResult,
  SandboxSettings,
  SandboxStatus,
} from './types';

const execFileAsync = promisify(execFile);
const PROFILE_STATE_KEY = 'orbit.sandbox.profile.v1';
const GRANTS_STATE_KEY = 'orbit.sandbox.grants.v1';
const PROFILE_PREFIX = 'OrbitAgent.Sandbox.';

interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

interface GrantRecord {
  path: string;
  rights: 'read' | 'write';
}

interface Mapping {
  real: string;
  drive: string;
}

export interface WindowsAppContainerOptions {
  extensionPath: string;
  storagePath: string;
  state: StateStore;
  settings: () => SandboxSettings;
  workspaceRoots: () => string[];
  log?: (message: string) => void;
}

/**
 * Windows command sandbox built on AppContainer.
 *
 * The child runs with an AppContainer token that has no rights on the user
 * profile. Only explicitly granted roots (the workspace and a private runtime
 * directory) are writable; the network is denied unless the internetClient
 * capability is granted. A job object kills the whole tree when the extension
 * cancels, times out, or exits.
 *
 * AppContainer cannot even stat a drive root that lacks an
 * ALL APPLICATION PACKAGES ACE, which breaks Node's module resolver. We
 * therefore expose the workspace and runtime through per-session `subst`
 * drives whose roots carry the sandbox ACE. This also gives the child stable
 * paths it can traverse without widening access to the real drive root.
 */
export class WindowsAppContainerSandbox implements SandboxBackend {
  readonly id: SandboxBackendId = 'windows-appcontainer';
  readonly label = 'Windows AppContainer';

  private initPromise?: Promise<void>;
  private helperPath?: string;
  private profile?: string;
  private sid?: string;
  private runtimeRoot?: string;
  private nodeExe?: string;
  private npmCli?: string;
  private npxCli?: string;
  private readonly mappings: Mapping[] = [];
  private readonly active = new Set<ChildProcess>();
  private readonly warnings: string[] = [];
  private grants: GrantRecord[] = [];
  private available = false;
  private reason?: string;
  private disposed = false;

  constructor(private readonly options: WindowsAppContainerOptions) {}

  async initialize(): Promise<void> {
    this.initPromise ??= this.doInitialize().catch((error: unknown) => {
      this.available = false;
      this.reason = error instanceof Error ? error.message : String(error);
      throw error;
    });
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    if (process.platform !== 'win32') throw new Error('AppContainer is only available on Windows.');
    this.helperPath = await this.ensureHelper();
    this.profile = await this.ensureProfileId();
    this.sid = await this.readSid();
    this.grants = this.options.state.get<GrantRecord[]>(GRANTS_STATE_KEY) ?? [];

    this.runtimeRoot = path.join(this.options.storagePath, 'runtime');
    await fsp.mkdir(this.runtimeRoot, { recursive: true });
    await Promise.all([
      fsp.mkdir(path.join(this.runtimeRoot, 'home', 'AppData', 'Roaming'), { recursive: true }),
      fsp.mkdir(path.join(this.runtimeRoot, 'home', 'AppData', 'Local'), { recursive: true }),
      fsp.mkdir(path.join(this.runtimeRoot, 'tmp'), { recursive: true }),
      fsp.mkdir(path.join(this.runtimeRoot, 'cache', 'npm'), { recursive: true }),
      fsp.mkdir(path.join(this.runtimeRoot, 'bin'), { recursive: true }),
    ]);

    await this.grant(this.runtimeRoot, 'write');
    await this.mapDrive(this.runtimeRoot);
    await this.prepareRuntime();

    this.available = true;
    this.reason = undefined;
    this.warn('Sandboxed commands cannot read your user profile, SSH keys, cloud credentials, or VS Code secrets.');
    this.warn('A workspace ACE is added for this installation; run Orbit Agent: Clean Sandbox Grants to remove it.');
  }

  private async ensureHelper(): Promise<string> {
    const bundled = path.join(this.options.extensionPath, 'resources', 'sandbox', 'orbit-sandbox.exe');
    if (fs.existsSync(bundled)) return bundled;
    const built = path.join(this.options.storagePath, 'bin', 'orbit-sandbox.exe');
    if (fs.existsSync(built)) return built;
    const source = path.join(this.options.extensionPath, 'resources', 'sandbox', 'OrbitSandbox.cs');
    if (!fs.existsSync(source)) throw new Error('The Windows sandbox helper is missing from this installation.');
    const csc = [
      path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework64', 'v4.0.30319', 'csc.exe'),
      path.join(process.env.WINDIR ?? 'C:\\Windows', 'Microsoft.NET', 'Framework', 'v4.0.30319', 'csc.exe'),
    ].find((candidate) => fs.existsSync(candidate));
    if (!csc) throw new Error('The sandbox helper is missing and the .NET Framework compiler was not found.');
    await fsp.mkdir(path.dirname(built), { recursive: true });
    try {
      await execFileAsync(csc, ['/nologo', '/target:exe', '/platform:anycpu', `/out:${built}`, source], {
        windowsHide: true,
        timeout: 60_000,
      });
    } catch (error) {
      throw new Error(`Could not compile the Windows sandbox helper: ${message(error)}`);
    }
    return built;
  }

  private async ensureProfileId(): Promise<string> {
    const existing = this.options.state.get<string>(PROFILE_STATE_KEY);
    if (existing && /^[a-f0-9]{12}$/.test(existing)) return `${PROFILE_PREFIX}${existing}`;
    const id = crypto.randomBytes(6).toString('hex');
    await this.options.state.update(PROFILE_STATE_KEY, id);
    return `${PROFILE_PREFIX}${id}`;
  }

  private async readSid(): Promise<string> {
    if (!this.helperPath || !this.profile) throw new Error('Sandbox helper is not initialized.');
    try {
      const { stdout } = await execFileAsync(this.helperPath, ['--print-sid', '--profile', this.profile], {
        windowsHide: true,
        timeout: 20_000,
      });
      const sid = stdout.trim();
      if (!/^S-1-15-2(?:-\d+){6,}$/.test(sid)) throw new Error(`unexpected SID: ${sid}`);
      return sid;
    } catch (error) {
      throw new Error(`Could not create the Windows sandbox profile: ${message(error)}`);
    }
  }

  private async prepareRuntime(): Promise<void> {
    if (!this.runtimeRoot || !this.sid) return;
    this.nodeExe = await findNode();
    if (!this.nodeExe) {
      this.warn('Node.js was not found on PATH; npm and npx are unavailable inside the sandbox.');
      return;
    }
    const nodeDir = path.dirname(this.nodeExe);
    const npmSource = path.join(nodeDir, 'node_modules', 'npm');
    const npmDest = path.join(this.runtimeRoot, 'npm');
    if (fs.existsSync(npmSource)) {
      try {
        const sourceVersion = await readPackageVersion(npmSource);
        const destVersion = await readPackageVersion(npmDest).catch(() => undefined);
        if (!destVersion || destVersion !== sourceVersion) {
          await fsp.rm(npmDest, { recursive: true, force: true });
          await fsp.cp(npmSource, npmDest, { recursive: true, force: true });
        }
        this.npmCli = path.join(npmDest, 'bin', 'npm-cli.js');
        this.npxCli = path.join(npmDest, 'bin', 'npx-cli.js');
        await this.writeShim('npm.cmd', this.npmCli);
        await this.writeShim('npx.cmd', this.npxCli);
      } catch (error) {
        this.warn(`npm could not be prepared for the sandbox: ${message(error)}`);
      }
    } else {
      this.warn('The Node.js installation has no npm package; npm is unavailable inside the sandbox.');
    }
    await this.writeGitConfig();
  }

  private async writeShim(name: string, script: string): Promise<void> {
    if (!this.runtimeRoot || !this.nodeExe) return;
    const body = [
      '@echo off',
      `"${this.mapPath(this.nodeExe)}" "${this.mapPath(script)}" %*`,
      '',
    ].join('\r\n');
    await fsp.writeFile(path.join(this.runtimeRoot, 'bin', name), body, 'utf8');
  }

  private async writeGitConfig(): Promise<void> {
    if (!this.runtimeRoot) return;
    const lines = [
      '[safe]',
      '\tdirectory = *',
      '[init]',
      '\tdefaultBranch = main',
      '[core]',
      '\tautocrlf = false',
    ];
    const name = await readGitSetting('user.name');
    const email = await readGitSetting('user.email');
    if (name || email) {
      lines.push('[user]');
      if (name) lines.push(`\tname = ${name}`);
      if (email) lines.push(`\temail = ${email}`);
    }
    await fsp.writeFile(path.join(this.runtimeRoot, 'home', '.gitconfig'), `${lines.join('\n')}\n`, 'utf8');
  }

  private async ensureConfiguredRoots(): Promise<void> {
    for (const root of this.options.workspaceRoots()) {
      if (!root || !fs.existsSync(root)) continue;
      await this.ensureRoot(root, 'write');
    }
    const settings = this.options.settings();
    for (const root of settings.extraWriteRoots) {
      await this.ensureRoot(root, 'write').catch((error) => this.warn(`Could not grant write access to ${root}: ${message(error)}`));
    }
    for (const root of settings.extraReadRoots) {
      await this.ensureRoot(root, 'read').catch((error) => this.warn(`Could not grant read access to ${root}: ${message(error)}`));
    }
  }

  private async ensureRoot(root: string, rights: 'read' | 'write'): Promise<string> {
    if (root.startsWith('\\\\')) {
      throw new Error('UNC workspaces are not supported by the sandbox. Use a local workspace or disable the sandbox.');
    }
    let real: string;
    try {
      real = await fsp.realpath(root);
    } catch {
      real = path.resolve(root);
    }
    const stat = await fsp.stat(real).catch(() => undefined);
    if (!stat?.isDirectory()) throw new Error('not a directory');
    const existing = this.mappings.find((mapping) => contains(mapping.real, real));
    if (existing) return real;
    await this.grant(real, rights);
    await this.mapDrive(real);
    return real;
  }

  private async grant(target: string, rights: 'read' | 'write'): Promise<void> {
    if (!this.sid) throw new Error('Sandbox SID is not available.');
    const current = this.grants.find((grant) => samePath(grant.path, target));
    if (current?.rights === 'write' || (current && rights === 'read')) return;
    const permission = rights === 'write' ? 'M' : 'RX';
    try {
      await execFileAsync('icacls.exe', [target, '/grant', `*${this.sid}:(OI)(CI)${permission}`], {
        windowsHide: true,
        timeout: 120_000,
      });
    } catch (error) {
      throw new Error(`could not grant ${rights} access: ${message(error)}`);
    }
    this.grants = this.grants.filter((grant) => !samePath(grant.path, target));
    this.grants.push({ path: target, rights });
    await this.options.state.update(GRANTS_STATE_KEY, this.grants);
  }

  /** Removes every ACE this installation added. Used by the cleanup command. */
  async removeGrants(): Promise<number> {
    if (!this.sid) return 0;
    const remaining: GrantRecord[] = [];
    let removed = 0;
    for (const grant of this.grants) {
      try {
        await execFileAsync('icacls.exe', [grant.path, '/remove:g', `*${this.sid}`], {
          windowsHide: true,
          timeout: 120_000,
        });
        removed += 1;
      } catch {
        remaining.push(grant);
      }
    }
    this.grants = remaining;
    await this.options.state.update(GRANTS_STATE_KEY, remaining);
    return removed;
  }

  private async mapDrive(real: string): Promise<string> {
    const existing = this.mappings.find((mapping) => samePath(mapping.real, real));
    if (existing) return existing.drive;
    const drive = this.findFreeDrive();
    try {
      await execFileAsync('subst.exe', [`${drive}:`, real], { windowsHide: true, timeout: 30_000 });
    } catch (error) {
      throw new Error(`could not map ${drive}: for the workspace: ${message(error)}`);
    }
    this.mappings.push({ real, drive });
    return drive;
  }

  private findFreeDrive(): string {
    const used = new Set(this.mappings.map((mapping) => mapping.drive));
    const systemDrive = (process.env.SystemDrive ?? 'C:').replace(':', '').toUpperCase();
    for (let code = 'Z'.charCodeAt(0); code >= 'E'.charCodeAt(0); code--) {
      const letter = String.fromCharCode(code);
      if (letter === systemDrive || used.has(letter)) continue;
      if (!fs.existsSync(`${letter}:\\`)) return letter;
    }
    throw new Error('no free drive letter for the sandbox; remove an unused subst mapping and retry');
  }

  private mapPath(value: string): string {
    const resolved = path.resolve(value);
    let best: Mapping | undefined;
    for (const mapping of this.mappings) {
      if (contains(mapping.real, resolved) && (!best || mapping.real.length > best.real.length)) best = mapping;
    }
    if (!best) return resolved;
    const relative = path.relative(best.real, resolved);
    return relative ? path.join(`${best.drive}:\\`, relative) : `${best.drive}:\\`;
  }

  private buildEnvironment(workspaceRoot: string): NodeJS.ProcessEnv {
    if (!this.runtimeRoot) throw new Error('Sandbox runtime is not initialized.');
    const runtime = this.mapPath(this.runtimeRoot);
    const home = this.mapPath(path.join(this.runtimeRoot, 'home'));
    const env: NodeJS.ProcessEnv = {};
    for (const key of [
      'SystemRoot',
      'SystemDrive',
      'ComSpec',
      'PATHEXT',
      'NUMBER_OF_PROCESSORS',
      'PROCESSOR_ARCHITECTURE',
      'OS',
      'LANG',
      'LC_ALL',
      'TERM',
      'COLORTERM',
    ]) {
      const value = process.env[key];
      if (value !== undefined) env[key] = value;
    }
    const pathEntries: string[] = [];
    const localBin = path.join(workspaceRoot, 'node_modules', '.bin');
    if (fs.existsSync(localBin)) pathEntries.push(this.mapPath(localBin));
    pathEntries.push(path.join(runtime, 'bin'));
    if (this.nodeExe) pathEntries.push(path.dirname(this.nodeExe));
    pathEntries.push('C:\\Program Files\\Git\\cmd');
    pathEntries.push('C:\\Windows\\System32');
    pathEntries.push('C:\\Windows');
    pathEntries.push('C:\\Windows\\System32\\WindowsPowerShell\\v1.0');
    pathEntries.push('C:\\Windows\\System32\\OpenSSH');
    pathEntries.push(...filterHostPath(process.env.PATH, this.mappings));
    env.PATH = unique(pathEntries).join(';');
    env.HOME = home;
    env.USERPROFILE = home;
    env.HOMEDRIVE = home.slice(0, 2);
    env.HOMEPATH = home.slice(2);
    env.APPDATA = this.mapPath(path.join(this.runtimeRoot, 'home', 'AppData', 'Roaming'));
    env.LOCALAPPDATA = this.mapPath(path.join(this.runtimeRoot, 'home', 'AppData', 'Local'));
    env.TEMP = this.mapPath(path.join(this.runtimeRoot, 'tmp'));
    env.TMP = env.TEMP;
    env.npm_config_cache = this.mapPath(path.join(this.runtimeRoot, 'cache', 'npm'));
    env.npm_config_update_notifier = 'false';
    env.GIT_CONFIG_GLOBAL = this.mapPath(path.join(this.runtimeRoot, 'home', '.gitconfig'));
    env.GIT_TERMINAL_PROMPT = '0';
    env.ORBIT_SANDBOX = '1';
    return env;
  }

  private resolveCommand(
    executable: string,
    args: string[],
    env: NodeJS.ProcessEnv,
    cwd: string,
  ): { file: string; args: string[] } {
    const base = path.basename(executable).toLowerCase();
    const npmLike = base === 'npm' || base === 'npm.cmd' || base === 'npx' || base === 'npx.cmd';
    if (npmLike && this.nodeExe) {
      const cli = base.startsWith('npx') ? this.npxCli : this.npmCli;
      if (cli) return { file: this.nodeExe, args: [this.mapPath(cli), ...args] };
    }
    if ((base === 'node' || base === 'node.exe') && this.nodeExe) {
      return { file: this.nodeExe, args };
    }
    if (path.isAbsolute(executable)) {
      return this.wrapBatch(this.mapPath(executable), args);
    }
    if (executable.includes('/') || executable.includes('\\')) {
      return this.wrapBatch(this.mapPath(path.resolve(cwd, executable)), args);
    }
    const resolved = findOnPath(executable, env.PATH ?? '', cwd);
    if (resolved) return this.wrapBatch(this.mapPath(resolved), args);
    return this.wrapBatch(executable, args);
  }

  private wrapBatch(file: string, args: string[]): { file: string; args: string[] } {
    if (!/\.(cmd|bat)$/i.test(file)) return { file, args };
    const comspec = process.env.ComSpec ?? 'C:\\Windows\\System32\\cmd.exe';
    return {
      file: comspec,
      args: ['/d', '/s', '/c', ['call', quoteForCmd(file), ...args.map(quoteForCmd)].join(' ')],
    };
  }

  async run(options: SandboxRunOptions): Promise<SandboxRunResult> {
    await this.initialize();
    if (!this.available || !this.helperPath || !this.profile) {
      throw new OrbitError('sandbox-unavailable', this.reason ?? 'The Windows sandbox is not available.');
    }
    await this.ensureConfiguredRoots();
    const workspaceRoot = options.workspaceRoot
      ?? this.options.workspaceRoots().find((root) => contains(root, options.cwd))
      ?? options.cwd;
    await this.ensureRoot(workspaceRoot, 'write');
    await this.ensureRoot(options.cwd, 'write');
    const mappedCwd = this.mapPath(options.cwd);
    const env = this.buildEnvironment(workspaceRoot);
    const command = this.resolveCommand(options.executable, options.args, env, options.cwd);
    const settings = this.options.settings();

    const helperArgs = [
      '--profile', this.profile,
      '--cwd', mappedCwd,
      '--network', settings.network,
      '--memory-mb', String(settings.memoryMb),
      '--process-limit', String(settings.processLimit),
      '--',
      command.file,
      ...command.args,
    ];
    const child = spawn(this.helperPath, helperArgs, {
      cwd: mappedCwd,
      env,
      windowsHide: true,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    this.active.add(child);
    child.on('close', () => this.active.delete(child));
    try {
      const result = await captureProcess(child, { signal: options.signal, timeoutMs: options.timeoutMs });
      return { ...result, sandboxed: true, backend: this.id };
    } finally {
      this.active.delete(child);
    }
  }

  async spawnFor(options: SandboxRunOptions): Promise<ChildProcessWithoutNullStreams> {
    await this.initialize();
    if (!this.available || !this.helperPath || !this.profile) {
      throw new OrbitError('sandbox-unavailable', this.reason ?? 'The Windows sandbox is not available.');
    }
    await this.ensureConfiguredRoots();
    const workspaceRoot = options.workspaceRoot
      ?? this.options.workspaceRoots().find((root) => contains(root, options.cwd))
      ?? options.cwd;
    await this.ensureRoot(workspaceRoot, 'write');
    await this.ensureRoot(options.cwd, 'write');
    const mappedCwd = this.mapPath(options.cwd);
    const env = mergeEnv(this.buildEnvironment(workspaceRoot), options.env);
    const command = this.resolveCommand(options.executable, options.args, env, options.cwd);
    const settings = this.options.settings();
    const helperArgs = [
      '--profile', this.profile,
      '--cwd', mappedCwd,
      '--network', settings.network,
      '--memory-mb', String(settings.memoryMb),
      '--process-limit', String(settings.processLimit),
      '--',
      command.file,
      ...command.args,
    ];
    const child = spawn(this.helperPath, helperArgs, {
      cwd: mappedCwd,
      env,
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    this.active.add(child);
    child.on('close', () => this.active.delete(child));
    if (!options.signal.aborted) {
      const onAbort = () => killProcessTree(child);
      options.signal.addEventListener('abort', onAbort, { once: true });
      child.on('close', () => options.signal.removeEventListener('abort', onAbort));
    } else {
      killProcessTree(child);
    }
    return child;
  }

  status(): SandboxStatus {
    const settings = this.options.settings();
    return {
      backend: this.available ? this.id : 'unsandboxed',
      label: this.label,
      mode: settings.mode,
      available: this.available,
      active: this.available && settings.mode !== 'off',
      network: this.available ? settings.network : 'unrestricted',
      workspaceWritable: true,
      reason: this.reason,
      warnings: [...this.warnings],
    };
  }

  async dispose(): Promise<void> {
    if (this.disposed) return;
    this.disposed = true;
    for (const child of this.active) {
      try { child.kill(); } catch { /* already gone */ }
    }
    this.active.clear();
    for (const mapping of this.mappings) {
      try {
        await execFileAsync('subst.exe', [`${mapping.drive}:`, '/D'], { windowsHide: true, timeout: 10_000 });
      } catch { /* mapping may already be gone */ }
    }
    this.mappings.length = 0;
  }

  private warn(message: string): void {
    if (!this.warnings.includes(message)) {
      this.warnings.push(message);
      this.options.log?.(`[sandbox] ${message}`);
    }
  }
}

async function findNode(): Promise<string | undefined> {
  const candidates: string[] = [];
  try {
    const { stdout } = await execFileAsync('where.exe', ['node.exe'], { windowsHide: true, timeout: 10_000 });
    candidates.push(...stdout.split(/\r?\n/).map((line) => line.trim()).filter(Boolean));
  } catch { /* node may not be on PATH */ }
  if (process.platform === 'win32' && /node(\.exe)?$/i.test(process.execPath)) candidates.push(process.execPath);
  return candidates.find((candidate) => /\.exe$/i.test(candidate) && fs.existsSync(candidate));
}

async function readPackageVersion(directory: string): Promise<string | undefined> {
  try {
    const raw = await fsp.readFile(path.join(directory, 'package.json'), 'utf8');
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === 'string' ? parsed.version : undefined;
  } catch {
    return undefined;
  }
}

async function readGitSetting(key: string): Promise<string | undefined> {
  try {
    const { stdout } = await execFileAsync('git.exe', ['config', '--global', '--get', key], {
      windowsHide: true,
      timeout: 5_000,
    });
    return stdout.trim() || undefined;
  } catch {
    return undefined;
  }
}

function mergeEnv(base: NodeJS.ProcessEnv, extra?: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...base };
  for (const [key, value] of Object.entries(extra ?? {})) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function findOnPath(executable: string, pathValue: string, cwd?: string): string | undefined {
  const names = /\.(exe|cmd|bat|com)$/i.test(executable)
    ? [executable]
    : [executable, `${executable}.exe`, `${executable}.cmd`, `${executable}.bat`];
  const directories = [...pathValue.split(';'), ...(cwd ? [cwd] : [])];
  for (const directory of directories) {
    if (!directory) continue;
    for (const name of names) {
      const candidate = path.join(directory, name);
      if (fs.existsSync(candidate)) return candidate;
    }
  }
  return undefined;
}

function filterHostPath(value: string | undefined, mappings: Mapping[]): string[] {
  if (!value) return [];
  const home = os.homedir().toLowerCase();
  return value.split(';').filter((entry) => {
    if (!entry) return false;
    const lower = entry.toLowerCase();
    if (lower.includes('\\appdata\\') || lower.startsWith(home)) return false;
    if (mappings.some((mapping) => contains(mapping.real, entry))) return true;
    return /^[a-z]:\\(windows|program files|program files \(x86\))(\\|$)/i.test(entry);
  });
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function samePath(a: string, b: string): boolean {
  return path.resolve(a).toLowerCase() === path.resolve(b).toLowerCase();
}

function quoteForCmd(value: string): string {
  if (!value || !/[\s"]/g.test(value)) return value;
  return `"${value.replace(/"/g, '\\"')}"`;
}

function unique(values: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const value of values) {
    const key = value.toLowerCase();
    if (!value || seen.has(key)) continue;
    seen.add(key);
    out.push(value);
  }
  return out;
}

function message(error: unknown): string {
  if (error instanceof Error) {
    const stderr = (error as Error & { stderr?: string }).stderr;
    return stderr?.trim() || error.message;
  }
  return String(error);
}

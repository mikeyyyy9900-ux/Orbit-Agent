import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import * as path from 'node:path';
import { OrbitError } from '../../shared/errors';
import { minimalEnv, resolveExecutable, runUnrestricted } from './run';
import type {
  SandboxBackend,
  SandboxRunOptions,
  SandboxRunResult,
  SandboxSettings,
  SandboxStatus,
} from './types';
import { WindowsAppContainerSandbox } from './windowsAppContainer';

interface StateStore {
  get<T>(key: string): T | undefined;
  update(key: string, value: unknown): Thenable<void>;
}

export interface SandboxManagerOptions {
  extensionPath: string;
  storagePath: string;
  state: StateStore;
  settings: () => SandboxSettings;
  workspaceRoots: () => string[];
  log?: (message: string) => void;
  /** Test seam. Defaults to the current OS. */
  platform?: NodeJS.Platform;
  /** Test seam. Defaults to the real per-platform backend factory. */
  createBackend?: (options: SandboxManagerOptions, platform: NodeJS.Platform) => SandboxBackend | undefined;
}

/**
 * Command execution boundary for agent tools and skill hooks.
 *
 * The host chooses the backend, never the model. `auto` uses a real OS sandbox
 * when one is available and falls back to unsandboxed execution with a visible
 * warning; `required` refuses to run instead of silently degrading.
 */
export class SandboxManager {
  private backend?: SandboxBackend;
  private initPromise?: Promise<void>;
  private initError?: string;
  private started = false;
  private readonly warnings: string[] = [];
  private readonly platform: NodeJS.Platform;

  constructor(private readonly options: SandboxManagerOptions) {
    this.platform = options.platform ?? process.platform;
  }

  async initialize(): Promise<void> {
    if (this.options.settings().mode === 'off') return;
    if (this.initPromise) return this.initPromise;
    this.started = true;
    this.initPromise = this.doInitialize().catch((error: unknown) => {
      this.initError = message(error);
      if (this.options.settings().mode === 'required') {
        this.initPromise = undefined;
        throw new OrbitError('sandbox-unavailable', `The command sandbox is unavailable: ${this.initError}`);
      }
      this.warn(`Command sandbox unavailable; commands run without OS isolation: ${this.initError}`);
    });
    return this.initPromise;
  }

  private async doInitialize(): Promise<void> {
    const create = this.options.createBackend ?? defaultBackend;
    const backend = create(this.options, this.platform);
    if (!backend) throw new Error(this.unsupportedReason());
    try {
      await backend.initialize();
      this.backend = backend;
      this.initError = undefined;
      for (const warning of backend.status().warnings) this.warn(warning);
    } catch (error) {
      await backend.dispose().catch(() => undefined);
      throw error;
    }
  }

  async run(options: SandboxRunOptions): Promise<SandboxRunResult> {
    if (this.options.settings().mode === 'off') {
      return runUnrestricted(options);
    }
    await this.initialize();
    if (!this.backend) {
      if (this.options.settings().mode === 'required') {
        throw new OrbitError('sandbox-unavailable', `The command sandbox is unavailable: ${this.initError ?? this.unsupportedReason()}`);
      }
      return runUnrestricted(options);
    }
    const workspaceRoot = options.workspaceRoot ?? this.workspaceRootFor(options.cwd);
    return this.backend.run({ ...options, workspaceRoot });
  }

  status(): SandboxStatus {
    const settings = this.options.settings();
    if (settings.mode === 'off') {
      return {
        backend: 'unsandboxed',
        label: 'Unrestricted',
        mode: 'off',
        available: true,
        active: false,
        network: 'unrestricted',
        workspaceWritable: true,
        warnings: ['The command sandbox is disabled in settings. Commands run with your full user permissions.'],
      };
    }
    if (this.backend) {
      const status = this.backend.status();
      return { ...status, warnings: unique([...this.warnings, ...status.warnings]) };
    }
    const reason = this.initError ?? (this.started
      ? this.unsupportedReason()
      : 'The sandbox is checked when the first command runs.');
    return {
      backend: 'unsandboxed',
      label: 'No OS sandbox',
      mode: settings.mode,
      available: false,
      active: false,
      network: 'unrestricted',
      workspaceWritable: true,
      reason,
      warnings: unique([...this.warnings, settings.mode === 'auto'
        ? 'Commands run with your full user permissions until a sandbox backend is available.'
        : 'Commands are blocked because the required sandbox is unavailable.']),
    };
  }

  /** Spawns a long-lived stdio process inside the sandbox when active. */
  async spawnFor(options: SandboxRunOptions): Promise<ChildProcessWithoutNullStreams> {
    const mode = this.options.settings().mode;
    if (mode === 'off') return unrestrictedSpawn(options);
    await this.initialize();
    if (!this.backend) {
      if (mode === 'required') {
        throw new OrbitError('sandbox-unavailable', `The command sandbox is unavailable: ${this.initError ?? this.unsupportedReason()}`);
      }
      return unrestrictedSpawn(options);
    }
    const workspaceRoot = options.workspaceRoot ?? this.workspaceRootFor(options.cwd);
    return this.backend.spawnFor({ ...options, workspaceRoot });
  }

  async removeGrants(): Promise<number> {
    await this.initialize().catch(() => undefined);
    if (this.backend instanceof WindowsAppContainerSandbox) {
      return this.backend.removeGrants();
    }
    return 0;
  }

  async dispose(): Promise<void> {
    const backend = this.backend;
    this.backend = undefined;
    this.initPromise = undefined;
    if (backend) await backend.dispose().catch(() => undefined);
  }

  private workspaceRootFor(cwd: string): string {
    const roots = this.options.workspaceRoots();
    const resolved = path.resolve(cwd);
    return roots.find((root) => contains(root, resolved)) ?? roots[0] ?? cwd;
  }

  private unsupportedReason(): string {
    if (this.platform === 'win32') return 'the AppContainer backend did not initialize';
    if (this.platform === 'darwin') return 'no macOS sandbox backend is enabled in this build';
    if (this.platform === 'linux') return 'no Linux sandbox backend is enabled in this build';
    return `no sandbox backend is implemented for ${this.platform}`;
  }

  private warn(message: string): void {
    if (!this.warnings.includes(message)) {
      this.warnings.push(message);
      this.options.log?.(`[sandbox] ${message}`);
    }
  }
}

function defaultBackend(options: SandboxManagerOptions, platform: NodeJS.Platform): SandboxBackend | undefined {
  if (platform !== 'win32') return undefined;
  return new WindowsAppContainerSandbox({
    extensionPath: options.extensionPath,
    storagePath: options.storagePath,
    state: options.state,
    settings: options.settings,
    workspaceRoots: options.workspaceRoots,
    log: options.log,
  });
}

function unrestrictedSpawn(options: SandboxRunOptions): ChildProcessWithoutNullStreams {
  return spawn(resolveExecutable(options.executable), options.args, {
    cwd: options.cwd,
    env: { ...minimalEnv(process.env), ...filterStringEnv(options.env) },
    stdio: ['pipe', 'pipe', 'pipe'],
    windowsHide: true,
  });
}

function filterStringEnv(env?: NodeJS.ProcessEnv): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(env ?? {})) {
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(path.resolve(parent), path.resolve(child));
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}

function message(error: unknown): string {
  if (error instanceof Error) {
    const stderr = (error as Error & { stderr?: string }).stderr;
    return stderr?.trim() || error.message;
  }
  return String(error);
}

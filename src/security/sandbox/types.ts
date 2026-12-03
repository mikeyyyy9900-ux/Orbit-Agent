import type { ChildProcessWithoutNullStreams } from 'node:child_process';

export type SandboxBackendId =
  | 'windows-appcontainer'
  | 'macos-seatbelt'
  | 'linux-bwrap'
  | 'unsandboxed';

export type SandboxMode = 'auto' | 'required' | 'off';
export type SandboxNetworkMode = 'deny' | 'allow';

export interface SandboxSettings {
  mode: SandboxMode;
  network: SandboxNetworkMode;
  memoryMb: number;
  processLimit: number;
  extraReadRoots: string[];
  extraWriteRoots: string[];
}

export interface SandboxStatus {
  backend: SandboxBackendId;
  label: string;
  mode: SandboxMode;
  /** A backend exists and initialized successfully. */
  available: boolean;
  /** Commands are actually isolated right now (false for off/fallback). */
  active: boolean;
  network: SandboxNetworkMode | 'unrestricted';
  workspaceWritable: boolean;
  reason?: string;
  warnings: string[];
}

export interface SandboxRunOptions {
  executable: string;
  args: string[];
  cwd: string;
  signal: AbortSignal;
  timeoutMs: number;
  env?: NodeJS.ProcessEnv;
  /** Repo/workspace root that should stay writable. Defaults to cwd. */
  workspaceRoot?: string;
}

export interface SandboxRunResult {
  exitCode: number;
  stdout: string;
  stderr: string;
  durationMs: number;
  truncated: boolean;
  sandboxed: boolean;
  backend: SandboxBackendId;
}

/** Host-owned command execution. Tools never spawn outside this boundary. */
export interface CommandRunner {
  run(options: SandboxRunOptions): Promise<SandboxRunResult>;
}

export interface SandboxBackend extends CommandRunner {
  readonly id: SandboxBackendId;
  readonly label: string;
  initialize(): Promise<void>;
  dispose(): Promise<void>;
  status(): SandboxStatus;
  /** Long-lived stdio process (e.g. MCP server) inside the sandbox. */
  spawnFor(options: SandboxRunOptions): Promise<ChildProcessWithoutNullStreams>;
}

import { spawn, type ChildProcessWithoutNullStreams } from 'node:child_process';
import type { SandboxRunOptions } from '../../security/sandbox/types';

/** Host command spawn for stdio MCP servers; sandboxed by Orbit when available. */
export type McpProcessSpawner = (options: SandboxRunOptions) => Promise<ChildProcessWithoutNullStreams>;

export interface McpServerConfig {
  name: string;
  command?: string;
  args?: string[];
  env?: Record<string, string>;
  trusted?: boolean;
  url?: string;
  headers?: Record<string, string>;
}
export interface McpTool { name: string; description?: string; inputSchema?: Record<string, unknown>; }
export interface McpSkill { server: string; name: string; title?: string; description?: string; uri?: string; }
export interface McpSkillContent { name: string; description?: string; instructions: string; references: string[] }
export interface McpServerStatus { name: string; status: 'disabled' | 'untrusted' | 'connected' | 'error' | 'disconnected'; error?: string; tools: McpTool[]; skills?: McpSkill[] }

const PROTOCOL_VERSION = '2024-11-05';
const CLIENT_INFO = { name: 'orbit-agent', version: '0.1.17' };

interface ServerEntry {
  config: McpServerConfig;
  process?: ChildProcessWithoutNullStreams;
  sessionId?: string;
  status: McpServerStatus;
}

/**
 * MCP manager with stdio and Streamable HTTP transports. External output is
 * untrusted; tools are exposed only from trusted servers and every call is
 * gated by the tool permission registry and an explicit approval.
 */
export class McpManager {
  private readonly servers = new Map<string, ServerEntry>();

  register(config: McpServerConfig): void {
    this.servers.set(config.name, {
      config,
      status: { name: config.name, status: config.trusted === false ? 'untrusted' : 'disconnected', tools: [] },
    });
  }

  list(): McpServerStatus[] { return [...this.servers.values()].map((entry) => entry.status); }
  get(name: string): McpServerStatus | undefined { return this.servers.get(name)?.status; }

  /** Remove all registrations. Call after disposing child processes. */
  clear(): void { this.servers.clear(); }

  async connect(name: string, spawnProcess?: McpProcessSpawner): Promise<McpServerStatus> {
    const entry = this.servers.get(name);
    if (!entry) throw new Error(`Unknown MCP server: ${name}`);
    if (entry.config.trusted === false) {
      entry.status = { name, status: 'untrusted', tools: [] };
      return entry.status;
    }
    if (entry.config.url && !entry.config.command) return this.connectHttp(entry);
    if (!entry.config.command) {
      entry.status = { name, status: 'error', error: 'No stdio command or HTTP URL configured.', tools: [] };
      return entry.status;
    }
    try {
      const child = spawnProcess
        ? await spawnProcess({
            executable: entry.config.command,
            args: entry.config.args ?? [],
            cwd: process.cwd(),
            signal: new AbortController().signal,
            timeoutMs: 0,
            env: entry.config.env ?? {},
          })
        : spawn(entry.config.command, entry.config.args ?? [], {
            env: { ...process.env, ...(entry.config.env ?? {}) },
            stdio: ['pipe', 'pipe', 'pipe'],
            windowsHide: true,
          });
      entry.process = child;
      child.stderr?.on('data', () => undefined);
      await rpc(child, 'initialize', { protocolVersion: PROTOCOL_VERSION, capabilities: {}, clientInfo: CLIENT_INFO });
      await notify(child, 'notifications/initialized');
      const listed = await rpc(child, 'tools/list', {});
      const skills = await this.listSkillsForEntry(entry);
      entry.status = { name, status: 'connected', tools: readTools(listed), skills };
      return entry.status;
    } catch (error) {
      entry.status = { name, status: 'error', error: errorMessage(error), tools: [] };
      return entry.status;
    }
  }

  private async connectHttp(entry: ServerEntry): Promise<McpServerStatus> {
    const name = entry.config.name;
    try {
      const initialized = await httpRpc(entry.config, 'initialize', {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: CLIENT_INFO,
      });
      entry.sessionId = initialized.sessionId;
      await httpNotify(entry.config, 'notifications/initialized', entry.sessionId);
      const listed = await httpRpc(entry.config, 'tools/list', {}, entry.sessionId);
      const skills = await this.listSkillsForEntry(entry);
      entry.status = { name, status: 'connected', tools: readTools(listed.result), skills };
      return entry.status;
    } catch (error) {
      entry.status = { name, status: 'error', error: errorMessage(error), tools: [] };
      return entry.status;
    }
  }

  private async listSkillsForEntry(entry: ServerEntry): Promise<McpSkill[]> {
    try {
      const response = await this.call(entry, 'skills/list', {});
      const skills = extractSkills(response);
      if (skills.length > 0) return skills.map((skill) => ({ ...skill, server: entry.config.name }));
      const resources = await this.call(entry, 'resources/list', {});
      return extractSkillsFromResources(entry.config.name, resources);
    } catch { return []; }
  }

  async listSkills(): Promise<McpSkill[]> {
    const output: McpSkill[] = [];
    for (const entry of this.servers.values()) {
      if (entry.status.status !== 'connected' || entry.config.trusted === false) continue;
      try {
        const response = await this.call(entry, 'skills/list', {});
        const skills = extractSkills(response);
        if (skills.length === 0) {
          const resources = await this.call(entry, 'resources/list', {});
          output.push(...extractSkillsFromResources(entry.config.name, resources));
        } else {
          output.push(...skills.map((skill) => ({ ...skill, server: entry.config.name })));
        }
      } catch { /* optional MCP capability */ }
    }
    return output;
  }

  async readSkill(server: string, name: string, uri?: string): Promise<McpSkillContent> {
    const entry = this.servers.get(server);
    if (!entry || entry.status.status !== 'connected') throw new Error('MCP server not connected.');
    const response = uri
      ? await this.call(entry, 'resources/read', { uri })
      : await this.call(entry, 'skills/get', { name });
    return extractSkillContent(name, response);
  }

  async callTool(
    server: string,
    tool: string,
    args: Record<string, unknown>,
    permission: { networkAllowed: boolean; workspaceWriteAllowed: boolean },
  ): Promise<unknown> {
    const entry = this.servers.get(server);
    if (!entry || entry.status.status !== 'connected') throw new Error('MCP server not connected.');
    if (!permission.networkAllowed) throw new Error('Network tools are disabled for MCP.');
    if (entry.config.url && !entry.process) {
      const response = await httpRpc(entry.config, 'tools/call', { name: tool, arguments: args }, entry.sessionId);
      return response.result;
    }
    if (!entry.process) throw new Error('MCP transport is not available.');
    return rpc(entry.process, 'tools/call', { name: tool, arguments: args });
  }

  private async call(entry: ServerEntry, method: string, params: unknown): Promise<unknown> {
    if (entry.config.url && !entry.process) {
      const response = await httpRpc(entry.config, method, params, entry.sessionId);
      return response.result ?? response;
    }
    if (!entry.process) throw new Error('MCP transport is not available.');
    return rpc(entry.process, method, params);
  }

  disconnect(name: string): void {
    const entry = this.servers.get(name);
    entry?.process?.kill();
    if (entry) entry.status = { name, status: 'disconnected', tools: [] };
  }

  dispose(): void { for (const name of this.servers.keys()) this.disconnect(name); }
}

function readTools(value: unknown): McpTool[] {
  const tools = (value as { tools?: unknown } | undefined)?.tools;
  return Array.isArray(tools) ? (tools as McpTool[]) : [];
}

function extractSkills(value: unknown): Omit<McpSkill, 'server'>[] {
  const payload = value as { skills?: unknown } | undefined;
  if (!Array.isArray(payload?.skills)) return [];
  return payload.skills
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .map((item) => ({
      name: String(item.name ?? item.title ?? ''),
      title: item.title ? String(item.title) : undefined,
      description: item.description ? String(item.description) : undefined,
      uri: item.uri ? String(item.uri) : undefined,
    }))
    .filter((item) => item.name);
}

function extractSkillsFromResources(server: string, value: unknown): McpSkill[] {
  const payload = value as { resources?: unknown } | undefined;
  if (!Array.isArray(payload?.resources)) return [];
  return payload.resources
    .filter((item): item is Record<string, unknown> => Boolean(item && typeof item === 'object'))
    .filter((item) => /skill/i.test(`${String(item.name ?? '')} ${String(item.uri ?? '')} ${String(item.description ?? '')}`))
    .map((item) => ({
      server,
      name: String(item.name ?? item.title ?? item.uri ?? '').split('/').pop() ?? 'skill',
      title: item.title ? String(item.title) : undefined,
      description: item.description ? String(item.description) : undefined,
      uri: item.uri ? String(item.uri) : undefined,
    }));
}

function extractSkillContent(name: string, value: unknown): McpSkillContent {
  const payload = (value ?? {}) as Record<string, unknown>;
  const result = (payload.result ?? payload) as Record<string, unknown>;
  const skill = (result.skill ?? result.resource ?? result) as Record<string, unknown>;
  const text = typeof skill.content === 'string' ? skill.content : typeof result.text === 'string' ? result.text : JSON.stringify(skill);
  const refs = Array.isArray(skill.references) ? skill.references.map(String) : [];
  return { name: String(skill.name ?? name), description: skill.description ? String(skill.description) : undefined, instructions: text, references: refs };
}

function rpc(child: ChildProcessWithoutNullStreams, method: string, params: unknown): Promise<unknown> {
  const id = Math.floor(Math.random() * 1_000_000);
  const message = JSON.stringify({ jsonrpc: '2.0', id, method, params }) + '\n';
  return new Promise((resolve, reject) => {
    let buffer = '';
    const timer = setTimeout(() => { cleanup(); reject(new Error(`MCP timeout: ${method}`)); }, 10_000);
    const onData = (chunk: Buffer) => {
      buffer += chunk.toString('utf8');
      let newline = buffer.indexOf('\n');
      while (newline >= 0) {
        const line = buffer.slice(0, newline).trim();
        buffer = buffer.slice(newline + 1);
        if (line) {
          try {
            const response = JSON.parse(line) as { id?: number; result?: unknown; error?: { message?: string } };
            if (response.id === id) {
              cleanup();
              if (response.error) reject(new Error(response.error.message ?? 'MCP error'));
              else resolve(response.result);
            }
          } catch {
            // Ignore non-JSON server logging.
          }
        }
        newline = buffer.indexOf('\n');
      }
    };
    const cleanup = () => { clearTimeout(timer); child.stdout.off('data', onData); };
    child.stdout.on('data', onData);
    child.stdin.write(message);
  });
}

function notify(child: ChildProcessWithoutNullStreams, method: string): Promise<void> {
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', method }) + '\n');
  return Promise.resolve();
}

async function httpNotify(config: McpServerConfig, method: string, sessionId?: string): Promise<void> {
  if (!config.url) return;
  await fetch(config.url, {
    method: 'POST',
    headers: httpHeaders(config, sessionId),
    body: JSON.stringify({ jsonrpc: '2.0', method }),
    signal: AbortSignal.timeout(10_000),
  }).catch(() => undefined);
}

async function httpRpc(
  config: McpServerConfig,
  method: string,
  params: unknown,
  sessionId?: string,
): Promise<{ result: unknown; sessionId?: string }> {
  if (!config.url) throw new Error('No MCP HTTP URL configured.');
  const id = Math.floor(Math.random() * 1_000_000);
  const response = await fetch(config.url, {
    method: 'POST',
    headers: httpHeaders(config, sessionId),
    body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    signal: AbortSignal.timeout(20_000),
  });
  if (!response.ok) throw new Error(`MCP HTTP ${response.status}`);
  const nextSession = response.headers.get('mcp-session-id') ?? sessionId;
  const text = await response.text();
  const payloads = parsePayloads(text, response.headers.get('content-type') ?? '');
  for (const payload of payloads) {
    const record = payload as { id?: number; result?: unknown; error?: { message?: string } };
    if (record.id !== id) continue;
    if (record.error) throw new Error(record.error.message ?? 'MCP error');
    return { result: record.result, sessionId: nextSession };
  }
  throw new Error(`MCP HTTP response did not contain a result for ${method}.`);
}

function parsePayloads(text: string, contentType: string): unknown[] {
  if (contentType.includes('text/event-stream')) {
    return text
      .split(/\r?\n/)
      .filter((line) => line.startsWith('data:'))
      .map((line) => line.slice(5).trim())
      .filter(Boolean)
      .flatMap((data) => {
        try { return [JSON.parse(data) as unknown]; } catch { return []; }
      });
  }
  try {
    const parsed = JSON.parse(text) as unknown;
    return Array.isArray(parsed) ? parsed : [parsed];
  } catch {
    return [];
  }
}

function httpHeaders(config: McpServerConfig, sessionId?: string): Record<string, string> {
  return {
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    ...(config.headers ?? {}),
    ...(sessionId ? { 'mcp-session-id': sessionId } : {}),
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

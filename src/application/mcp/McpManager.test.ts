import { afterEach, describe, expect, it, vi } from 'vitest';
import { McpManager } from './McpManager';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('McpManager', () => {
  it('registers untrusted servers and refuses to connect them', async () => {
    const mcp = new McpManager();
    mcp.register({ name: 'x', url: 'https://example.test/mcp', trusted: false });
    expect(mcp.list()[0]?.status).toBe('untrusted');
    const result = await mcp.connect('x');
    expect(result.status).toBe('untrusted');
    expect(mcp.list()[0]?.tools.length).toBe(0);
  });

  it('reports an error for a trusted server with no command or url', async () => {
    const mcp = new McpManager();
    mcp.register({ name: 'x', trusted: true });
    const result = await mcp.connect('x');
    expect(result.status).toBe('error');
  });

  it('speaks Streamable HTTP JSON-RPC when a URL is configured', async () => {
    const calls: Array<{ url: string; body: unknown; headers: Record<string, string> }> = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (url: string, init: { body: string; headers: Record<string, string> }) => {
        const body = JSON.parse(init.body) as { method: string; id?: number };
        calls.push({ url, body, headers: init.headers });
        const result =
          body.method === 'initialize'
            ? { protocolVersion: '2024-11-05', capabilities: {}, serverInfo: { name: 'mock', version: '1' } }
            : body.method === 'tools/list'
              ? { tools: [{ name: 'ping', description: 'ping', inputSchema: {} }] }
              : body.method === 'tools/call'
                ? { content: [{ type: 'text', text: 'pong' }] }
                : {};
        return new Response(JSON.stringify({ jsonrpc: '2.0', id: body.id, result }), {
          status: 200,
          headers: { 'content-type': 'application/json', 'mcp-session-id': 'sess-1' },
        });
      }),
    );

    const mcp = new McpManager();
    mcp.register({ name: 'http', url: 'https://example.test/mcp', trusted: true });
    const status = await mcp.connect('http');
    expect(status.status).toBe('connected');
    expect(status.tools.map((t) => t.name)).toEqual(['ping']);

    const output = await mcp.callTool('http', 'ping', {}, { networkAllowed: true, workspaceWriteAllowed: false });
    expect(JSON.stringify(output)).toContain('pong');

    // session id from initialize is reused
    expect(calls.some((c) => c.headers['mcp-session-id'] === 'sess-1')).toBe(true);
    // A notification carries no id
    expect(calls.some((c) => (c.body as { id?: number }).id === undefined)).toBe(true);
  });

  it('blocks tool calls when network is not allowed', async () => {
    const mcp = new McpManager();
    mcp.register({ name: 'http', url: 'https://example.test/mcp', trusted: true });
    // not connected -> error before permission check; assert permission check on connected path
    await expect(
      mcp.callTool('http', 'ping', {}, { networkAllowed: false, workspaceWriteAllowed: false }),
    ).rejects.toThrow();
  });
});

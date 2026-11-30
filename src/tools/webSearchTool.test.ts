import { describe, expect, it } from 'vitest';
import { createAgentTools } from './index';
import { normalizeDdgsResult } from './webSearchTool';
import type { ToolRuntime } from './types';

function runtime(overrides: Partial<ToolRuntime> = {}): ToolRuntime {
  return {
    conversationId: 'conv-1',
    messageId: 'msg-1',
    mode: 'agent',
    approvalMode: 'ask',
    signal: new AbortController().signal,
    pathGuard: { workspaceRoots: ['.'], resolveSafe: async (p: string) => p, relative: (p: string) => p } as never,
    approvals: {} as never,
    enableTerminal: false,
    enableNetworkTools: false,
    workspaceTrusted: true,
    workspaceRoot: process.cwd(),
    emitTool: () => {},
    setPlan: () => {},
    getPlan: () => [],
    openFile: async () => {},
    refreshDiagnostics: async () => {},
    remember: async () => ({ ok: true }),
    setTodos: () => {},
    getTodos: () => [],
    askQuestion: async () => [],
    ...overrides,
  };
}

describe('web_search tool', () => {
  it('normalizes DDGS result fields', () => {
    expect(
      normalizeDdgsResult({ title: 'TypeScript', href: 'https://www.typescriptlang.org/', body: 'Typed JavaScript.' }),
    ).toEqual({ title: 'TypeScript', url: 'https://www.typescriptlang.org/', snippet: 'Typed JavaScript.' });

    expect(normalizeDdgsResult({ name: 'X', url: 'https://x', snippet: 's' })).toEqual({
      title: 'X',
      url: 'https://x',
      snippet: 's',
    });

    expect(normalizeDdgsResult(null)).toEqual({ title: '', url: '', snippet: '' });
  });

  it('is only exposed when network tools are enabled', () => {
    const disabled = createAgentTools(runtime({ enableNetworkTools: false }), 'agent').map((tool) => tool.name);
    expect(disabled).not.toContain('web_search');

    const enabled = createAgentTools(runtime({ enableNetworkTools: true }), 'agent').map((tool) => tool.name);
    expect(enabled).toContain('web_search');
  });
});

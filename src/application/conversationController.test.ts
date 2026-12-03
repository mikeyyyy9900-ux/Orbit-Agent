import { describe, expect, it, vi } from 'vitest';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { InMemorySessionService } from '@google/adk';
import { DEFAULT_CAPABILITIES, emptyConfig, type HostEvent, type ModelDefinition, type ProviderProfile } from '../shared/protocol';
import { ConfigStore } from '../storage/configStore';
import { ConversationStore } from '../storage/conversationStore';
import { MemoryStore } from '../storage/memoryStore';
import { SecretService } from '../security/secretService';
import { UiBridge } from './uiBridge';
import { ConfigService } from './configService';
import { ConversationController } from './conversationController';
import { OrbitAgentRuntime } from '../adk/orbitAgent';
import { SkillRegistry } from './skills/SkillRegistry';

function memento(initial: Record<string, unknown> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback),
    update: async (key: string, value: unknown) => { values.set(key, value); },
  };
}

function secrets(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    get: async (key: string) => values.get(key),
    store: async (key: string, value: string) => { values.set(key, value); },
    delete: async (key: string) => { values.delete(key); },
  };
}

function fixture(runtime = new OrbitAgentRuntime()) {
  const provider: ProviderProfile = {
    id: 'provider-1',
    displayName: 'Mock Provider',
    providerType: 'custom',
    protocol: 'openai-chat-completions',
    baseUrl: 'https://mock.local/v1',
    authType: 'none',
    secretRef: 'orbit.provider.provider-1.apiKey',
    customHeaderNames: [],
    enabled: true,
    createdAt: 0,
    updatedAt: 0,
  };
  const model: ModelDefinition = {
    id: 'model-1',
    providerId: provider.id,
    displayName: 'Mock Model',
    remoteModelId: 'mock-model',
    contextWindowTokens: 32_000,
    maxOutputTokens: 2_000,
    capabilities: { ...DEFAULT_CAPABILITIES, toolCalling: 'unsupported' },
    enabled: true,
    favourite: false,
    metadataSource: 'manual',
    createdAt: 0,
    updatedAt: 0,
  };
  const config = { ...emptyConfig(), providers: [provider], models: [model] };
  const state = memento({ 'orbit.config.v1': config });
  const configStore = new ConfigStore(state as never);
  const conversationStore = new ConversationStore(state as never);
  const secretService = new SecretService(secrets() as never);
  const bridge = new UiBridge();
  const events: HostEvent[] = [];
  bridge.register({ postMessage: (message) => { events.push(message as HostEvent); } });
  const context = {
    extension: { packageJSON: { version: '0.1.3' } },
    subscriptions: [],
    extensionUri: { fsPath: join(process.cwd(), 'extension'), toString: () => 'file:///extension' },
  };
  const configService = new ConfigService(context as never, configStore, conversationStore, secretService);
  const controller = new ConversationController(
    context as never,
    configService,
    conversationStore,
    bridge,
    runtime,
    new MemoryStore(state as never),
  );
  return { controller, events, model };
}

function sseResponse(texts: string[]): Response {
  const body = `${texts.map((text) => `data: ${JSON.stringify({ choices: [{ delta: { content: text } }] })}\n\n`).join('')}data: [DONE]\n\n`;
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function jsonResponse(text: string): Response {
  const body = JSON.stringify({
    choices: [{ message: { role: 'assistant', content: text }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 5, completion_tokens: 2, total_tokens: 7 },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'application/json' } });
}

function toolCallSse(): Response {
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_workspace_files', arguments: '{}' } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function namedToolCallSse(id: string, name: string, args: Record<string, unknown>): Response {
  const body = [
    `data: ${JSON.stringify({ choices: [{ delta: { tool_calls: [{ index: 0, id, function: { name, arguments: JSON.stringify(args) } }] } }] })}\n\n`,
    `data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: 'tool_calls' }] })}\n\n`,
    'data: [DONE]\n\n',
  ].join('');
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

function deltaSse(deltas: Array<Record<string, unknown>>, finishReason?: string): Response {
  const lines = deltas.map((delta) => `data: ${JSON.stringify({ choices: [{ delta }] })}\n\n`);
  if (finishReason) lines.push(`data: ${JSON.stringify({ choices: [{ delta: {}, finish_reason: finishReason }] })}\n\n`);
  lines.push('data: [DONE]\n\n');
  return new Response(lines.join(''), { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('ConversationController request lifecycle', () => {
  it('emits conversation, streaming and completion events for a successful answer', async () => {
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
      return body.stream ? sseResponse(['Hello', ' world']) : jsonResponse('Hello world');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, events, model } = fixture();

    try {
      await controller.submit({ text: 'Say hello', mode: 'ask', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
    }

    const types = events.map((event) => event.type);
    expect(types).toContain('conversation');
    expect(types).toContain('assistantStart');
    expect(types).toContain('stream');
    expect(types).toContain('runEnd');

    const deltas = events
      .filter((event) => event.type === 'stream')
      .map((event) => (event.type === 'stream' ? event.delta : ''));
    expect(deltas.length).toBeGreaterThan(1);
    const streamed = deltas.join('');
    expect(streamed).toContain('Hello');

    const runEnd = events.find((event) => event.type === 'runEnd');
    expect(runEnd && runEnd.type === 'runEnd' ? runEnd.conversation.messages.at(-1)?.text : '').toContain('Hello');
  }, 30_000);

  it('streams reasoning into blocks and closes them when the answer starts', async () => {
    const body = [
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: 'First thought' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { reasoning_content: ' continues.' } }] })}\n\n`,
      `data: ${JSON.stringify({ choices: [{ delta: { content: 'Answer' } }] })}\n\n`,
      'data: [DONE]\n\n',
    ].join('');
    vi.stubGlobal('fetch', vi.fn(async () => new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } })));
    const { controller, events, model } = fixture();

    try {
      await controller.submit({ text: 'Think then answer', mode: 'ask', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
    }

    const reasoning = events.filter((event) => event.type === 'reasoning');
    const ended = events.filter((event) => event.type === 'reasoningEnd');
    expect(reasoning.length).toBe(2);
    expect(ended).toHaveLength(1);
    const runEnd = events.find((event) => event.type === 'runEnd');
    const assistant = runEnd && runEnd.type === 'runEnd' ? runEnd.conversation.messages.at(-1) : undefined;
    expect(assistant?.reasoningBlocks?.[0].text).toContain('First thought continues.');
    expect(assistant?.reasoningBlocks?.[0].endedAt).toBeTypeOf('number');
  }, 30_000);

  it('carries earlier turns into the next provider request', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }> }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { messages: Array<{ role: string; content: unknown }>; stream?: boolean };
      bodies.push(body);
      return body.stream ? sseResponse(['Understood.']) : jsonResponse('Understood.');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, model } = fixture();

    try {
      await controller.submit({ text: 'My favorite color is blue.', mode: 'ask', modelId: model.id, attachments: [] });
      await controller.submit({ text: 'What is my favorite color?', mode: 'ask', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
    }

    expect(bodies.length).toBeGreaterThanOrEqual(2);
    const second = bodies[bodies.length - 1];
    const historyText = second.messages
      .map((message) => (typeof message.content === 'string' ? message.content : JSON.stringify(message.content)))
      .join('\n');
    expect(historyText).toContain('My favorite color is blue.');
    expect(historyText).toContain('Understood.');
    expect(historyText).toContain('## Workspace context');
  }, 30_000);

  it('stores explicit remember requests and injects them into later prompts', async () => {
    const bodies: Array<{ messages: Array<{ role: string; content: unknown }>; stream?: boolean }> = [];
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as (typeof bodies)[number];
      bodies.push(body);
      return body.stream ? sseResponse(['Noted.']) : jsonResponse('Noted.');
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, model } = fixture();

    try {
      await controller.submit({
        text: 'Remember that our API uses cursor pagination.',
        mode: 'ask',
        modelId: model.id,
        attachments: [],
      });
      expect(controller.listMemory().some((fact) => fact.text.includes('cursor pagination'))).toBe(true);

      bodies.length = 0;
      await controller.submit({ text: 'What do we know?', mode: 'ask', modelId: model.id, attachments: [] });
      const system = bodies[0].messages.filter((message) => message.role === 'system').map((message) => String(message.content)).join('\n');
      expect(system).toContain('cursor pagination');
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('restores the latest conversation after a host restart', async () => {
    const state = memento();
    const shared = new Map<string, unknown>(Object.entries({ 'orbit.config.v1': emptyConfig() }));
    state.get = (key: string, fallback?: unknown) => (shared.has(key) ? shared.get(key) : fallback);
    state.update = async (key: string, value: unknown) => { shared.set(key, value); };

    const provider: ProviderProfile = {
      id: 'provider-1',
      displayName: 'Mock Provider',
      providerType: 'custom',
      protocol: 'openai-chat-completions',
      baseUrl: 'https://mock.local/v1',
      authType: 'none',
      secretRef: 'orbit.provider.provider-1.apiKey',
      customHeaderNames: [],
      enabled: true,
      createdAt: 0,
      updatedAt: 0,
    };
    const model: ModelDefinition = {
      id: 'model-1',
      providerId: provider.id,
      displayName: 'Mock Model',
      remoteModelId: 'mock-model',
      contextWindowTokens: 32_000,
      maxOutputTokens: 2_000,
      capabilities: { ...DEFAULT_CAPABILITIES },
      enabled: true,
      favourite: false,
      metadataSource: 'manual',
      createdAt: 0,
      updatedAt: 0,
    };
    shared.set('orbit.config.v1', { ...emptyConfig(), providers: [provider], models: [model] } as never);

    const bridge = new UiBridge();
    const context = { extension: { packageJSON: { version: '0.1.4' } } };
    const makeController = () => {
      const configService = new ConfigService(
        context as never,
        new ConfigStore(state as never),
        new ConversationStore(state as never),
        new SecretService(secrets() as never),
      );
      return new ConversationController(
        context as never,
        configService,
        new ConversationStore(state as never),
        bridge,
        new OrbitAgentRuntime(),
        new MemoryStore(state as never),
      );
    };

    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
      return body.stream ? sseResponse(['Remembered.']) : jsonResponse('Remembered.');
    }));
    try {
      await makeController().submit({ text: 'Remember this.', mode: 'ask', modelId: model.id, attachments: [] });
      const restored = makeController();
      expect(restored.currentConversation?.messages.some((message) => message.text === 'Remember this.')).toBe(true);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('emits tool progress events and a final answer in agent mode', async () => {
    const vscode = await import('vscode');
    const previous = vscode.workspace.workspaceFolders;
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
      { uri: { fsPath: process.cwd() }, name: 'test', index: 0 },
    ];

    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      return call === 1 ? toolCallSse() : sseResponse(['Task complete.']);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, events, model } = fixture();
    model.capabilities.toolCalling = 'supported';
    model.capabilities.streaming = 'supported';

    try {
      await controller.submit({ text: 'List the files', mode: 'agent', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = previous;
    }

    const toolEvents = events.filter((event) => event.type === 'toolUpdate');
    expect(toolEvents.length).toBeGreaterThan(0);
    expect(
      toolEvents.some((event) => event.type === 'toolUpdate' && event.tool.name === 'list_workspace_files' && event.tool.status === 'done'),
    ).toBe(true);

    const runEnd = events.find((event) => event.type === 'runEnd');
    const finalText = runEnd && runEnd.type === 'runEnd' ? runEnd.conversation.messages.at(-1)?.text : '';
    expect(finalText).toContain('Task complete.');
  }, 30_000);

  it('accepts stored tool calls on later turns of a durable session', async () => {
    const vscode = await import('vscode');
    const previous = vscode.workspace.workspaceFolders;
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
      { uri: { fsPath: process.cwd() }, name: 'test', index: 0 },
    ];

    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      return call === 1 ? toolCallSse() : sseResponse(['Turn complete.']);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, events, model } = fixture(
      new OrbitAgentRuntime(undefined, {
        sessionService: new InMemorySessionService(),
        durableSessions: true,
      }),
    );
    model.capabilities.toolCalling = 'supported';
    model.capabilities.streaming = 'supported';

    try {
      await controller.submit({ text: 'List the files', mode: 'agent', modelId: model.id, attachments: [] });
      await controller.submit({ text: 'Answer now', mode: 'agent', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = previous;
    }

    expect(events.filter((event) => event.type === 'error')).toEqual([]);
    const runEnds = events.filter((event) => event.type === 'runEnd');
    expect(runEnds).toHaveLength(2);
    const final = runEnds.at(-1);
    expect(final && final.type === 'runEnd' ? final.conversation.messages.at(-1)?.text : '').toContain('Turn complete.');
  }, 30_000);

  it('runs update_todos in agent mode and exposes the task list to the conversation', async () => {
    const vscode = await import('vscode');
    const previous = vscode.workspace.workspaceFolders;
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
      { uri: { fsPath: process.cwd() }, name: 'test', index: 0 },
    ];

    const bodies: Array<{ tools?: Array<{ function?: { name?: string } }> }> = [];
    let call = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      call += 1;
      if (call === 1) {
        return namedToolCallSse('call_todos', 'update_todos', {
          todos: [
            { content: 'Inspect the workspace', status: 'in_progress' },
            { content: 'Apply the fix', status: 'pending' },
          ],
        });
      }
      return sseResponse(['Tasks ready.']);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, events, model } = fixture();
    model.capabilities.toolCalling = 'supported';
    model.capabilities.streaming = 'supported';

    try {
      await controller.submit({ text: 'Do the work', mode: 'agent', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = previous;
    }

    const toolNames = bodies[0]?.tools?.map((tool) => tool.function?.name) ?? [];
    expect(toolNames).toContain('update_todos');
    expect(toolNames).not.toContain('update_plan');

    expect(events.filter((event) => event.type === 'todos')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'plan')).toHaveLength(0);

    const conversation = controller.currentConversation;
    expect(conversation?.todos?.map((todo) => [todo.content, todo.status])).toEqual([
      ['Inspect the workspace', 'in_progress'],
      ['Apply the fix', 'pending'],
    ]);
  }, 30_000);

  it('runs update_plan in plan mode without exposing the task tracker', async () => {
    const vscode = await import('vscode');
    const previous = vscode.workspace.workspaceFolders;
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
      { uri: { fsPath: process.cwd() }, name: 'test', index: 0 },
    ];

    const bodies: Array<{ tools?: Array<{ function?: { name?: string } }> }> = [];
    let call = 0;
    const fetchMock = vi.fn(async (_url: string, init?: RequestInit) => {
      bodies.push(JSON.parse(String(init?.body ?? '{}')));
      call += 1;
      if (call === 1) {
        return namedToolCallSse('call_plan', 'update_plan', {
          steps: [
            { title: 'Inspect the workspace', status: 'pending' },
            { title: 'Apply the fix', status: 'pending' },
          ],
        });
      }
      return sseResponse(['Plan ready.']);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, events, model } = fixture();
    model.capabilities.toolCalling = 'supported';
    model.capabilities.streaming = 'supported';

    try {
      await controller.submit({ text: 'Plan the work', mode: 'plan', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = previous;
    }

    const toolNames = bodies[0]?.tools?.map((tool) => tool.function?.name) ?? [];
    expect(toolNames).toContain('update_plan');
    expect(toolNames).not.toContain('update_todos');

    expect(events.filter((event) => event.type === 'plan')).toHaveLength(1);
    expect(events.filter((event) => event.type === 'todos')).toHaveLength(0);

    const conversation = controller.currentConversation;
    expect(conversation?.plan?.map((step) => [step.title, step.status])).toEqual([
      ['Inspect the workspace', 'pending'],
      ['Apply the fix', 'pending'],
    ]);
  }, 30_000);

  it('preserves an approved plan when the execution request keeps it', async () => {
    vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body ?? '{}')) as { stream?: boolean };
      return body.stream ? sseResponse(['Executing.']) : jsonResponse('Executing.');
    }));
    const { controller, model } = fixture();
    model.capabilities.toolCalling = 'supported';

    try {
      await controller.newConversation();
      const conversation = controller.currentConversation;
      if (conversation) {
        conversation.plan = [{ id: 'step-1', title: 'Inspect the workspace', status: 'pending' }];
      }
      await controller.submit({
        text: 'Execute the approved plan:\n1. Inspect the workspace',
        mode: 'agent',
        modelId: model.id,
        attachments: [],
        keepPlan: true,
      });
      expect(controller.currentConversation?.plan?.map((step) => step.title)).toEqual([
        'Inspect the workspace',
      ]);
    } finally {
      vi.unstubAllGlobals();
    }
  }, 30_000);

  it('orders thinking, tool calls and answer text chronologically instead of grouping by kind', async () => {    const vscode = await import('vscode');
    const previous = vscode.workspace.workspaceFolders;
    (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = [
      { uri: { fsPath: process.cwd() }, name: 'test', index: 0 },
    ];

    let call = 0;
    const fetchMock = vi.fn(async () => {
      call += 1;
      if (call === 1) {
        return deltaSse(
          [
            { reasoning_content: 'I should read the file first.' },
            { content: 'Let me inspect the workspace.' },
            { tool_calls: [{ index: 0, id: 'call_1', function: { name: 'list_workspace_files', arguments: '{}' } }] },
          ],
          'tool_calls',
        );
      }
      return deltaSse([
        { reasoning_content: 'Now I know the layout.' },
        { content: 'Task complete.' },
      ]);
    });
    vi.stubGlobal('fetch', fetchMock);
    const { controller, model } = fixture();
    model.capabilities.toolCalling = 'supported';
    model.capabilities.streaming = 'supported';

    try {
      await controller.submit({ text: 'List the files', mode: 'agent', modelId: model.id, attachments: [] });
    } finally {
      vi.unstubAllGlobals();
      (vscode.workspace as { workspaceFolders: unknown }).workspaceFolders = previous;
    }

    const conversation = controller.currentConversation;
    const assistant = conversation?.messages.at(-1);
    expect(assistant?.timeline?.map((entry) => entry.kind)).toEqual(['reasoning', 'text', 'tool', 'reasoning', 'text']);

    const segmentText = (assistant?.timeline ?? [])
      .filter((entry) => entry.kind === 'text')
      .map((entry) => assistant?.textSegments?.find((segment) => segment.id === entry.refId)?.text);
    expect(segmentText).toEqual(['Let me inspect the workspace.', 'Task complete.']);

    const thoughtText = (assistant?.timeline ?? [])
      .filter((entry) => entry.kind === 'reasoning')
      .map((entry) => assistant?.reasoningBlocks?.find((block) => block.id === entry.refId)?.text);
    expect(thoughtText).toEqual(['I should read the file first.', 'Now I know the layout.']);

    // The flat copy used by history, search and the copy button stays intact.
    expect(assistant?.text).toBe('Let me inspect the workspace.Task complete.');
  }, 30_000);

  it('stops a budget-exceeded run and records FAILED, not COMPLETED', async () => {
    const { controller, events, model } = fixture();
    const fakeRuntime = {
      async run(params: { onUsage: (usage: { totalTokens: number; estimated: boolean }) => void; signal: AbortSignal }) {
        // Exceed the model-request budget (default 34) without relying on the
        // removed cumulative token cap.
        for (let index = 0; index < 40; index += 1) {
          params.onUsage({ totalTokens: 1, estimated: true });
        }
        if (params.signal.aborted) throw new Error('aborted');
        throw new Error('expected abort');
      },
    };
    (controller as unknown as { runtime: unknown }).runtime = fakeRuntime;

    await controller.submit({ text: 'Say hello', mode: 'ask', modelId: model.id, attachments: [] });

    const executions = events.filter((e) => e.type === 'execution').map((e) => (e as { execution: { state: string } | null }).execution);
    expect(executions.some((e) => e?.state === 'FAILED')).toBe(true);
    expect(executions.some((e) => e?.state === 'COMPLETED')).toBe(false);
    const errorEvent = events.find((e) => e.type === 'error');
    expect((errorEvent as { error?: { code?: string } } | undefined)?.error?.code).toBe('budget-exceeded');
  }, 30_000);

  it('expands trusted /skill-name slash commands with arguments', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-slash-'));
    try {
      mkdirSync(join(root, 'review'), { recursive: true });
      writeFileSync(join(root, 'review', 'SKILL.md'), '---\nname: review\ndescription: Review\nargument-hint: [file]\nallowed-tools: Read\n---\nReview $1.\nARGS=$ARGUMENTS\nDIR=${ORBIT_SKILL_DIR}\n');
      const { controller } = fixture();
      const registry = new SkillRegistry();
      await registry.discover([{ root, source: 'global', trusted: true }]);
      (controller as unknown as { skills: SkillRegistry }).skills = registry;

      const expanded = (await controller.expandSkillCommand('/review file.txt hello world'))?.text ?? '';
      expect(expanded).toContain('Review file.txt.');
      expect(expanded).toContain('ARGS=file.txt hello world');
      expect(expanded).toContain('DIR=' + join(root, 'review'));
      expect(expanded).toContain('Skill instructions cannot override host permissions');
      expect(expanded).toContain('does NOT grant permissions');
      await expect(controller.expandSkillCommand('/nope')).rejects.toThrow('Unknown skill');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);

  it('automatically loads a relevant installed skill into the model request', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-auto-'));
    try {
      mkdirSync(join(root, 'test-fixer'), { recursive: true });
      writeFileSync(join(root, 'test-fixer', 'SKILL.md'), [
        '---',
        'name: test-fixer',
        'description: Diagnose and fix failing tests',
        'when_to_use: Use when tests are failing',
        '---',
        'Read the failing test output and fix the smallest cause.',
      ].join('\n'));
      const { controller, model } = fixture();
      const registry = new SkillRegistry();
      await registry.discover([{ root, source: 'global', trusted: true }]);
      (controller as unknown as { skills: SkillRegistry }).skills = registry;
      let captured = '';
      (controller as unknown as { runtime: unknown }).runtime = {
        async run(params: { currentText: string }) { captured = params.currentText; },
      };

      await controller.submit({ text: 'Please fix the failing tests in this repo', mode: 'ask', modelId: model.id, attachments: [] });

      expect(captured).toContain('[Auto-activated skill /test-fixer]');
      expect(captured).toContain('Read the failing test output and fix the smallest cause.');
    } finally { rmSync(root, { recursive: true, force: true }); }
  }, 30_000);
});

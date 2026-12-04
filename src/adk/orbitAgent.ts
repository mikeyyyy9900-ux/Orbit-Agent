import * as crypto from 'node:crypto';
import {
  InMemorySessionService,
  LlmAgent,
  Runner,
  StreamingMode,
  createEvent,
  getFunctionCalls,
  ToolCallIntegrityPlugin,
  type Event as AdkEvent,
} from '@google/adk';
import { DurableSessionService } from './DurableSessionService';
import type { Content } from '@google/genai';
import {
  APP_NAME,
  USER_ID,
  type ApprovalMode,
  type ChatMessage,
  type ContextAttachment,
  type Mode,
  type ModelDefinition,
  type PlanStep,
  type ProviderProfile,
  type QuestionAnswer,
  type QuestionConfig,
  type TodoItem,
  type TokenUsage,
  type ToolCallView,
  type WorkspaceInfo,
} from '../shared/protocol';
import { OrbitError, ProviderError, normalizeProviderError } from '../shared/errors';
import { computeContextBudget, estimateTokens, truncateToTokens } from '../context/tokenBudget';
import { ContextAssembler } from '../application/context/ContextAssembler';
import type { RagService } from '../application/rag/RagService';
import type { ToolRuntime } from '../tools/types';
import type { ContextAccountingService, ContextBudgetManager, PromptCacheRegistry } from '../application/contextAccounting';
import type { ApprovalService } from '../application/approvalService';
import type { PathGuard } from '../security/pathGuard';
import type { ToolPermissionRegistry } from '../security/ToolPermissionRegistry';
import type { SkillRegistry } from '../application/skills/SkillRegistry';
import type { TestingIntegration } from '../application/testing/TestingIntegration';
import type { McpManager } from '../application/mcp/McpManager';
import type { SpecialistRole, SubagentResult } from '../application/subagents/SubagentOrchestrator';
import { OpenAiChatCompletionsLlm } from '../providers/adapters/openaiChatCompletions/llm';
import { buildSystemPrompt, PROMPT_SPLIT_MARKER } from './prompts';
import { PromptFingerprintingService } from '../application/contextAccounting/PromptFingerprintingService';
import { LocalExecutionEngine, type ExecutionEngine } from '../tools/executionEngine';
import type { CommandRunner } from '../security/sandbox/types';

export interface AgentRunParams {
  conversationId: string;
  messageId: string;
  mode: Mode;
  model: ModelDefinition;
  provider: ProviderProfile;
  apiKey?: string;
  headers: Record<string, string>;
  history: ChatMessage[];
  currentText: string;
  attachments: ContextAttachment[];
  approvalMode: ApprovalMode;
  workspace: WorkspaceInfo;
  pathGuard: PathGuard;
  approvals: ApprovalService;
  signal: AbortSignal;
  enableTerminal: boolean;
  enableNetworkTools: boolean;
  memoryFacts: string[];
  workspaceContext: string;
  maxSteps: number;
  /** Independent host model-request limit; wired to ADK RunConfig.maxLlmCalls. */
  maxModelRequests?: number;
  /** Per model-request timeout in ms. */
  maxModelRequestMs?: number;
  /** Bounded LLM retry count for transient failures. */
  maxRetries?: number;
  /** Retry accounting callback. */
  onRetry?: (attempt: number, error: unknown) => void;
  /** Pre-flight host admission checks. Undefined means no host budget constraint. */
  canStartModelRequest?: () => string | undefined;
  canStartToolCall?: (name: string) => string | undefined;
  /** Host-authored recovery instruction appended to the user turn; never model-generated. */
  recoveryInstruction?: string;
  /** Runtime hands the host a way to inject an authoritative message mid-run. */
  registerHostMessageSink?: (sink: (text: string) => Promise<void>) => void;
  safetyMargin: number;
  emitTool: (tool: ToolCallView) => void;
  setPlan: (plan: PlanStep[]) => void;
  getPlan: () => PlanStep[];
  onDelta: (delta: string) => void;
  onReasoning: (delta: string) => void;
  onUsage: (usage: TokenUsage) => void;
  onWarnings: (warnings: string[]) => void;
  openFile: (absolutePath: string) => Promise<void>;
  refreshDiagnostics: (absolutePath: string) => Promise<void>;
  remember: (text: string) => Promise<{ ok: boolean; id?: string; error?: string }>;
  setTodos: (todos: TodoItem[]) => void;
  getTodos: () => TodoItem[];
  askQuestion: (questions: QuestionConfig[]) => Promise<QuestionAnswer[]>;
  toolPermissions?: ToolPermissionRegistry;
  contextAccounting?: ContextAccountingService;
  contextBudget?: ContextBudgetManager;
  promptCacheRegistry?: PromptCacheRegistry;
  executionId?: string;
  sessionId?: string;
  promptCacheKey?: string;
  /** Host-owned persistent learning guard. Advisory warnings or hard blocks. */
  learningGuard?: (toolName: string, argsFingerprint: string, args?: Record<string, unknown>) => { blocked?: string; warning?: string };
  commandTimeoutMs?: number;
  /** Host-owned command execution boundary (sandboxed). Defaults to unsandboxed. */
  runCommand?: CommandRunner['run'];
  skills?: SkillRegistry;
  disallowedTools?: string[];
  skillHook?: ToolRuntime['skillHook'];
  testing?: TestingIntegration;
  mcp?: McpManager;
  delegateTask?: (input: { role: SpecialistRole; prompt: string; context: string; timeoutMs?: number }, runtime: ToolRuntime) => Promise<SubagentResult>;
  /** Host-owned read-only retrieval index; never grants tool authority. */
  rag?: RagService;
}

export interface AgentRunResult {
  usage: TokenUsage;
  steps: number;
  truncatedHistory: boolean;
}

/**
 * Source of the HMAC key that authenticates tool calls stored in the ADK
 * session. A callback is resolved once per runtime. Durable sessions require
 * a key that survives extension-host restarts; the extension backs it with
 * VS Code SecretStorage. A process-local key is only safe for non-durable
 * sessions and tests.
 */
export type ToolCallIntegrityKeySource = Uint8Array | (() => Promise<Uint8Array> | Uint8Array);

export interface OrbitAgentRuntimeOptions {
  sessionStorageFile?: string;
  sessionService?: InMemorySessionService;
  durableSessions?: boolean;
  /**
   * Stable HMAC key for `ToolCallIntegrityPlugin`. Without one, a per-runtime
   * key is generated; that keeps sequential turns working but cannot verify
   * events restored from a previous process.
   */
  integrityKey?: ToolCallIntegrityKeySource;
}

export class OrbitAgentRuntime {
  private readonly sessionService: InMemorySessionService;
  private readonly executionEngine: ExecutionEngine;
  /** When set, durable sessions are keyed by conversation and not deleted per run. */
  private readonly durableSessions: boolean;
  private readonly integrityKeySource?: ToolCallIntegrityKeySource;
  private integrityKey?: Promise<Uint8Array>;

  constructor(executionEngine: ExecutionEngine = new LocalExecutionEngine(), options?: OrbitAgentRuntimeOptions) {
    this.executionEngine = executionEngine;
    this.integrityKeySource = options?.integrityKey;
    if (options?.sessionService) {
      this.sessionService = options.sessionService;
      this.durableSessions = options.durableSessions ?? true;
    } else if (options?.sessionStorageFile) {
      this.sessionService = new DurableSessionService(options.sessionStorageFile);
      this.durableSessions = true;
    } else {
      this.sessionService = new InMemorySessionService();
      this.durableSessions = false;
    }
  }

  /**
   * Resolves the integrity key once so every run of this runtime uses the same
   * key. Reusing the plugin with a fresh random key per run invalidates the
   * stamps on every event already stored in a durable session.
   */
  private resolveIntegrityKey(): Promise<Uint8Array> {
    if (!this.integrityKey) {
      this.integrityKey = (async () => {
        const source = this.integrityKeySource;
        if (!source) return new Uint8Array(crypto.randomBytes(32));
        const key = typeof source === 'function' ? await source() : source;
        if (!(key instanceof Uint8Array) || key.length === 0) {
          throw new OrbitError('invalid-integrity-key', 'The tool-call integrity key source returned no key material.');
        }
        return new Uint8Array(key);
      })();
    }
    return this.integrityKey;
  }

  async run(params: AgentRunParams): Promise<AgentRunResult> {
    const budget = computeContextBudget({
      contextWindowTokens: params.model.contextWindowTokens,
      maxOutputTokens: params.model.maxOutputTokens,
      safetyMargin: params.safetyMargin,
    });

    const attachmentText = formatAttachments(params.attachments, params.model, params.onWarnings);
    const maxAttachmentTokens = Math.max(600, Math.floor(budget.inputBudget * 0.55));
    const attachmentBudget = truncateToTokens(attachmentText, maxAttachmentTokens);
    if (attachmentBudget.truncated) {
      params.onWarnings(['Attached context was truncated to fit the model context window.']);
    }
    const recovery = params.recoveryInstruction?.trim()
      ? `\n\n[HOST RECOVERY DIRECTIVE — authoritative, from the host runtime]\n${params.recoveryInstruction.trim()}\n[END HOST RECOVERY DIRECTIVE]`
      : '';
    const currentText = `${params.currentText}${attachmentBudget.text ? `\n\n${attachmentBudget.text}` : ''}${recovery}`;
    const currentTokens = estimateTokens(currentText) + 16;
    // Build the real system instruction first so its actual rendered size, not
    // a fixed estimate, counts against the context budget.
    const systemInstruction = buildSystemPrompt({
      mode: params.mode,
      workspace: params.workspace,
      approvalMode: params.approvalMode,
      model: params.model,
      provider: params.provider,
      enableTerminal: params.enableTerminal,
      enableNetworkTools: params.enableNetworkTools,
      memoryFacts: params.memoryFacts,
      workspaceContext: params.workspaceContext,
    });
    const systemTokens = estimateTokens(systemInstruction);
    const trimmed = new ContextAssembler().assemble({
      system: systemInstruction,
      currentUser: currentText,
      history: params.history,
      budget: {
        contextWindowTokens: params.model.contextWindowTokens,
        maxOutputTokens: params.model.maxOutputTokens,
        systemTokens,
        toolSchemaTokens: 900,
        currentRequestTokens: currentTokens,
        safetyMargin: params.safetyMargin,
      },
      reserveForCurrentTurn: currentTokens,
    }).history;
    if (trimmed.truncated) {
      params.onWarnings([
        `Trimmed ${trimmed.droppedMessages} earlier message${trimmed.droppedMessages === 1 ? '' : 's'} to fit the model context window.`,
      ]);
    }

    // Non-durable mode keeps a per-run session; durable mode keys by
    // conversation and reuses persisted events instead of re-seeding history.
    const sessionId = this.durableSessions
      ? `orbit-${sanitize(params.conversationId)}`
      : `orbit-${sanitize(params.conversationId)}-${crypto.randomBytes(4).toString('hex')}`;
    const existing = this.durableSessions
      ? await this.sessionService.getSession({ appName: APP_NAME, userId: USER_ID, sessionId })
      : undefined;
    let session = existing ?? await this.sessionService.createSession({
      appName: APP_NAME,
      userId: USER_ID,
      sessionId,
      state: { conversationId: params.conversationId, mode: params.mode },
    });
    const alreadySeeded = this.durableSessions && (session.events.length > 0);

    // Host-authored messages (e.g. a recovery directive) can be injected into
    // this ADK session mid-run. The model cannot originate them.
    params.registerHostMessageSink?.(async (text: string) => {
      if (!text.trim()) return;
      const event = createEvent({
        author: 'user',
        invocationId: `host-${crypto.randomBytes(4).toString('hex')}`,
        content: { role: 'user', parts: [{ text }] },
      });
      await this.sessionService.appendEvent({ session, event });
    });

    try {
      if (trimmed.messages.length > 0 && !alreadySeeded) {
        for (const [index, message] of trimmed.messages.entries()) {
          if (!message.text.trim()) continue;
          const event = createEvent({
            author: message.role === 'user' ? 'user' : 'orbit_agent',
            invocationId: `seed-${index}`,
            content: {
              role: message.role === 'user' ? 'user' : 'model',
              parts: [{ text: message.text }],
            },
          });
          await this.sessionService.appendEvent({ session, event });
        }
        session = (await this.sessionService.getSession({ appName: APP_NAME, userId: USER_ID, sessionId })) ?? session;
      }

      const executionId = params.executionId ?? `exec-${crypto.randomUUID()}`;
      const cacheCapability = params.promptCacheRegistry?.resolve(params.provider, params.model);
      const tools = this.executionEngine.createTools({
        ...({
          conversationId: params.conversationId,
          messageId: params.messageId,
          mode: params.mode,
          approvalMode: params.approvalMode,
          signal: params.signal,
          pathGuard: params.pathGuard,
          approvals: params.approvals,
          enableTerminal: params.enableTerminal,
          enableNetworkTools: params.enableNetworkTools,
          workspaceTrusted: params.workspace.trusted,
          workspaceRoot: params.pathGuard.workspaceRoots[0] ?? params.workspace.root ?? process.cwd(),
          emitTool: params.emitTool,
          setPlan: params.setPlan,
          getPlan: params.getPlan,
          openFile: params.openFile,
          refreshDiagnostics: params.refreshDiagnostics,
          remember: params.remember,
          setTodos: params.setTodos,
          getTodos: params.getTodos,
          askQuestion: params.askQuestion,
          toolPermissions: params.toolPermissions,
          contextAccounting: params.contextAccounting,
          contextBudget: params.contextBudget,
          promptCacheRegistry: params.promptCacheRegistry,
          executionId,
          learningGuard: params.learningGuard,
          commandTimeoutMs: params.commandTimeoutMs,
          runCommand: params.runCommand,
          skills: params.skills,
          disallowedTools: params.disallowedTools,
          skillHook: params.skillHook,
          testing: params.testing,
          mcp: params.mcp,
          delegateTask: params.delegateTask,
          rag: params.rag,
        } as ToolRuntime),
      }, params.mode).filter((tool) => !params.disallowedTools?.includes(toolName(tool)));
      const [stablePrefix = '', ...dynamicParts] = systemInstruction.split(PROMPT_SPLIT_MARKER);
      const fingerprint = new PromptFingerprintingService().fingerprint(stablePrefix, dynamicParts.join(PROMPT_SPLIT_MARKER), tools.map((tool) => toolName(tool)));
      const previousPrefixFingerprint = params.contextAccounting?.lastPrefixFingerprint;
      let lastUsage: TokenUsage | undefined;
      const toolRuntime: ToolRuntime = {
        conversationId: params.conversationId,
        messageId: params.messageId,
        mode: params.mode,
        approvalMode: params.approvalMode,
        signal: params.signal,
        pathGuard: params.pathGuard,
        approvals: params.approvals,
        enableTerminal: params.enableTerminal,
        enableNetworkTools: params.enableNetworkTools,
        workspaceTrusted: params.workspace.trusted,
        workspaceRoot: params.pathGuard.workspaceRoots[0] ?? params.workspace.root ?? process.cwd(),
        emitTool: params.emitTool,
        setPlan: params.setPlan,
        getPlan: params.getPlan,
        openFile: params.openFile,
        refreshDiagnostics: params.refreshDiagnostics,
        remember: params.remember,
        setTodos: params.setTodos,
        getTodos: params.getTodos,
        askQuestion: params.askQuestion,
        toolPermissions: params.toolPermissions,
        contextAccounting: params.contextAccounting,
        contextBudget: params.contextBudget,
        promptCacheRegistry: params.promptCacheRegistry,
        executionId,
        learningGuard: params.learningGuard,
        commandTimeoutMs: params.commandTimeoutMs,
        runCommand: params.runCommand,
        skills: params.skills,
        disallowedTools: params.disallowedTools,
        skillHook: params.skillHook,
        testing: params.testing,
        mcp: params.mcp,
        delegateTask: params.delegateTask,
        rag: params.rag,
        canStartToolCall: params.canStartToolCall,
      };

      const llm = new OpenAiChatCompletionsLlm({
        provider: params.provider,
        model: params.model,
        apiKey: params.apiKey,
        headers: params.headers,
        onReasoning: params.onReasoning,
        onWarnings: params.onWarnings,
        cacheCapability,
        promptCacheKey: params.promptCacheKey,
        canStartRequest: params.canStartModelRequest,
        modelTimeoutMs: params.maxModelRequestMs,
        maxRetries: params.maxRetries ?? 2,
        onRetry: params.onRetry,
        onUsage: (next) => {
          lastUsage = next;
          params.contextAccounting?.record({
            ...next,
            contextWindowTokens: next.contextWindowTokens ?? params.model.contextWindowTokens,
            contextUtilization: next.contextUtilization ?? (next.inputTokens !== undefined && params.model.contextWindowTokens > 0
              ? next.inputTokens / params.model.contextWindowTokens : undefined),
          }, {
            requestId: next.requestId ?? 'unknown-request',
            conversationId: params.conversationId,
            sessionId: sessionId,
            executionId,
            protocol: params.provider.protocol,
            mode: params.mode,
            agentId: 'main',
            estimatedInputTokens: currentTokens,
            maxOutputTokens: params.model.maxOutputTokens,
            contextWindowTokens: params.model.contextWindowTokens,
            timestamp: Date.now(),
            promptStructureVersion: fingerprint.structureVersion,
            toolSchemaVersion: fingerprint.toolSchemaVersion,
            prefixFingerprint: fingerprint.fingerprint,
            previousPrefixFingerprint,
            prefixTokens: fingerprint.tokens,
            cacheInvalidationReason: new PromptFingerprintingService().invalidationReason(previousPrefixFingerprint, fingerprint.fingerprint),
          });
          params.onUsage(next);
        },
      });

      const agent = new LlmAgent({
        name: 'orbit_agent',
        model: llm,
        instruction: systemInstruction,
        tools,
        generateContentConfig: {
          temperature: params.mode === 'agent' ? 0.2 : 0.4,
        },
      });

      const integrityKey = await this.resolveIntegrityKey();
      const runner = new Runner({
        appName: APP_NAME,
        agent,
        sessionService: this.sessionService,
        // Cryptographic tool-call integrity on the shared session; host gateway
        // remains the authority for permission/budget/approval. The key must be
        // stable for every run that shares persisted session events.
        plugins: [new ToolCallIntegrityPlugin({ secretKey: integrityKey })],
      });

      const userContent = buildUserContent(currentText, params.attachments, params.model, params.onWarnings);
      let emittedText = '';
      let steps = 0;
      let finished = false;

      try {
        for await (const event of runner.runAsync({
          userId: USER_ID,
          sessionId,
          newMessage: userContent,
          abortSignal: params.signal,
          runConfig: {
            // ADK defaults to NONE (one event at the end). Ask for SSE so the
            // UI can show thinking, incremental answers, and tool progress.
            streamingMode:
              params.model.capabilities.streaming === 'unsupported'
                ? StreamingMode.NONE
                : StreamingMode.SSE,
            // ADK's model-call limit is the host's explicit model-request
            // budget, not a step/function-call counter.
            maxLlmCalls: params.maxModelRequests ?? Math.max(8, params.maxSteps + 4),
          },
        })) {
          if (params.signal.aborted) throw new ProviderError('cancelled', 'The request was cancelled.');
          if (event.errorCode || event.errorMessage) {
            throw new ProviderError(
              event.errorCode === 'MAX_TOKENS' ? 'output-limit' : 'unknown',
              event.errorMessage ?? 'The model returned an error.',
            );
          }

          const functionCalls = getFunctionCalls(event);
          if (functionCalls.length > 0) {
            steps += functionCalls.length;
            if (steps > params.maxSteps) {
              throw new OrbitError(
                'step-limit',
                `The agent exceeded the ${params.maxSteps}-step limit. Raise "orbit.maxAgentSteps" or narrow the task.`,
              );
            }
          }

          const text = textFromEvent(event);
          if (text) {
            if (event.partial) {
              emittedText += text;
              params.onDelta(text);
            } else if (!emittedText) {
              emittedText = text;
              params.onDelta(text);
            } else if (text.startsWith(emittedText)) {
              const remainder = text.slice(emittedText.length);
              if (remainder) {
                emittedText = text;
                params.onDelta(remainder);
              }
            } else if (text !== emittedText) {
              emittedText += text;
              params.onDelta(text);
            }
          }

          if (event.turnComplete || (event.finishReason && !event.partial)) {
            finished = true;
          }
        }
      } finally {
        await runner.close().catch(() => undefined);
      }

      if (!finished && params.signal.aborted) {
        throw new ProviderError('cancelled', 'The request was cancelled.');
      }

      const recorded = params.contextAccounting?.snapshot({ conversationId: params.conversationId, executionId }).execution;
      const usage: TokenUsage = recorded ? {
        inputTokens: recorded.reportedInputTokens || recorded.estimatedInputTokens || undefined,
        outputTokens: recorded.outputTokens || undefined,
        totalTokens: recorded.totalTokens || undefined,
        cachedInputTokens: recorded.cachedInputTokens || undefined,
        estimated: recorded.reportedInputTokens === 0,
        source: recorded.reportedInputTokens > 0 ? 'reported' : 'estimated',
      } : (lastUsage ?? { estimated: true });
      return { usage, steps, truncatedHistory: trimmed.truncated };
    } catch (error) {
      if (params.signal.aborted) throw new ProviderError('cancelled', 'The request was cancelled.');
      throw error instanceof ProviderError ? error : normalizeProviderError(error, { providerName: params.provider.displayName });
    } finally {
      // Non-durable mode removes its temporary per-run session; durable mode
      // keeps it for restart recovery.
      if (!this.durableSessions) {
        await this.sessionService
          .deleteSession({ appName: APP_NAME, userId: USER_ID, sessionId })
          .catch(() => undefined);
      }
    }
  }
}

function buildUserContent(
  text: string,
  attachments: ContextAttachment[],
  model: ModelDefinition,
  onWarnings: (warnings: string[]) => void,
): Content {
  const parts: Content['parts'] = [{ text }];
  let omittedImages = 0;
  for (const attachment of attachments) {
    if (attachment.kind !== 'image' || !attachment.dataUrl) continue;
    if (model.capabilities.visionInput === 'unsupported') {
      omittedImages += 1;
      continue;
    }
    const match = /^data:([^;]+);base64,(.+)$/.exec(attachment.dataUrl);
    if (!match) continue;
    parts.push({ inlineData: { mimeType: match[1], data: match[2] } });
  }
  if (omittedImages > 0) {
    onWarnings([
      `${omittedImages} image attachment${omittedImages === 1 ? ' was' : 's were'} omitted because the selected model is marked as not supporting vision input.`,
    ]);
  }
  return { role: 'user', parts };
}

function formatAttachments(
  attachments: ContextAttachment[],
  model: ModelDefinition,
  onWarnings: (warnings: string[]) => void,
): string {
  const textAttachments = attachments.filter((attachment) => attachment.kind !== 'image' && attachment.content);
  if (textAttachments.length === 0) return '';
  const blocks: string[] = [];
  for (const attachment of textAttachments) {
    const content = attachment.content ?? '';
    const capped = content.length > 60_000 ? `${content.slice(0, 60_000)}\n… truncated` : content;
    const label =
      attachment.kind === 'selection'
        ? `${attachment.label} (selection)`
        : attachment.kind === 'open-tabs'
          ? 'Open tabs'
          : attachment.kind === 'diagnostics'
            ? 'Diagnostics'
            : attachment.label;
    blocks.push(`--- ${label}${attachment.path ? ` · ${attachment.path}` : ''} ---\n${capped}`);
  }
  if (textAttachments.some((attachment) => attachment.truncated)) {
    onWarnings(['One or more attachments were truncated before sending.']);
  }
  return blocks.join('\n\n');
}

function textFromEvent(event: AdkEvent): string {
  const parts = event.content?.parts ?? [];
  return parts.map((part) => part.text ?? '').join('');
}

function toolName(tool: unknown): string {
  const value = tool as { name?: unknown };
  return typeof value.name === 'string' ? value.name : '';
}

function sanitize(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 40);
}

import * as crypto from 'node:crypto';
import {
  InMemorySessionService,
  LlmAgent,
  Runner,
  StreamingMode,
  createEvent,
  getFunctionCalls,
  type Event as AdkEvent,
} from '@google/adk';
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
import type { ToolRuntime } from '../tools/types';
import type { ApprovalService } from '../application/approvalService';
import type { PathGuard } from '../security/pathGuard';
import type { ToolPermissionRegistry } from '../security/ToolPermissionRegistry';
import type { SkillRegistry } from '../application/skills/SkillRegistry';
import type { TestingIntegration } from '../application/testing/TestingIntegration';
import type { McpManager } from '../application/mcp/McpManager';
import type { SpecialistRole, SubagentResult } from '../application/subagents/SubagentOrchestrator';
import { OpenAiChatCompletionsLlm } from '../providers/adapters/openaiChatCompletions/llm';
import { buildSystemPrompt } from './prompts';
import { LocalExecutionEngine, type ExecutionEngine } from '../tools/executionEngine';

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
  /** Host-owned persistent learning guard. Advisory warnings or hard blocks. */
  learningGuard?: (toolName: string, argsFingerprint: string, args?: Record<string, unknown>) => { blocked?: string; warning?: string };
  commandTimeoutMs?: number;
  skills?: SkillRegistry;
  disallowedTools?: string[];
  skillHook?: ToolRuntime['skillHook'];
  testing?: TestingIntegration;
  mcp?: McpManager;
  delegateTask?: (input: { role: SpecialistRole; prompt: string; context: string; timeoutMs?: number }, runtime: ToolRuntime) => Promise<SubagentResult>;
}

export interface AgentRunResult {
  usage: TokenUsage;
  steps: number;
  truncatedHistory: boolean;
}

export class OrbitAgentRuntime {
  private readonly sessionService = new InMemorySessionService();
  private readonly executionEngine: ExecutionEngine;

  constructor(executionEngine: ExecutionEngine = new LocalExecutionEngine()) {
    this.executionEngine = executionEngine;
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
    const currentText = `${params.currentText}${attachmentBudget.text ? `\n\n${attachmentBudget.text}` : ''}`;
    const currentTokens = estimateTokens(currentText) + 16;
    const trimmed = new ContextAssembler().assemble({
      system: '',
      currentUser: currentText,
      history: params.history,
      budget: {
        contextWindowTokens: params.model.contextWindowTokens,
        maxOutputTokens: params.model.maxOutputTokens,
        systemTokens: 1200,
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

    const sessionId = `orbit-${sanitize(params.conversationId)}-${crypto.randomBytes(4).toString('hex')}`;
    let session = await this.sessionService.createSession({
      appName: APP_NAME,
      userId: USER_ID,
      sessionId,
      state: { conversationId: params.conversationId, mode: params.mode },
    });

    try {
      if (trimmed.messages.length > 0) {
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

      const usage: TokenUsage = { inputTokens: 0, outputTokens: 0, totalTokens: 0, estimated: true };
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
        learningGuard: params.learningGuard,
        commandTimeoutMs: params.commandTimeoutMs,
        skills: params.skills,
        disallowedTools: params.disallowedTools,
        skillHook: params.skillHook,
        testing: params.testing,
        mcp: params.mcp,
        delegateTask: params.delegateTask,
      };

      const llm = new OpenAiChatCompletionsLlm({
        provider: params.provider,
        model: params.model,
        apiKey: params.apiKey,
        headers: params.headers,
        onReasoning: params.onReasoning,
        onWarnings: params.onWarnings,
        onUsage: (next) => {
          usage.inputTokens = (usage.inputTokens ?? 0) + (next.inputTokens ?? 0);
          usage.outputTokens = (usage.outputTokens ?? 0) + (next.outputTokens ?? 0);
          usage.totalTokens = (usage.totalTokens ?? 0) + (next.totalTokens ?? 0);
          params.onUsage({ ...usage });
        },
      });

      const agent = new LlmAgent({
        name: 'orbit_agent',
        model: llm,
        instruction: buildSystemPrompt({
          mode: params.mode,
          workspace: params.workspace,
          approvalMode: params.approvalMode,
          model: params.model,
          provider: params.provider,
          enableTerminal: params.enableTerminal,
          enableNetworkTools: params.enableNetworkTools,
          memoryFacts: params.memoryFacts,
          workspaceContext: params.workspaceContext,
        }),
        tools: this.executionEngine.createTools(toolRuntime, params.mode).filter((tool) => {
          const name = toolName(tool);
          return !params.disallowedTools?.includes(name);
        }),
        generateContentConfig: {
          temperature: params.mode === 'agent' ? 0.2 : 0.4,
        },
      });

      const runner = new Runner({
        appName: APP_NAME,
        agent,
        sessionService: this.sessionService,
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
            maxLlmCalls: Math.max(8, params.maxSteps + 4),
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

      return { usage, steps, truncatedHistory: trimmed.truncated };
    } catch (error) {
      if (params.signal.aborted) throw new ProviderError('cancelled', 'The request was cancelled.');
      throw error instanceof ProviderError ? error : normalizeProviderError(error, { providerName: params.provider.displayName });
    } finally {
      await this.sessionService
        .deleteSession({ appName: APP_NAME, userId: USER_ID, sessionId })
        .catch(() => undefined);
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

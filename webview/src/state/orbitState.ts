import type {
  AgentStatus,
  ApprovalMode,
  Conversation,
  ConversationSummary,
  ExecutionView,
  HostEvent,
  MemoryFact,
  QuestionRequest,
  PublicConfig,
  PublicState,
  RagView,
  SkillView,
  WorkspaceInfo,
} from '@shared/protocol';
import { emptyConfig } from '@shared/protocol';
import { defaultModelFor } from '@/lib/utils';

export type SettingsTab = 'providers' | 'models' | 'defaults' | 'marketplace' | 'data' | 'execution' | 'retrieval';
export type ToastLevel = 'info' | 'success' | 'warning' | 'error';

export interface ToastItem {
  id: string;
  level: ToastLevel;
  message: string;
}

export interface OrbitUiState {
  ready: boolean;
  config: PublicConfig;
  conversation: Conversation | null;
  conversations: ConversationSummary[];
  memoryFacts: MemoryFact[];
  skills: SkillView[];
  workspace: WorkspaceInfo | null;
  approvalMode: ApprovalMode;
  running: boolean;
  pendingApproval: PublicState['pendingApproval'];
  pendingQuestion: QuestionRequest | null;
  status: AgentStatus;
  version: string;
  execution: ExecutionView | null;
  sandbox: PublicState['sandbox'] | null;
  rag: RagView | null;
  selectedModelId?: string;
  settingsOpen: boolean;
  settingsTab: SettingsTab;
  historyOpen: boolean;
  modelPickerOpen: boolean;
  toasts: ToastItem[];
  focusSignal: number;
}

export type OrbitAction =
  | { type: 'hydrate'; state: PublicState }
  | { type: 'host'; event: HostEvent }
  | { type: 'settings'; open: boolean; tab?: SettingsTab }
  | { type: 'settingsTab'; tab: SettingsTab }
  | { type: 'history'; open: boolean }
  | { type: 'modelPicker'; open: boolean }
  | { type: 'selectModel'; modelId: string }
  | { type: 'toast'; level: ToastLevel; message: string }
  | { type: 'dismissToast'; id: string }
  | { type: 'focusComposer' };

let toastCounter = 0;

export function initialState(): OrbitUiState {
  return {
    ready: false,
    config: { providers: [], models: [], defaults: {}, recentModelIds: [] },
    conversation: null,
    conversations: [],
    memoryFacts: [],
    skills: [],
    workspace: null,
    approvalMode: 'ask',
    running: false,
    pendingApproval: null,
    pendingQuestion: null,
    status: { phase: 'idle', label: 'Ready' },
    version: '',
    execution: null,
    sandbox: null,
    rag: null,
    selectedModelId: undefined,
    settingsOpen: false,
    settingsTab: 'providers',
    historyOpen: false,
    modelPickerOpen: false,
    toasts: [],
    focusSignal: 0,
  };
}

function withToasts(state: OrbitUiState, toasts: ToastItem[]): ToastItem[] {
  return toasts.slice(-4);
}

function statusIsActive(status: AgentStatus): boolean {
  return ['thinking', 'streaming', 'tool', 'awaiting-approval', 'cancelling'].includes(status.phase);
}

function selectedAfterState(
  state: OrbitUiState,
  config: PublicConfig,
  conversation: Conversation | null,
): string | undefined {
  if (conversation?.modelId && config.models.some((model) => model.id === conversation.modelId)) {
    return conversation.modelId;
  }
  if (state.selectedModelId && config.models.some((model) => model.id === state.selectedModelId)) {
    return state.selectedModelId;
  }
  return defaultModelFor(config, conversation?.mode ?? 'agent')?.id;
}

function updateConversation(
  state: OrbitUiState,
  update: (conversation: Conversation) => Conversation,
): OrbitUiState {
  if (!state.conversation) return state;
  return { ...state, conversation: update(state.conversation) };
}

function applyHost(state: OrbitUiState, event: HostEvent): OrbitUiState {
  switch (event.type) {
    case 'state': {
      const { state: next } = event;
      return {
        ...state,
        ready: true,
        config: next.config,
        conversation: next.conversation,
        conversations: next.conversations,
        memoryFacts: next.memoryFacts,
        skills: next.skills ?? [],
        workspace: next.workspace,
        approvalMode: next.approvalMode,
        running: next.running,
        pendingApproval: next.pendingApproval,
        pendingQuestion: next.pendingQuestion,
        status: next.status,
        version: next.version,
        execution: next.execution ?? null,
        sandbox: next.sandbox ?? null,
        rag: next.rag ?? null,
        selectedModelId: selectedAfterState(state, next.config, next.conversation),
      };
    }
    case 'conversation':
      return {
        ...state,
        conversation: event.conversation,
        selectedModelId: selectedAfterState(state, state.config, event.conversation),
      };
    case 'conversations':
      return { ...state, conversations: event.conversations };
    case 'execution':
      return { ...state, execution: event.execution };
    case 'rag':
      return { ...state, rag: event.rag };
    case 'changes':
      return state.conversation?.id === event.conversationId
        ? updateConversation(state, (conversation) => ({ ...conversation, changes: event.changes }))
        : state;
    case 'assistantStart': {
      if (!state.conversation || state.conversation.id !== event.conversationId) return state;
      if (state.conversation.messages.some((message) => message.id === event.messageId)) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: [
          ...conversation.messages,
          {
            id: event.messageId,
            role: 'assistant',
            text: '',
            createdAt: Date.now(),
            streaming: true,
            toolCalls: [],
            reasoningBlocks: [],
            textSegments: [],
            timeline: [],
          },
        ],
      }));
    }
    case 'stream': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) => {
          if (message.id !== event.messageId) return message;
          const segments = [...(message.textSegments ?? [])];
          const index = segments.findIndex((segment) => segment.id === event.segmentId);
          if (index >= 0) segments[index] = { ...segments[index], text: `${segments[index].text}${event.delta}` };
          else {
            segments.push({ id: event.segmentId, text: event.delta });
            return {
              ...message,
              text: `${message.text}${event.delta}`,
              streaming: true,
              textSegments: segments,
              timeline: [...(message.timeline ?? []), { kind: 'text' as const, refId: event.segmentId }],
            };
          }
          return { ...message, text: `${message.text}${event.delta}`, streaming: true, textSegments: segments };
        }),
      }));
    }
    case 'reasoning': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) => {
          if (message.id !== event.messageId) return message;
          const blocks = [...(message.reasoningBlocks ?? [])];
          const index = blocks.findIndex((block) => block.id === event.blockId);
          if (index >= 0) {
            blocks[index] = { ...blocks[index], text: `${blocks[index].text}${event.delta}` };
          } else {
            blocks.push({
              id: event.blockId,
              text: event.delta,
              startedAt: Date.now(),
            });
            return {
              ...message,
              reasoning: `${message.reasoning ?? ''}${event.delta}`,
              reasoningBlocks: blocks,
              timeline: [...(message.timeline ?? []), { kind: 'reasoning' as const, refId: event.blockId }],
            };
          }
          return {
            ...message,
            reasoning: `${message.reasoning ?? ''}${event.delta}`,
            reasoningBlocks: blocks,
          };
        }),
      }));
    }
    case 'reasoningEnd': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) =>
          message.id === event.messageId
            ? {
                ...message,
                reasoningBlocks: (message.reasoningBlocks ?? []).map((block) =>
                  block.id === event.blockId && !block.endedAt ? { ...block, endedAt: Date.now() } : block,
                ),
              }
            : message,
        ),
      }));
    }
    case 'todos': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({ ...conversation, todos: event.todos }));
    }
    case 'question':
      return {
        ...state,
        pendingQuestion: event.request,
        status: { phase: 'awaiting-approval', label: 'Question', detail: event.request.questions[0]?.title },
      };
    case 'questionResolved':
      return {
        ...state,
        pendingQuestion: state.pendingQuestion?.id === event.questionId ? null : state.pendingQuestion,
      };
    case 'toolUpdate': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) => {
          if (message.id !== event.messageId) return message;
          const tools = [...(message.toolCalls ?? [])];
          const index = tools.findIndex((tool) => tool.id === event.tool.id);
          if (index >= 0) {
            tools[index] = event.tool;
            return { ...message, toolCalls: tools };
          }
          tools.push(event.tool);
          return {
            ...message,
            toolCalls: tools,
            timeline: [...(message.timeline ?? []), { kind: 'tool' as const, refId: event.tool.id }],
          };
        }),
      }));
    }
    case 'plan':
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({ ...conversation, plan: event.plan }));
    case 'status':
      return { ...state, status: event.status, running: statusIsActive(event.status) };
    case 'approval':
      return {
        ...state,
        pendingApproval: event.request,
        status: {
          phase: 'awaiting-approval',
          label: 'Waiting for approval',
          detail: event.request.title,
        },
      };
    case 'approvalResolved':
      return {
        ...state,
        pendingApproval:
          state.pendingApproval?.id === event.approvalId ? null : state.pendingApproval,
      };
    case 'usage': {
      if (state.conversation?.id !== event.conversationId) return state;
      return updateConversation(state, (conversation) => ({
        ...conversation,
        messages: conversation.messages.map((message) =>
          message.id === event.messageId ? { ...message, usage: event.usage } : message,
        ),
      }));
    }
    case 'error': {
      const next = { ...state, pendingApproval: null };
      if (!event.messageId || !state.conversation) return next;
      return {
        ...next,
        conversation: {
          ...state.conversation,
          messages: state.conversation.messages.map((message) =>
            message.id === event.messageId
              ? { ...message, error: event.error, streaming: false }
              : message,
          ),
        },
      };
    }
    case 'runEnd':
      return {
        ...state,
        conversation: event.conversation,
        running: false,
        pendingApproval: null,
        selectedModelId: selectedAfterState(state, state.config, event.conversation),
        status:
          state.status.phase === 'error'
            ? state.status
            : { phase: 'idle', label: 'Ready' },
      };
    case 'toast':
      return {
        ...state,
        toasts: withToasts(state, [
          ...state.toasts,
          { id: `toast-${(toastCounter += 1)}`, level: event.level, message: event.message },
        ]),
      };
    case 'openSettings':
      return {
        ...state,
        settingsOpen: true,
        settingsTab: event.tab ?? 'providers',
        historyOpen: false,
      };
    case 'openModelPicker':
      return { ...state, modelPickerOpen: true };
    case 'focusComposer':
      return { ...state, focusSignal: state.focusSignal + 1 };
    case 'configChanged':
      return {
        ...state,
        config: event.config,
        selectedModelId: selectedAfterState(state, event.config, state.conversation),
      };
    default:
      return state;
  }
}

export function reducer(state: OrbitUiState, action: OrbitAction): OrbitUiState {
  switch (action.type) {
    case 'hydrate':
      return applyHost(state, { type: 'state', state: action.state });
    case 'host':
      return applyHost(state, action.event);
    case 'settings':
      return {
        ...state,
        settingsOpen: action.open,
        settingsTab: action.tab ?? state.settingsTab,
        modelPickerOpen: false,
      };
    case 'settingsTab':
      return { ...state, settingsTab: action.tab };
    case 'history':
      return { ...state, historyOpen: action.open };
    case 'modelPicker':
      return { ...state, modelPickerOpen: action.open };
    case 'selectModel':
      return { ...state, selectedModelId: action.modelId, modelPickerOpen: false };
    case 'toast':
      return {
        ...state,
        toasts: withToasts(state, [
          ...state.toasts,
          { id: `toast-${(toastCounter += 1)}`, level: action.level, message: action.message },
        ]),
      };
    case 'dismissToast':
      return { ...state, toasts: state.toasts.filter((toast) => toast.id !== action.id) };
    case 'focusComposer':
      return { ...state, focusSignal: state.focusSignal + 1 };
    default:
      return state;
  }
}

export function emptyPublicConfig(): PublicConfig {
  return {
    providers: [],
    models: [],
    defaults: {},
    recentModelIds: [],
  };
}

export { emptyConfig };

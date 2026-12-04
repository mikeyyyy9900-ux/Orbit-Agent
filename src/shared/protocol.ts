/**
 * Shared protocol types for the Orbit Agent extension host and webview.
 * This file must stay dependency-free so it can be imported by both bundles.
 */

export const CONFIG_SCHEMA_VERSION = 1;
export const APP_NAME = 'orbit-agent';
export const USER_ID = 'local-user';

export type Mode = 'ask' | 'plan' | 'agent';
export type ApprovalMode = 'ask' | 'review' | 'trusted';
export type TriState = 'supported' | 'unsupported' | 'unknown';
export type ProviderProtocol = 'openai-chat-completions';
export type ProviderType = 'openrouter' | 'nvidia' | 'openai' | 'custom' | 'self-hosted';
export type AuthType = 'bearer' | 'api-key-header' | 'none';
export type MetadataSource = 'manual' | 'provider-discovery' | 'verified-test';
export type RiskLevel = 'safe' | 'network' | 'install' | 'destructive' | 'git-history' | 'credentials';

export type CapabilityKey =
  | 'textInput'
  | 'textOutput'
  | 'visionInput'
  | 'audioInput'
  | 'audioOutput'
  | 'videoInput'
  | 'toolCalling'
  | 'streaming'
  | 'jsonMode'
  | 'reasoningControls'
  | 'promptCaching'
  | 'embeddings';

export type Capabilities = Record<CapabilityKey, TriState>;

export const CAPABILITY_KEYS: CapabilityKey[] = [
  'textInput',
  'textOutput',
  'visionInput',
  'audioInput',
  'audioOutput',
  'videoInput',
  'toolCalling',
  'streaming',
  'jsonMode',
  'reasoningControls',
  'promptCaching',
  'embeddings',
];

export const CAPABILITY_LABELS: Record<CapabilityKey, { label: string; hint: string }> = {
  textInput: { label: 'Text input', hint: 'Accepts text prompts.' },
  textOutput: { label: 'Text output', hint: 'Returns text responses.' },
  visionInput: { label: 'Vision input', hint: 'Accepts images in prompts.' },
  audioInput: { label: 'Audio input', hint: 'Accepts audio attachments.' },
  audioOutput: { label: 'Audio output', hint: 'Returns spoken audio.' },
  videoInput: { label: 'Video input', hint: 'Accepts video attachments.' },
  toolCalling: { label: 'Tool calling', hint: 'Returns structured function calls.' },
  streaming: { label: 'Streaming', hint: 'Streams tokens incrementally.' },
  jsonMode: { label: 'JSON mode', hint: 'Supports structured JSON output.' },
  reasoningControls: { label: 'Reasoning', hint: 'Supports reasoning effort controls.' },
  promptCaching: { label: 'Prompt caching', hint: 'Caches repeated prompt prefixes.' },
  embeddings: { label: 'Embeddings', hint: 'Produces embedding vectors.' },
};

export const DEFAULT_CAPABILITIES: Capabilities = {
  textInput: 'supported',
  textOutput: 'supported',
  visionInput: 'unknown',
  audioInput: 'unsupported',
  audioOutput: 'unsupported',
  videoInput: 'unknown',
  toolCalling: 'unknown',
  streaming: 'supported',
  jsonMode: 'unknown',
  reasoningControls: 'unknown',
  promptCaching: 'unknown',
  embeddings: 'unsupported',
};

export interface TestSummary {
  at: number;
  ok: boolean;
  latencyMs?: number;
  message?: string;
  category?: string;
  protocol?: ProviderProtocol;
  modelId?: string;
}

export interface ProviderCachingConfig {
  support?: TriState;
  /** Provider-native mechanism, not a local cache. */
  strategy?: 'automatic-prefix' | 'explicit' | 'none' | 'unknown';
  includeStreamUsage?: boolean;
  promptCacheKey?: boolean;
  minCacheableTokens?: number;
  ttlSeconds?: number;
}

export interface ProviderProfile {
  id: string;
  displayName: string;
  providerType: ProviderType;
  protocol: ProviderProtocol;
  baseUrl: string;
  authType: AuthType;
  secretRef: string;
  customHeaderNames: string[];
  enabled: boolean;
  createdAt: number;
  updatedAt: number;
  lastTest?: TestSummary;
  caching?: ProviderCachingConfig;
}

export interface RateLimits {
  rpm?: number;
  tpm?: number;
  dailyRequests?: number;
  dailyTokens?: number;
}

export interface ModelPricing {
  inputPerMillion?: number;
  outputPerMillion?: number;
  cachedInputPerMillion?: number;
  currency?: string;
}

export interface ModelDefinition {
  id: string;
  providerId: string;
  displayName: string;
  remoteModelId: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  maxInputTokens?: number;
  capabilities: Capabilities;
  rateLimits?: RateLimits;
  pricing?: ModelPricing;
  enabled: boolean;
  favourite: boolean;
  metadataSource: MetadataSource;
  /** Explicit model-level prompt caching support; unknown is never shown as confirmed. */
  promptCaching?: TriState;
  createdAt: number;
  updatedAt: number;
  lastTest?: TestSummary;
}

export interface ModeDefaults {
  askModelId?: string;
  planModelId?: string;
  agentModelId?: string;
}

export interface OrbitConfig {
  schemaVersion: number;
  providers: ProviderProfile[];
  models: ModelDefinition[];
  defaults: ModeDefaults;
  recentModelIds: string[];
  createdAt: number;
  updatedAt: number;
}

export interface PublicProvider extends ProviderProfile {
  hasApiKey: boolean;
  hasCustomHeaders: boolean;
}

export interface PublicConfig {
  providers: PublicProvider[];
  models: ModelDefinition[];
  defaults: ModeDefaults;
  recentModelIds: string[];
}

export type AttachmentKind =
  | 'file'
  | 'selection'
  | 'active-file'
  | 'open-tabs'
  | 'folder'
  | 'image'
  | 'diagnostics';

export interface ContextAttachment {
  id: string;
  kind: AttachmentKind;
  label: string;
  detail?: string;
  path?: string;
  languageId?: string;
  content?: string;
  dataUrl?: string;
  mimeType?: string;
  truncated?: boolean;
  estimatedTokens?: number;
}

export type ToolCallStatus =
  | 'pending'
  | 'awaiting-approval'
  | 'running'
  | 'done'
  | 'error'
  | 'rejected'
  | 'cancelled';

export interface ToolCallView {
  id: string;
  name: string;
  label: string;
  status: ToolCallStatus;
  summary?: string;
  detail?: string;
  diff?: string;
  path?: string;
  args?: Record<string, unknown>;
  startedAt?: number;
  endedAt?: number;
  approvalId?: string;
}

export interface ReasoningBlock {
  id: string;
  text: string;
  startedAt: number;
  endedAt?: number;
}

export interface TextSegment {
  id: string;
  text: string;
}

/**
 * One step in the assistant turn, recorded in the order the model produced it.
 * `refId` points into reasoningBlocks / textSegments / toolCalls. Without this,
 * the three arrays can only be rendered grouped by kind, which destroys the
 * think → say → act chronology of an agent run.
 */
export interface TimelineEntry {
  kind: 'reasoning' | 'text' | 'tool';
  refId: string;
}

export interface TodoItem {
  id: string;
  content: string;
  status: 'pending' | 'in_progress' | 'completed';
  activeForm?: string;
}

export interface QuestionOption {
  id: string;
  label: string;
  description?: string;
}

export interface QuestionConfig {
  id: string;
  title: string;
  description?: string;
  options?: QuestionOption[];
  allowText?: boolean;
  multiSelect?: boolean;
  allowSkip?: boolean;
}

export type QuestionAnswer =
  | { kind: 'select'; questionId: string; selectedIds: string[]; text?: string }
  | { kind: 'text'; questionId: string; text: string }
  | { kind: 'skip'; questionId: string };

export interface QuestionRequest {
  id: string;
  questions: QuestionConfig[];
  createdAt: number;
}

export type PlanStepStatus = 'pending' | 'in_progress' | 'done';

export interface PlanStep {
  id: string;
  title: string;
  status: PlanStepStatus;
}

export type UsageSource = 'reported' | 'estimated' | 'partial' | 'unavailable';
export type CacheStatus = 'hit' | 'write' | 'miss' | 'unsupported' | 'unknown';
export type RequestCompletionStatus = 'completed' | 'partial' | 'aborted' | 'failed';

export interface TokenUsage {
  inputTokens?: number;
  outputTokens?: number;
  totalTokens?: number;
  estimated?: boolean;
  /** Normalized provider accounting. */
  source?: UsageSource;
  requestId?: string;
  providerId?: string;
  modelId?: string;
  cachedInputTokens?: number;
  uncachedInputTokens?: number;
  cacheCreationTokens?: number;
  reasoningTokens?: number;
  contextWindowTokens?: number;
  contextUtilization?: number;
  cacheStatus?: CacheStatus;
  completionStatus?: RequestCompletionStatus;
  /** Sanitized raw provider metadata for diagnostics; never contains keys. */
  raw?: Record<string, unknown>;
}

export interface ChatMessage {
  id: string;
  role: 'user' | 'assistant';
  text: string;
  createdAt: number;
  mode?: Mode;
  modelLabel?: string;
  attachments?: ContextAttachment[];
  toolCalls?: ToolCallView[];
  reasoning?: string;
  reasoningBlocks?: ReasoningBlock[];
  textSegments?: TextSegment[];
  timeline?: TimelineEntry[];
  usage?: TokenUsage;
  error?: AgentErrorView;
  streaming?: boolean;
}

export interface ChangeView {
  path: string;
  kind: 'created' | 'modified' | 'deleted';
  addedLines: number;
  removedLines: number;
  agentOwned: boolean;
  taskId?: string;
  verificationStatus?: 'unverified' | 'passed' | 'failed';
}

export interface ExecutionView {
  executionId: string;
  conversationId: string;
  taskId: string;
  state: string;
  modelId?: string;
  providerId?: string;
  startedAt: number;
  updatedAt: number;
  durationMs?: number;
  toolCallCount: number;
  recoveryAttempts: number;
  resumable: boolean;
  verification?: { passed: number; failed: number; unverified: number };
}

export interface Conversation {
  id: string;
  title: string;
  createdAt: number;
  updatedAt: number;
  mode: Mode;
  modelId?: string;
  messages: ChatMessage[];
  plan?: PlanStep[];
  todos?: TodoItem[];
  changes?: ChangeView[];
}

export interface ConversationSummary {
  id: string;
  title: string;
  updatedAt: number;
  messageCount: number;
}

export interface AgentErrorView {
  code: string;
  title: string;
  message: string;
  detail?: string;
  retryable?: boolean;
  status?: number;
}

export interface ApprovalRequest {
  id: string;
  kind: 'edit' | 'command';
  title: string;
  description: string;
  path?: string;
  diff?: string;
  command?: string;
  args?: string[];
  cwd?: string;
  risk?: RiskLevel;
  reason?: string;
  /** Tool that requested approval, when known (e.g. skill `allowed-tools`). */
  tool?: string;
  createdAt: number;
  /** Stable binding to the exact action approved; invalidated if anything changes. */
  functionCallId?: string;
  executionId?: string;
  workspaceRoot?: string;
  /** sha256 of canonical normalized args (resolved path, command array, diff). */
  argsFingerprint?: string;
  /** sha256 of the proposed diff. */
  diffHash?: string;
  /** Approval expires; stale approvals must be re-requested. */
  expiresAt?: number;
}

export interface MemoryFact {
  id: string;
  text: string;
  createdAt: number;
  workspaceRoot?: string;
}

export interface AgentStatus {
  phase: 'idle' | 'thinking' | 'streaming' | 'tool' | 'awaiting-approval' | 'cancelling' | 'done' | 'error';
  label: string;
  detail?: string;
  startedAt?: number;
}

export interface WorkspaceInfo {
  name: string;
  root?: string;
  trusted: boolean;
  restrictedMode: boolean;
  isRemote: boolean;
  platform: string;
}

export interface SandboxView {
  backend: 'windows-appcontainer' | 'macos-seatbelt' | 'linux-bwrap' | 'unsandboxed';
  label: string;
  mode: 'auto' | 'required' | 'off';
  available: boolean;
  active: boolean;
  network: 'deny' | 'allow' | 'unrestricted';
  workspaceWritable: boolean;
  reason?: string;
  warnings: string[];
}

export type RagEmbeddingBackendView = 'none' | 'openai-compatible' | 'ollama';

export interface RagSettingsView {
  enabled: boolean;
  autoIndex: boolean;
  autoInject: boolean;
  respectGitignore: boolean;
  maxFileBytes: number;
  maxFiles: number;
  topK: number;
  tokenBudget: number;
  embeddingBackend: RagEmbeddingBackendView;
  embeddingProviderId?: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface RagView {
  enabled: boolean;
  state: 'disabled' | 'idle' | 'indexing' | 'ready' | 'error';
  root?: string;
  files: number;
  chunks: number;
  embeddedChunks: number;
  storage: 'sqlite' | 'json' | 'unavailable';
  embeddingBackend: RagEmbeddingBackendView;
  embeddingModel?: string;
  embeddingDimensions?: number;
  semanticReady: boolean;
  lastIndexedAt?: number;
  lastIndexDurationMs?: number;
  lastError?: string;
  warning?: string;
  progress?: { phase: 'scanning' | 'reading' | 'embedding' | 'cleaning'; processed: number; total: number };
  settings: RagSettingsView;
}

export interface PublicState {
  config: PublicConfig;
  conversation: Conversation | null;
  conversations: ConversationSummary[];
  workspace: WorkspaceInfo;
  approvalMode: ApprovalMode;
  running: boolean;
  pendingApproval: ApprovalRequest | null;
  pendingQuestion: QuestionRequest | null;
  status: AgentStatus;
  version: string;
  hasAnyProvider: boolean;
  ready: boolean;
  memoryFacts: MemoryFact[];
  skills: SkillView[];
  execution?: ExecutionView | null;
  sandbox?: SandboxView | null;
  rag?: RagView | null;
}

export interface SkillView {
  name: string;
  commandName: string;
  description: string;
  source: 'global' | 'workspace' | 'user' | 'custom' | 'plugin' | 'marketplace' | 'synced' | 'mcp' | 'bundled';
  trusted: boolean;
  active: boolean;
  directory: string;
  argumentHint?: string;
  disableModelInvocation: boolean;
  userInvocable: boolean;
  context?: 'fork';
  model?: string;
  effort?: string;
  background: boolean;
  paths: string[];
  allowedTools: string[];
  disallowedTools: string[];
}

export interface PluginView {
  name: string;
  version: string;
  compatible: boolean;
  types: string[];
  directory: string;
  marketplace?: string;
}

export interface LearningView {
  id: string;
  category: string;
  tool?: string;
  code?: string;
  signature: string;
  rule: string;
  severity: 'info' | 'warning' | 'critical';
  count: number;
  firstSeen: number;
  lastSeen: number;
  workspaceRoot?: string;
  examples: Array<{ at: number; summary: string }>;
}

export interface MarketplaceSkillView {
  name: string;
  description?: string;
  version?: string;
  source?: unknown;
}
export interface MarketplacePluginView {
  name: string;
  source: unknown;
  description?: string;
  version?: string;
  type?: string[];
}
export interface MarketplaceView {
  name: string;
  description?: string;
  owner?: { name?: string; email?: string; url?: string };
  sourceRoot: string;
  skills: MarketplaceSkillView[];
  plugins: MarketplacePluginView[];
}

export interface McpServerView {
  name: string;
  status: 'disabled' | 'untrusted' | 'connected' | 'error' | 'disconnected';
  error?: string;
  toolCount: number;
  skillCount?: number;
  transport: 'stdio' | 'http';
}

export interface ModelDiagnosticsView {
  modelId: string;
  providerId: string;
  connectionStatus: 'ok' | 'error' | 'unknown';
  latencyMs?: number;
  lastSuccessfulRequest?: number;
  errorCategory?: string;
  rateLimited?: boolean;
  streamingHealthy?: boolean;
  toolCallHealthy?: boolean;
  contextWindowTokens: number;
  maxOutputTokens: number;
}

export interface RemoteModel {
  id: string;
  displayName: string;
  contextWindowTokens?: number;
  maxOutputTokens?: number;
  capabilities?: Partial<Capabilities>;
  pricing?: ModelPricing;
  ownedBy?: string;
}

export interface ProviderTestResult {
  ok: boolean;
  category?: string;
  message: string;
  latencyMs?: number;
  status?: number;
  modelCount?: number;
  at: number;
}

export interface ModelTestResult {
  ok: boolean;
  category?: string;
  message: string;
  latencyMs?: number;
  status?: number;
  text?: string;
  usage?: TokenUsage;
  at: number;
}

export interface DiscoveryResult {
  ok: boolean;
  message: string;
  models: RemoteModel[];
  at: number;
}

export interface ProviderDraft {
  id?: string;
  displayName: string;
  providerType: ProviderType;
  baseUrl: string;
  authType: AuthType;
  apiKey?: string;
  customHeaders?: Array<{ name: string; value: string }>;
  enabled: boolean;
  protocol?: ProviderProtocol;
}

export interface ModelDraft {
  id?: string;
  providerId: string;
  displayName: string;
  remoteModelId: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  capabilities: Capabilities;
  enabled: boolean;
  favourite: boolean;
  pricing?: ModelPricing;
}

export interface SubmitParams {
  text: string;
  mode: Mode;
  modelId?: string;
  attachments: ContextAttachment[];
  /** Keep the approved plan visible and in context while executing it. */
  keepPlan?: boolean;
}

export type RpcMethod =
  | 'ready'
  | 'getState'
  | 'newConversation'
  | 'loadConversation'
  | 'deleteConversation'
  | 'renameConversation'
  | 'branchConversation'
  | 'submit'
  | 'submitBackground'
  | 'pause'
  | 'resume'
  | 'listResumable'
  | 'getExecution'
  | 'cancel'
  | 'approve'
  | 'saveProvider'
  | 'deleteProvider'
  | 'testProvider'
  | 'discoverModels'
  | 'saveModel'
  | 'deleteModel'
  | 'cloneModel'
  | 'testModel'
  | 'getModelDiagnostics'
  | 'runModelDiagnostics'
  | 'setDefaults'
  | 'toggleFavourite'
  | 'setApprovalMode'
  | 'pickContext'
  | 'openFile'
  | 'openDiff'
  | 'openChangeDiff'
  | 'revertChange'
  | 'revertExecutionChanges'
  | 'listSkills'
  | 'setSkillActive'
  | 'reloadSkills'
  | 'syncClaudeAiSkills'
  | 'listPlugins'
  | 'reloadPlugins'
  | 'contextSnapshot'
  | 'environmentHealthSnapshot'
  | 'scanEnvironmentHealth'
  | 'applyEnvironmentRepair'
  | 'dismissEnvironmentIssue'
  | 'clearEnvironmentHealth'
  | 'listLearnings'
  | 'forgetLearning'
  | 'clearLearnings'
  | 'learningCenterSnapshot'
  | 'selfLearningRetrieve'
  | 'selfLearningRemember'
  | 'selfLearningUpdate'
  | 'selfLearningDelete'
  | 'selfLearningClearProject'
  | 'selfLearningClearAll'
  | 'selfLearningConsolidate'
  | 'selfLearningQuarantine'
  | 'selfLearningRelease'
  | 'selfLearningResolveConflict'
  | 'selfLearningRestoreVersion'
  | 'selfLearningExtractProject'
  | 'listMarketplace'
  | 'previewMarketplace'
  | 'addMarketplace'
  | 'removeMarketplace'
  | 'installMarketplace'
  | 'uninstallSkill'
  | 'uninstallPlugin'
  | 'listMcpServers'
  | 'reloadMcpServers'
  | 'exportConfig'
  | 'importConfig'
  | 'clearData'
  | 'showToast'
  | 'openSettings'
  | 'openExternal'
  | 'openInEditor'
  | 'listMemory'
  | 'deleteMemory'
  | 'answerQuestion'
  | 'approvePlan'
  | 'copyText'
  | 'getRagState'
  | 'reindexRag'
  | 'clearRagIndex'
  | 'updateRagSettings';

export interface RpcRequest {
  type: 'rpc';
  id: string;
  method: RpcMethod;
  params?: unknown;
}

export interface RpcResponse {
  type: 'rpcResponse';
  id: string;
  result?: unknown;
  error?: { message: string; code?: string };
}

export interface WebviewReadyMessage {
  type: 'ready';
}

export type WebviewMessage = RpcRequest | WebviewReadyMessage;

export type HostEvent =
  | { type: 'state'; state: PublicState }
  | { type: 'conversation'; conversation: Conversation | null }
  | { type: 'conversations'; conversations: ConversationSummary[] }
  | { type: 'assistantStart'; messageId: string; conversationId: string }
  | { type: 'stream'; conversationId: string; messageId: string; segmentId: string; delta: string }
  | { type: 'reasoning'; conversationId: string; messageId: string; delta: string; blockId: string }
  | { type: 'reasoningEnd'; conversationId: string; messageId: string; blockId: string }
  | { type: 'todos'; conversationId: string; todos: TodoItem[] }
  | { type: 'question'; request: QuestionRequest }
  | { type: 'questionResolved'; questionId: string }
  | { type: 'toolUpdate'; conversationId: string; messageId: string; tool: ToolCallView }
  | { type: 'plan'; conversationId: string; plan: PlanStep[] }
  | { type: 'status'; status: AgentStatus }
  | { type: 'approval'; request: ApprovalRequest }
  | { type: 'approvalResolved'; approvalId: string; approved: boolean }
  | { type: 'usage'; conversationId: string; messageId: string; usage: TokenUsage }
  | { type: 'error'; conversationId?: string; messageId?: string; error: AgentErrorView }
  | { type: 'runEnd'; conversationId: string; conversation: Conversation }
  | { type: 'execution'; execution: ExecutionView | null }
  | { type: 'rag'; rag: RagView | null }
  | { type: 'changes'; conversationId: string; changes: ChangeView[] }
  | { type: 'toast'; level: 'info' | 'success' | 'warning' | 'error'; message: string }
  | { type: 'openSettings'; tab?: 'providers' | 'models' | 'defaults' | 'marketplace' | 'data' | 'execution' | 'retrieval' }
  | { type: 'openModelPicker' }
  | { type: 'focusComposer' }
  | { type: 'configChanged'; config: PublicConfig };

export type HostMessage = HostEvent | RpcResponse;

export const PROVIDER_TYPE_LABELS: Record<ProviderType, string> = {
  openrouter: 'OpenRouter',
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  custom: 'Custom endpoint',
  'self-hosted': 'Self-hosted',
};

export const MODE_LABELS: Record<Mode, string> = {
  ask: 'Ask',
  plan: 'Plan',
  agent: 'Agent',
};

export const MODE_HINTS: Record<Mode, string> = {
  ask: 'Answer questions and explain code without changing files.',
  plan: 'Inspect the workspace and produce a step-by-step plan.',
  agent: 'Work the task end to end with tools and approvals.',
};

export function modelLabel(model: ModelDefinition | undefined, provider: ProviderProfile | undefined): string {
  if (!model) return 'No model selected';
  return provider ? `${model.displayName} · ${provider.displayName}` : model.displayName;
}

export function defaultCapabilities(): Capabilities {
  return { ...DEFAULT_CAPABILITIES };
}

export function emptyConfig(): OrbitConfig {
  const now = Date.now();
  return {
    schemaVersion: CONFIG_SCHEMA_VERSION,
    providers: [],
    models: [],
    defaults: {},
    recentModelIds: [],
    createdAt: now,
    updatedAt: now,
  };
}

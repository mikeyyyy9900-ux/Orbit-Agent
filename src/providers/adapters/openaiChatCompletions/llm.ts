import { BaseLlm, type LlmRequest, type LlmResponse } from '@google/adk';
import type { GenerateContentResponseUsageMetadata } from '@google/genai';
import type { ModelDefinition, ProviderProfile, TokenUsage } from '../../../shared/protocol';
import { OrbitError, ProviderError, normalizeProviderError } from '../../../shared/errors';
import { normalizeProviderUsage } from '../../../application/contextAccounting/usageNormalizer';
import type { PromptCacheCapability } from '../../../application/contextAccounting/types';
import { transientBackoffMs } from '../../../application/execution/recovery/RecoveryService';
import { buildChatBody, parseToolArguments, type ChatCompletionBody, type OpenAiMessage } from './convert';
import { extractDelta, parseSseStream } from './sse';

export interface OpenAiLlmOptions {
  provider: ProviderProfile;
  model: ModelDefinition;
  apiKey?: string;
  headers?: Record<string, string>;
  onReasoning?: (delta: string) => void;
  onUsage?: (usage: TokenUsage) => void;
  onWarnings?: (warnings: string[]) => void;
  fetchImpl?: typeof fetch;
  /** Provider-native prompt cache capability. No local fake cache is implemented. */
  cacheCapability?: PromptCacheCapability;
  /** Stable, non-secret cache key for providers that explicitly support one. */
  promptCacheKey?: string;
  /** Host budget admission, invoked before any network call. */
  canStartRequest?: () => string | undefined;
  /** Per model-request timeout in ms (default 180s). */
  modelTimeoutMs?: number;
  /** Bounded retries for transient provider/network failures (default 2). */
  maxRetries?: number;
  /** Retry accounting hook; called once per retry, not per first attempt. */
  onRetry?: (attempt: number, error: unknown) => void;
}

interface AccumulatedToolCall {
  id?: string;
  name: string;
  arguments: string;
}

export class OpenAiChatCompletionsLlm extends BaseLlm {
  private readonly provider: ProviderProfile;
  private readonly definition: ModelDefinition;
  private readonly apiKey?: string;
  private readonly extraHeaders: Record<string, string>;
  private readonly onReasoning?: (delta: string) => void;
  private readonly onUsage?: (usage: TokenUsage) => void;
  private readonly onWarnings?: (warnings: string[]) => void;
  private readonly fetchImpl: typeof fetch;
  private readonly cacheCapability?: PromptCacheCapability;
  private readonly promptCacheKey?: string;
  private readonly canStartRequest?: () => string | undefined;
  private readonly modelTimeoutMs: number;
  private readonly maxRetries: number;
  private readonly onRetry?: (attempt: number, error: unknown) => void;

  constructor(options: OpenAiLlmOptions) {
    super({ model: options.model.remoteModelId });
    this.provider = options.provider;
    this.definition = options.model;
    this.apiKey = options.apiKey;
    this.extraHeaders = options.headers ?? {};
    this.onReasoning = options.onReasoning;
    this.onUsage = options.onUsage;
    this.onWarnings = options.onWarnings;
    this.fetchImpl = options.fetchImpl ?? fetch;
    this.cacheCapability = options.cacheCapability;
    this.promptCacheKey = options.promptCacheKey;
    this.canStartRequest = options.canStartRequest;
    // `0` disables the per-request timeout; the host still enforces the
    // independent run-wide execution deadline.
    this.modelTimeoutMs = options.modelTimeoutMs === 0
      ? 0
      : Number.isFinite(options.modelTimeoutMs) ? Math.max(1, options.modelTimeoutMs!) : 180_000;
    this.maxRetries = Number.isFinite(options.maxRetries) ? Math.max(0, Math.min(10, Math.floor(options.maxRetries!))) : 2;
    this.onRetry = options.onRetry;
  }

  async *generateContentAsync(
    request: LlmRequest,
    stream = false,
    abortSignal?: AbortSignal,
  ): AsyncGenerator<LlmResponse, void, void> {
    const denial = this.canStartRequest?.();
    if (denial) throw new OrbitError('budget-exceeded', denial);
    if (abortSignal?.aborted) throw new ProviderError('cancelled', 'The request was cancelled before it started.');
    const supportsStreaming = this.definition.capabilities.streaming !== 'unsupported';
    const wantsStream = stream && supportsStreaming;
    const requestId = newRequestId();
    const { body, warnings } = buildChatBody(request, this.definition, wantsStream, {
      includeStreamUsage: this.cacheCapability?.includeStreamUsage ?? this.provider.providerType === 'openai',
      promptCacheKey: this.cacheCapability?.promptCacheKey ? this.promptCacheKey : undefined,
    });
    if (warnings.length > 0) this.onWarnings?.(warnings);

    if (!wantsStream) {
      yield await this.generateOnce(body, abortSignal, requestId);
      return;
    }

    try {
      yield* this.streamOnce(body, abortSignal, requestId);
    } catch (error) {
      const normalized = error instanceof ProviderError ? error : normalizeProviderError(error, {
        providerName: this.provider.displayName,
      });
      if (
        normalized.category === 'invalid-request' ||
        (normalized.status === 400 && /stream/i.test(normalized.message))
      ) {
        const fallback = { ...body, stream: false, stream_options: undefined, prompt_cache_key: undefined };
        yield await this.generateOnce(fallback, abortSignal, newRequestId());
        return;
      }
      throw normalized;
    }
  }

  async connect(): Promise<never> {
    throw new ProviderError(
      'unsupported-feature',
      'Live bidirectional connections are not supported by the OpenAI Chat Completions adapter.',
    );
  }

  private async *streamOnce(body: ChatCompletionBody, signal?: AbortSignal, requestId = newRequestId()): AsyncGenerator<LlmResponse, void, void> {
    const response = await this.requestWithRetry(body, signal);
    if (!response.body) {
      throw new ProviderError('malformed-response', 'The provider returned an empty streaming response.');
    }

    const toolCalls = new Map<number, AccumulatedToolCall>();
    let usage: TokenUsage | undefined;
    let lastUsageRaw: Record<string, unknown> | undefined;
    let lastUsageSignature = '';
    const emitUsage = (raw: Record<string, unknown> | undefined, completionStatus: 'completed' | 'partial' | 'aborted' | 'failed') => {
      if (!raw) return;
      const signature = JSON.stringify(raw);
      if (signature === lastUsageSignature && completionStatus !== 'completed') return;
      lastUsageSignature = signature;
      usage = this.normalizeUsage(raw, requestId, completionStatus);
      this.onUsage?.(usage);
    };

    for await (const data of parseSseStream(response.body)) {
      let chunk: Record<string, unknown>;
      try {
        chunk = JSON.parse(data) as Record<string, unknown>;
      } catch {
        throw new ProviderError('malformed-response', 'The provider sent an invalid streaming chunk.', {
          detail: data.slice(0, 500),
        });
      }
      if (chunk.error) {
        const message =
          typeof chunk.error === 'string'
            ? chunk.error
            : ((chunk.error as Record<string, unknown>).message as string | undefined) ?? 'Provider stream error.';
        throw normalizeProviderError(new Error(message), {
          body: typeof chunk.error === 'string' ? chunk.error : JSON.stringify(chunk.error),
          providerName: this.provider.displayName,
          status: typeof chunk.error === 'object' && typeof (chunk.error as Record<string, unknown>).code === 'number'
            ? (chunk.error as Record<string, unknown>).code as number
            : undefined,
        });
      }

      const delta = extractDelta(chunk);
      if (delta.reasoning) this.onReasoning?.(delta.reasoning);
      if (delta.text) {
        yield {
          content: { role: 'model', parts: [{ text: delta.text }] },
          partial: true,
        };
      }
      for (const call of delta.toolCalls ?? []) {
        const existing = toolCalls.get(call.index) ?? { name: '', arguments: '' };
        if (call.id) existing.id = call.id;
        if (call.name) existing.name += call.name;
        if (call.arguments) existing.arguments += call.arguments;
        toolCalls.set(call.index, existing);
      }
      if (delta.usage) {
        lastUsageRaw = {
          prompt_tokens: delta.usage.promptTokens,
          completion_tokens: delta.usage.completionTokens,
          total_tokens: delta.usage.totalTokens,
          prompt_tokens_details: { cached_tokens: delta.usage.cachedInputTokens, cache_creation_input_tokens: delta.usage.cacheCreationTokens, reasoning_tokens: delta.usage.reasoningTokens },
        };
        emitUsage(lastUsageRaw, 'partial');
      }
    }

    const parts = [...toolCalls.entries()]
      .sort(([a], [b]) => a - b)
      .map(([index, call]) => {
        if (!call.name) {
          throw new ProviderError('malformed-response', `The provider returned a tool call without a function name (index ${index}).`);
        }
        return {
          functionCall: {
            id: call.id ?? `call_${index}_${Date.now()}`,
            name: call.name,
            args: parseToolArguments(call.arguments, call.name),
          },
        };
      });

    emitUsage(lastUsageRaw, 'completed');
    if (parts.length > 0) {
      yield {
        content: { role: 'model', parts },
        usageMetadata: toUsageMetadata(usage),
        partial: false,
        turnComplete: true,
      };
      return;
    }

    yield {
      content: { role: 'model', parts: [] },
      partial: false,
      turnComplete: true,
      usageMetadata: toUsageMetadata(usage),
    };
  }

  private async generateOnce(body: ChatCompletionBody, signal?: AbortSignal, requestId = newRequestId()): Promise<LlmResponse> {
    const requestBody = { ...body, stream: false, stream_options: undefined };
    const response = await this.requestWithRetry(requestBody, signal);
    let parsed: Record<string, unknown>;
    try {
      parsed = (await response.json()) as Record<string, unknown>;
    } catch {
      throw new ProviderError('malformed-response', 'The provider returned a non-JSON response.');
    }
    if (parsed.error) {
      const message =
        typeof parsed.error === 'string'
          ? parsed.error
          : ((parsed.error as Record<string, unknown>).message as string | undefined) ?? 'Provider error.';
      throw normalizeProviderError(new Error(message), {
        body: typeof parsed.error === 'string' ? parsed.error : JSON.stringify(parsed.error),
        providerName: this.provider.displayName,
        status: typeof parsed.error === 'object' && typeof (parsed.error as Record<string, unknown>).code === 'number'
          ? (parsed.error as Record<string, unknown>).code as number
          : undefined,
      });
    }

    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    const choice = choices?.[0];
    if (!choice) throw new ProviderError('malformed-response', 'The provider response did not contain a choice.');
    const message = (choice.message ?? {}) as Record<string, unknown>;
    const text = extractMessageText(message.content);
    const rawToolCalls = message.tool_calls as Array<Record<string, unknown>> | undefined;

    const parts: Array<{ text: string } | { functionCall: { id: string; name: string; args: Record<string, unknown> } }> = [];
    if (text) parts.push({ text });
    for (const [index, rawCall] of (rawToolCalls ?? []).entries()) {
      const fn = (rawCall.function ?? {}) as Record<string, unknown>;
      const name = typeof fn.name === 'string' ? fn.name : '';
      if (!name) {
        throw new ProviderError('malformed-response', `The provider returned a tool call without a function name (index ${index}).`);
      }
      const args = parseToolArguments(typeof fn.arguments === 'string' ? fn.arguments : '', name);
      parts.push({
        functionCall: {
          id: typeof rawCall.id === 'string' ? rawCall.id : `call_${index}_${Date.now()}`,
          name,
          args,
        },
      });
    }

    const usage = parsed.usage as Record<string, unknown> | undefined;
    const tokenUsage: TokenUsage | undefined = usage ? this.normalizeUsage(usage, requestId, 'completed') : undefined;
    if (tokenUsage) this.onUsage?.(tokenUsage);

    return {
      content: { role: 'model', parts },
      partial: false,
      turnComplete: true,
      usageMetadata: toUsageMetadata(tokenUsage),
    };
  }

  /** Bounded retry with exponential backoff + jitter for transient provider/network failures. */
  private async requestWithRetry(body: ChatCompletionBody, signal?: AbortSignal): Promise<Response> {
    let attempt = 0;
    // eslint-disable-next-line no-constant-condition
    while (true) {
      // Host budget admission applies per attempt, not just the first.
      const denial = this.canStartRequest?.();
      if (denial) throw new OrbitError('budget-exceeded', denial);
      try {
        return await this.request(body, signal);
      } catch (error) {
        if (signal?.aborted) throw error; // never retry cancellation
        const retryable = error instanceof ProviderError ? error.retryable : false;
        if (!retryable || attempt >= this.maxRetries) throw error;
        attempt += 1;
        this.onRetry?.(attempt, error);
        await sleepWithJitter(transientBackoffMs(attempt), signal);
      }
    }
  }

  private async request(body: ChatCompletionBody, signal?: AbortSignal): Promise<Response> {
    if (this.provider.authType !== 'none' && !this.apiKey) {
      throw new ProviderError(
        'not-configured',
        `No API key is configured for ${this.provider.displayName}. Add one in Provider settings.`,
      );
    }

    const headers = buildHeaders(this.provider, this.apiKey, this.extraHeaders);
    const timeout = this.modelTimeoutMs > 0 ? AbortSignal.timeout(this.modelTimeoutMs) : undefined;
    const combined = timeout ? (signal ? AbortSignal.any([signal, timeout]) : timeout) : signal;

    let response: Response;
    try {
      response = await this.fetchImpl(`${baseUrlFor(this.provider.baseUrl)}/chat/completions`, {
        method: 'POST',
        headers,
        body: JSON.stringify(body),
        signal: combined ?? null,
      });
    } catch (error) {
      if (signal?.aborted) throw new ProviderError('cancelled', 'The request was cancelled.');
      if (timeout?.aborted) throw new ProviderError('timeout', `The provider request timed out after ${this.modelTimeoutMs}ms.`);
      throw normalizeProviderError(error, { providerName: this.provider.displayName });
    }

    if (!response.ok) {
      const text = await safeReadText(response);
      throw normalizeProviderError(new Error(`HTTP ${response.status}`), {
        status: response.status,
        body: text,
        providerName: this.provider.displayName,
      });
    }
    return response;
  }

  private normalizeUsage(raw: Record<string, unknown>, requestId: string, completionStatus: 'completed' | 'partial' | 'aborted' | 'failed'): TokenUsage {
    return normalizeProviderUsage({
      raw,
      provider: this.provider,
      model: this.definition,
      capability: this.cacheCapability,
      requestId,
      completionStatus,
    });
  }
}

function newRequestId(): string { return `req-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`; }

function sleepWithJitter(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new ProviderError('cancelled', 'The request was cancelled.')); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, ms);
    const onAbort = () => { clearTimeout(timer); reject(new ProviderError('cancelled', 'The request was cancelled.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

export function buildHeaders(
  provider: ProviderProfile,
  apiKey: string | undefined,
  extraHeaders: Record<string, string>,
): Record<string, string> {
  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
    Accept: 'application/json',
    'User-Agent': 'Orbit-Agent/0.1.0',
    'X-Title': 'Orbit Agent',
    ...extraHeaders,
  };
  if (provider.authType === 'bearer' && apiKey) headers.Authorization = `Bearer ${apiKey}`;
  if (provider.authType === 'api-key-header' && apiKey) headers['x-api-key'] = apiKey;
  return headers;
}

export function baseUrlFor(baseUrl: string): string {
  return baseUrl.trim().replace(/\/+$/, '').replace(/\/chat\/completions$/i, '');
}

export function modelsUrlFor(baseUrl: string): string {
  const base = baseUrlFor(baseUrl);
  return `${base}/models`;
}

async function safeReadText(response: Response): Promise<string> {
  try {
    const text = await response.text();
    return text.slice(0, 4000);
  } catch {
    return '';
  }
}

function extractMessageText(content: unknown): string {
  if (typeof content === 'string') return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object') {
          const record = part as Record<string, unknown>;
          if (typeof record.text === 'string') return record.text;
        }
        return '';
      })
      .join('');
  }
  return '';
}

function numeric(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function toUsageMetadata(usage: TokenUsage | undefined): GenerateContentResponseUsageMetadata | undefined {
  if (!usage) return undefined;
  return {
    promptTokenCount: usage.inputTokens,
    candidatesTokenCount: usage.outputTokens,
    totalTokenCount: usage.totalTokens,
    cachedContentTokenCount: usage.cachedInputTokens,
  };
}

// Kept for adapter tests and future non-streaming protocol variants.
export type { ChatCompletionBody, OpenAiMessage };

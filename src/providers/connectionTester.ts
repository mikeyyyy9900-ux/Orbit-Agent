import type {
  Capabilities,
  DiscoveryResult,
  ModelDefinition,
  ModelTestResult,
  ProviderProfile,
  ProviderTestResult,
  RemoteModel,
  TokenUsage,
} from '../shared/protocol';
import { DEFAULT_CAPABILITIES } from '../shared/protocol';
import { ProviderError, normalizeProviderError } from '../shared/errors';
import { buildHeaders, baseUrlFor, modelsUrlFor } from './adapters/openaiChatCompletions/llm';

export interface AuthContext {
  apiKey?: string;
  headers?: Record<string, string>;
}

export async function testProviderConnection(
  provider: ProviderProfile,
  auth: AuthContext,
  fetchImpl: typeof fetch = fetch,
): Promise<ProviderTestResult> {
  const started = Date.now();
  const at = Date.now();
  try {
    const response = await fetchImpl(modelsUrlFor(provider.baseUrl), {
      method: 'GET',
      headers: { ...buildHeaders(provider, auth.apiKey, auth.headers ?? {}), Accept: 'application/json' },
      signal: AbortSignal.timeout(25_000),
    });
    const latencyMs = Date.now() - started;
    if (response.status === 401 || response.status === 403) {
      const text = await response.text().catch(() => '');
      const normalized = normalizeProviderError(new Error('Unauthorized'), {
        status: response.status,
        body: text,
        providerName: provider.displayName,
      });
      return { ok: false, at, latencyMs, status: response.status, category: normalized.category, message: normalized.message };
    }
    if (response.status === 404 || response.status === 405) {
      return {
        ok: true,
        at,
        latencyMs,
        status: response.status,
        message: 'Endpoint is reachable, but it does not expose a model list. Add models manually.',
      };
    }
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const normalized = normalizeProviderError(new Error(`HTTP ${response.status}`), {
        status: response.status,
        body: text,
        providerName: provider.displayName,
      });
      return { ok: false, at, latencyMs, status: response.status, category: normalized.category, message: normalized.message };
    }
    const parsed = await parseJsonSafe(response);
    const count = countModels(parsed);
    return {
      ok: true,
      at,
      latencyMs,
      status: response.status,
      modelCount: count,
      message:
        count === undefined
          ? 'Connected successfully. The endpoint responded, but the model list format was not recognized.'
          : `Connected successfully. ${count} model${count === 1 ? '' : 's'} available.`,
    };
  } catch (error) {
    const normalized = normalizeProviderError(error, { providerName: provider.displayName });
    return {
      ok: false,
      at,
      latencyMs: Date.now() - started,
      category: normalized.category,
      message: normalized.message,
    };
  }
}

export async function discoverProviderModels(
  provider: ProviderProfile,
  auth: AuthContext,
  fetchImpl: typeof fetch = fetch,
): Promise<DiscoveryResult> {
  const at = Date.now();
  try {
    const response = await fetchImpl(modelsUrlFor(provider.baseUrl), {
      method: 'GET',
      headers: { ...buildHeaders(provider, auth.apiKey, auth.headers ?? {}), Accept: 'application/json' },
      signal: AbortSignal.timeout(30_000),
    });
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      throw normalizeProviderError(new Error(`HTTP ${response.status}`), {
        status: response.status,
        body: text,
        providerName: provider.displayName,
      });
    }
    const parsed = await parseJsonSafe(response);
    const models = mapRemoteModels(parsed);
    return {
      ok: true,
      at,
      models,
      message:
        models.length > 0
          ? `Discovered ${models.length} model${models.length === 1 ? '' : 's'}. Review limits and capabilities before saving.`
          : 'The endpoint responded but returned no models. Add a model manually.',
    };
  } catch (error) {
    const normalized = normalizeProviderError(error, { providerName: provider.displayName });
    return { ok: false, at, models: [], message: normalized.message };
  }
}

export async function testModel(
  provider: ProviderProfile,
  model: ModelDefinition,
  auth: AuthContext,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelTestResult> {
  const started = Date.now();
  const at = Date.now();
  try {
    if (provider.authType !== 'none' && !auth.apiKey) {
      return { ok: false, at, category: 'not-configured', message: 'Add an API key for this provider first.' };
    }
    const response = await fetchImpl(`${baseUrlFor(provider.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(provider, auth.apiKey, auth.headers ?? {}),
      body: JSON.stringify({
        model: model.remoteModelId,
        messages: [{ role: 'user', content: 'Reply with exactly: OK' }],
        max_tokens: 8,
        temperature: 0,
        stream: false,
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const normalized = normalizeProviderError(new Error(`HTTP ${response.status}`), {
        status: response.status,
        body: text,
        providerName: provider.displayName,
      });
      return {
        ok: false,
        at,
        latencyMs,
        status: response.status,
        category: normalized.category,
        message: normalized.message,
      };
    }
    const parsed = (await parseJsonSafe(response)) as Record<string, unknown>;
    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    const message = (choices?.[0]?.message ?? {}) as Record<string, unknown>;
    const text = typeof message.content === 'string' ? message.content : '';
    const usage = parsed.usage as Record<string, unknown> | undefined;
    const tokenUsage: TokenUsage | undefined = usage
      ? {
          inputTokens: numberOrUndefined(usage.prompt_tokens),
          outputTokens: numberOrUndefined(usage.completion_tokens),
          totalTokens: numberOrUndefined(usage.total_tokens),
        }
      : undefined;
    return {
      ok: true,
      at,
      latencyMs,
      status: response.status,
      text: text.slice(0, 300),
      usage: tokenUsage,
      message: `Model responded in ${latencyMs} ms.`,
    };
  } catch (error) {
    const normalized = normalizeProviderError(error, { providerName: provider.displayName });
    return {
      ok: false,
      at,
      latencyMs: Date.now() - started,
      category: normalized.category,
      message: normalized.message,
    };
  }
}

export async function testToolCalling(
  provider: ProviderProfile,
  model: ModelDefinition,
  auth: AuthContext,
  fetchImpl: typeof fetch = fetch,
): Promise<ModelTestResult> {
  const started = Date.now();
  const at = Date.now();
  try {
    if (provider.authType !== 'none' && !auth.apiKey) {
      return { ok: false, at, category: 'not-configured', message: 'Add an API key for this provider first.' };
    }
    const response = await fetchImpl(`${baseUrlFor(provider.baseUrl)}/chat/completions`, {
      method: 'POST',
      headers: buildHeaders(provider, auth.apiKey, auth.headers ?? {}),
      body: JSON.stringify({
        model: model.remoteModelId,
        messages: [{ role: 'user', content: 'Call the orbit_ping tool with value "hello". Do not answer in prose.' }],
        max_tokens: 64,
        temperature: 0,
        stream: false,
        tools: [
          {
            type: 'function',
            function: {
              name: 'orbit_ping',
              description: 'Returns a ping acknowledgement.',
              parameters: {
                type: 'object',
                properties: { value: { type: 'string', description: 'A short string.' } },
                required: ['value'],
              },
            },
          },
        ],
        tool_choice: 'auto',
      }),
      signal: AbortSignal.timeout(60_000),
    });
    const latencyMs = Date.now() - started;
    if (!response.ok) {
      const text = await response.text().catch(() => '');
      const normalized = normalizeProviderError(new Error(`HTTP ${response.status}`), {
        status: response.status,
        body: text,
        providerName: provider.displayName,
      });
      return { ok: false, at, latencyMs, status: response.status, category: normalized.category, message: normalized.message };
    }
    const parsed = (await parseJsonSafe(response)) as Record<string, unknown>;
    const choices = parsed.choices as Array<Record<string, unknown>> | undefined;
    const message = (choices?.[0]?.message ?? {}) as Record<string, unknown>;
    const toolCalls = message.tool_calls as unknown[] | undefined;
    if (Array.isArray(toolCalls) && toolCalls.length > 0) {
      return {
        ok: true,
        at,
        latencyMs,
        status: response.status,
        text: 'Tool call received',
        message: `Tool calling works. The model returned ${toolCalls.length} structured call${toolCalls.length === 1 ? '' : 's'}.`,
      };
    }
    return {
      ok: false,
      at,
      latencyMs,
      status: response.status,
      category: 'unsupported-feature',
      message: 'The model answered without a tool call. Keep tool calling marked unknown or unsupported for this model.',
    };
  } catch (error) {
    const normalized = normalizeProviderError(error, { providerName: provider.displayName });
    return { ok: false, at, latencyMs: Date.now() - started, category: normalized.category, message: normalized.message };
  }
}

export function mapRemoteModels(parsed: unknown): RemoteModel[] {
  const raw = Array.isArray(parsed)
    ? parsed
    : parsed && typeof parsed === 'object'
      ? ((parsed as Record<string, unknown>).data ?? (parsed as Record<string, unknown>).models)
      : undefined;
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const models: RemoteModel[] = [];
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const record = item as Record<string, unknown>;
    const id = typeof record.id === 'string' ? record.id : typeof record.model === 'string' ? record.model : undefined;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    const displayName =
      typeof record.name === 'string' && record.name.trim() ? record.name.trim() : id;
    const context =
      numberOrUndefined(record.context_length) ??
      numberOrUndefined(record.context_window) ??
      numberOrUndefined(record.max_model_len) ??
      numberOrUndefined(record.max_context_length);
    const maxOutput =
      numberOrUndefined(record.max_completion_tokens) ??
      numberOrUndefined(record.max_output_tokens) ??
      numberOrUndefined((record.top_provider as Record<string, unknown> | undefined)?.max_completion_tokens);
    const supported = Array.isArray(record.supported_parameters)
      ? (record.supported_parameters as unknown[]).filter((value): value is string => typeof value === 'string')
      : [];
    const inputModalities = Array.isArray((record.architecture as Record<string, unknown> | undefined)?.input_modalities)
      ? ((record.architecture as Record<string, unknown>).input_modalities as unknown[]).filter(
          (value): value is string => typeof value === 'string',
        )
      : [];
    const capabilities: Partial<Capabilities> = {
      textInput: 'supported',
      textOutput: 'supported',
      visionInput: 'unknown',
      audioInput: 'unknown',
      videoInput: 'unknown',
      toolCalling: 'unknown',
      streaming: 'unknown',
      jsonMode: 'unknown',
      reasoningControls: 'unknown',
      promptCaching: 'unknown',
      embeddings: 'unsupported',
    };
    if (supported.length > 0) {
      // Absence from /models metadata is not proof of non-support. Many
      // gateways (notably OpenRouter) omit `tools`/`stream` even for models
      // that support them, so only explicit positives are recorded.
      capabilities.toolCalling = supported.some((value) => value === 'tools' || value === 'tool_choice')
        ? 'supported'
        : 'unknown';
      capabilities.streaming = supported.includes('stream') ? 'supported' : 'unknown';
      capabilities.jsonMode = supported.includes('response_format') ? 'supported' : 'unknown';
      capabilities.reasoningControls = supported.some((value) => value.includes('reasoning'))
        ? 'supported'
        : 'unknown';
    }
    if (inputModalities.length > 0) {
      capabilities.visionInput = inputModalities.includes('image') ? 'supported' : 'unknown';
      capabilities.audioInput = inputModalities.includes('audio') ? 'supported' : 'unknown';
      capabilities.videoInput = inputModalities.includes('video') ? 'supported' : 'unknown';
    }
    if (/embed/i.test(id)) {
      capabilities.embeddings = 'supported';
      capabilities.textOutput = 'unsupported';
    }
    const pricing = record.pricing as Record<string, unknown> | undefined;
    const model: RemoteModel = {
      id,
      displayName,
      contextWindowTokens: context,
      maxOutputTokens: maxOutput,
      capabilities,
      pricing: pricing
        ? {
            inputPerMillion: pricePerMillion(pricing.prompt),
            outputPerMillion: pricePerMillion(pricing.completion),
            currency: 'USD',
          }
        : undefined,
      ownedBy: typeof record.owned_by === 'string' ? record.owned_by : undefined,
    };
    models.push(model);
  }
  return models.sort((a, b) => a.id.localeCompare(b.id)).slice(0, 500);
}

function countModels(parsed: unknown): number | undefined {
  if (Array.isArray(parsed)) return parsed.length;
  if (parsed && typeof parsed === 'object') {
    const data = (parsed as Record<string, unknown>).data;
    if (Array.isArray(data)) return data.length;
    const models = (parsed as Record<string, unknown>).models;
    if (Array.isArray(models)) return models.length;
  }
  return undefined;
}

async function parseJsonSafe(response: Response): Promise<unknown> {
  const text = await response.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new ProviderError('malformed-response', 'The provider returned a non-JSON response.', {
      detail: text.slice(0, 500),
    });
  }
}

function numberOrUndefined(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value > 0) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const parsed = Number(value);
    if (Number.isFinite(parsed) && parsed > 0) return parsed;
  }
  return undefined;
}

function pricePerMillion(value: unknown): number | undefined {
  const parsed = numberOrUndefined(value);
  return parsed === undefined ? undefined : parsed * 1_000_000;
}

import { OrbitError } from '../../shared/errors';
import type { EmbeddingClient, RagEmbeddingBackend } from './types';

export interface EmbeddingClientOptions {
  backend: Exclude<RagEmbeddingBackend, 'none'>;
  baseUrl: string;
  model: string;
  dimensions: number;
  apiKey?: string;
  headers?: Record<string, string>;
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
  maxRetries?: number;
}

/**
 * OpenAI-compatible and Ollama embedding clients. Requests are made by the
 * extension host only when the user explicitly configures an embedding
 * backend; the default lexical index is fully offline.
 */
export function createEmbeddingClient(options: EmbeddingClientOptions): EmbeddingClient {
  if (!options.baseUrl.trim()) throw new OrbitError('rag-embedding-config', 'The embedding provider has no base URL.');
  if (!options.model.trim()) throw new OrbitError('rag-embedding-config', 'The embedding model name is empty.');
  if (!Number.isFinite(options.dimensions) || options.dimensions <= 0) {
    throw new OrbitError('rag-embedding-config', 'Embedding dimensions must be a positive number.');
  }
  return options.backend === 'ollama'
    ? new OllamaEmbeddingClient(options)
    : new OpenAiCompatibleEmbeddingClient(options);
}

export function embeddingsUrlFor(baseUrl: string): string {
  const base = baseUrl.trim().replace(/\/+$/, '');
  if (/\/embeddings$/i.test(base)) return base;
  return `${base}/embeddings`;
}

export function ollamaEmbedUrlFor(baseUrl: string): string {
  return `${ollamaBaseUrlFor(baseUrl)}/api/embed`;
}

/** Normalizes OpenAI-style `/v1` and legacy `/api` suffixes for Ollama's native API. */
function ollamaBaseUrlFor(baseUrl: string): string {
  return baseUrl
    .trim()
    .replace(/\/+$/, '')
    .replace(/\/api\/embeddings?$/i, '')
    .replace(/\/api\/embed$/i, '')
    .replace(/\/api$/i, '')
    .replace(/\/v1$/i, '');
}

class OpenAiCompatibleEmbeddingClient implements EmbeddingClient {
  readonly backend = 'openai-compatible' as const;
  readonly model: string;
  readonly dimensions: number;
  private readonly options: EmbeddingClientOptions;

  constructor(options: EmbeddingClientOptions) {
    this.options = options;
    this.model = options.model;
    this.dimensions = options.dimensions;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    const body: Record<string, unknown> = { model: this.model, input: texts };
    if (this.dimensions > 0) body.dimensions = this.dimensions;
    const response = await requestWithRetry(
      embeddingsUrlFor(this.options.baseUrl),
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Accept: 'application/json',
          'User-Agent': 'Orbit-Agent/0.1.0',
          ...(this.options.apiKey ? authorizationHeaders(this.options.apiKey) : {}),
          ...(this.options.headers ?? {}),
        },
        body: JSON.stringify(body),
      },
      this.options,
      signal,
    );
    const payload = await response.json().catch(() => undefined) as {
      data?: Array<{ embedding?: unknown; index?: number }>;
      error?: { message?: string } | string;
    } | undefined;
    if (!response.ok) throw embeddingHttpError(response.status, payload);
    if (!Array.isArray(payload?.data)) throw new OrbitError('rag-embedding-response', 'The embedding provider returned no vectors.');
    const ordered = [...payload.data].sort((a, b) => (a.index ?? 0) - (b.index ?? 0));
    if (ordered.length !== texts.length) {
      throw new OrbitError('rag-embedding-response', `The embedding provider returned ${ordered.length} vector(s) for ${texts.length} input(s).`);
    }
    return ordered.map((item, index) => validateVector(item.embedding, this.dimensions, index));
  }
}

class OllamaEmbeddingClient implements EmbeddingClient {
  readonly backend = 'ollama' as const;
  readonly model: string;
  readonly dimensions: number;
  private readonly options: EmbeddingClientOptions;
  private batchEndpointDisabled = false;

  constructor(options: EmbeddingClientOptions) {
    this.options = options;
    this.model = options.model;
    this.dimensions = options.dimensions;
  }

  async embed(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    if (texts.length === 0) return [];
    if (!this.batchEndpointDisabled) {
      const response = await requestWithRetry(
        ollamaEmbedUrlFor(this.options.baseUrl),
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'Orbit-Agent/0.1.0',
            ...(this.options.apiKey ? authorizationHeaders(this.options.apiKey) : {}),
            ...(this.options.headers ?? {}),
          },
          body: JSON.stringify({ model: this.model, input: texts }),
        },
        this.options,
        signal,
      );
      if (response.status === 404 || response.status === 405) {
        this.batchEndpointDisabled = true;
      } else {
        const payload = await response.json().catch(() => undefined) as {
          embeddings?: unknown;
          error?: { message?: string } | string;
        } | undefined;
        if (!response.ok) throw embeddingHttpError(response.status, payload);
        if (Array.isArray(payload?.embeddings)) {
          if (payload.embeddings.length !== texts.length) {
            throw new OrbitError('rag-embedding-response', `Ollama returned ${payload.embeddings.length} vector(s) for ${texts.length} input(s).`);
          }
          return payload.embeddings.map((item, index) => validateVector(item, this.dimensions, index));
        }
        // Some older daemons return a bare array. Accept it when the shape is clear.
        if (Array.isArray(payload) && Array.isArray((payload as unknown[])[0])) {
          const vectors = payload as unknown[];
          if (vectors.length !== texts.length) throw new OrbitError('rag-embedding-response', 'Ollama returned an unexpected number of vectors.');
          return vectors.map((item, index) => validateVector(item, this.dimensions, index));
        }
      }
    }
    return this.embedOneByOne(texts, signal);
  }

  private async embedOneByOne(texts: string[], signal?: AbortSignal): Promise<number[][]> {
    const base = ollamaBaseUrlFor(this.options.baseUrl);
    const url = `${base}/api/embeddings`;
    const output: number[][] = [];
    for (const text of texts) {
      const response = await requestWithRetry(
        url,
        {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            'User-Agent': 'Orbit-Agent/0.1.0',
            ...(this.options.apiKey ? authorizationHeaders(this.options.apiKey) : {}),
            ...(this.options.headers ?? {}),
          },
          body: JSON.stringify({ model: this.model, prompt: text }),
        },
        this.options,
        signal,
      );
      const payload = await response.json().catch(() => undefined) as { embedding?: unknown; error?: { message?: string } | string } | undefined;
      if (!response.ok) throw embeddingHttpError(response.status, payload);
      output.push(validateVector(payload?.embedding, this.dimensions, output.length));
    }
    return output;
  }
}

async function requestWithRetry(
  url: string,
  init: RequestInit,
  options: EmbeddingClientOptions,
  signal?: AbortSignal,
): Promise<Response> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRetries = Math.max(0, Math.min(5, options.maxRetries ?? 2));
  let lastError: unknown;
  for (let attempt = 0; attempt <= maxRetries; attempt += 1) {
    if (signal?.aborted) throw new OrbitError('cancelled', 'Embedding request cancelled.');
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), Math.max(5_000, options.timeoutMs ?? 60_000));
    const onAbort = () => controller.abort();
    signal?.addEventListener('abort', onAbort, { once: true });
    try {
      const response = await fetchImpl(url, { ...init, signal: controller.signal });
      if (!isRetryableStatus(response.status) || attempt === maxRetries) return response;
      const retryAfter = Number(response.headers.get('retry-after') ?? 0);
      await delay(Math.min(5_000, Math.max(250, retryAfter > 0 ? retryAfter * 1000 : 400 * 2 ** attempt)), signal);
      continue;
    } catch (error) {
      lastError = error;
      if (signal?.aborted) throw new OrbitError('cancelled', 'Embedding request cancelled.');
      if (attempt === maxRetries) break;
      await delay(400 * 2 ** attempt, signal);
    } finally {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', onAbort);
    }
  }
  throw new OrbitError(
    'rag-embedding-network',
    `Could not reach the embedding provider at ${safeHost(url)}: ${errorMessage(lastError)}`,
  );
}

function validateVector(value: unknown, dimensions: number, index: number): number[] {
  if (!Array.isArray(value) || value.length === 0) {
    throw new OrbitError('rag-embedding-response', `Embedding ${index + 1} is empty or not an array.`);
  }
  if (value.length !== dimensions) {
    throw new OrbitError(
      'rag-embedding-dimensions',
      `Embedding dimension mismatch: configured ${dimensions}, provider returned ${value.length}. Update orbit.rag.embeddingDimensions to match the model.`,
    );
  }
  const vector = value.map((item) => Number(item));
  if (vector.some((item) => !Number.isFinite(item))) {
    throw new OrbitError('rag-embedding-response', `Embedding ${index + 1} contains a non-finite value.`);
  }
  return vector;
}

function authorizationHeaders(apiKey: string): Record<string, string> {
  return { Authorization: `Bearer ${apiKey}` };
}

function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status === 500 || status === 502 || status === 503 || status === 504;
}

function embeddingHttpError(status: number, payload: { error?: { message?: string } | string } | undefined): OrbitError {
  const detail = typeof payload?.error === 'string' ? payload.error : payload?.error?.message;
  return new OrbitError('rag-embedding-http', `Embedding provider returned HTTP ${status}${detail ? `: ${detail.slice(0, 240)}` : ''}.`);
}

function errorMessage(error: unknown): string {
  if (error instanceof Error) {
    if (error.name === 'AbortError') return 'request timed out';
    return error.message.slice(0, 240);
  }
  return 'unknown network error';
}

function safeHost(url: string): string {
  try {
    return new URL(url).host;
  } catch {
    return 'the configured endpoint';
  }
}

function delay(ms: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(new OrbitError('cancelled', 'Embedding request cancelled.')); return; }
    const timer = setTimeout(() => { signal?.removeEventListener('abort', onAbort); resolve(); }, Math.max(0, ms));
    const onAbort = () => { clearTimeout(timer); reject(new OrbitError('cancelled', 'Embedding request cancelled.')); };
    signal?.addEventListener('abort', onAbort, { once: true });
  });
}

import type { AgentErrorView } from './protocol';
import { redactSecrets } from '../security/redaction';

export type ErrorCategory =
  | 'authentication'
  | 'permission'
  | 'invalid-model'
  | 'unsupported-feature'
  | 'context-overflow'
  | 'output-limit'
  | 'rate-limit'
  | 'quota'
  | 'timeout'
  | 'network'
  | 'malformed-response'
  | 'cancelled'
  | 'workspace-trust'
  | 'invalid-request'
  | 'not-configured'
  | 'unknown';

const TITLES: Record<ErrorCategory, string> = {
  authentication: 'Authentication failed',
  permission: 'Permission denied',
  'invalid-model': 'Model not found',
  'unsupported-feature': 'Unsupported feature',
  'context-overflow': 'Context window exceeded',
  'output-limit': 'Output limit reached',
  'rate-limit': 'Rate limited',
  quota: 'Quota or credits exhausted',
  timeout: 'Request timed out',
  network: 'Network error',
  'malformed-response': 'Malformed provider response',
  cancelled: 'Request cancelled',
  'workspace-trust': 'Workspace is not trusted',
  'invalid-request': 'Invalid request',
  'not-configured': 'Not configured',
  unknown: 'Provider error',
};

const RETRYABLE: ErrorCategory[] = ['rate-limit', 'timeout', 'network'];

const ORBIT_TITLES: Record<string, string> = {
  'budget-exceeded': 'Execution budget reached',
  'loop-detected': 'Execution stopped',
  'step-limit': 'Step limit reached',
  'learning-blocked': 'Blocked by a previous mistake',
};

export class ProviderError extends Error {
  readonly category: ErrorCategory;
  readonly status?: number;
  readonly retryable: boolean;
  readonly detail?: string;

  constructor(category: ErrorCategory, message: string, options?: { status?: number; detail?: string; retryable?: boolean }) {
    super(message);
    this.name = 'ProviderError';
    this.category = category;
    this.status = options?.status;
    this.detail = options?.detail ? redactSecrets(options.detail) : undefined;
    this.retryable = options?.retryable ?? RETRYABLE.includes(category);
  }
}

export class OrbitError extends Error {
  readonly code: string;
  readonly userMessage: string;
  readonly detail?: string;

  constructor(code: string, userMessage: string, detail?: string) {
    super(userMessage);
    this.name = 'OrbitError';
    this.code = code;
    this.userMessage = userMessage;
    this.detail = detail;
  }
}

export function categoryForStatus(status: number): ErrorCategory {
  if (status === 400) return 'invalid-request';
  if (status === 401) return 'authentication';
  if (status === 403) return 'permission';
  if (status === 404) return 'invalid-model';
  if (status === 408) return 'timeout';
  if (status === 413) return 'context-overflow';
  if (status === 422) return 'invalid-request';
  if (status === 429) return 'rate-limit';
  if (status >= 500) return 'network';
  return 'unknown';
}

export function normalizeProviderError(
  error: unknown,
  context?: { status?: number; body?: string; providerName?: string },
): ProviderError {
  if (error instanceof ProviderError) return error;

  const status = context?.status;
  const body = redactSecrets(context?.body ?? '').slice(0, 2000);
  const rawMessage =
    error instanceof Error ? error.message : typeof error === 'string' ? error : 'The provider request failed.';

  if (error instanceof Error && error.name === 'AbortError') {
    return new ProviderError('cancelled', 'The request was cancelled.');
  }

  const lower = `${rawMessage}\n${body}`.toLowerCase();
  let category: ErrorCategory = status ? categoryForStatus(status) : 'unknown';

  if (/context length|context window|maximum context|too many tokens|token limit exceeded/.test(lower)) {
    category = 'context-overflow';
  } else if (/max_tokens|maximum output|output token/.test(lower)) {
    category = 'output-limit';
  } else if (/quota|credit|billing|insufficient_quota|payment/.test(lower)) {
    category = 'quota';
  } else if (/rate limit|too many requests|429/.test(lower)) {
    category = 'rate-limit';
  } else if (/model.*not found|unknown model|invalid model|no such model/.test(lower)) {
    category = 'invalid-model';
  } else if (/api key|unauthorized|invalid key|authentication|401/.test(lower)) {
    category = 'authentication';
  } else if (/timeout|timed out|etimedout/.test(lower)) {
    category = 'timeout';
  } else if (/enotfound|econnrefused|econnreset|network|fetch failed|certificate|tls|dns/.test(lower)) {
    category = 'network';
  } else if (/invalid request|invalid_request|invalid-request/.test(lower)) {
    category = 'invalid-request';
  } else if (/not support|unsupported|does not support/.test(lower)) {
    category = 'unsupported-feature';
  }

  const provider = context?.providerName ? `${context.providerName}: ` : '';
  const message = body
    ? extractProviderMessage(body) || `${provider}${rawMessage}`
    : `${provider}${rawMessage}`;

  return new ProviderError(category, message, { status, detail: body || undefined });
}

function extractProviderMessage(body: string): string {
  try {
    const parsed = JSON.parse(body) as Record<string, unknown>;
    if (typeof parsed === 'string') return parsed;
    const nested = parsed.error as Record<string, unknown> | string | undefined;
    if (typeof nested === 'string') return nested;
    if (nested && typeof nested === 'object') {
      const message = nested.message;
      if (typeof message === 'string') return message;
    }
    if (typeof parsed.message === 'string') return parsed.message;
    if (typeof parsed.detail === 'string') return parsed.detail;
  } catch {
    // Body is not JSON; use the trimmed text.
  }
  return body.replace(/\s+/g, ' ').trim().slice(0, 500);
}

export function toAgentErrorView(error: unknown): AgentErrorView {
  if (error instanceof ProviderError) {
    return {
      code: error.category,
      title: TITLES[error.category],
      message: redactSecrets(error.message),
      detail: error.detail,
      retryable: error.retryable,
      status: error.status,
    };
  }
  if (error instanceof OrbitError) {
    return {
      code: error.code,
      title: ORBIT_TITLES[error.code] ?? TITLES.unknown,
      message: redactSecrets(error.userMessage),
      detail: error.detail ? redactSecrets(error.detail) : undefined,
      retryable: false,
    };
  }
  const message = error instanceof Error ? error.message : String(error);
  return {
    code: 'unknown',
    title: TITLES.unknown,
    message: redactSecrets(message),
    retryable: false,
  };
}

export function isRetryableError(error: unknown): boolean {
  return error instanceof ProviderError && error.retryable;
}

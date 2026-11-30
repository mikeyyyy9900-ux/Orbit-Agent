import { createHash } from 'node:crypto';
import { redactSecrets, isLikelySecret } from '../../security/redaction';

const SENSITIVE_KEY = /(key|token|secret|password|authorization|credential|apikey|bearer|cookie)/i;
const SECRET_VALUE = /\b(sk-[A-Za-z0-9_-]{8,}|nvapi-[A-Za-z0-9_-]{8,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|xox[baprs]-[A-Za-z0-9-]{10,})\b/g;

/** Credential-safe text. Never store .env values, tokens, keys. */
export function sanitizeMemoryText(value: unknown, max = 4_000): string {
  let raw = typeof value === 'string' ? value : JSON.stringify(value ?? '');
  raw = raw.replace(/^\uFEFF/, '').replace(/\u0000/g, '');
  // Strip `KEY=value` and `KEY: value` from sensitive keys.
  raw = raw.replace(/\b(api[_-]?key|token|password|secret|authorization|cookie)\s*[:=]\s*[^\s"']+/gi, '$1=••••redacted');
  raw = redactSecrets(raw).replace(SECRET_VALUE, '••••redacted');
  return raw.replace(/\s+/g, ' ').trim().slice(0, max);
}

export function containsSecret(value: string): boolean {
  const text = String(value ?? '');
  if (/\b(api[_-]?key|password|authorization|secret)\b\s*[:=]/i.test(text)) return true;
  if (/\b(token)\b\s*[:=]\s*[^\s"']{4,}/i.test(text)) return true;
  if (/\.env(?:\.[A-Za-z0-9_-]+)?\b.*[:=]/i.test(text)) return true;
  if (SECRET_VALUE.test(text)) return true;
  SECRET_VALUE.lastIndex = 0;
  return text.split(/\s+/).some((token) => isLikelySecret(token));
}

export function sanitizeRecord(value: unknown, depth = 0): unknown {
  if (depth > 4) return '[truncated]';
  if (typeof value === 'string') return sanitizeMemoryText(value, 2_000);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 100).map((item) => sanitizeRecord(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (SENSITIVE_KEY.test(key)) continue;
      out[key] = sanitizeRecord(val, depth + 1);
    }
    return out;
  }
  return undefined;
}

export function canonicalJson(value: unknown): string {
  if (value === undefined) return 'null';
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).filter(([, v]) => v !== undefined).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${canonicalJson(v)}`).join(',')}}`;
}

export function sha256(value: string): string { return createHash('sha256').update(value).digest('hex'); }
export function stableId(prefix: string, value: string): string { return `${prefix}-${sha256(value).slice(0, 16)}`; }
export function normalizeText(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').replace(/\s+/g, ' ').trim();
}

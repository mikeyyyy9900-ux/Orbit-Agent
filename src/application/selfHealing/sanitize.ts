import { redactSecrets } from '../../security/redaction';

const MAX_TEXT = 8_000;

/** Bounded, credential-safe diagnostic text. Never stores raw env values. */
export function sanitizeDiagnosticText(value: unknown, max = MAX_TEXT): string {
  const raw = typeof value === 'string' ? value : value instanceof Error ? value.message : JSON.stringify(value ?? '');
  return redactSecrets(raw)
    .replace(/(?:api[_-]?key|token|password|secret|authorization|cookie)\s*[:=]\s*[^\s"']+/gi, '$1=••••redacted')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, max);
}

/** Safe record for storage/UI. Drops keys that look sensitive. */
export function sanitizeDetails(value: unknown, depth = 0): unknown {
  if (depth > 3) return '[truncated]';
  if (typeof value === 'string') return sanitizeDiagnosticText(value, 2_000);
  if (value === null || typeof value === 'number' || typeof value === 'boolean') return value;
  if (Array.isArray(value)) return value.slice(0, 50).map((item) => sanitizeDetails(item, depth + 1));
  if (typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [key, val] of Object.entries(value as Record<string, unknown>)) {
      if (/(key|token|secret|password|authorization|cookie|credential|apikey)/i.test(key)) continue;
      out[key] = sanitizeDetails(val, depth + 1);
    }
    return out;
  }
  return undefined;
}

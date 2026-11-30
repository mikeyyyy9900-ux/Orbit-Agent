const SECRET_PATTERNS: Array<[RegExp, string]> = [
  [/\b(sk-[A-Za-z0-9_-]{8,})\b/g, 'sk-••••redacted'],
  [/\b(sk-or-v1-[A-Za-z0-9_-]{8,})\b/g, 'sk-or-v1-••••redacted'],
  [/\b(nvapi-[A-Za-z0-9_-]{8,})\b/g, 'nvapi-••••redacted'],
  [/\b(AIza[0-9A-Za-z_-]{20,})\b/g, 'AIza••••redacted'],
  [/\b(ghp_[A-Za-z0-9]{20,})\b/g, 'ghp_••••redacted'],
  [/\b(xox[baprs]-[A-Za-z0-9-]{10,})\b/g, 'xox••••redacted'],
  [/\b(Bearer\s+)[A-Za-z0-9._~+/=-]{12,}/gi, '$1••••redacted'],
  [/\b(api[_-]?key\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1••••redacted'],
  [/\b(authorization\s*[:=]\s*["']?)[^\s"',}]{8,}/gi, '$1••••redacted'],
];

/** Removes likely credential material from text that may reach logs or the UI. */
export function redactSecrets(input: string): string {
  let output = input;
  for (const [pattern, replacement] of SECRET_PATTERNS) {
    output = output.replace(pattern, replacement);
  }
  return output;
}

/** Redacts values for known-sensitive header names while preserving the header list. */
export function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const result: Record<string, string> = {};
  for (const [name, value] of Object.entries(headers)) {
    result[name] = /authorization|api[-_]?key|token|secret|password|cookie/i.test(name) ? '••••redacted' : value;
  }
  return result;
}

export function isLikelySecret(value: string): boolean {
  if (!value || value.length < 8) return false;
  if (/^(sk-|nvapi-|AIza|ghp_|xox|Bearer\s)/i.test(value)) return true;
  if (/^[A-Za-z0-9+/=_-]{40,}$/.test(value)) return true;
  return false;
}

export function redactUrl(url: string): string {
  try {
    const parsed = new URL(url);
    for (const key of ['api_key', 'key', 'token', 'access_token']) {
      if (parsed.searchParams.has(key)) parsed.searchParams.set(key, '••••redacted');
    }
    if (parsed.username) parsed.username = '••••';
    if (parsed.password) parsed.password = '••••';
    return parsed.toString();
  } catch {
    return redactSecrets(url);
  }
}

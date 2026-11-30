import { describe, expect, it } from 'vitest';
import { isLikelySecret, redactHeaders, redactSecrets, redactUrl } from './redaction';

describe('redactSecrets', () => {
  it('redacts recognised API key shapes', () => {
    expect(redactSecrets('key=sk-or-v1-abcdefgh12345678')).toContain('redacted');
    expect(redactSecrets('key=nvapi-abcdefgh12345678')).toContain('redacted');
    expect(redactSecrets('key=sk-abcdefgh12345678')).toContain('redacted');
    expect(redactSecrets('Authorization: Bearer abcdefghijklmnopqrst')).toContain('redacted');
  });

  it('redacts common assignment forms without eating surrounding text', () => {
    const result = redactSecrets('Using api_key: "super-secret-value" for the request');
    expect(result).toContain('api_key:');
    expect(result).not.toContain('super-secret-value');
  });

  it('leaves ordinary prose untouched', () => {
    expect(redactSecrets('Add a provider and choose a model.')).toBe('Add a provider and choose a model.');
  });
});

describe('redactHeaders', () => {
  it('redacts sensitive values and keeps safe headers', () => {
    const result = redactHeaders({
      Authorization: 'Bearer secret',
      'x-api-key': 'secret',
      'X-Request-Id': 'abc123',
    });
    expect(result.Authorization).toBe('••••redacted');
    expect(result['x-api-key']).toBe('••••redacted');
    expect(result['X-Request-Id']).toBe('abc123');
  });
});

describe('isLikelySecret', () => {
  it('detects credential-looking values', () => {
    expect(isLikelySecret('sk-or-v1-abcdefgh')).toBe(true);
    expect(isLikelySecret('abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ')).toBe(true);
    expect(isLikelySecret('short')).toBe(false);
    expect(isLikelySecret('hello world')).toBe(false);
  });
});

describe('redactUrl', () => {
  it('removes secret query parameters and credentials', () => {
    const result = redactUrl('https://user:pass@example.com/v1/models?api_key=abc123&limit=5');
    expect(result).not.toContain('abc123');
    expect(result).not.toContain('pass@');
    expect(result).toContain('limit=5');
  });

  it('falls back safely for malformed URLs', () => {
    expect(() => redactUrl('not a url')).not.toThrow();
  });
});

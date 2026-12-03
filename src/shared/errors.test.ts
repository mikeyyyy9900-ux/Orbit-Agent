import { describe, expect, it } from 'vitest';
import { categoryForStatus, normalizeProviderError, ProviderError, toAgentErrorView } from './errors';

describe('provider invalid-request handling', () => {
  it('maps HTTP 400 to invalid-request, not unknown Provider error', () => {
    expect(categoryForStatus(400)).toBe('invalid-request');
    const error = normalizeProviderError(new Error('HTTP 400'), {
      status: 400,
      body: JSON.stringify({ error: { message: 'Invalid request' } }),
      providerName: 'p',
    });
    expect(error.category).toBe('invalid-request');
    expect(error.retryable).toBe(false);
    const view = toAgentErrorView(error);
    expect(view.title).toBe('Invalid request');
    expect(view.message).toBe('Invalid request');
  });

  it('maps provider invalid_request text to invalid-request', () => {
    const error = normalizeProviderError(new Error('Invalid request'), { providerName: 'p' });
    expect(error).toBeInstanceOf(ProviderError);
    expect((error as ProviderError).category).toBe('invalid-request');
  });
});

import { describe, expect, it } from 'vitest';
import { TOOL_CALL_INTEGRITY_SECRET, ToolCallIntegrityKeyStore } from './toolCallIntegrityKey';

function fakeSecrets(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    values,
    get: async (key: string) => values.get(key),
    store: async (key: string, value: string) => { values.set(key, value); },
  };
}

describe('ToolCallIntegrityKeyStore', () => {
  it('generates and persists one 32-byte key, then reuses it after a restart', async () => {
    const secrets = fakeSecrets();
    const first = new ToolCallIntegrityKeyStore(secrets);
    const key = await first.get();
    expect(key).toHaveLength(32);
    expect(await first.get()).toEqual(key);
    expect(secrets.values.get(TOOL_CALL_INTEGRITY_SECRET)).toBe(Buffer.from(key).toString('base64'));

    const restarted = new ToolCallIntegrityKeyStore(secrets);
    expect(await restarted.get()).toEqual(key);
  });

  it('reuses a valid existing key without replacing it', async () => {
    const key = new Uint8Array(32).fill(9);
    const secrets = fakeSecrets({ [TOOL_CALL_INTEGRITY_SECRET]: Buffer.from(key).toString('base64') });
    const store = new ToolCallIntegrityKeyStore(secrets);
    expect(await store.get()).toEqual(key);
  });

  it('replaces malformed key material with a fresh key', async () => {
    const secrets = fakeSecrets({ [TOOL_CALL_INTEGRITY_SECRET]: Buffer.from('short').toString('base64') });
    const store = new ToolCallIntegrityKeyStore(secrets);
    const key = await store.get();
    expect(key).toHaveLength(32);
    expect(secrets.values.get(TOOL_CALL_INTEGRITY_SECRET)).toBe(Buffer.from(key).toString('base64'));
  });
});

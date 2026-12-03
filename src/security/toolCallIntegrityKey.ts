import * as crypto from 'node:crypto';

/** SecretStorage key holding the HMAC key, base64-encoded. */
export const TOOL_CALL_INTEGRITY_SECRET = 'orbit.toolCallIntegrityKey.v1';

interface SecretStorageLike {
  get(key: string): Thenable<string | undefined>;
  store(key: string, value: string): Thenable<void>;
}

/**
 * Persists the ADK tool-call integrity key in VS Code SecretStorage.
 *
 * Durable ADK sessions keep the HMAC stamp that was written when a tool call
 * was recorded. Every later run recomputes that stamp, so the key must be the
 * same across runs and extension-host restarts. Generating a fresh random key
 * per run invalidates the entire stored history with
 * `ToolCallIntegrityError: ... does not match its integrity stamp`.
 *
 * The key never leaves the extension host and is stored separately from the
 * session database, so modifying the session store is not enough to forge a
 * stamp.
 */
export class ToolCallIntegrityKeyStore {
  private pending?: Promise<Uint8Array>;

  constructor(private readonly secrets: SecretStorageLike) {}

  /** Resolves the persisted key once per extension host. */
  get(): Promise<Uint8Array> {
    this.pending ??= this.load();
    return this.pending;
  }

  private async load(): Promise<Uint8Array> {
    const stored = await this.secrets.get(TOOL_CALL_INTEGRITY_SECRET);
    if (stored) {
      const bytes = Buffer.from(stored, 'base64');
      if (bytes.length === 32) return new Uint8Array(bytes);
    }
    const key = crypto.randomBytes(32);
    await this.secrets.store(TOOL_CALL_INTEGRITY_SECRET, key.toString('base64'));
    return new Uint8Array(key);
  }
}

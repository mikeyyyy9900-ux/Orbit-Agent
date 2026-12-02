import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEvent } from '@google/adk';
import { SqliteSessionService } from './SqliteSessionService';

describe('SqliteSessionService', () => {
  it('persists ordered events in SQLite and restores across instances without replay', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-sqlite-session-'));
    const db = join(root, 'adk.sqlite');
    try {
      const first = new SqliteSessionService(db);
      const session = await first.createSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      await first.appendEvent({ session, event: createEvent({ author: 'user', invocationId: 'i1', content: { role: 'user', parts: [{ text: 'a' }] } }) });
      await first.appendEvent({ session, event: createEvent({ author: 'orbit_agent', invocationId: 'i2', content: { role: 'model', parts: [{ text: 'b' }] } }) });
      first.close();

      const restored = new SqliteSessionService(db);
      const loaded = await restored.getSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      expect(loaded?.events.map((event) => event.content?.parts?.[0]?.text)).toEqual(['a', 'b']);
      restored.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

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

  it('marks v1 tool calls as restored history and upgrades the database to v2', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-sqlite-session-'));
    const db = join(root, 'adk.sqlite');
    try {
      const first = new SqliteSessionService(db);
      const session = await first.createSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      const event = createEvent({
        id: 'event-1',
        author: 'orbit_agent',
        invocationId: 'inv-1',
        timestamp: 1,
        content: {
          role: 'model',
          parts: [{ functionCall: { id: 'call_1', name: 'list_workspace_files', args: {} } }],
        },
      });
      event.customMetadata = { __adk_internal_fc_hmac: { call_1: 'v1:deadbeef' } };
      await first.appendEvent({ session, event });
      const database = (first as unknown as { db?: { prepare(sql: string): { run(...params: unknown[]): void } } }).db;
      database?.prepare("UPDATE orbit_session_meta SET v='1' WHERE k='schema_version'").run();
      first.close();

      const restored = new SqliteSessionService(db);
      const loaded = await restored.getSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      expect(loaded?.events[0].customMetadata?.__adk_internal_fc_hmac).toBeUndefined();
      expect(loaded?.events[0].customMetadata?.__adk_internal_restored_event).toBe(true);
      const meta = (restored as unknown as { db?: { prepare(sql: string): { get(): unknown } } }).db
        ?.prepare("SELECT v FROM orbit_session_meta WHERE k='schema_version'").get() as { v?: string } | undefined;
      expect(meta?.v).toBe('2');
      restored.close();
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

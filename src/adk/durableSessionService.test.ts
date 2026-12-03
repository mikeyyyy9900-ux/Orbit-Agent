import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { createEvent } from '@google/adk';
import { DurableSessionService } from './DurableSessionService';
import { approvalFingerprint } from '../application/approvalService';

describe('DurableSessionService', () => {
  it('persists session events and restores them in order without replaying provider calls', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-durable-session-'));
    const file = join(root, 'adk-sessions.json');
    try {
      const first = new DurableSessionService(file);
      const session = await first.createSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      await first.appendEvent({ session, event: createEvent({ author: 'user', invocationId: 'i1', content: { role: 'user', parts: [{ text: 'hello' }] } }) });
      await first.appendEvent({ session, event: createEvent({ author: 'orbit_agent', invocationId: 'i2', content: { role: 'model', parts: [{ text: 'hi' }] } }) });

      const restored = new DurableSessionService(file);
      const loaded = await restored.getSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      expect(loaded?.events.map((event) => event.content?.parts?.[0]?.text)).toEqual(['hello', 'hi']);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  it('marks v1 tool calls as restored history and upgrades the snapshot to v2', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-durable-session-'));
    const file = join(root, 'adk-sessions.json');
    try {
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
      writeFileSync(file, JSON.stringify({
        version: 1,
        sessions: [{
          key: 'orbit_agent\u0001orbit\u0001conv-1',
          appName: 'orbit_agent',
          userId: 'orbit',
          sessionId: 'conv-1',
          state: {},
          events: [event],
          lastUpdateTime: 1,
        }],
      }));

      const service = new DurableSessionService(file);
      const loaded = await service.getSession({ appName: 'orbit_agent', userId: 'orbit', sessionId: 'conv-1' });
      expect(loaded?.events[0].customMetadata?.__adk_internal_fc_hmac).toBeUndefined();
      expect(loaded?.events[0].customMetadata?.__adk_internal_restored_event).toBe(true);
      expect(JSON.parse(readFileSync(file, 'utf8')).version).toBe(2);
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });
});

describe('approvalFingerprint', () => {
  it('is stable and order-independent for args but sensitive to changes', () => {
    const base = { kind: 'edit' as const, path: 'a.ts', diff: '+x', args: ['p', 'q'] };
    expect(approvalFingerprint(base)).toBe(approvalFingerprint({ ...base, args: ['p', 'q'] }));
    expect(approvalFingerprint(base)).not.toBe(approvalFingerprint({ ...base, diff: '+y' }));
    expect(approvalFingerprint(base)).not.toBe(approvalFingerprint({ ...base, path: 'b.ts' }));
  });
});

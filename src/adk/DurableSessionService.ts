import { InMemorySessionService, ToolCallIntegrityPlugin } from '@google/adk';
import type {
  AppendEventRequest,
  CreateSessionRequest,
  DeleteSessionRequest,
  Event,
  GetSessionRequest,
  ListSessionsRequest,
  ListSessionsResponse,
  Session,
} from '@google/adk';
import * as fs from 'node:fs';
import * as path from 'node:path';

// v2 marks pre-fix events as restored history. Earlier builds stamped tool
// calls with a random per-run key, so those stamps can never be verified again.
const DURABLE_SESSION_SCHEMA_VERSION = 2;
const MAX_EVENTS_PER_SESSION = 2_000;

interface PersistedSession {
  key: string;
  appName: string;
  userId: string;
  sessionId: string;
  state: Record<string, unknown>;
  events: Event[];
  lastUpdateTime: number;
}

/**
 * Durable ADK session service. Reuses ADK's in-memory event semantics and
 * persists every session (events + state) to a versioned, atomically-written
 * JSON snapshot. Recovers on construction; no provider request is replayed.
 *
 * Honest scope: this is durable JSON, not SQLite; it preserves ordering,
 * event identity, and full event/tool payloads, and rejects newer schemas.
 */
export class DurableSessionService extends InMemorySessionService {
  private readonly keys = new Set<string>();
  private ready: Promise<void>;

  constructor(private readonly snapshotFile: string) {
    super();
    this.ready = this.restore();
  }

  async createSession(request: CreateSessionRequest): Promise<Session> {
    await this.ready;
    const session = await super.createSession(request);
    this.track(session);
    await this.persist();
    return session;
  }

  async getSession(request: GetSessionRequest): Promise<Session | undefined> {
    await this.ready;
    return super.getSession(request);
  }

  async listSessions(request: ListSessionsRequest): Promise<ListSessionsResponse> {
    await this.ready;
    return super.listSessions(request);
  }

  async deleteSession(request: DeleteSessionRequest): Promise<void> {
    await this.ready;
    await super.deleteSession(request);
    this.keys.delete(keyOf(request.appName, request.userId, request.sessionId));
    await this.persist();
  }

  async appendEvent(request: AppendEventRequest): Promise<Event> {
    await this.ready;
    const event = await super.appendEvent(request);
    this.track(request.session);
    await this.persist();
    return event;
  }

  private track(session: Session): void {
    this.keys.add(keyOf(session.appName, session.userId, session.id));
  }

  private async persist(): Promise<void> {
    const sessions: PersistedSession[] = [];
    for (const key of this.keys) {
      const [appName, userId, sessionId] = key.split('\u0001');
      const session = await super.getSession({ appName, userId, sessionId });
      if (!session) { this.keys.delete(key); continue; }
      sessions.push({
        key,
        appName,
        userId,
        sessionId,
        state: session.state ?? {},
        events: session.events.slice(-MAX_EVENTS_PER_SESSION),
        lastUpdateTime: session.lastUpdateTime,
      });
    }
    const payload = JSON.stringify({ version: DURABLE_SESSION_SCHEMA_VERSION, sessions }, null, 2);
    try {
      fs.mkdirSync(path.dirname(this.snapshotFile), { recursive: true });
      const tmp = `${this.snapshotFile}.tmp`;
      fs.writeFileSync(tmp, payload);
      fs.renameSync(tmp, this.snapshotFile);
    } catch { /* durability must not break the model request */ }
  }

  private async restore(): Promise<void> {
    let raw: string;
    try { raw = fs.readFileSync(this.snapshotFile, 'utf8'); } catch { return; }
    let parsed: { version?: number; sessions?: PersistedSession[] };
    try { parsed = JSON.parse(raw) as { version?: number; sessions?: PersistedSession[] }; } catch { return; }
    if (!parsed || !Array.isArray(parsed.sessions)) return;
    const legacy = parsed.version === 1;
    if (parsed.version !== 1 && parsed.version !== DURABLE_SESSION_SCHEMA_VERSION) return;
    for (const session of parsed.sessions) {
      try {
        const restored = await super.createSession({
          appName: session.appName,
          userId: session.userId,
          sessionId: session.sessionId,
          state: session.state ?? {},
        });
        const ordered = [...(session.events ?? [])].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
        for (const event of ordered) {
          // Stamps from v1 were signed with a key that no longer exists. Keep
          // the history but never re-verify or execute those calls.
          await super.appendEvent({ session: restored, event: legacy ? ToolCallIntegrityPlugin.prepareRestoredEvent(event) : event });
        }
        this.keys.add(keyOf(session.appName, session.userId, session.sessionId));
      } catch { /* skip corrupt session, keep others */ }
    }
    if (legacy) await this.persist();
  }
}

function keyOf(appName: string, userId: string, sessionId: string): string {
  return [appName, userId, sessionId].join('\u0001');
}

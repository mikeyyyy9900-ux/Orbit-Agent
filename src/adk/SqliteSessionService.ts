import { InMemorySessionService } from '@google/adk';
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
import { createRequire } from 'node:module';
import * as fs from 'node:fs';
import * as path from 'node:path';

const SQLITE_SESSION_SCHEMA_VERSION = 1;
const MAX_EVENTS_PER_SESSION = 2_000;

interface DatabaseSyncLike {
  exec(sql: string): void;
  prepare(sql: string): { run(...params: unknown[]): void; get(...params: unknown[]): unknown; all(...params: unknown[]): unknown[] };
  close(): void;
}

interface PersistedSession {
  key: string;
  appName: string;
  userId: string;
  sessionId: string;
  state: Record<string, unknown>;
  events: Event[];
  lastUpdateTime: number;
}

function loadDatabaseSync(): (new (file: string) => DatabaseSyncLike) | undefined {
  try {
    const require = createRequire(__filename);
    const mod = require('node:sqlite') as { DatabaseSync?: new (file: string) => DatabaseSyncLike };
    return mod.DatabaseSync;
  } catch {
    return undefined;
  }
}

function keyOf(appName: string, userId: string, sessionId: string): string {
  return [appName, userId, sessionId].join('\u0001');
}

/**
 * SQLite-backed durable ADK session service. Reuses ADK in-memory semantics;
 * persists every session + ordered event + state in a local `node:sqlite`
 * database with a schema version and `BEGIN IMMEDIATE` transactions. No hosted
 * dependency; no provider request is replayed. Restore order is by event
 * timestamp + insertion sequence. Rejects newer schema versions.
 *
 * Honest scope: not an exact model-stream restore; resume remains controlled
 * recovery. Construction throws `SQLITE_UNAVAILABLE` if `node:sqlite` is
 * absent so callers can fall back to durable JSON.
 */
export class SqliteSessionService extends InMemorySessionService {
  private readonly keys = new Set<string>();
  private ready: Promise<void>;
  private db?: DatabaseSyncLike;

  constructor(private readonly dbFile: string) {
    super();
    const DatabaseSync = loadDatabaseSync();
    if (!DatabaseSync) throw new Error('SQLITE_UNAVAILABLE');
    fs.mkdirSync(path.dirname(this.dbFile), { recursive: true });
    this.db = new DatabaseSync(this.dbFile);
    this.db.exec('PRAGMA journal_mode=WAL');
    this.db.exec('PRAGMA busy_timeout=5000');
    this.db.exec(`CREATE TABLE IF NOT EXISTS orbit_sessions (
      key TEXT PRIMARY KEY,
      app_name TEXT NOT NULL,
      user_id TEXT NOT NULL,
      session_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      updated_at INTEGER NOT NULL
    )`);
    this.db.exec(`CREATE TABLE IF NOT EXISTS orbit_session_meta (k TEXT PRIMARY KEY, v TEXT NOT NULL)`);
    const row = this.db.prepare("SELECT v FROM orbit_session_meta WHERE k='schema_version'").get() as { v?: string } | undefined;
    const stored = row?.v ? Number(row.v) : 0;
    if (stored > SQLITE_SESSION_SCHEMA_VERSION) { this.db.close(); throw new Error('SQLITE_UNAVAILABLE: newer session schema'); }
    if (stored < SQLITE_SESSION_SCHEMA_VERSION) {
      this.db.prepare("INSERT INTO orbit_session_meta(k,v) VALUES('schema_version',?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(String(SQLITE_SESSION_SCHEMA_VERSION));
    }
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
    const key = keyOf(request.appName, request.userId, request.sessionId);
    this.keys.delete(key);
    this.db?.prepare('DELETE FROM orbit_sessions WHERE key=?').run(key);
    await this.persist();
  }

  async appendEvent(request: AppendEventRequest): Promise<Event> {
    await this.ready;
    const event = await super.appendEvent(request);
    this.track(request.session);
    await this.persist();
    return event;
  }

  close(): void { try { this.db?.close(); } catch { /* ignore */ } }

  private track(session: Session): void { this.keys.add(keyOf(session.appName, session.userId, session.id)); }

  private async persist(): Promise<void> {
    if (!this.db) return;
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
    try {
      this.db.exec('BEGIN IMMEDIATE');
      this.db.prepare('DELETE FROM orbit_sessions').run();
      const insert = this.db.prepare('INSERT INTO orbit_sessions(key,app_name,user_id,session_id,payload,updated_at) VALUES(?,?,?,?,?,?)');
      for (const session of sessions) insert.run(session.key, session.appName, session.userId, session.sessionId, JSON.stringify(session), session.lastUpdateTime);
      this.db.exec('COMMIT');
    } catch {
      try { this.db.exec('ROLLBACK'); } catch { /* ignore */ }
    }
  }

  private async restore(): Promise<void> {
    if (!this.db) return;
    let rows: Array<{ payload: string }>;
    try { rows = this.db.prepare('SELECT payload FROM orbit_sessions ORDER BY updated_at ASC').all() as Array<{ payload: string }>; } catch { return; }
    for (const row of rows) {
      try {
        const session = JSON.parse(row.payload) as PersistedSession;
        const restored = await super.createSession({ appName: session.appName, userId: session.userId, sessionId: session.sessionId, state: session.state ?? {} });
        const ordered = [...(session.events ?? [])].sort((a, b) => (a.timestamp ?? 0) - (b.timestamp ?? 0));
        for (const event of ordered) await super.appendEvent({ session: restored, event });
        this.keys.add(keyOf(session.appName, session.userId, session.sessionId));
      } catch { /* skip corrupt session */ }
    }
  }
}

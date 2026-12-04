import * as fs from 'node:fs';
import { createRequire } from 'node:module';
import * as path from 'node:path';
import type { DatabaseSync } from 'node:sqlite';
import type { DenseHit, LexicalHit, RagEmbeddingVector, StoredChunk, StoredFile } from './types';
import { buildFtsQuery, lexicalScore, queryTerms, termsForChunk } from './tokenize';

/**
 * Persistent chunk store. SQLite + FTS5 is the primary implementation because
 * it is bundled with Node (no native npm module) and gives real BM25 ranking.
 * Older VS Code hosts without `node:sqlite` fall back to a compact JSON store.
 */
export interface RagStore {
  readonly kind: 'sqlite' | 'json';
  listFiles(): Map<string, StoredFile>;
  getFile(filePath: string): StoredFile | undefined;
  replaceFile(file: StoredFile, chunks: StoredChunk[]): void;
  removeFile(filePath: string): void;
  deleteMissing(keepPaths: Set<string>): number;
  searchLexical(query: string, limit: number): LexicalHit[];
  chunksByPaths(filePaths: string[], limit: number): StoredChunk[];
  getChunks(ids: string[]): StoredChunk[];
  upsertEmbeddings(model: string, vectors: RagEmbeddingVector[]): void;
  searchVectors(query: number[] | Float32Array, model: string, dimensions: number, limit: number): DenseHit[];
  loadVectors(model: string, dimensions: number): Map<string, Float32Array>;
  embeddingCount(model: string): number;
  chunksNeedingEmbedding(model: string, limit: number): StoredChunk[];
  pruneEmbeddings(model: string): void;
  stats(model?: string): { files: number; chunks: number; embeddings: number };
  getMeta(key: string): string | undefined;
  setMeta(key: string, value: string): void;
  clear(): void;
  flush(): void;
  close(): void;
}

type DatabaseSyncConstructor = new (databasePath: string, options?: { open?: boolean }) => DatabaseSync;
const localRequire = createRequire(__filename);
const SCHEMA_VERSION = 1;

export function isRagSqliteAvailable(): boolean {
  try {
    return typeof loadDatabaseSync() === 'function';
  } catch {
    return false;
  }
}

function loadDatabaseSync(): DatabaseSyncConstructor {
  const module = localRequire('node:sqlite') as { DatabaseSync?: DatabaseSyncConstructor };
  if (!module.DatabaseSync) throw new Error('node:sqlite is unavailable');
  return module.DatabaseSync;
}

export function createRagStore(storageRoot: string): RagStore {
  fs.mkdirSync(storageRoot, { recursive: true });
  if (isRagSqliteAvailable()) {
    try {
      return new SqliteRagStore(storageRoot);
    } catch {
      // Fall through to the portable JSON store. The service reports the
      // fallback in status so the user can see why ranking may differ.
    }
  }
  return new JsonRagStore(storageRoot);
}

class SqliteRagStore implements RagStore {
  readonly kind = 'sqlite' as const;
  private readonly db: DatabaseSync;
  private closed = false;

  constructor(storageRoot: string) {
    const database = loadDatabaseSync();
    this.db = new database(path.join(storageRoot, 'rag-index.sqlite'), { open: true });
    this.db.exec('PRAGMA journal_mode=DELETE; PRAGMA synchronous=NORMAL; PRAGMA foreign_keys=ON; PRAGMA busy_timeout=5000;');
    this.migrate();
  }

  listFiles(): Map<string, StoredFile> {
    const rows = this.db.prepare('SELECT path, content_hash, size, mtime, language, chunks, indexed_at FROM rag_files').all() as Array<Record<string, unknown>>;
    const map = new Map<string, StoredFile>();
    for (const row of rows) {
      const file = fileFromRow(row);
      map.set(file.path, file);
    }
    return map;
  }

  getFile(filePath: string): StoredFile | undefined {
    const row = this.db.prepare('SELECT path, content_hash, size, mtime, language, chunks, indexed_at FROM rag_files WHERE path = ?').get(filePath) as Record<string, unknown> | undefined;
    return row ? fileFromRow(row) : undefined;
  }

  replaceFile(file: StoredFile, chunks: StoredChunk[]): void {
    this.transaction(() => {
      for (const id of this.chunkIdsForPath(file.path)) {
        this.db.prepare('DELETE FROM rag_chunks_fts WHERE chunk_id = ?').run(id);
        this.db.prepare('DELETE FROM rag_embeddings WHERE chunk_id = ?').run(id);
      }
      this.db.prepare('DELETE FROM rag_chunks WHERE path = ?').run(file.path);
      this.db.prepare('DELETE FROM rag_files WHERE path = ?').run(file.path);
      this.db.prepare('INSERT INTO rag_files (path, content_hash, size, mtime, language, chunks, indexed_at) VALUES (?,?,?,?,?,?,?)').run(
        file.path, file.contentHash, file.size, file.mtime, file.language, file.chunks, file.indexedAt,
      );
      for (const chunk of chunks) {
        this.db.prepare('INSERT INTO rag_chunks (id, path, start_line, end_line, kind, symbol, content, content_hash, terms, file_hash) VALUES (?,?,?,?,?,?,?,?,?,?)').run(
          chunk.id, chunk.path, chunk.startLine, chunk.endLine, chunk.kind, chunk.symbol ?? null, chunk.content, chunk.contentHash, chunk.terms, chunk.fileHash,
        );
        this.db.prepare('INSERT INTO rag_chunks_fts (chunk_id, path, symbol, terms, content) VALUES (?,?,?,?,?)').run(
          chunk.id, chunk.path, chunk.symbol ?? '', chunk.terms, chunk.content,
        );
      }
    });
  }

  removeFile(filePath: string): void {
    this.transaction(() => this.removeFileInternal(filePath));
  }

  deleteMissing(keepPaths: Set<string>): number {
    const paths = [...this.listFiles().keys()].filter((filePath) => !keepPaths.has(filePath));
    if (paths.length === 0) return 0;
    this.transaction(() => {
      for (const filePath of paths) this.removeFileInternal(filePath);
    });
    return paths.length;
  }

  searchLexical(query: string, limit: number): LexicalHit[] {
    const match = buildFtsQuery(query);
    if (!match) return [];
    try {
      const rows = this.db.prepare(`
        SELECT c.id, c.path, c.start_line, c.end_line, c.kind, c.symbol, c.content, c.content_hash, c.terms, c.file_hash,
               bm25(rag_chunks_fts, 6.0, 10.0, 2.0, 1.0) AS rank
        FROM rag_chunks_fts
        JOIN rag_chunks c ON c.id = rag_chunks_fts.chunk_id
        WHERE rag_chunks_fts MATCH ?
        ORDER BY rank ASC
        LIMIT ?
      `).all(match, Math.max(1, limit)) as Array<Record<string, unknown>>;
      return rows.map((row) => ({ chunk: chunkFromRow(row), bm25: Number(row.rank ?? 0) }));
    } catch {
      return [];
    }
  }

  chunksByPaths(filePaths: string[], limit: number): StoredChunk[] {
    if (filePaths.length === 0) return [];
    const placeholders = filePaths.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT id, path, start_line, end_line, kind, symbol, content, content_hash, terms, file_hash FROM rag_chunks WHERE path IN (${placeholders}) ORDER BY path, start_line LIMIT ?`).all(
      ...filePaths.slice(0, 40), Math.max(1, limit),
    ) as Array<Record<string, unknown>>;
    return rows.map(chunkFromRow);
  }

  getChunks(ids: string[]): StoredChunk[] {
    if (ids.length === 0) return [];
    const unique = [...new Set(ids)].slice(0, 500);
    const placeholders = unique.map(() => '?').join(',');
    const rows = this.db.prepare(`SELECT id, path, start_line, end_line, kind, symbol, content, content_hash, terms, file_hash FROM rag_chunks WHERE id IN (${placeholders})`).all(
      ...unique,
    ) as Array<Record<string, unknown>>;
    const byId = new Map(rows.map((row) => [String(row.id), chunkFromRow(row)]));
    return unique.flatMap((id) => {
      const chunk = byId.get(id);
      return chunk ? [chunk] : [];
    });
  }

  upsertEmbeddings(model: string, vectors: RagEmbeddingVector[]): void {
    if (vectors.length === 0) return;
    this.transaction(() => {
      const statement = this.db.prepare('INSERT OR REPLACE INTO rag_embeddings (chunk_id, model, dimensions, vector, content_hash, updated_at) VALUES (?,?,?,?,?,?)');
      for (const item of vectors) {
        const buffer = Buffer.from(item.vector.buffer, item.vector.byteOffset, item.vector.byteLength);
        statement.run(item.chunkId, model, item.dimensions, buffer, item.contentHash, Date.now());
      }
    });
  }

  searchVectors(query: number[] | Float32Array, model: string, dimensions: number, limit: number): DenseHit[] {
    if (dimensions <= 0) return [];
    const rows = this.db.prepare('SELECT e.chunk_id, e.vector FROM rag_embeddings e JOIN rag_chunks c ON c.id = e.chunk_id WHERE e.model = ? AND e.dimensions = ?').all(model, dimensions) as Array<Record<string, unknown>>;
    const scores: DenseHit[] = [];
    for (const row of rows) {
      const vector = toFloat32(row.vector);
      if (!vector || vector.length !== dimensions) continue;
      scores.push({ chunkId: String(row.chunk_id), score: dot(query, vector, dimensions) });
    }
    return scores.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
  }

  loadVectors(model: string, dimensions: number): Map<string, Float32Array> {
    const rows = this.db.prepare('SELECT chunk_id, vector FROM rag_embeddings WHERE model = ? AND dimensions = ?').all(model, dimensions) as Array<Record<string, unknown>>;
    const map = new Map<string, Float32Array>();
    for (const row of rows) {
      const vector = toFloat32(row.vector);
      if (vector && vector.length === dimensions) map.set(String(row.chunk_id), vector);
    }
    return map;
  }

  embeddingCount(model: string): number {
    const row = this.db.prepare('SELECT COUNT(*) AS count FROM rag_embeddings WHERE model = ?').get(model) as { count?: number } | undefined;
    return Number(row?.count ?? 0);
  }

  chunksNeedingEmbedding(model: string, limit: number): StoredChunk[] {
    const rows = this.db.prepare(`
      SELECT c.id, c.path, c.start_line, c.end_line, c.kind, c.symbol, c.content, c.content_hash, c.terms, c.file_hash
      FROM rag_chunks c
      LEFT JOIN rag_embeddings e ON e.chunk_id = c.id AND e.model = ?
      WHERE e.chunk_id IS NULL OR e.content_hash != c.content_hash
      ORDER BY c.path, c.start_line
      LIMIT ?
    `).all(model, Math.max(1, limit)) as Array<Record<string, unknown>>;
    return rows.map(chunkFromRow);
  }

  pruneEmbeddings(model: string): void {
    this.db.prepare('DELETE FROM rag_embeddings WHERE model != ?').run(model);
  }

  stats(model?: string): { files: number; chunks: number; embeddings: number } {
    const files = this.db.prepare('SELECT COUNT(*) AS count FROM rag_files').get() as { count?: number } | undefined;
    const chunks = this.db.prepare('SELECT COUNT(*) AS count FROM rag_chunks').get() as { count?: number } | undefined;
    const embeddings = model
      ? this.db.prepare('SELECT COUNT(*) AS count FROM rag_embeddings WHERE model = ?').get(model) as { count?: number } | undefined
      : this.db.prepare('SELECT COUNT(*) AS count FROM rag_embeddings').get() as { count?: number } | undefined;
    return { files: Number(files?.count ?? 0), chunks: Number(chunks?.count ?? 0), embeddings: Number(embeddings?.count ?? 0) };
  }

  getMeta(key: string): string | undefined {
    const row = this.db.prepare('SELECT value FROM rag_meta WHERE key = ?').get(key) as { value?: string } | undefined;
    return row?.value;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare('INSERT OR REPLACE INTO rag_meta (key, value) VALUES (?,?)').run(key, value);
  }

  clear(): void {
    this.db.exec('DELETE FROM rag_embeddings; DELETE FROM rag_chunks_fts; DELETE FROM rag_chunks; DELETE FROM rag_files; DELETE FROM rag_meta;');
  }

  flush(): void { /* synchronous SQLite writes are already durable */ }

  close(): void {
    if (this.closed) return;
    try { this.db.close(); } catch { /* already closed */ }
    this.closed = true;
  }

  private chunkIdsForPath(filePath: string): string[] {
    const rows = this.db.prepare('SELECT id FROM rag_chunks WHERE path = ?').all(filePath) as Array<{ id: string }>;
    return rows.map((row) => String(row.id));
  }

  private removeFileInternal(filePath: string): void {
    const ids = this.chunkIdsForPath(filePath);
    for (const id of ids) {
      this.db.prepare('DELETE FROM rag_chunks_fts WHERE chunk_id = ?').run(id);
      this.db.prepare('DELETE FROM rag_embeddings WHERE chunk_id = ?').run(id);
    }
    this.db.prepare('DELETE FROM rag_chunks WHERE path = ?').run(filePath);
    this.db.prepare('DELETE FROM rag_files WHERE path = ?').run(filePath);
  }

  private transaction<T>(task: () => T): T {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const result = task();
      this.db.exec('COMMIT');
      return result;
    } catch (error) {
      try { this.db.exec('ROLLBACK'); } catch { /* already rolled back */ }
      throw error;
    }
  }

  private migrate(): void {
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS rag_files (
        path TEXT PRIMARY KEY, content_hash TEXT NOT NULL, size INTEGER NOT NULL, mtime REAL NOT NULL,
        language TEXT NOT NULL, chunks INTEGER NOT NULL, indexed_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS rag_chunks (
        id TEXT PRIMARY KEY, path TEXT NOT NULL, start_line INTEGER NOT NULL, end_line INTEGER NOT NULL,
        kind TEXT NOT NULL, symbol TEXT, content TEXT NOT NULL, content_hash TEXT NOT NULL, terms TEXT NOT NULL,
        file_hash TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_rag_chunks_path ON rag_chunks(path);
      CREATE VIRTUAL TABLE IF NOT EXISTS rag_chunks_fts USING fts5(
        chunk_id UNINDEXED, path, symbol, terms, content, tokenize='unicode61'
      );
      CREATE TABLE IF NOT EXISTS rag_embeddings (
        chunk_id TEXT NOT NULL, model TEXT NOT NULL, dimensions INTEGER NOT NULL, vector BLOB NOT NULL,
        content_hash TEXT NOT NULL, updated_at INTEGER NOT NULL, PRIMARY KEY(chunk_id, model)
      );
      CREATE INDEX IF NOT EXISTS idx_rag_embeddings_model ON rag_embeddings(model, dimensions);
      CREATE TABLE IF NOT EXISTS rag_meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);
    `);
    this.db.exec(`PRAGMA user_version=${SCHEMA_VERSION};`);
  }
}

interface JsonData {
  version: number;
  files: Record<string, StoredFile>;
  chunks: Record<string, StoredChunk>;
  vectors: Record<string, { chunkId: string; model: string; dimensions: number; contentHash: string; vector: number[] }>;
  meta: Record<string, string>;
}

class JsonRagStore implements RagStore {
  readonly kind = 'json' as const;
  private readonly filePath: string;
  private data: JsonData;
  private dirty = false;

  constructor(storageRoot: string) {
    this.filePath = path.join(storageRoot, 'rag-index.json');
    this.data = this.load();
  }

  listFiles(): Map<string, StoredFile> {
    return new Map(Object.entries(this.data.files).map(([key, value]) => [key, { ...value }]));
  }

  getFile(filePath: string): StoredFile | undefined {
    const value = this.data.files[filePath];
    return value ? { ...value } : undefined;
  }

  replaceFile(file: StoredFile, chunks: StoredChunk[]): void {
    this.removeChunksForPath(file.path);
    this.data.files[file.path] = { ...file };
    for (const chunk of chunks) this.data.chunks[chunk.id] = { ...chunk };
    this.dirty = true;
  }

  removeFile(filePath: string): void {
    this.removeChunksForPath(filePath);
    delete this.data.files[filePath];
    this.dirty = true;
  }

  deleteMissing(keepPaths: Set<string>): number {
    const stale = Object.keys(this.data.files).filter((filePath) => !keepPaths.has(filePath));
    for (const filePath of stale) this.removeFile(filePath);
    return stale.length;
  }

  searchLexical(query: string, limit: number): LexicalHit[] {
    const tokens = queryTerms(query);
    if (tokens.length === 0) return [];
    const hits: LexicalHit[] = [];
    for (const chunk of Object.values(this.data.chunks)) {
      const pathTerms = termsForChunk(chunk.path);
      const symbolTerms = chunk.symbol ? termsForChunk(chunk.symbol) : '';
      const score = lexicalScore(tokens, chunk.content, pathTerms, symbolTerms);
      if (score > 0) hits.push({ chunk, bm25: -score });
    }
    return hits.sort((a, b) => a.bm25 - b.bm25).slice(0, Math.max(1, limit));
  }

  chunksByPaths(filePaths: string[], limit: number): StoredChunk[] {
    const wanted = new Set(filePaths);
    return Object.values(this.data.chunks)
      .filter((chunk) => wanted.has(chunk.path))
      .sort((a, b) => a.path.localeCompare(b.path) || a.startLine - b.startLine)
      .slice(0, Math.max(1, limit));
  }

  getChunks(ids: string[]): StoredChunk[] {
    return [...new Set(ids)].flatMap((id) => {
      const chunk = this.data.chunks[id];
      return chunk ? [chunk] : [];
    });
  }

  upsertEmbeddings(model: string, vectors: RagEmbeddingVector[]): void {
    for (const item of vectors) {
      this.data.vectors[`${model}:${item.chunkId}`] = {
        chunkId: item.chunkId,
        model,
        dimensions: item.dimensions,
        contentHash: item.contentHash,
        vector: Array.from(item.vector),
      };
    }
    if (vectors.length > 0) this.dirty = true;
  }

  searchVectors(query: number[] | Float32Array, model: string, dimensions: number, limit: number): DenseHit[] {
    const hits: DenseHit[] = [];
    for (const item of Object.values(this.data.vectors)) {
      if (item.model !== model || item.dimensions !== dimensions) continue;
      const vector = item.vector;
      if (vector.length !== dimensions) continue;
      let score = 0;
      for (let index = 0; index < dimensions; index += 1) score += Number(query[index] ?? 0) * vector[index];
      hits.push({ chunkId: item.chunkId, score });
    }
    return hits.sort((a, b) => b.score - a.score).slice(0, Math.max(1, limit));
  }

  loadVectors(model: string, dimensions: number): Map<string, Float32Array> {
    const map = new Map<string, Float32Array>();
    for (const item of Object.values(this.data.vectors)) {
      if (item.model !== model || item.dimensions !== dimensions || item.vector.length !== dimensions) continue;
      map.set(item.chunkId, Float32Array.from(item.vector));
    }
    return map;
  }

  embeddingCount(model: string): number {
    return Object.values(this.data.vectors).filter((item) => item.model === model).length;
  }

  chunksNeedingEmbedding(model: string, limit: number): StoredChunk[] {
    const output: StoredChunk[] = [];
    for (const chunk of Object.values(this.data.chunks)) {
      const vector = this.data.vectors[`${model}:${chunk.id}`];
      if (vector && vector.contentHash === chunk.contentHash) continue;
      output.push(chunk);
      if (output.length >= limit) break;
    }
    return output;
  }

  pruneEmbeddings(model: string): void {
    for (const [key, value] of Object.entries(this.data.vectors)) {
      if (value.model !== model) delete this.data.vectors[key];
    }
    this.dirty = true;
  }

  stats(model?: string): { files: number; chunks: number; embeddings: number } {
    const embeddings = model
      ? Object.values(this.data.vectors).filter((item) => item.model === model).length
      : Object.keys(this.data.vectors).length;
    return { files: Object.keys(this.data.files).length, chunks: Object.keys(this.data.chunks).length, embeddings };
  }

  getMeta(key: string): string | undefined {
    return this.data.meta[key];
  }

  setMeta(key: string, value: string): void {
    this.data.meta[key] = value;
    this.dirty = true;
  }

  clear(): void {
    this.data = { version: 1, files: {}, chunks: {}, vectors: {}, meta: {} };
    this.dirty = true;
    this.flush();
  }

  flush(): void {
    if (!this.dirty) return;
    try {
      fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
      const temporary = `${this.filePath}.tmp`;
      fs.writeFileSync(temporary, JSON.stringify(this.data), 'utf8');
      fs.renameSync(temporary, this.filePath);
      this.dirty = false;
    } catch {
      // Keep serving the in-memory index. A later flush may succeed.
    }
  }

  close(): void {
    this.flush();
  }

  private removeChunksForPath(filePath: string): void {
    for (const [id, chunk] of Object.entries(this.data.chunks)) {
      if (chunk.path !== filePath) continue;
      delete this.data.chunks[id];
      for (const key of Object.keys(this.data.vectors)) {
        if (this.data.vectors[key].chunkId === id) delete this.data.vectors[key];
      }
    }
  }

  private load(): JsonData {
    const empty = (): JsonData => ({ version: 1, files: {}, chunks: {}, vectors: {}, meta: {} });
    try {
      if (!fs.existsSync(this.filePath)) return empty();
      const parsed = JSON.parse(fs.readFileSync(this.filePath, 'utf8')) as Partial<JsonData>;
      if (!parsed || parsed.version !== 1 || !parsed.files || !parsed.chunks || !parsed.vectors) return empty();
      return {
        version: 1,
        files: parsed.files as Record<string, StoredFile>,
        chunks: parsed.chunks as Record<string, StoredChunk>,
        vectors: parsed.vectors as JsonData['vectors'],
        meta: (parsed.meta ?? {}) as Record<string, string>,
      };
    } catch {
      try {
        if (fs.existsSync(this.filePath)) fs.renameSync(this.filePath, `${this.filePath}.corrupt-${Date.now()}`);
      } catch { /* best effort */ }
      return empty();
    }
  }
}

function fileFromRow(row: Record<string, unknown>): StoredFile {
  return {
    path: String(row.path),
    contentHash: String(row.content_hash),
    size: Number(row.size ?? 0),
    mtime: Number(row.mtime ?? 0),
    language: String(row.language ?? 'text'),
    chunks: Number(row.chunks ?? 0),
    indexedAt: Number(row.indexed_at ?? 0),
  };
}

function chunkFromRow(row: Record<string, unknown>): StoredChunk {
  return {
    id: String(row.id),
    path: String(row.path),
    startLine: Number(row.start_line ?? 1),
    endLine: Number(row.end_line ?? 1),
    kind: (row.kind as StoredChunk['kind']) ?? 'lines',
    symbol: row.symbol ? String(row.symbol) : undefined,
    content: String(row.content ?? ''),
    contentHash: String(row.content_hash ?? ''),
    terms: String(row.terms ?? ''),
    fileHash: String(row.file_hash ?? ''),
  };
}

function toFloat32(value: unknown): Float32Array | undefined {
  if (value instanceof Uint8Array) {
    const copy = new Uint8Array(value.byteLength);
    copy.set(value);
    return new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
  }
  if (value instanceof ArrayBuffer) return new Float32Array(value.slice(0), 0, Math.floor(value.byteLength / 4));
  if (Buffer.isBuffer(value)) {
    const copy = Buffer.from(value);
    return new Float32Array(copy.buffer, copy.byteOffset, Math.floor(copy.byteLength / 4));
  }
  return undefined;
}

function dot(a: number[] | Float32Array, b: Float32Array, dimensions: number): number {
  let score = 0;
  const length = Math.min(dimensions, b.length, a.length);
  for (let index = 0; index < length; index += 1) score += a[index] * b[index];
  return score;
}

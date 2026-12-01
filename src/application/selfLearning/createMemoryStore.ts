import * as path from 'node:path';
import type { MemoryStorage } from './MemoryStorage';
import { SelfLearningMemoryStore } from './MemoryStore';
import { isSqliteAvailable, SqliteMemoryStore } from './SqliteMemoryStore';

/** SQLite preferred; JSON fallback for older/remote extension hosts without node:sqlite. */
export function createSelfLearningMemoryStore(globalStorageRoot: string): MemoryStorage {
  const root = path.join(globalStorageRoot, 'self-learning');
  if (isSqliteAvailable()) {
    try { return new SqliteMemoryStore(root); } catch { /* fall through */ }
  }
  return new SelfLearningMemoryStore(root);
}

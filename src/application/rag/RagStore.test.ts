import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createRagStore, type RagStore } from './RagStore';
import { termsForChunk } from './tokenize';
import type { StoredChunk, StoredFile } from './types';

const stores: Array<{ store: RagStore; root: string }> = [];

afterEach(() => {
  for (const entry of stores.splice(0)) {
    try { entry.store.close(); } catch { /* already closed */ }
    fs.rmSync(entry.root, { recursive: true, force: true });
  }
});

function temporaryStore(): RagStore {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'orbit-rag-store-'));
  const store = createRagStore(root);
  stores.push({ store, root });
  return store;
}

function chunk(id: string, filePath: string, content: string, symbol?: string): StoredChunk {
  return {
    id,
    path: filePath,
    startLine: 1,
    endLine: 4,
    kind: symbol ? 'symbol' : 'lines',
    symbol,
    content,
    contentHash: `${id}-hash`,
    terms: termsForChunk(`${filePath} ${symbol ?? ''} ${content}`),
    fileHash: 'file-hash',
  };
}

function file(filePath: string, chunks: number): StoredFile {
  return { path: filePath, contentHash: `${filePath}-hash`, size: 100, mtime: 1, language: 'typescript', chunks, indexedAt: Date.now() };
}

describe('RAG persistent store', () => {
  it('ranks FTS5 matches and expands camelCase identifiers', () => {
    const store = temporaryStore();
    store.replaceFile(file('src/billing.ts', 2), [
      chunk('a', 'src/billing.ts', 'export function isEligibleForReversal(amount: number) { return amount > 0; }', 'isEligibleForReversal'),
      chunk('b', 'src/auth.ts', 'export function authenticate(token: string) { return Boolean(token); }', 'authenticate'),
    ]);
    const hits = store.searchLexical('eligible for reversal', 10);
    expect(hits[0]?.chunk.path).toBe('src/billing.ts');
    expect(hits.some((hit) => hit.chunk.symbol === 'isEligibleForReversal')).toBe(true);
    expect(store.searchLexical('isEligibleForReversal', 10)[0]?.chunk.id).toBe('a');
    expect(store.stats().files).toBe(1);
  });

  it('stores and searches normalized vectors with exact cosine ranking', () => {
    const store = temporaryStore();
    store.replaceFile(file('src/a.ts', 2), [
      chunk('a1', 'src/a.ts', 'refund eligibility', 'refund'),
      chunk('a2', 'src/a.ts', 'unrelated vector', 'other'),
    ]);
    store.upsertEmbeddings('fake:model:3', [
      { chunkId: 'a1', contentHash: 'a1-hash', dimensions: 3, vector: Float32Array.from([1, 0, 0]) },
      { chunkId: 'a2', contentHash: 'a2-hash', dimensions: 3, vector: Float32Array.from([0, 1, 0]) },
    ]);
    const hits = store.searchVectors([1, 0, 0], 'fake:model:3', 3, 5);
    expect(hits[0]?.chunkId).toBe('a1');
    expect(store.loadVectors('fake:model:3', 3).get('a2')?.[1]).toBe(1);
    expect(store.embeddingCount('fake:model:3')).toBe(2);
  });

  it('removes deleted files and their chunks atomically', () => {
    const store = temporaryStore();
    store.replaceFile(file('src/a.ts', 1), [chunk('a', 'src/a.ts', 'alpha')]);
    store.replaceFile(file('src/b.ts', 1), [chunk('b', 'src/b.ts', 'beta')]);
    expect(store.deleteMissing(new Set(['src/a.ts']))).toBe(1);
    expect(store.getFile('src/b.ts')).toBeUndefined();
    expect(store.getChunks(['b'])).toEqual([]);
    expect(store.getFile('src/a.ts')?.path).toBe('src/a.ts');
  });
});

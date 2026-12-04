/** Shared types for Orbit's codebase retrieval-augmented generation (RAG) layer. */

import type { RagSettingsView, RagView } from '../../shared/protocol';

export type { RagSettingsView, RagView };

export type RagEmbeddingBackend = 'none' | 'openai-compatible' | 'ollama';

export type RagIndexState = 'disabled' | 'idle' | 'indexing' | 'ready' | 'error';

export type RagChunkKind = 'symbol' | 'lines' | 'markdown' | 'document';

export interface RagSettings {
  enabled: boolean;
  autoIndex: boolean;
  autoInject: boolean;
  respectGitignore: boolean;
  extraExcludes: string[];
  maxFileBytes: number;
  maxFiles: number;
  maxChunkLines: number;
  chunkOverlapLines: number;
  topK: number;
  candidateLimit: number;
  tokenBudget: number;
  embeddingBackend: RagEmbeddingBackend;
  embeddingProviderId?: string;
  embeddingModel: string;
  embeddingDimensions: number;
}

export interface RagProgress {
  phase: 'scanning' | 'reading' | 'embedding' | 'cleaning';
  processed: number;
  total: number;
}

export interface RagStatus {
  enabled: boolean;
  state: RagIndexState;
  root?: string;
  files: number;
  chunks: number;
  embeddedChunks: number;
  storage: 'sqlite' | 'json';
  embeddingBackend: RagEmbeddingBackend;
  embeddingModel?: string;
  embeddingDimensions?: number;
  semanticReady: boolean;
  lastIndexedAt?: number;
  lastIndexDurationMs?: number;
  lastError?: string;
  warning?: string;
  progress?: RagProgress;
}

export interface StoredFile {
  path: string;
  contentHash: string;
  size: number;
  mtime: number;
  language: string;
  chunks: number;
  indexedAt: number;
}

export interface StoredChunk {
  id: string;
  path: string;
  startLine: number;
  endLine: number;
  kind: RagChunkKind;
  symbol?: string;
  content: string;
  contentHash: string;
  terms: string;
  fileHash: string;
}

export interface LexicalHit {
  chunk: StoredChunk;
  bm25: number;
}

export interface DenseHit {
  chunkId: string;
  score: number;
}

export interface RagEmbeddingVector {
  chunkId: string;
  contentHash: string;
  dimensions: number;
  vector: Float32Array;
}

export interface RagSearchOptions {
  limit?: number;
  candidateLimit?: number;
  pathPrefix?: string;
  includeContent?: boolean;
  /** Injectable for tests; production uses the configured embedding client. */
  signal?: AbortSignal;
}

export type RagMatchSource = 'lexical' | 'semantic' | 'hybrid' | 'graph';

export interface RagSearchResult {
  chunkId: string;
  path: string;
  absolutePath: string;
  startLine: number;
  endLine: number;
  kind: RagChunkKind;
  symbol?: string;
  score: number;
  lexicalRank?: number;
  semanticRank?: number;
  sources: RagMatchSource[];
  preview: string;
  content?: string;
}

export interface RagContextResult {
  context: string;
  results: RagSearchResult[];
  tokens: number;
  lexicalCandidates: number;
  semanticCandidates: number;
  graphCandidates: number;
  omitted: number;
  warning?: string;
}

export interface EmbeddingClient {
  readonly backend: Exclude<RagEmbeddingBackend, 'none'>;
  readonly model: string;
  readonly dimensions: number;
  embed(texts: string[], signal?: AbortSignal): Promise<number[][]>;
}

export interface EmbeddingContext {
  client: EmbeddingClient;
  /** Stable storage key: backend:model:dimensions. */
  key: string;
}

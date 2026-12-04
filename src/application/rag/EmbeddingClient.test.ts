import { describe, expect, it } from 'vitest';
import { embeddingsUrlFor, ollamaEmbedUrlFor } from './EmbeddingClient';

describe('embedding endpoint normalization', () => {
  it('appends /embeddings once for OpenAI-compatible bases', () => {
    expect(embeddingsUrlFor('https://api.openai.com/v1')).toBe('https://api.openai.com/v1/embeddings');
    expect(embeddingsUrlFor('https://api.openai.com/v1/')).toBe('https://api.openai.com/v1/embeddings');
    expect(embeddingsUrlFor('https://gateway.example/embeddings')).toBe('https://gateway.example/embeddings');
  });

  it('maps provider profiles with /v1 or legacy /api suffixes to the native Ollama endpoint', () => {
    expect(ollamaEmbedUrlFor('http://localhost:11434')).toBe('http://localhost:11434/api/embed');
    expect(ollamaEmbedUrlFor('http://localhost:11434/v1')).toBe('http://localhost:11434/api/embed');
    expect(ollamaEmbedUrlFor('http://localhost:11434/api')).toBe('http://localhost:11434/api/embed');
    expect(ollamaEmbedUrlFor('http://localhost:11434/api/embed')).toBe('http://localhost:11434/api/embed');
    expect(ollamaEmbedUrlFor('http://localhost:11434/api/embeddings')).toBe('http://localhost:11434/api/embed');
  });
});

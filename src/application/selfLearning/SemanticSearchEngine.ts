/** Offline semantic search. No external embeddings by default; optional provider hook. */
export interface EmbeddingProvider { embed(text: string): number[] | Promise<number[]>; }

export class LocalTfIdfEmbeddingProvider implements EmbeddingProvider {
  embed(text: string): number[] {
    const tokens = tokenize(text);
    const counts = new Map<string, number>();
    for (const token of tokens) counts.set(token, (counts.get(token) ?? 0) + 1);
    const vector = new Array<number>(512).fill(0);
    for (const [token, count] of counts) vector[hash(token) % vector.length] += count;
    return normalize(vector);
  }
}

export class SemanticSearchEngine {
  constructor(private readonly provider: EmbeddingProvider = new LocalTfIdfEmbeddingProvider(), private readonly enabled = true) {}

  async search<T>(query: string, items: T[], textOf: (item: T) => string, limit = 10): Promise<Array<{ item: T; score: number }>> {
    if (!this.enabled || items.length === 0) return [];
    const queryVec = await this.provider.embed(query);
    const scored: Array<{ item: T; score: number }> = [];
    for (const item of items) {
      const vec = await this.provider.embed(textOf(item));
      const score = cosine(queryVec, vec);
      if (score >= 0.05) scored.push({ item, score });
    }
    return scored.sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit));
  }

  /** Keyword fallback when semantic search is disabled/unavailable. */
  keywordSearch<T>(query: string, items: T[], textOf: (item: T) => string, limit = 10): Array<{ item: T; score: number }> {
    const queryTokens = new Set(tokenize(query));
    return items.map((item) => { const tokens = tokenize(textOf(item)); const score = tokens.filter((token) => queryTokens.has(token)).length / Math.max(1, queryTokens.size); return { item, score }; }).filter((entry) => entry.score > 0).sort((a, b) => b.score - a.score).slice(0, Math.max(0, limit));
  }
}

export function tokenize(text: string): string[] { return text.toLowerCase().replace(/[^a-z0-9\s]/g, ' ').split(/\s+/).filter((token) => token.length > 1); }
function cosine(a: number[], b: number[]): number { let dot = 0; const n = Math.min(a.length, b.length); for (let i = 0; i < n; i += 1) dot += a[i] * b[i]; return dot; }
function normalize(vector: number[]): number[] { const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0)); return norm ? vector.map((value) => value / norm) : vector; }
function hash(value: string): number { let h = 0; for (let i = 0; i < value.length; i += 1) { h = (h * 31 + value.charCodeAt(i)) | 0; } return Math.abs(h); }

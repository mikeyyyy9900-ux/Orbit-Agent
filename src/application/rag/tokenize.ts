/**
 * Code-aware tokenisation for the lexical RAG index.
 *
 * FTS5's unicode61 tokenizer treats `isEligibleForReversal` as one token, so a
 * query for "eligible reversal" would miss it. We index an expanded `terms`
 * column that contains the original identifier plus its camelCase / snake_case
 * parts. The same expansion is applied to queries before they reach FTS5.
 */

const STOP_WORDS = new Set([
  'a', 'an', 'and', 'are', 'as', 'at', 'be', 'been', 'but', 'by', 'can', 'could',
  'did', 'do', 'does', 'for', 'from', 'had', 'has', 'have', 'how', 'i', 'if',
  'in', 'into', 'is', 'it', 'its', 'me', 'my', 'of', 'on', 'or', 'our', 'please',
  'should', 'so', 'some', 'than', 'that', 'the', 'their', 'them', 'then', 'there',
  'these', 'they', 'this', 'those', 'to', 'was', 'we', 'were', 'what', 'when',
  'where', 'which', 'while', 'who', 'why', 'will', 'with', 'would', 'you', 'your',
]);

const MAX_INDEX_TERMS = 2_000;
const MAX_QUERY_TERMS = 24;

/** Split an identifier or path component into lower-case searchable parts. */
export function splitIdentifier(value: string): string[] {
  const spaced = value
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .replace(/([A-Za-z])([0-9])/g, '$1 $2')
    .replace(/([0-9])([A-Za-z])/g, '$1 $2');
  return spaced
    .split(/[^A-Za-z0-9]+/)
    .map((part) => part.toLowerCase())
    .filter(Boolean);
}

/**
 * Indexable terms for a chunk. Includes full identifiers as well as their
 * parts, because exact identifiers are often the strongest code signal.
 */
export function codeTerms(text: string, options: { maxTerms?: number; keepStopWords?: boolean } = {}): string[] {
  const maxTerms = options.maxTerms ?? MAX_INDEX_TERMS;
  const rawTokens = text.match(/[A-Za-z0-9_$][A-Za-z0-9_$.-]*/g) ?? [];
  const terms: string[] = [];
  const seen = new Set<string>();
  const add = (term: string) => {
    if (term.length < 2 || terms.length >= maxTerms || seen.has(term)) return;
    seen.add(term);
    terms.push(term);
  };
  for (const raw of rawTokens) {
    const lower = raw.toLowerCase();
    if (!options.keepStopWords && STOP_WORDS.has(lower)) continue;
    add(lower);
    for (const part of splitIdentifier(raw)) {
      if (!options.keepStopWords && STOP_WORDS.has(part)) continue;
      add(part);
    }
  }
  return terms;
}

/** Compact, safe FTS5 MATCH expression. Every term is quoted. */
export function buildFtsQuery(query: string): string {
  const terms = codeTerms(query, { maxTerms: MAX_QUERY_TERMS, keepStopWords: false });
  if (terms.length === 0) return '';
  return terms.map((term) => `"${term.replace(/"/g, '""')}"`).join(' OR ');
}

/** Query terms used for heuristic reranking outside FTS5. */
export function queryTerms(query: string): string[] {
  return codeTerms(query, { maxTerms: 32, keepStopWords: false });
}

/** Terms used to index a file path and symbol name without the content weight. */
export function metadataTerms(...values: Array<string | undefined>): string {
  return codeTerms(values.filter(Boolean).join(' '), { maxTerms: 160 }).join(' ');
}

/**
 * Approximate BM25 for the JSON fallback (node:sqlite unavailable). This is
 * intentionally simple; the SQLite path uses FTS5's real BM25 implementation.
 */
export function lexicalScore(queryTokens: string[], text: string, pathTerms: string, symbolTerms: string): number {
  if (queryTokens.length === 0) return 0;
  const haystack = ` ${text.toLowerCase()} ${pathTerms} ${symbolTerms} `;
  let score = 0;
  for (const token of queryTokens) {
    let count = 0;
    let index = haystack.indexOf(token);
    while (index >= 0 && count < 20) {
      count += 1;
      index = haystack.indexOf(token, index + token.length);
    }
    if (count > 0) {
      const symbolBoost = symbolTerms.includes(token) ? 1.5 : 1;
      const pathBoost = pathTerms.includes(token) ? 0.5 : 0;
      score += (1 + Math.log(count)) * (1 + symbolBoost + pathBoost);
    }
  }
  return score / Math.sqrt(Math.max(1, queryTokens.length));
}

/** FTS5 phrase-safe content terms; used by the fallback store and tests. */
export function termsForChunk(text: string): string {
  return codeTerms(text, { maxTerms: MAX_INDEX_TERMS }).join(' ');
}

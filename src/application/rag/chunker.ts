import type { RagChunkKind } from './types';

/**
 * Deterministic, symbol-aware chunking without native parser dependencies.
 *
 * Orbit ships as a pure JavaScript VSIX, so the indexer cannot assume a
 * tree-sitter native binding is present. This chunker uses language-aware
 * declaration detection plus brace/indentation matching. It is intentionally
 * conservative: when a construct cannot be matched it falls back to bounded
 * line windows, so no file is silently dropped.
 */

export interface ChunkOptions {
  maxLines?: number;
  overlapLines?: number;
  maxChars?: number;
}

export interface ChunkDraft {
  startLine: number;
  endLine: number;
  kind: RagChunkKind;
  symbol?: string;
  content: string;
}

interface SymbolSpan {
  start: number;
  end: number;
  symbol: string;
}

const DEFAULT_MAX_LINES = 80;
const DEFAULT_OVERLAP_LINES = 8;
const DEFAULT_MAX_CHARS = 10_000;

export function chunkFile(relativePath: string, content: string, options: ChunkOptions = {}): ChunkDraft[] {
  if (!content) return [];
  const maxLines = clampInt(options.maxLines ?? DEFAULT_MAX_LINES, 8, 400);
  const overlap = clampInt(options.overlapLines ?? DEFAULT_OVERLAP_LINES, 0, Math.max(0, maxLines - 1));
  const maxChars = clampInt(options.maxChars ?? DEFAULT_MAX_CHARS, 500, 60_000);
  const normalized = content.replace(/\r\n?/g, '\n');
  const lines = normalized.split('\n');
  if (lines.length === 1 && lines[0] === '') return [];

  const language = languageFromPath(relativePath);
  if (language === 'markdown') return chunkMarkdown(lines, maxLines, overlap, maxChars);
  if (!isCodeLanguage(language)) return windowChunks(lines, 0, lines.length, 'document', undefined, maxLines, overlap, maxChars);

  const spans = extractSymbolSpans(lines, language, maxLines);
  if (spans.length === 0) return windowChunks(lines, 0, lines.length, 'lines', undefined, maxLines, overlap, maxChars);

  const chunks: ChunkDraft[] = [];
  let coveredUntil = 0;
  for (const span of spans) {
    if (span.start > coveredUntil) {
      chunks.push(...windowChunks(lines, coveredUntil, span.start, 'lines', undefined, maxLines, overlap, maxChars));
    }
    chunks.push(...windowChunks(lines, span.start, span.end + 1, 'symbol', span.symbol, maxLines, overlap, maxChars));
    coveredUntil = Math.max(coveredUntil, span.end + 1);
  }
  if (coveredUntil < lines.length) {
    chunks.push(...windowChunks(lines, coveredUntil, lines.length, 'lines', undefined, maxLines, overlap, maxChars));
  }
  return dedupeChunks(chunks);
}

function chunkMarkdown(lines: string[], maxLines: number, overlap: number, maxChars: number): ChunkDraft[] {
  const headings: Array<{ index: number; title: string }> = [];
  for (let index = 0; index < lines.length; index += 1) {
    const match = /^\s{0,3}(#{1,6})\s+(.+?)\s*#*\s*$/.exec(lines[index]);
    if (match) headings.push({ index, title: match[2].slice(0, 160) });
  }
  if (headings.length === 0) return windowChunks(lines, 0, lines.length, 'markdown', undefined, maxLines, overlap, maxChars);
  const chunks: ChunkDraft[] = [];
  if (headings[0].index > 0) {
    chunks.push(...windowChunks(lines, 0, headings[0].index, 'markdown', undefined, maxLines, overlap, maxChars));
  }
  for (let index = 0; index < headings.length; index += 1) {
    const start = headings[index].index;
    const end = headings[index + 1]?.index ?? lines.length;
    chunks.push(...windowChunks(lines, start, end, 'markdown', headings[index].title, maxLines, overlap, maxChars));
  }
  return dedupeChunks(chunks);
}

function windowChunks(
  lines: string[],
  start: number,
  end: number,
  kind: RagChunkKind,
  symbol: string | undefined,
  maxLines: number,
  overlap: number,
  maxChars: number,
): ChunkDraft[] {
  if (end <= start) return [];
  const ranges: Array<{ start: number; end: number }> = [];
  const step = Math.max(1, maxLines - overlap);
  for (let cursor = start; cursor < end; cursor += step) {
    const rangeEnd = Math.min(cursor + maxLines, end);
    ranges.push({ start: cursor, end: rangeEnd });
    if (rangeEnd >= end) break;
  }
  // Merge a tiny tail into its predecessor instead of emitting a 1-2 line
  // fragment that carries almost no retrievable meaning.
  if (ranges.length > 1) {
    const tail = ranges[ranges.length - 1];
    const previous = ranges[ranges.length - 2];
    if (tail.end - tail.start < Math.min(6, Math.ceil(maxLines / 4)) && tail.end - previous.start <= maxLines + 8) {
      previous.end = tail.end;
      ranges.pop();
    }
  }
  return ranges.flatMap((range) => {
    let text = lines.slice(range.start, range.end).join('\n');
    if (!text.trim()) return [];
    if (text.length > maxChars) {
      text = `${text.slice(0, maxChars - 60)}\n[… chunk truncated at ${maxChars} characters …]`;
    }
    return [{ startLine: range.start + 1, endLine: range.end, kind, symbol, content: text }];
  });
}

function dedupeChunks(chunks: ChunkDraft[]): ChunkDraft[] {
  const seen = new Set<string>();
  const output: ChunkDraft[] = [];
  for (const chunk of chunks) {
    const key = `${chunk.startLine}:${chunk.endLine}:${chunk.content.length}:${chunk.content.slice(0, 120)}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(chunk);
  }
  return output.sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);
}

function extractSymbolSpans(lines: string[], language: string, maxLines: number): SymbolSpan[] {
  const fullText = lines.join('\n');
  const lineOffsets = lineStartOffsets(fullText, lines.length);
  const raw: SymbolSpan[] = [];
  const braceLanguage = usesBraces(language);
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index];
    if (isCommentOnlyLine(line)) continue;
    const declaration = matchDeclaration(line, language);
    if (!declaration) continue;
    let start = index;
    // Keep decorators/annotations attached to the declaration they describe.
    while (start > 0 && /^\s*[@[]/.test(lines[start - 1]) && lines[start - 1].trim().length > 0) start -= 1;
    let end = index;
    if (language === 'python') {
      end = pythonBlockEnd(lines, index);
      if (end === index && /:\s*$/.test(line)) end = index;
    } else if (braceLanguage) {
      const openOffset = findOpeningBrace(fullText, lineOffsets[index], Math.min(fullText.length, lineOffsets[Math.min(index + 4, lines.length)] ?? fullText.length));
      if (openOffset >= 0) {
        const closeOffset = findMatchingBrace(fullText, openOffset);
        if (closeOffset >= 0) {
          end = lineIndexAtOffset(fullText, lineOffsets, closeOffset, lines.length);
        } else {
          end = Math.min(lines.length - 1, index + Math.min(maxLines, 40));
        }
      } else {
        // Type aliases and declarations without a body: include a short tail
        // until a blank line or semicolon so multi-line generics are not lost.
        end = Math.min(lines.length - 1, index + 4);
        for (let cursor = index; cursor <= end; cursor += 1) {
          if (/;\s*$/.test(lines[cursor])) { end = cursor; break; }
        }
      }
    }
    if (end < start) end = start;
    raw.push({ start, end, symbol: declaration });
  }

  if (raw.length === 0) return [];
  raw.sort((a, b) => a.start - b.start || b.end - a.end || a.symbol.localeCompare(b.symbol));
  const suppressed = new Set<number>();
  for (let index = 0; index < raw.length; index += 1) {
    if (suppressed.has(index)) continue;
    const span = raw[index];
    const children: number[] = [];
    for (let child = 0; child < raw.length; child += 1) {
      if (child === index) continue;
      const other = raw[child];
      if (other.start >= span.start && other.end <= span.end && (other.start > span.start || other.end < span.end)) {
        children.push(child);
      }
    }
    if (children.length === 0) continue;
    const length = span.end - span.start + 1;
    if (length <= maxLines) {
      for (const child of children) suppressed.add(child);
    } else {
      // A large class/enum/impl is more useful as its members than as one
      // oversized chunk; keep the children and let the gap filler cover the
      // declaration line itself.
      suppressed.add(index);
    }
  }
  const accepted = raw.filter((_, index) => !suppressed.has(index));
  // Drop exact duplicates that can occur with overlapping declaration regexes.
  const seen = new Set<string>();
  return accepted.filter((span) => {
    const key = `${span.start}:${span.end}:${span.symbol}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function matchDeclaration(line: string, language: string): string | undefined {
  const trimmed = line.trimStart();
  if (!trimmed) return undefined;
  if (language === 'python') {
    const match = /^(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/.exec(trimmed);
    return match?.[1];
  }
  if (language === 'ruby') {
    const match = /^(?:def|class|module)\s+(?:self\.)?([A-Za-z_]\w*[!?=]?)/.exec(trimmed);
    return match?.[1];
  }
  if (language === 'shell') {
    const match = /^(?:function\s+)?([A-Za-z_]\w*)\s*\(\)\s*\{/.exec(trimmed);
    return match?.[1];
  }
  const ts = /^(?:export\s+)?(?:default\s+)?(?:declare\s+)?(?:abstract\s+)?(?:async\s+)?(?:function\*?|class|interface|type|enum|namespace|module)\s+([A-Za-z_$][\w$]*)/.exec(trimmed);
  if (ts) return ts[1];
  const arrow = /^(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*(?::[^=]+)?=\s*(?:async\s*)?(?:\([^)]*\)|[A-Za-z_$][\w$]*)\s*=>/.exec(trimmed);
  if (arrow) return arrow[1];
  if (language === 'go') {
    const go = /^(?:func\s+(?:\([^)]*\)\s*)?|type\s+)([A-Za-z_]\w*)/.exec(trimmed);
    if (go) return go[1];
  }
  if (language === 'rust') {
    const rust = /^(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:unsafe\s+)?(?:const\s+)?(?:fn|struct|enum|trait|mod|type|union)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (rust) return rust[1];
    const impl = /^(?:pub(?:\([^)]*\))?\s+)?impl(?:<[^>]*>)?\s+(?:[A-Za-z_]\w*::)*([A-Za-z_]\w*)/.exec(trimmed);
    if (impl) return impl[1];
  }
  if (language === 'php') {
    const php = /^(?:(?:public|private|protected|static|final|abstract|readonly)\s+)*function\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (php) return php[1];
    const phpClass = /^(?:abstract\s+|final\s+)?(?:class|interface|trait|enum)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (phpClass) return phpClass[1];
  }
  if (language === 'swift') {
    const swift = /^(?:(?:public|private|internal|open|static|final|override|mutating|async|nonisolated)\s+)*(?:func|class|struct|enum|protocol|extension|actor)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (swift) return swift[1];
  }
  if (['java', 'kotlin', 'scala', 'csharp', 'dart', 'cpp', 'c', 'objective-c'].includes(language)) {
    const type = /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|data|export|partial|friend|inline|constexpr|virtual|override|synchronized|native|default)\s+)*(?:class|interface|enum|record|struct|object|namespace|union)\s+([A-Za-z_]\w*)/.exec(trimmed);
    if (type) return type[1];
    const method = /^(?:(?:public|private|protected|internal|static|final|abstract|sealed|open|data|override|suspend|async|synchronized|native|default|virtual|inline|constexpr|explicit|friend)\s+)*(?:fun\s+)?(?:[A-Za-z_][\w<>\[\],.?*&:~]*\s+)+([A-Za-z_]\w*)\s*\([^;]*\)\s*(?:const\s*)?(?:\{|$)/.exec(trimmed);
    if (method && !CONTROL_KEYWORDS.has(method[1])) return method[1];
    const ctor = /^(?:(?:public|private|protected|internal)\s+)?([A-Z][A-Za-z0-9_]*)\s*\([^;]*\)\s*(?:\{|$)/.exec(trimmed);
    if (ctor) return ctor[1];
  }
  if (['typescript', 'javascript', 'vue', 'svelte', 'astro'].includes(language)) {
    const method = /^(?:(?:public|private|protected|static|readonly|async|override|get|set|abstract|declare)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^;]*\)\s*(?::[^={]+)?\s*\{/.exec(trimmed);
    if (method && !CONTROL_KEYWORDS.has(method[1])) return method[1];
    const signatureOnly = /^(?:(?:public|private|protected|static|readonly|async|override|get|set|abstract|declare)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]+>)?\s*\([^;]*\)\s*(?::[^={]+)?\s*$/.exec(trimmed);
    if (signatureOnly && !CONTROL_KEYWORDS.has(signatureOnly[1])) return signatureOnly[1];
  }
  return undefined;
}

const CONTROL_KEYWORDS = new Set(['if', 'for', 'while', 'switch', 'catch', 'return', 'function', 'new', 'await', 'yield', 'else', 'do', 'try', 'finally']);

function pythonBlockEnd(lines: string[], declarationIndex: number): number {
  const baseIndent = leadingSpaces(lines[declarationIndex]);
  let end = declarationIndex;
  let seenBody = false;
  for (let index = declarationIndex + 1; index < lines.length; index += 1) {
    const line = lines[index];
    if (!line.trim()) { end = index; continue; }
    if (line.trimStart().startsWith('#')) { end = index; continue; }
    const indent = leadingSpaces(line);
    if (indent <= baseIndent) break;
    seenBody = true;
    end = index;
  }
  return seenBody ? end : declarationIndex;
}

function leadingSpaces(value: string): number {
  let count = 0;
  while (count < value.length && value[count] === ' ') count += 1;
  return count;
}

function usesBraces(language: string): boolean {
  return !['python', 'ruby', 'shell', 'markdown'].includes(language);
}

function isCodeLanguage(language: string): boolean {
  return !['markdown', 'text', 'json', 'jsonc', 'yaml', 'toml', 'ini', 'xml', 'html', 'css', 'scss', 'sass', 'less', 'rst', 'asciidoc', 'sql', 'graphql', 'protobuf'].includes(language);
}

function isCommentOnlyLine(line: string): boolean {
  const trimmed = line.trimStart();
  return trimmed.startsWith('//') || trimmed.startsWith('/*') || trimmed.startsWith('*') || trimmed.startsWith('#') || trimmed.startsWith('--');
}

function lineStartOffsets(text: string, count: number): number[] {
  const offsets = new Array<number>(count).fill(0);
  let offset = 0;
  for (let index = 0; index < count; index += 1) {
    offsets[index] = offset;
    const next = text.indexOf('\n', offset);
    offset = next < 0 ? text.length : next + 1;
  }
  return offsets;
}

function lineIndexAtOffset(text: string, lineOffsets: number[], offset: number, lineCount: number): number {
  let low = 0;
  let high = lineOffsets.length - 1;
  while (low <= high) {
    const middle = (low + high) >> 1;
    const start = lineOffsets[middle];
    const next = middle + 1 < lineOffsets.length ? lineOffsets[middle + 1] : text.length + 1;
    if (offset < start) high = middle - 1;
    else if (offset >= next) low = middle + 1;
    else return Math.min(middle, lineCount - 1);
  }
  return Math.max(0, Math.min(lineCount - 1, low));
}

/** Find the first real `{` starting at `offset`, skipping strings/comments. */
function findOpeningBrace(text: string, offset: number, limit: number): number {
  const end = Math.max(offset, Math.min(limit, text.length));
  for (let index = offset; index < end; index += 1) {
    const char = text[index];
    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2);
      if (newline < 0) return -1;
      index = newline;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close < 0) return -1;
      index = close + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      index = skipString(text, index) - 1;
      continue;
    }
    if (char === '{') return index;
  }
  return -1;
}

function findMatchingBrace(text: string, openOffset: number): number {
  let depth = 0;
  for (let index = openOffset; index < text.length; index += 1) {
    const char = text[index];
    if (char === '/' && text[index + 1] === '/') {
      const newline = text.indexOf('\n', index + 2);
      if (newline < 0) return -1;
      index = newline;
      continue;
    }
    if (char === '/' && text[index + 1] === '*') {
      const close = text.indexOf('*/', index + 2);
      if (close < 0) return -1;
      index = close + 1;
      continue;
    }
    if (char === '"' || char === "'" || char === '`') {
      index = skipString(text, index) - 1;
      continue;
    }
    if (char === '{') depth += 1;
    else if (char === '}') {
      depth -= 1;
      if (depth === 0) return index;
    }
  }
  return -1;
}

function skipString(text: string, start: number): number {
  const quote = text[start];
  let index = start + 1;
  while (index < text.length) {
    if (text[index] === '\\') {
      index += 2;
      continue;
    }
    if (text[index] === quote) return index + 1;
    if (quote !== '`' && text[index] === '\n') return index;
    index += 1;
  }
  return text.length;
}

export function languageFromPath(filePath: string): string {
  const extension = (filePath.match(/\.[^.\\/]+$/)?.[0] ?? '').toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
    '.py': 'python', '.pyi': 'python', '.go': 'go', '.rs': 'rust',
    '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.scala': 'scala',
    '.cs': 'csharp', '.fs': 'fsharp', '.vb': 'visualbasic',
    '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.c': 'c', '.h': 'c', '.hh': 'cpp', '.hpp': 'cpp',
    '.swift': 'swift', '.m': 'objective-c', '.mm': 'objective-c',
    '.rb': 'ruby', '.php': 'php', '.lua': 'lua', '.r': 'r', '.jl': 'julia', '.dart': 'dart',
    '.sh': 'shell', '.ps1': 'powershell', '.bash': 'shell', '.zsh': 'shell',
    '.vue': 'vue', '.svelte': 'svelte', '.astro': 'astro',
    '.md': 'markdown', '.mdx': 'markdown', '.markdown': 'markdown', '.txt': 'text', '.rst': 'rst', '.adoc': 'asciidoc',
    '.json': 'json', '.jsonc': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.ini': 'ini', '.xml': 'xml',
    '.sql': 'sql', '.graphql': 'graphql', '.gql': 'graphql', '.proto': 'protobuf',
    '.html': 'html', '.css': 'css', '.scss': 'scss', '.sass': 'sass', '.less': 'less',
  };
  return map[extension] ?? 'text';
}

function clampInt(value: number, min: number, max: number): number {
  if (!Number.isFinite(value)) return min;
  return Math.min(max, Math.max(min, Math.floor(value)));
}

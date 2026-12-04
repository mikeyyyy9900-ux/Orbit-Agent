import * as fs from 'node:fs/promises';
import * as path from 'node:path';

/**
 * Small, dependency-free gitignore-compatible matcher. It supports the rules
 * that matter for indexing: comments, negation, directory-only patterns,
 * anchoring, `*`, `?` and `**`. It is not a full git implementation, so the UI
 * and docs describe it as `.gitignore`-style rather than byte-identical.
 */

export const DEFAULT_IGNORED_DIRECTORIES = [
  '.git',
  'node_modules',
  '.pnpm-store',
  '.yarn',
  'dist',
  'out',
  'build',
  'coverage',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.turbo',
  '.cache',
  '.parcel-cache',
  'target',
  'vendor',
  'bin',
  'obj',
  '.venv',
  'venv',
  '__pycache__',
  '.mypy_cache',
  '.pytest_cache',
  '.ruff_cache',
  '.idea',
  '.vs',
  '.orbit',
  '.orbit-agent',
];

export const DEFAULT_IGNORED_FILES = [
  'package-lock.json',
  'pnpm-lock.yaml',
  'yarn.lock',
  'bun.lockb',
  'composer.lock',
  'Cargo.lock',
  'poetry.lock',
  '.DS_Store',
];

interface IgnoreRule {
  base: string;
  negated: boolean;
  directoryOnly: boolean;
  regex: RegExp;
}

export interface IgnoreOptions {
  respectGitignore?: boolean;
  extraExcludes?: string[];
}

export class IgnoreMatcher {
  private readonly rules: IgnoreRule[] = [];
  private readonly respectGitignore: boolean;

  constructor(options: IgnoreOptions = {}) {
    this.respectGitignore = options.respectGitignore !== false;
    // Dependency, build and generated directories are always excluded. This is
    // a performance and safety boundary, not a user preference. The directory
    // patterns are unanchored so nested `node_modules`/`dist` trees are pruned
    // before traversal as well.
    for (const directory of DEFAULT_IGNORED_DIRECTORIES) this.addLine(`${directory}/`, '');
    for (const file of DEFAULT_IGNORED_FILES) this.addLine(file, '');
    for (const pattern of options.extraExcludes ?? []) this.addLine(pattern, '');
  }

  /** Load ignore files for one directory. Later (deeper) rules win. */
  async loadDirectory(directory: string, root: string): Promise<void> {
    if (!this.respectGitignore) return;
    const base = toPosix(path.relative(root, directory));
    const files = ['.gitignore', '.orbitignore'];
    for (const file of files) {
      let contents: string;
      try {
        contents = await fs.readFile(path.join(directory, file), 'utf8');
      } catch {
        continue;
      }
      for (const line of contents.split(/\r?\n/)) this.addLine(line, base);
    }
  }

  addLine(rawLine: string, base: string): void {
    let line = rawLine.replace(/\r$/, '');
    if (!line.trim() || line.trimStart().startsWith('#')) return;
    // Trailing spaces are ignored unless escaped. This is a deliberately
    // simple approximation of git's escaping rules.
    line = line.replace(/(?<!\\)\s+$/, '');
    if (!line) return;
    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    }
    if (line.startsWith('\\!') || line.startsWith('\\#')) line = line.slice(1);
    let directoryOnly = false;
    if (line.endsWith('/')) {
      directoryOnly = true;
      line = line.slice(0, -1);
    }
    let anchored = false;
    if (line.startsWith('/')) {
      anchored = true;
      line = line.slice(1);
    }
    if (!line) return;
    if (line.includes('/')) anchored = true;
    const body = globToRegex(line);
    if (!body) return;
    const prefix = anchored ? '^' : '(?:^|/)';
    const suffix = directoryOnly ? '(?:/|$)' : '(?:$|/)';
    try {
      this.rules.push({
        base: normalizeBase(base),
        negated,
        directoryOnly,
        regex: new RegExp(`${prefix}${body}${suffix}`, process.platform === 'win32' ? 'i' : ''),
      });
    } catch {
      // A malformed pattern must never make indexing fail; ignore it.
    }
  }

  /** True when a workspace-relative path is ignored by the current rule set. */
  isIgnored(relativePath: string, isDirectory = false): boolean {
    const target = normalizeRelative(relativePath);
    if (!target || target === '.') return false;
    let ignored = false;
    for (const rule of this.rules) {
      const local = relativeToBase(target, rule.base);
      if (local === undefined) continue;
      if (rule.directoryOnly && !isDirectory && !local.includes('/')) {
        // A trailing-slash rule matches a directory and everything under it.
        continue;
      }
      if (rule.regex.test(local)) {
        ignored = !rule.negated;
        continue;
      }
      // Match parent directories so `foo/` ignores `foo/bar.ts`.
      const segments = local.split('/');
      for (let index = 1; index < segments.length; index += 1) {
        const parent = `${segments.slice(0, index).join('/')}/`;
        if (rule.regex.test(parent)) {
          ignored = !rule.negated;
          break;
        }
      }
    }
    return ignored;
  }
}

/** Pre-compiled exclusions for paths that must never enter the index. */
export function isAlwaysExcluded(relativePath: string): boolean {
  const value = normalizeRelative(relativePath);
  if (!value) return true;
  if (/(^|\/)(node_modules|\.git|\.orbit|dist|out|build|coverage|\.next|target|obj)(\/|$)/i.test(value)) return true;
  if (/(^|\/)[^/]+\.min\.(js|css)$/i.test(value)) return true;
  return false;
}

function globToRegex(glob: string): string {
  let output = '';
  let index = 0;
  while (index < glob.length) {
    const char = glob[index];
    if (char === '*') {
      if (glob[index + 1] === '*') {
        const followedBySlash = glob[index + 2] === '/';
        output += followedBySlash ? '(?:.*/)?' : '.*';
        index += followedBySlash ? 3 : 2;
        continue;
      }
      output += '[^/]*';
      index += 1;
      continue;
    }
    if (char === '?') {
      output += '[^/]';
      index += 1;
      continue;
    }
    if (char === '[') {
      const end = glob.indexOf(']', index + 1);
      if (end > index + 1) {
        output += glob.slice(index, end + 1);
        index = end + 1;
        continue;
      }
    }
    output += char.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    index += 1;
  }
  return output;
}

function normalizeBase(base: string): string {
  const value = normalizeRelative(base);
  return value === '.' ? '' : value;
}

function normalizeRelative(value: string): string {
  return value.replace(/\\/g, '/').replace(/^\.\//, '').replace(/^\/+/, '').replace(/\/+$/, '');
}

function toPosix(value: string): string {
  return value.replace(/\\/g, '/');
}

function relativeToBase(target: string, base: string): string | undefined {
  if (!base) return target;
  if (target === base) return '';
  if (!target.startsWith(`${base}/`)) return undefined;
  return target.slice(base.length + 1);
}

/** Supported text source and documentation extensions. */
export const INDEXABLE_EXTENSIONS = new Set([
  '.ts', '.tsx', '.js', '.jsx', '.mjs', '.cjs', '.mts', '.cts',
  '.py', '.pyi', '.go', '.rs', '.java', '.kt', '.kts', '.scala',
  '.cs', '.fs', '.vb', '.cpp', '.cc', '.cxx', '.c', '.h', '.hh', '.hpp',
  '.swift', '.m', '.mm', '.rb', '.php', '.lua', '.r', '.jl', '.dart',
  '.sql', '.graphql', '.gql', '.proto', '.sh', '.ps1', '.bash', '.zsh',
  '.vue', '.svelte', '.astro', '.html', '.css', '.scss', '.sass', '.less',
  '.md', '.mdx', '.markdown', '.txt', '.rst', '.adoc',
  '.json', '.jsonc', '.yaml', '.yml', '.toml', '.ini', '.xml',
]);

export function languageForFile(filePath: string): string {
  const extension = path.extname(filePath).toLowerCase();
  const map: Record<string, string> = {
    '.ts': 'typescript', '.tsx': 'typescript', '.mts': 'typescript', '.cts': 'typescript',
    '.js': 'javascript', '.jsx': 'javascript', '.mjs': 'javascript', '.cjs': 'javascript',
    '.py': 'python', '.pyi': 'python', '.go': 'go', '.rs': 'rust',
    '.java': 'java', '.kt': 'kotlin', '.kts': 'kotlin', '.scala': 'scala',
    '.cs': 'csharp', '.fs': 'fsharp', '.vb': 'visualbasic',
    '.cpp': 'cpp', '.cc': 'cpp', '.cxx': 'cpp', '.c': 'c', '.h': 'c', '.hh': 'cpp', '.hpp': 'cpp',
    '.swift': 'swift', '.m': 'objective-c', '.mm': 'objective-c',
    '.rb': 'ruby', '.php': 'php', '.lua': 'lua', '.r': 'r', '.jl': 'julia', '.dart': 'dart',
    '.sql': 'sql', '.graphql': 'graphql', '.gql': 'graphql', '.proto': 'protobuf',
    '.sh': 'shell', '.ps1': 'powershell', '.bash': 'shell', '.zsh': 'shell',
    '.vue': 'vue', '.svelte': 'svelte', '.astro': 'astro',
    '.html': 'html', '.css': 'css', '.scss': 'scss', '.sass': 'sass', '.less': 'less',
    '.md': 'markdown', '.mdx': 'markdown', '.markdown': 'markdown', '.txt': 'text', '.rst': 'rst', '.adoc': 'asciidoc',
    '.json': 'json', '.jsonc': 'json', '.yaml': 'yaml', '.yml': 'yaml', '.toml': 'toml', '.ini': 'ini', '.xml': 'xml',
  };
  return map[extension] ?? 'text';
}

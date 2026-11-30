import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';
import { OrbitError } from '../shared/errors';

const SENSITIVE_PATTERNS: RegExp[] = [
  /(^|[/\\])\.env($|\.)/i,
  /(^|[/\\])\.env\.example$/i,
  /(^|[/\\])\.npmrc$/i,
  /(^|[/\\])\.netrc$/i,
  /(^|[/\\])\.git-credentials$/i,
  /(^|[/\\])credentials(\.json)?$/i,
  /(^|[/\\])secrets?\.(json|ya?ml|toml)$/i,
  /(^|[/\\])id_(rsa|ed25519|ecdsa)(\.pub)?$/i,
  /\.(pem|key|p12|pfx|keystore|jks)$/i,
  /(^|[/\\])\.ssh([/\\]|$)/i,
  /(^|[/\\])\.aws([/\\]|$)/i,
  /(^|[/\\])\.azure([/\\]|$)/i,
];

export function isSensitivePath(filePath: string): boolean {
  const normalized = filePath.replace(/\\/g, '/');
  if (/\.env\.example$/i.test(normalized)) return false;
  return SENSITIVE_PATTERNS.some((pattern) => pattern.test(normalized));
}

export function isInsideRoot(root: string, candidate: string): boolean {
  const relative = path.relative(root, candidate);
  return relative === '' || (!relative.startsWith('..') && !path.isAbsolute(relative));
}

export class PathGuard {
  private readonly roots: string[];
  private readonly platform = process.platform;

  constructor(folders: readonly vscode.WorkspaceFolder[] | undefined) {
    this.roots = (folders ?? []).map((folder) => path.resolve(folder.uri.fsPath));
  }

  get workspaceRoots(): string[] {
    return [...this.roots];
  }

  assertTrusted(): void {
    if (!vscode.workspace.isTrusted) {
      throw new OrbitError(
        'workspace-trust',
        'This workspace is in Restricted Mode. Trust the workspace before Orbit Agent can inspect or change files.',
      );
    }
  }

  assertHasWorkspace(): void {
    if (this.roots.length === 0) {
      throw new OrbitError('no-workspace', 'Open a folder or workspace before using workspace tools.');
    }
  }

  /**
   * Resolves a workspace-relative or absolute path, rejecting traversal and
   * symlink escapes. For a path that does not exist yet, the nearest existing
   * parent is realpath-checked.
   */
  async resolveSafe(input: string, options?: { allowSensitive?: boolean; forWrite?: boolean }): Promise<string> {
    this.assertTrusted();
    this.assertHasWorkspace();
    const trimmed = input.trim();
    if (!trimmed) throw new OrbitError('invalid-path', 'A file path is required.');
    if (trimmed.includes('\0')) throw new OrbitError('invalid-path', 'The path contains an invalid character.');

    const candidate = path.isAbsolute(trimmed) ? path.resolve(trimmed) : path.resolve(this.roots[0], trimmed);
    const matchedRoot = this.roots.find((root) => isInsideRoot(root, candidate));
    if (!matchedRoot) {
      throw new OrbitError(
        'path-outside-workspace',
        `Path is outside the workspace: ${trimmed}`,
        `Allowed roots: ${this.roots.join(', ')}`,
      );
    }

    const realRoot = await this.realpathOrSelf(matchedRoot);
    const realCandidate = await this.realpathNearest(candidate);
    if (!isInsideRoot(realRoot, realCandidate)) {
      throw new OrbitError(
        'path-symlink-escape',
        `Path escapes the workspace through a symlink: ${trimmed}`,
      );
    }

    if (!options?.allowSensitive && isSensitivePath(candidate)) {
      throw new OrbitError(
        'sensitive-path',
        `Refusing to read or modify a credential-like file: ${path.relative(matchedRoot, candidate)}`,
        'Attach the file explicitly from the editor if you really need the agent to see it.',
      );
    }

    if (options?.forWrite) {
      const rel = path.relative(matchedRoot, candidate).replace(/\\/g, '/');
      if (rel === '.git' || rel.startsWith('.git/')) {
        throw new OrbitError('protected-path', 'Orbit Agent will not modify Git internals.');
      }
    }

    return candidate;
  }

  relative(absolute: string): string {
    const root = this.roots.find((candidate) => isInsideRoot(candidate, absolute)) ?? this.roots[0] ?? '';
    return root ? path.relative(root, absolute).replace(/\\/g, '/') : absolute;
  }

  private async realpathOrSelf(target: string): Promise<string> {
    try {
      return await fs.realpath(target);
    } catch {
      return path.resolve(target);
    }
  }

  private async realpathNearest(target: string): Promise<string> {
    let current = path.resolve(target);
    for (let depth = 0; depth < 40; depth += 1) {
      try {
        const real = await fs.realpath(current);
        return path.join(real, path.relative(current, target));
      } catch {
        const parent = path.dirname(current);
        if (parent === current) return path.resolve(target);
        current = parent;
      }
    }
    return path.resolve(target);
  }
}

export function isBinaryExtension(filePath: string): boolean {
  return /\.(png|jpe?g|gif|webp|bmp|ico|pdf|zip|gz|tar|7z|exe|dll|so|dylib|woff2?|ttf|otf|mp3|mp4|wav|mov|avi|class|jar|wasm)$/i.test(
    filePath,
  );
}

export function normalizeRelative(filePath: string): string {
  return filePath.replace(/\\/g, '/');
}

import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * The files under components/agent-elements are vendored verbatim from the
 * agent-elements registry by tools/vendor-agent-elements.cjs. They are not our
 * code, so any local edit is drift: it silently forks upstream and makes the
 * next re-vendor either a conflict or a silent revert. This test is the guard.
 */
const ROOT = path.resolve(__dirname, '../../../..');
const VENDOR_ROOT = path.join(ROOT, 'webview', 'src');
const LOCK_PATH = path.join(VENDOR_ROOT, 'components', 'agent-elements', 'agent-elements.lock.json');

interface Lock {
  registry: string;
  items: string[];
  files: { target: string; sha256: string; bytes: number }[];
  dependencies: string[];
}

function sha256(buffer: Buffer): string {
  return createHash('sha256').update(buffer).digest('hex');
}

function readLock(): Lock {
  return JSON.parse(fs.readFileSync(LOCK_PATH, 'utf8')) as Lock;
}

function hashOf(target: string): string {
  return sha256(fs.readFileSync(path.join(VENDOR_ROOT, target)));
}

function actualTargets(): string[] {
  const dir = path.join(VENDOR_ROOT, 'components', 'agent-elements');
  const out: string[] = [];
  const walk = (current: string) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.name !== 'agent-elements.lock.json' && entry.name !== 'vendored.test.ts') {
        out.push(path.relative(VENDOR_ROOT, full).replace(/\\/g, '/'));
      }
    }
  };
  walk(dir);
  return out.sort();
}

describe('vendored agent-elements', () => {
  it('has a lock manifest written by the vendoring tool', () => {
    expect(fs.existsSync(LOCK_PATH), 'run: node tools/vendor-agent-elements.cjs').toBe(true);
  });

  it('matches the registry byte-for-byte, with no local edits', () => {
    const lock = readLock();
    const drifted = lock.files
      .map((file) => ({ target: file.target, expected: file.sha256, actual: hashOf(file.target) }))
      .filter((file) => file.actual !== file.expected);
    expect(drifted, `edited vendored files: ${drifted.map((d) => d.target).join(', ')}`).toEqual([]);
  });

  it('contains no vendored file that the lock does not declare', () => {
    const lock = readLock();
    const declared = new Set(lock.files.map((file) => file.target));
    const undeclared = actualTargets().filter((target) => !declared.has(target));
    expect(undeclared, `hand-written files inside the vendored tree: ${undeclared.join(', ')}`).toEqual([]);
  });

  it('declares every file under the upstream target root', () => {
    const lock = readLock();
    const stray = lock.files.filter((file) => !file.target.startsWith('components/agent-elements/'));
    expect(stray.map((file) => file.target)).toEqual([]);
  });

  it('keeps the upstream npm dependencies installed', () => {
    const lock = readLock();
    const pkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
      dependencies?: Record<string, string>;
      devDependencies?: Record<string, string>;
    };
    const installed = new Set([...Object.keys(pkg.dependencies ?? {}), ...Object.keys(pkg.devDependencies ?? {})]);
    const missing = lock.dependencies.filter((name) => !installed.has(name));
    expect(missing, `missing dependencies for vendored components: ${missing.join(', ')}`).toEqual([]);
  });

  it('does not vendor the Next.js-coupled spiral-loader', () => {
    const lock = readLock();
    const targets = lock.files.map((file) => file.target).join(' ');
    expect(targets).not.toContain('spiral-loader');
    for (const file of lock.files) {
      const content = fs.readFileSync(path.join(VENDOR_ROOT, file.target), 'utf8');
      expect(content, `${file.target} imports from next/`).not.toMatch(/from ['"]next\//);
    }
  });
});

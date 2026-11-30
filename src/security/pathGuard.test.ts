import { describe, expect, it } from 'vitest';
import * as path from 'node:path';
import {
  isBinaryExtension,
  isInsideRoot,
  isSensitivePath,
  normalizeRelative,
} from './pathGuard';

describe('isSensitivePath', () => {
  it('blocks credential-like files on both path separators', () => {
    expect(isSensitivePath('/repo/.env')).toBe(true);
    expect(isSensitivePath('C:\\repo\\.env.local')).toBe(true);
    expect(isSensitivePath('/repo/.ssh/id_rsa')).toBe(true);
    expect(isSensitivePath('/repo/credentials.json')).toBe(true);
    expect(isSensitivePath('/repo/certs/server.pem')).toBe(true);
  });

  it('allows the example env file and ordinary source', () => {
    expect(isSensitivePath('/repo/.env.example')).toBe(false);
    expect(isSensitivePath('/repo/src/index.ts')).toBe(false);
  });
});

describe('isInsideRoot', () => {
  const root = path.resolve('/repo');

  it('accepts the root itself and nested paths', () => {
    expect(isInsideRoot(root, root)).toBe(true);
    expect(isInsideRoot(root, path.join(root, 'src', 'app.ts'))).toBe(true);
  });

  it('rejects sibling roots and prefix tricks', () => {
    expect(isInsideRoot(root, path.resolve('/repo-secret'))).toBe(false);
    expect(isInsideRoot(root, path.resolve('/'))).toBe(false);
  });
});

describe('isBinaryExtension', () => {
  it('identifies known binary extensions and ignores source files', () => {
    expect(isBinaryExtension('image.PNG')).toBe(true);
    expect(isBinaryExtension('archive.tar.gz')).toBe(true);
    expect(isBinaryExtension('index.tsx')).toBe(false);
  });
});

describe('normalizeRelative', () => {
  it('normalises Windows separators', () => {
    expect(normalizeRelative('src\\lib\\file.ts')).toBe('src/lib/file.ts');
  });
});

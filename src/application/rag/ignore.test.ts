import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { IgnoreMatcher, isAlwaysExcluded } from './ignore';

const tempDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(tempDirectories.splice(0).map((directory) => fs.rm(directory, { recursive: true, force: true })));
});

describe('ignore matching', () => {
  it('ignores dependency directories even without .gitignore', () => {
    const matcher = new IgnoreMatcher({ respectGitignore: false });
    expect(matcher.isIgnored('node_modules/react/index.js')).toBe(true);
    expect(matcher.isIgnored('src/node_modules/react/index.js')).toBe(true);
    expect(matcher.isIgnored('src/main.ts')).toBe(false);
    expect(isAlwaysExcluded('dist/bundle.js')).toBe(true);
  });

  it('supports anchored, glob and negated rules', () => {
    const matcher = new IgnoreMatcher();
    matcher.addLine('/secrets/', '');
    matcher.addLine('**/*.generated.ts', '');
    matcher.addLine('!src/keep.generated.ts', '');
    expect(matcher.isIgnored('secrets/token.ts')).toBe(true);
    expect(matcher.isIgnored('src/model.generated.ts')).toBe(true);
    expect(matcher.isIgnored('src/keep.generated.ts')).toBe(false);
    expect(matcher.isIgnored('src/regular.ts')).toBe(false);
  });

  it('loads .gitignore and .orbitignore relative to each directory', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-ignore-'));
    tempDirectories.push(root);
    await fs.mkdir(path.join(root, 'packages', 'api'), { recursive: true });
    await fs.writeFile(path.join(root, '.gitignore'), '*.log\n', 'utf8');
    await fs.writeFile(path.join(root, 'packages', 'api', '.orbitignore'), 'draft-*.ts\n', 'utf8');
    const matcher = new IgnoreMatcher();
    await matcher.loadDirectory(root, root);
    await matcher.loadDirectory(path.join(root, 'packages', 'api'), root);
    expect(matcher.isIgnored('debug.log')).toBe(true);
    expect(matcher.isIgnored('packages/api/debug.log')).toBe(true);
    expect(matcher.isIgnored('packages/api/draft-client.ts')).toBe(true);
    expect(matcher.isIgnored('packages/api/client.ts')).toBe(false);
  });
});

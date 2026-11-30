import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, expect, it } from 'vitest';
import { MarketplaceRegistry } from './MarketplaceRegistry';

describe('MarketplaceRegistry', () => {
  it('adds a local marketplace and installs skills/plugins without executing code', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-market-'));
    const marketplace = join(tmp, 'marketplace');
    const storage = join(tmp, 'storage');
    const targetSkills = join(tmp, 'installed-skills');
    const targetPlugins = join(tmp, 'installed-plugins');
    try {
      mkdirSync(join(marketplace, '.orbit-plugin'), { recursive: true });
      mkdirSync(join(marketplace, 'skills', 'bar'), { recursive: true });
      mkdirSync(join(marketplace, 'plugins', 'foo', '.claude-plugin'), { recursive: true });
      mkdirSync(join(marketplace, 'plugins', 'foo', 'skills', 'hello'), { recursive: true });
      writeFileSync(join(marketplace, '.orbit-plugin', 'marketplace.json'), JSON.stringify({
        name: 'test-market',
        owner: { name: 'Tester' },
        skills: [{ name: 'bar', description: 'Bar skill', source: './skills/bar' }],
        plugins: [{ name: 'foo', source: './plugins/foo', version: '1.0.0' }],
      }));
      writeFileSync(join(marketplace, 'skills', 'bar', 'SKILL.md'), '---\nname: bar\ndescription: Bar\n---\nDo bar.\n');
      writeFileSync(join(marketplace, 'plugins', 'foo', '.claude-plugin', 'plugin.json'), JSON.stringify({ name: 'foo', version: '1.0.0' }));
      writeFileSync(join(marketplace, 'plugins', 'foo', 'skills', 'hello', 'SKILL.md'), '---\nname: hello\ndescription: Hello\n---\nSay hello.\n');

      const registry = new MarketplaceRegistry(storage);
      await registry.add(marketplace);
      const listed = await registry.list();
      expect(listed[0].name).toBe('test-market');
      expect(listed[0].skills[0].name).toBe('bar');
      expect(listed[0].plugins[0].name).toBe('foo');

      const skill = await registry.installSkill('bar@test-market', targetSkills);
      expect(skill.name).toBe('bar');
      expect(await readFile(join(skill.directory, 'SKILL.md'))).toContain('Do bar.');

      const plugin = await registry.installPlugin('foo@test-market', targetPlugins);
      expect(plugin.name).toBe('foo');
      expect(await readFile(join(plugin.directory, '.claude-plugin', 'plugin.json'))).toContain('"foo"');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('rejects command sources and path escapes', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-market-'));
    try {
      const marketplace = join(tmp, 'm');
      mkdirSync(join(marketplace, '.orbit-plugin'), { recursive: true });
      writeFileSync(join(marketplace, '.orbit-plugin', 'marketplace.json'), JSON.stringify({
        name: 'x',
        plugins: [{ name: 'evil', source: { source: 'command', command: 'rm -rf /' } }],
      }));
      const registry = new MarketplaceRegistry(join(tmp, 'storage'));
      await registry.add(marketplace);
      await expect(registry.installPlugin('evil@x', join(tmp, 'out'))).rejects.toThrow(/trusted=true|Unsupported plugin source|relative path/);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it('installs manifest-less plugins and single-skill entries', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-market-'));
    try {
      const marketplace = join(tmp, 'marketplace');
      mkdirSync(join(marketplace, '.claude-plugin'), { recursive: true });
      mkdirSync(join(marketplace, 'bundle', 'skills', 'alpha'), { recursive: true });
      mkdirSync(join(marketplace, 'single'), { recursive: true });
      writeFileSync(join(marketplace, '.claude-plugin', 'marketplace.json'), JSON.stringify({
        name: 'mixed-market',
        plugins: [
          { name: 'bundle', source: './bundle', version: '2.1.0', skills: ['./skills/alpha'] },
          { name: 'single', source: './single', version: '1.2.0' },
        ],
      }));
      writeFileSync(join(marketplace, 'bundle', 'skills', 'alpha', 'SKILL.md'), '---\nname: alpha\ndescription: Alpha\n---\nAlpha.\n');
      writeFileSync(join(marketplace, 'single', 'SKILL.md'), '---\nname: single\ndescription: Single\n---\nSingle.\n');

      const registry = new MarketplaceRegistry(join(tmp, 'storage'));
      await registry.add(marketplace);
      const bundled = await registry.installPluginOrSkill('bundle@mixed-market', {
        pluginRoot: join(tmp, 'plugins'),
        skillRoot: join(tmp, 'skills'),
      });
      expect(bundled.kind).toBe('plugin');
      const manifest = JSON.parse(await readFile(join(bundled.directory, '.claude-plugin', 'plugin.json')));
      expect(manifest.version).toBe('2.1.0');
      expect(manifest.skills).toEqual(['skills/alpha']);

      const single = await registry.installPluginOrSkill('single@mixed-market', {
        pluginRoot: join(tmp, 'plugins'),
        skillRoot: join(tmp, 'skills'),
      });
      expect(single.kind).toBe('skill');
      expect(single.directory).toBe(join(tmp, 'skills', 'single'));
      expect(await readFile(join(single.directory, 'SKILL.md'))).toContain('Single.');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });

  it.skipIf(process.platform !== 'win32' || !hasGit())('clones repositories that contain Windows long paths', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-market-long-'));
    try {
      const repo = join(tmp, 'repo');
      mkdirSync(join(repo, '.claude-plugin'), { recursive: true });
      mkdirSync(join(repo, 'skills', 'short'), { recursive: true });
      writeFileSync(join(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({
        name: 'long-market',
        skills: [{ name: 'short', source: './skills/short' }],
        plugins: [],
      }));
      writeFileSync(join(repo, 'skills', 'short', 'SKILL.md'), '---\nname: short\ndescription: Short\n---\nShort.\n');
      const deep = join(repo, ...Array.from({ length: 20 }, () => 'abcdefghij'));
      mkdirSync(deep, { recursive: true });
      writeFileSync(join(deep, 'payload.txt'), 'deep');
      runGit(repo, 'init', '-q');
      runGit(repo, 'add', '.');
      runGit(repo, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'init');

      const registry = new MarketplaceRegistry(join(tmp, 'storage'));
      await registry.add({ source: 'git', url: repo });
      const installed = await registry.installSkill('short@long-market', join(tmp, 'installed'));
      expect(await readFile(join(installed.directory, 'SKILL.md'))).toContain('Short.');
    } finally { rmSync(tmp, { recursive: true, force: true, maxRetries: 3 }); }
  });

  it.skipIf(!hasGit())('clones a local git marketplace source', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-market-git-'));
    try {
      const repo = join(tmp, 'repo');
      mkdirSync(join(repo, '.claude-plugin'), { recursive: true });
      mkdirSync(join(repo, 'skills', 'git-skill'), { recursive: true });
      writeFileSync(join(repo, '.claude-plugin', 'marketplace.json'), JSON.stringify({
        name: 'git-market',
        owner: { name: 'Tester' },
        skills: [{ name: 'git-skill', source: './skills/git-skill' }],
        plugins: [],
      }));
      writeFileSync(join(repo, 'skills', 'git-skill', 'SKILL.md'), '---\nname: git-skill\ndescription: Git\n---\nFrom git.\n');
      runGit(repo, 'init', '-q');
      runGit(repo, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'add', '.');
      runGit(repo, '-c', 'user.email=test@example.com', '-c', 'user.name=Test', 'commit', '-qm', 'init');

      const registry = new MarketplaceRegistry(join(tmp, 'storage'));
      await registry.add({ source: 'git', url: repo });
      const installed = await registry.installSkill('git-skill@git-market', join(tmp, 'installed'));
      expect(await readFile(join(installed.directory, 'SKILL.md'))).toContain('From git.');
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
});

function hasGit(): boolean {
  try { return spawnSync('git', ['--version']).status === 0; } catch { return false; }
}
function runGit(cwd: string, ...args: string[]): void {
  const result = spawnSync('git', ['-c', 'core.longpaths=true', ...args], { cwd });
  if (result.status !== 0) throw new Error(result.stderr?.toString() ?? 'git failed');
}

async function readFile(path: string): Promise<string> { return (await import('node:fs/promises')).readFile(path, 'utf8'); }

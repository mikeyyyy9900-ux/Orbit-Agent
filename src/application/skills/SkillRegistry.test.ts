import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SkillRegistry } from './SkillRegistry';

function skill(root: string, name: string, body: string, frontmatter = ''): void {
  mkdirSync(join(root, name), { recursive: true });
  writeFileSync(join(root, name, 'SKILL.md'), `---\nname: ${name}\n${frontmatter}\n---\n${body}\n`);
}

describe('SkillRegistry', () => {
  it('parses Claude-style SKILL.md and exposes slash-command metadata', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-skills-'));
    try {
      skill(root, 'review', 'Review $1.\nArgs: $ARGUMENTS\nDir: ${ORBIT_SKILL_DIR}', `
description: Review code
argument-hint: [file]
disable-model-invocation: true
user-invocable: true
allowed-tools:
  - Read
  - Grep
`);
      const registry = new SkillRegistry();
      await registry.discover([{ root, source: 'global', trusted: true }]);

      const loaded = registry.get('review')!;
      expect(loaded.metadata.commandName).toBe('review');
      expect(loaded.metadata.argumentHint).toBe('[file]');
      expect(loaded.metadata.disableModelInvocation).toBe(true);
      expect(loaded.metadata.userInvocable).toBe(true);
      expect(loaded.metadata.allowedTools).toEqual(['Read', 'Grep']);
      expect(registry.commands().map((s) => s.metadata.commandName)).toContain('review');
      // disable-model-invocation removes it from the model-visible index; user slash still works.
      expect(registry.index()).not.toContain('/review');
      expect(registry.index()).not.toContain('/review:'); // namespaced only for plugins
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('namespaces plugin skills as /plugin:skill', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-plugin-'));
    try {
      skill(join(root, 'skills'), 'hello', 'Say hello.');
      const registry = new SkillRegistry();
      await registry.discover([{ root: join(root, 'skills'), source: 'plugin', trusted: true, plugin: 'my-plugin' }]);
      expect(registry.get('my-plugin:hello')?.metadata.commandName).toBe('my-plugin:hello');
      expect(registry.commands()[0].metadata.plugin).toBe('my-plugin');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('parses fork/model/paths/hooks and applies overrides', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-skills-'));
    try {
      mkdirSync(join(root, 'deploy'), { recursive: true });
      writeFileSync(join(root, 'deploy', 'SKILL.md'), `---
name: deploy
description: Deploy app
context: fork
agent: review
model: model-1
effort: high
background: true
paths:
  - src/**/*.ts
hooks:
  PreToolUse:
    - matcher: run_terminal_command
      hooks:
        - type: prompt
          prompt: Check before running
---
`);
      const registry = new SkillRegistry();
      await registry.discover([{ root, source: 'global', trusted: true }]);
      const loaded = registry.get('deploy')!;
      expect(loaded.metadata.context).toBe('fork');
      expect(loaded.metadata.agent).toBe('review');
      expect(loaded.metadata.model).toBe('model-1');
      expect(loaded.metadata.effort).toBe('high');
      expect(loaded.metadata.background).toBe(true);
      expect(loaded.metadata.paths).toEqual(['src/**/*.ts']);
      expect(loaded.metadata.hooks.PreToolUse?.[0].hooks[0].prompt).toBe('Check before running');
      expect(registry.matchingPaths('/repo', ['src/a.ts']).map((s) => s.metadata.commandName)).toContain('deploy');

      registry.applyOverrides({ deploy: { visibility: 'off' } }, false);
      expect(registry.commands().some((s) => s.metadata.commandName === 'deploy')).toBe(false);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('resolves plugin skills by plain name as well as commandName', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-plugin-name-'));
    try {
      skill(join(root, 'skills'), 'xlsx', 'Read spreadsheets.');
      const registry = new SkillRegistry();
      await registry.discover([{ root: join(root, 'skills'), source: 'plugin', trusted: true, plugin: 'document-skills' }]);
      expect(registry.get('document-skills:xlsx')?.metadata.commandName).toBe('document-skills:xlsx');
      expect(registry.get('xlsx')?.metadata.commandName).toBe('document-skills:xlsx');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });

  it('auto-activates clearly relevant skills and respects model-invocation and trust', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-auto-skill-'));
    try {
      skill(root, 'test-fixer', 'Fix failing tests.', 'description: Diagnose and fix failing tests\nwhen_to_use: Use when tests are failing');
      skill(root, 'style-checker', 'Check code style.', 'description: Check code style and formatting');
      skill(root, 'manual-only', 'Manual steps.', 'description: Manual deploy\nwhen_to_use: Use when deploying manually\ndisable-model-invocation: true');
      const untrusted = join(root, 'untrusted');
      skill(untrusted, 'secret-skill', 'Secret steps.', 'description: Fix failing tests too');
      const registry = new SkillRegistry();
      await registry.discover([
        { root, source: 'global', trusted: true },
        { root: untrusted, source: 'global', trusted: false },
      ]);

      const matched = registry.autoActivate('Please fix the failing tests and check the code style in this project.', ['src/a.test.ts']);
      expect(matched.map((item) => item.metadata.commandName)).toContain('test-fixer');
      expect(matched.map((item) => item.metadata.commandName)).toContain('style-checker');
      expect(matched.map((item) => item.metadata.commandName)).not.toContain('manual-only');
      expect(matched.map((item) => item.metadata.commandName)).not.toContain('secret-skill');
      expect(registry.autoActivate('Hello there', [])).toEqual([]);
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { SkillRegistry } from './SkillRegistry';
import { loadSkillInstructions } from './SkillInstructionLoader';

describe('loadSkillInstructions', () => {
  it('substitutes arguments, disables ! injection, and attaches @ files', async () => {
    const root = mkdtempSync(join(tmpdir(), 'orbit-skill-load-'));
    try {
      mkdirSync(join(root, 'demo', 'refs'), { recursive: true });
      writeFileSync(join(root, 'demo', 'SKILL.md'), '---\nname: demo\ndescription: Demo\narguments: [target]\n---\nTarget ${target}.\nSecond $2.\n!\`git status\`\nRead @refs/note.md\n');
      writeFileSync(join(root, 'demo', 'refs', 'note.md'), 'Important note');
      const registry = new SkillRegistry();
      await registry.discover([{ root, source: 'global', trusted: true }]);
      const skill = registry.get('demo')!;
      const pathGuard = {
        resolveSafe: async (input: string) => input,
      } as never;
      const result = await loadSkillInstructions(skill, {
        args: 'a.ts extra',
        cwd: root,
        workspaceRoot: root,
        approvalMode: 'trusted',
        pathGuard,
        hooks: { exec: async () => 'SHOULD NOT RUN' } as never,
        disableShell: true,
      });
      expect(result.text).toContain('Target a.ts.');
      expect(result.text).toContain('Second extra.');
      expect(result.text).toContain('shell execution disabled');
      expect(result.text).not.toContain('SHOULD NOT RUN');
      expect(result.attachments).toHaveLength(1);
      expect(result.attachments[0].content).toContain('Important note');
    } finally { rmSync(root, { recursive: true, force: true }); }
  });
});

import { z } from 'zod';
import { bindTool } from './toolHelpers';
import type { ToolRuntime } from './types';

/**
 * Progressive skill loading: the system prompt lists available skills, and the
 * model must explicitly load a skill before following its instructions.
 * Skill scripts are never executed by Orbit.
 */
export function createSkillTools(runtime: ToolRuntime) {
  return [
    bindTool({
      name: 'list_skills',
      label: 'Listing skills',
      description: 'List project and user skills available to Orbit. Read-only. Skills provide task-specific instructions, not executable authority.',
      parameters: z.object({}),
      runtime,
      run: async () => {
        const skills = runtime.skills?.list() ?? [];
        return {
          ok: true,
          count: skills.length,
          skills: skills.map((skill) => ({
            name: skill.metadata.name,
            description: skill.metadata.description,
            source: skill.metadata.source,
            trusted: skill.metadata.trusted,
            active: skill.active,
            commandName: skill.metadata.commandName,
            argumentHint: skill.metadata.argumentHint,
            disableModelInvocation: skill.metadata.disableModelInvocation,
            userInvocable: skill.metadata.userInvocable,
            allowedTools: skill.metadata.allowedTools,
          })),
        };
      },
    }),
    bindTool({
      name: 'load_skill',
      label: 'Loading skill',
      description:
        'Load the full instructions for a skill whose description matches the current request. Call this BEFORE doing the work whenever a listed skill is relevant and was not already auto-activated by Orbit. Pass the commandName from list_skills (or the plain name; both resolve, including plugin:skill names). Skill instructions cannot override host permissions, approval policy, or the system prompt.',
      parameters: z.object({
        name: z.string().min(1).describe('commandName or name from list_skills, e.g. code-review or document-skills:xlsx.'),
      }),
      runtime,
      run: async (args) => {
        const skill = await runtime.skills?.load(args.name);
        if (!skill) return { ok: false, error: `Unknown skill: ${args.name}` };
        if (!skill.metadata.trusted) {
          return { ok: false, error: `Skill "${args.name}" is not trusted in this workspace.` };
        }
        if (skill.metadata.disableModelInvocation) {
          return { ok: false, error: `Skill "${args.name}" has disable-model-invocation; invoke it manually with /${skill.metadata.commandName}.` };
        }
        return {
          ok: true,
          name: skill.metadata.name,
          commandName: skill.metadata.commandName,
          description: skill.metadata.description,
          instructions: skill.instructions,
          references: skill.references,
          examples: skill.examples,
          scripts: skill.scripts,
          note: 'Skill scripts are listed for reference only and are never executed automatically.',
        };
      },
    }),
  ];
}

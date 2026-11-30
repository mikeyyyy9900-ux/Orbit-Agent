import type { SkillView } from '@shared/protocol';

export interface SlashCommand {
  command: string;
  label: string;
  description: string;
  takesArgs: boolean;
  kind: 'builtin' | 'skill';
  disabled?: boolean;
}

export const BUILTIN_SLASH_COMMANDS: SlashCommand[] = [
  { command: 'skills', label: '/skills', description: 'Browse installed skills', takesArgs: false, kind: 'builtin' },
  { command: 'plugins', label: '/plugins', description: 'Browse plugins', takesArgs: false, kind: 'builtin' },
  { command: 'plugin', label: '/plugin', description: 'Open plugin manager', takesArgs: false, kind: 'builtin' },
  { command: 'marketplace', label: '/marketplace add <source>', description: 'Add or browse a marketplace', takesArgs: true, kind: 'builtin' },
  { command: 'install-skill', label: '/install-skill name@marketplace', description: 'Install a skill', takesArgs: true, kind: 'builtin' },
  { command: 'install-plugin', label: '/install-plugin name@marketplace', description: 'Install a plugin', takesArgs: true, kind: 'builtin' },
  { command: 'reload-skills', label: '/reload-skills', description: 'Reload skills', takesArgs: false, kind: 'builtin' },
  { command: 'reload-plugins', label: '/reload-plugins', description: 'Reload plugins', takesArgs: false, kind: 'builtin' },
  { command: 'sync-claude-ai', label: '/sync-claude-ai', description: 'Import synced Claude skills', takesArgs: false, kind: 'builtin' },
];

export function slashCommands(skills: SkillView[]): SlashCommand[] {
  const skillItems = skills
    .filter((skill) => skill.trusted && skill.userInvocable)
    .map<SlashCommand>((skill) => ({
      command: skill.commandName,
      label: `/${skill.commandName}${skill.argumentHint ? ` ${skill.argumentHint}` : ''}`,
      description: skill.description || `Skill from ${skill.source}`,
      takesArgs: Boolean(skill.argumentHint),
      kind: 'skill',
      disabled: !skill.trusted || !skill.userInvocable,
    }));
  return [...BUILTIN_SLASH_COMMANDS, ...skillItems];
}

export function filterSlashCommands(items: SlashCommand[], query: string, limit = 8): SlashCommand[] {
  const q = query.trim().toLowerCase();
  if (!q) return items.slice(0, limit);
  const scored = items
    .map((item) => ({ item, score: score(item, q) }))
    .filter((entry) => entry.score >= 0)
    .sort((a, b) => a.score - b.score || a.item.command.length - b.item.command.length);
  return scored.slice(0, limit).map((entry) => entry.item);
}

export function slashQuery(text: string): string | undefined {
  const match = /^\/([A-Za-z0-9_:.-]*)$/.exec(text);
  return match ? match[1] : undefined;
}

export function isSlashBuiltin(text: string): boolean {
  const command = text.trim().slice(1).split(/\s+/, 1)[0]?.toLowerCase() ?? '';
  return BUILTIN_SLASH_COMMANDS.some((item) => item.command === command);
}

function score(item: SlashCommand, query: string): number {
  const command = item.command.toLowerCase();
  if (command === query) return 0;
  if (command.startsWith(query)) return 1;
  if (command.includes(query)) return 2;
  if (item.description.toLowerCase().includes(query)) return 3;
  return -1;
}

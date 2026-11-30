import { describe, expect, it } from 'vitest';
import type { SkillView } from '@shared/protocol';
import { BUILTIN_SLASH_COMMANDS, filterSlashCommands, isSlashBuiltin, slashCommands, slashQuery } from './slashCommands';

const skill = (commandName: string, description: string): SkillView => ({
  name: commandName,
  commandName,
  description,
  source: 'global',
  trusted: true,
  active: false,
  directory: '/skills/' + commandName,
  disableModelInvocation: false,
  userInvocable: true,
  background: false,
  paths: [],
  allowedTools: [],
  disallowedTools: [],
});

describe('slashCommands', () => {
  it('lists builtins and user-invocable skills', () => {
    const items = slashCommands([skill('review', 'Review code'), { ...skill('hidden', 'Hidden'), userInvocable: false }]);
    expect(items.some((item) => item.command === 'skills')).toBe(true);
    expect(items.some((item) => item.command === 'review')).toBe(true);
    expect(items.some((item) => item.command === 'hidden')).toBe(false);
  });

  it('filters by command prefix and description', () => {
    const items = slashCommands([skill('review', 'Review code')]);
    expect(filterSlashCommands(items, 're')[0].command).toBe('review');
    expect(filterSlashCommands(items, 'code')[0].command).toBe('review');
    expect(filterSlashCommands(items, 'zzz')).toEqual([]);
  });

  it('parses only a bare slash query', () => {
    expect(slashQuery('/')).toBe('');
    expect(slashQuery('/rev')).toBe('rev');
    expect(slashQuery('/review a.ts')).toBeUndefined();
    expect(slashQuery('hello')).toBeUndefined();
  });

  it('recognizes builtins', () => {
    expect(isSlashBuiltin('/skills')).toBe(true);
    expect(isSlashBuiltin('/review')).toBe(false);
    expect(BUILTIN_SLASH_COMMANDS.length).toBeGreaterThan(0);
  });
});

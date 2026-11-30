import { describe, expect, it } from 'vitest';
import { ToolPermissionRegistry, defaultToolPermissionRegistry } from './ToolPermissionRegistry';

const baseCtx = { mode: 'agent' as const, workspaceTrusted: true, terminalEnabled: true, networkEnabled: true };

describe('ToolPermissionRegistry', () => {
  it('blocks unknown tools', () => {
    const registry = new ToolPermissionRegistry();
    expect(registry.check('nope', baseCtx).allowed).toBe(false);
  });

  it('registers the complete built-in tool set', () => {
    const registry = defaultToolPermissionRegistry();
    for (const name of [
      'ask_question',
      'remember',
      'update_plan',
      'update_todos',
      'run_terminal_command',
      'run_test',
      'run_related_tests',
      'discover_tests',
      'delegate_task',
      'load_skill',
      'list_skills',
      'web_search',
      'create_or_edit_file',
      'apply_patch',
    ]) {
      expect(registry.has(name), name).toBe(true);
    }
  });

  it('enforces mode, trust, terminal and network hard gates', () => {
    const registry = defaultToolPermissionRegistry();
    expect(registry.check('create_or_edit_file', { ...baseCtx, mode: 'ask' }).allowed).toBe(false);
    expect(registry.check('create_or_edit_file', { ...baseCtx, workspaceTrusted: false }).allowed).toBe(false);
    expect(registry.check('run_terminal_command', { ...baseCtx, terminalEnabled: false }).allowed).toBe(false);
    expect(registry.check('web_search', { ...baseCtx, networkEnabled: false }).allowed).toBe(false);
    expect(registry.check('update_todos', { ...baseCtx, mode: 'plan' }).allowed).toBe(false);
    expect(registry.check('update_plan', { ...baseCtx, mode: 'agent' }).allowed).toBe(false);
  });

  it('authorize requires approval for state-changing tools but never bypasses hard gates', () => {
    const registry = defaultToolPermissionRegistry();
    expect(registry.authorize('create_or_edit_file', baseCtx).allowed).toBe(false);
    expect(registry.authorize('create_or_edit_file', { ...baseCtx, approvalGranted: true }).allowed).toBe(true);
    expect(registry.authorize('create_or_edit_file', { ...baseCtx, mode: 'ask', approvalGranted: true }).allowed).toBe(false);
    expect(registry.authorize('read_file', baseCtx).allowed).toBe(true);
  });

  it('keeps update_plan vs update_todos split', () => {
    const registry = defaultToolPermissionRegistry();
    expect(registry.check('update_plan', { ...baseCtx, mode: 'plan' }).allowed).toBe(true);
    expect(registry.check('update_todos', { ...baseCtx, mode: 'agent' }).allowed).toBe(true);
  });
});

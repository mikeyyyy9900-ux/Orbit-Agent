import type { ApprovalMode, RiskLevel } from '../../shared/protocol';
import type { ApprovalService } from '../approvalService';
import { classifyCommand, riskLabel, shouldAutoRun, summarizeCommand } from '../../security/commandPolicy';
import { runProcess } from '../../tools/terminalTool';
import type { CommandRunner } from '../../security/sandbox/types';
import type { Skill, SkillHookEvent, SkillHookRule, SkillHooks } from './SkillRegistry';

export interface SkillHookContext {
  event: SkillHookEvent;
  skill: string;
  cwd: string;
  signal?: AbortSignal;
  approvalMode: ApprovalMode;
  toolName?: string;
  toolArgs?: Record<string, unknown>;
  toolResult?: unknown;
  userPrompt?: string;
}

export interface SkillHookOutcome {
  context: string[];
  blocked?: string;
  errors: string[];
  deniedTools: string[];
}

export interface SkillHookRunnerOptions {
  approvals: ApprovalService;
  disableShell: boolean;
  commandTimeoutMs: number;
  shell?: string;
  /** Host command execution boundary; defaults to unsandboxed `runProcess`. */
  runner?: CommandRunner['run'];
}

/** Runs explicit command/prompt hooks declared by trusted SKILL.md frontmatter. */
export class SkillHookRunner {
  constructor(private readonly options: SkillHookRunnerOptions) {}

  /** Host refreshes settings before each skill run. */
  setOptions(options: Partial<SkillHookRunnerOptions>): void { Object.assign(this.options, options); }

  async fire(skill: Skill, event: SkillHookEvent, context: Omit<SkillHookContext, 'event' | 'skill'>): Promise<SkillHookOutcome> {
    const hooks: SkillHooks = skill.metadata.hooks ?? {};
    const rules = hooks[event] ?? [];
    const outcome: SkillHookOutcome = { context: [], errors: [], deniedTools: [] };
    if (rules.length === 0) return outcome;
    if (!skill.metadata.trusted) return { ...outcome, errors: ['Skill is not trusted; hooks skipped.'] };
    const fired = skill.metadata.onceHooksFired ?? (skill.metadata.onceHooksFired = []);
    for (const rule of rules) {
      if (!matches(rule.matcher, context.toolName, event)) continue;
      for (const hook of rule.hooks ?? []) {
        const fullContext: SkillHookContext = { ...context, event, skill: skill.metadata.commandName };
        const key = `${event}:${hook.command ?? hook.prompt ?? ''}`;
        if (hook.once && fired.includes(key)) continue;
        if (hook.once) fired.push(key);
        if (hook.type === 'command') {
          const command = hook.command?.trim();
          if (!command) continue;
          if (this.options.disableShell) {
            outcome.context.push(`[skill:${skill.metadata.commandName}] shell execution disabled; skipped: ${command}`);
            continue;
          }
          try {
            const stdout = await this.exec(command, skill.metadata.shell, fullContext, hook.timeoutMs);
            if (stdout.trim()) outcome.context.push(`[skill:${skill.metadata.commandName}:${event}] ${stdout.trim()}`);
          } catch (error) {
            outcome.errors.push(`${event} hook failed: ${error instanceof Error ? error.message : String(error)}`);
          }
        } else if (hook.type === 'prompt') {
          const prompt = hook.prompt?.trim();
          if (prompt) outcome.context.push(`[skill:${skill.metadata.commandName}:${event}] Evaluate: ${prompt}`);
        }
      }
    }
    return outcome;
  }

  async exec(command: string, shell: string | undefined, context: SkillHookContext, timeoutMs?: number): Promise<string> {
    if (this.options.disableShell) throw new Error('Skill shell execution is disabled.');
    const { executable, args } = shellCommand(command, shell ?? this.options.shell ?? (process.platform === 'win32' ? 'powershell' : 'bash'));
    const classification = classifyCommand(executable, args);
    const auto = shouldAutoRun(executable, args, context.approvalMode, classification.risk as RiskLevel);
    if (!auto) {
      const approved = await this.options.approvals.request({
        kind: 'command',
        title: 'Run skill hook command?',
        description: `${riskLabel(classification.risk)}. ${classification.reasons.join(' ')} Declared by skill ${context.skill ?? 'skill'}.`,
        command: executable,
        args,
        cwd: context.cwd,
        risk: classification.risk,
        reason: `Skill ${context.skill ?? 'skill'} requires this ${context.event ?? 'command'} hook.`,
      }, context.signal);
      if (!approved) throw new Error('The user rejected the skill hook command.');
    }
    const result = await (this.options.runner ?? runProcess)({
      executable,
      args,
      cwd: context.cwd,
      signal: context.signal ?? new AbortController().signal,
      timeoutMs: Math.max(1, Math.min(timeoutMs ?? this.options.commandTimeoutMs, this.options.commandTimeoutMs)),
      workspaceRoot: context.cwd,
    });
    if (result.exitCode !== 0) throw new Error(`${summarizeCommand(executable, args)} exited ${result.exitCode}: ${(result.stderr || result.stdout).slice(0, 1000)}`);
    return (result.stdout || '').slice(0, 30_000);
  }
}

function shellCommand(command: string, shell: string): { executable: string; args: string[] } {
  const normalized = shell.toLowerCase();
  if (normalized.includes('powershell') || normalized.includes('pwsh')) {
    return { executable: normalized.includes('pwsh') ? 'pwsh' : 'powershell', args: ['-NoProfile', '-Command', command] };
  }
  if (normalized.includes('cmd')) return { executable: 'cmd.exe', args: ['/d', '/s', '/c', command] };
  return { executable: 'bash', args: ['-lc', command] };
}

function matches(matcher: string | string[] | undefined, toolName?: string, event?: SkillHookEvent): boolean {
  if (!matcher) return true;
  const values = Array.isArray(matcher) ? matcher : [matcher];
  if (!toolName) return values.some((v) => v === event || v === '*');
  return values.some((value) => {
    if (value === '*' || value === toolName) return true;
    try { return new RegExp(value).test(toolName); } catch { return false; }
  });
}

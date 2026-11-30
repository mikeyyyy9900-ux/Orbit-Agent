import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export type SkillSource =
  | 'global'
  | 'workspace'
  | 'user'
  | 'custom'
  | 'plugin'
  | 'marketplace'
  | 'synced'
  | 'mcp'
  | 'bundled';

export type SkillHookEvent =
  | 'PreToolUse'
  | 'PostToolUse'
  | 'PostToolUseFailure'
  | 'PermissionRequest'
  | 'UserPromptSubmit'
  | 'SessionStart'
  | 'SessionEnd'
  | 'Stop'
  | 'SubagentStart'
  | 'SubagentStop'
  | 'Notification'
  | 'PreCompact'
  | 'PostCompact'
  | 'ConfigChange'
  | 'FileChanged';

export interface SkillHookAction {
  type: 'command' | 'prompt';
  command?: string;
  prompt?: string;
  timeoutMs?: number;
  once?: boolean;
}
export interface SkillHookRule { matcher?: string | string[]; hooks: SkillHookAction[] }
export type SkillHooks = Partial<Record<SkillHookEvent, SkillHookRule[]>>;

export interface SkillMetadata {
  name: string;
  commandName: string;
  description: string;
  whenToUse?: string;
  version?: string;
  source: SkillSource;
  directory: string;
  permissions: string[];
  trusted: boolean;
  argumentHint?: string;
  namedArguments: string[];
  disableModelInvocation: boolean;
  userInvocable: boolean;
  allowedTools: string[];
  disallowedTools: string[];
  context?: 'fork';
  agent?: string;
  model?: string;
  effort?: string;
  background: boolean;
  hooks: SkillHooks;
  paths: string[];
  shell: 'bash' | 'powershell' | string;
  license?: string;
  compatibility?: string;
  metadata: Record<string, unknown>;
  plugin?: string;
  marketplace?: string;
  onceHooksFired?: string[];
}

export interface Skill { metadata: SkillMetadata; instructions: string; references: string[]; examples: string[]; scripts: string[]; active: boolean }
export interface SkillDiscoverRoot { root: string; source: SkillSource; trusted?: boolean; plugin?: string; marketplace?: string }

export interface SkillOverride {
  visibility?: 'normal' | 'off' | 'user-invocable-only';
  modelInvocation?: boolean;
  userInvocation?: boolean;
  model?: string;
  active?: boolean;
  disableHooks?: boolean;
}

export class SkillRegistry {
  private readonly skills = new Map<string, Skill>();

  async discover(roots: SkillDiscoverRoot[]): Promise<Skill[]> {
    this.skills.clear();
    for (const root of roots) await scan(root, this.skills);
    return this.list();
  }

  register(skill: Skill): void { this.skills.set(skill.metadata.commandName, skill); }
  list(): Skill[] { return [...this.skills.values()]; }
  get(name: string): Skill | undefined {
    const key = commandName(name);
    const direct = this.skills.get(name) ?? this.skills.get(key);
    if (direct) return direct;
    // Plugin skills are keyed as `/plugin:skill`, but callers (including the
    // model via `load_skill`) often pass the plain skill name from list_skills.
    const needle = key.toLowerCase();
    return [...this.skills.values()].find((skill) =>
      skill.metadata.name.toLowerCase() === needle ||
      commandName(skill.metadata.name).toLowerCase() === needle ||
      skill.metadata.commandName.toLowerCase().endsWith(`:${needle}`),
    );
  }
  activate(name: string): void { const skill = this.get(name); if (skill) skill.active = true; }
  deactivate(name: string): void { const skill = this.get(name); if (skill) skill.active = false; }
  setActive(name: string, active: boolean): boolean { const skill = this.get(name); if (!skill) return false; skill.active = active; return true; }

  applyOverrides(overrides: Record<string, SkillOverride>, disableBundledSkills: boolean): void {
    for (const skill of this.list()) {
      const override = findOverride(overrides, skill);
      if (disableBundledSkills && skill.metadata.source === 'bundled') {
        skill.metadata.trusted = false;
        skill.metadata.userInvocable = false;
        skill.metadata.disableModelInvocation = true;
      }
      if (!override) continue;
      if (override.visibility === 'off') {
        skill.metadata.trusted = false;
        skill.metadata.userInvocable = false;
        skill.metadata.disableModelInvocation = true;
      }
      if (override.visibility === 'user-invocable-only') skill.metadata.disableModelInvocation = true;
      if (typeof override.modelInvocation === 'boolean') skill.metadata.disableModelInvocation = !override.modelInvocation;
      if (typeof override.userInvocation === 'boolean') skill.metadata.userInvocable = override.userInvocation;
      if (override.model) skill.metadata.model = override.model;
      if (typeof override.active === 'boolean') skill.active = override.active;
      if (override.disableHooks) skill.metadata.hooks = {};
    }
  }

  /** Skills usable as slash commands. */
  commands(): Skill[] { return this.list().filter((skill) => skill.metadata.trusted && skill.metadata.userInvocable); }

  /** Skills whose `paths` globs match the supplied workspace-relative paths. */
  matchingPaths(cwd: string, paths: string[]): Skill[] {
    if (paths.length === 0) return [];
    return this.list().filter((skill) =>
      skill.metadata.trusted &&
      !skill.metadata.disableModelInvocation &&
      skill.metadata.paths.some((pattern) => paths.some((p) => globMatches(cwd, pattern, p))),
    );
  }

  /**
   * Host-side automatic activation. Returns the skills whose instructions are
   * clearly relevant to the user's request, so the agent does not have to
   * remember to call `load_skill` first. Model-invocation-disabled, untrusted
   * and fork skills are skipped; fork skills remain explicit-only because a
   * forked subagent must be a deliberate decision, never a side effect of
   * keyword matching.
   */
  autoActivate(text: string, hints: string[] = [], limit = 3): Skill[] {
    const haystack = `${text} ${hints.join(' ')}`.toLowerCase();
    const words = new Set(tokenize(haystack));
    const ranked = this.list()
      .filter((skill) =>
        skill.metadata.trusted &&
        !skill.metadata.disableModelInvocation &&
        skill.metadata.context !== 'fork',
      )
      .map((skill) => ({ skill, score: relevanceScore(skill, haystack, words) }))
      .filter((entry) => entry.score >= 5)
      .sort((a, b) => b.score - a.score || a.skill.metadata.commandName.length - b.skill.metadata.commandName.length);

    const selected: Skill[] = [];
    const seenGroups = new Set<string>();
    for (const entry of ranked) {
      // Limit one skill per plugin bundle, but let independent global skills
      // coexist in the same request.
      const group = entry.skill.metadata.plugin
        ? `plugin:${entry.skill.metadata.plugin}`
        : `skill:${entry.skill.metadata.commandName}`;
      if (seenGroups.has(group)) continue;
      seenGroups.add(group);
      selected.push(entry.skill);
      if (selected.length >= Math.max(1, limit)) break;
    }
    return selected;
  }

  /** Compact index injected into the system prompt. */
  index(): string {
    const skills = this.list();
    if (skills.length === 0) return '';
    return skills
      .filter((skill) => !skill.metadata.disableModelInvocation)
      .map((skill) => {
        const m = skill.metadata;
        const trusted = m.trusted ? '' : ' (untrusted, unavailable)';
        const use = m.whenToUse ? ` Use when: ${m.whenToUse}` : '';
        const hint = m.argumentHint ? ` Arguments: ${m.argumentHint}` : '';
        const fork = m.context === 'fork' ? ` Runs in a ${m.background ? 'background ' : ''}subagent${m.agent ? ` (${m.agent})` : ''}.` : '';
        return `- /${m.commandName}${trusted}: ${m.description || 'No description.'}${use}${hint}${fork}`;
      })
      .join('\n');
  }

  async load(name: string): Promise<Skill | undefined> { return this.get(name); }
}

async function scan(root: SkillDiscoverRoot, output: Map<string, Skill>): Promise<void> {
  if (root.source === 'mcp' || root.source === 'synced') return; // registered explicitly
  const rootSkillFile = path.join(root.root, 'SKILL.md');
  try {
    const raw = await fs.readFile(rootSkillFile, 'utf8');
    const { frontmatter, body } = parseFrontmatter(raw);
    const name = String(frontmatter.name ?? path.basename(root.root));
    const baseCommand = commandName(name);
    const key = root.plugin ? `${commandName(root.plugin)}:${baseCommand}` : baseCommand;
    output.set(key, {
      metadata: metadataFrom(frontmatter, key, name, root, root.root),
      instructions: body,
      references: await listOptional(path.join(root.root, 'references')),
      examples: await listOptional(path.join(root.root, 'examples')),
      scripts: await listOptional(path.join(root.root, 'scripts')),
      active: false,
    });
    return;
  } catch { /* this root is a directory of skills */ }
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root.root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    if (!entry.isDirectory()) continue;
    const directory = path.join(root.root, entry.name);
    const skillFile = path.join(directory, 'SKILL.md');
    let raw: string;
    try { raw = await fs.readFile(skillFile, 'utf8'); } catch { continue; }
    const { frontmatter, body } = parseFrontmatter(raw);
    const name = String(frontmatter.name ?? entry.name);
    const baseCommand = commandName(name);
    const key = root.plugin ? `${commandName(root.plugin)}:${baseCommand}` : baseCommand;
    const skill: Skill = {
      metadata: metadataFrom(frontmatter, key, name, root, directory),
      instructions: body,
      references: await listOptional(path.join(directory, 'references')),
      examples: await listOptional(path.join(directory, 'examples')),
      scripts: await listOptional(path.join(directory, 'scripts')),
      active: false,
    };
    output.set(key, skill);
  }
}

export function metadataFrom(
  frontmatter: Record<string, unknown>,
  command: string,
  name: string,
  root: SkillDiscoverRoot,
  directory: string,
): SkillMetadata {
  return {
    name,
    commandName: command,
    description: String(frontmatter.description ?? ''),
    whenToUse: frontmatter.when_to_use ? String(frontmatter.when_to_use) : undefined,
    version: frontmatter.version ? String(frontmatter.version) : undefined,
    source: root.source,
    directory,
    permissions: parseList(frontmatter.permissions),
    trusted: root.trusted ?? false,
    argumentHint: scalarString(frontmatter['argument-hint']),
    namedArguments: parseList(frontmatter.arguments),
    disableModelInvocation: parseBool(frontmatter['disable-model-invocation'], false),
    userInvocable: parseBool(frontmatter['user-invocable'], true),
    allowedTools: parseList(frontmatter['allowed-tools']),
    disallowedTools: parseList(frontmatter['disallowed-tools']),
    context: frontmatter.context === 'fork' ? 'fork' : undefined,
    agent: frontmatter.agent ? String(frontmatter.agent) : undefined,
    model: frontmatter.model ? String(frontmatter.model) : undefined,
    effort: frontmatter.effort ? String(frontmatter.effort) : undefined,
    background: parseBool(frontmatter.background, false),
    hooks: (frontmatter.hooks && typeof frontmatter.hooks === 'object' ? frontmatter.hooks : {}) as SkillHooks,
    paths: parseList(frontmatter.paths),
    shell: frontmatter.shell ? String(frontmatter.shell) : defaultShell(),
    license: frontmatter.license ? String(frontmatter.license) : undefined,
    compatibility: frontmatter.compatibility ? String(frontmatter.compatibility) : undefined,
    metadata: frontmatter.metadata && typeof frontmatter.metadata === 'object' ? frontmatter.metadata as Record<string, unknown> : {},
    plugin: root.plugin,
    marketplace: root.marketplace,
  };
}

export function parseFrontmatter(raw: string): { frontmatter: Record<string, unknown>; body: string } {
  if (!raw.startsWith('---')) return { frontmatter: {}, body: raw };
  const end = raw.indexOf('\n---', 3);
  if (end < 0) return { frontmatter: {}, body: raw };
  const lines = raw.slice(3, end).replace(/^\r?\n/, '').replace(/\r?\n$/, '').split(/\r?\n/);
  const parsed = parseYamlBlock(lines, 0, 0);
  return { frontmatter: (parsed.value && typeof parsed.value === 'object' ? parsed.value : {}) as Record<string, unknown>, body: raw.slice(end + 4).trim() };
}

function parseYamlBlock(lines: string[], start: number, indent: number): { value: unknown; next: number } {
  let i = start;
  while (i < lines.length && lines[i].trim() === '') i += 1;
  if (i >= lines.length) return { value: undefined, next: i };
  if (/^\s*-\s/.test(lines[i])) return parseYamlArray(lines, i, indent);
  return parseYamlMap(lines, i, indent);
}

function parseYamlMap(lines: string[], start: number, indent: number): { value: Record<string, unknown>; next: number } {
  const result: Record<string, unknown> = {};
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { i += 1; continue; }
    const currentIndent = leading(line);
    if (currentIndent < indent || /^\s*-\s/.test(line)) break;
    if (currentIndent > indent) { i += 1; continue; }
    const match = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(line.trim());
    if (!match) { i += 1; continue; }
    const key = match[1];
    const value = match[2].trim();
    if (value === '') {
      const child = parseYamlBlock(lines, i + 1, childIndent(lines, i + 1, indent));
      result[key] = child.value;
      i = child.next;
    } else {
      result[key] = parseScalar(value);
      i += 1;
    }
  }
  return { value: result, next: i };
}

function parseYamlArray(lines: string[], start: number, indent: number): { value: unknown[]; next: number } {
  const result: unknown[] = [];
  let i = start;
  while (i < lines.length) {
    const line = lines[i];
    if (line.trim() === '') { i += 1; continue; }
    if (leading(line) !== indent || !/^\s*-\s/.test(line)) break;
    const item = line.replace(/^\s*-\s+/, '').trim();
    const mapMatch = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(item);
    if (mapMatch) {
      const value: Record<string, unknown> = {};
      const key = mapMatch[1];
      const rest = mapMatch[2].trim();
      if (rest === '') {
        const child = parseYamlBlock(lines, i + 1, childIndent(lines, i + 1, indent + 2));
        value[key] = child.value;
        i = child.next;
      } else { value[key] = parseScalar(rest); i += 1; }
      while (i < lines.length && lines[i].trim() !== '' && leading(lines[i]) > indent && !/^\s*-\s/.test(lines[i])) {
        const cont = /^([A-Za-z0-9_-]+):\s*(.*)$/.exec(lines[i].trim());
        if (!cont) { i += 1; continue; }
        const ckey = cont[1];
        const cvalue = cont[2].trim();
        if (cvalue === '') {
          const child = parseYamlBlock(lines, i + 1, childIndent(lines, i + 1, leading(lines[i])));
          value[ckey] = child.value;
          i = child.next;
        } else { value[ckey] = parseScalar(cvalue); i += 1; }
      }
      result.push(value);
    } else { result.push(parseScalar(item)); i += 1; }
  }
  return { value: result, next: i };
}

function childIndent(lines: string[], start: number, fallback: number): number {
  for (let i = start; i < lines.length; i += 1) {
    if (lines[i].trim() === '') continue;
    return Math.max(fallback, leading(lines[i]));
  }
  return fallback;
}
function leading(line: string): number { return line.length - line.replace(/^\s*/, '').length; }

function parseScalar(value: string): unknown {
  const trimmed = value.trim();
  if ((trimmed.startsWith('"') && trimmed.endsWith('"')) || (trimmed.startsWith("'") && trimmed.endsWith("'"))) return unquote(trimmed);
  if (/^(true|yes|on|1)$/i.test(trimmed)) return true;
  if (/^(false|no|off|0)$/i.test(trimmed)) return false;
  if (/^-?\d+$/.test(trimmed)) return Number(trimmed);
  if (trimmed.startsWith('[') && trimmed.endsWith(']')) {
    const inner = trimmed.slice(1, -1).trim();
    if (!inner) return [];
    return inner.split(',').map((item) => parseScalar(item.trim()));
  }
  if (trimmed.startsWith('{') && trimmed.endsWith('}')) {
    try { return JSON.parse(trimmed.replace(/([A-Za-z0-9_-]+):/g, '"$1":')); } catch { return trimmed; }
  }
  return trimmed;
}

function scalarString(value: unknown): string | undefined {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'string') return value;
  if (typeof value === 'number' || typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return `[${value.map(scalarString).join(', ')}]`;
  if (typeof value === 'object') return JSON.stringify(value);
  return String(value);
}

function parseList(value: unknown): string[] {
  if (Array.isArray(value)) return value.flatMap(parseList);
  if (typeof value === 'string') return value.split(/[,\s]+/).filter(Boolean);
  if (typeof value === 'number' || typeof value === 'boolean') return [String(value)];
  return [];
}
function parseBool(value: unknown, fallback: boolean): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') { const v = value.toLowerCase(); if (['true','yes','on','1'].includes(v)) return true; if (['false','no','off','0'].includes(v)) return false; }
  return fallback;
}

const STOP_WORDS = new Set([
  'use', 'uses', 'used', 'when', 'with', 'that', 'this', 'you', 'your', 'our', 'the', 'and', 'for',
  'from', 'into', 'about', 'will', 'have', 'has', 'are', 'was', 'not', 'all', 'any', 'its', 'their',
]);
function tokenize(value: string): string[] {
  return value
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((word) => word.length > 2 && !STOP_WORDS.has(word));
}
function wordOverlap(words: Set<string>, phrase: string | undefined): number {
  if (!phrase) return 0;
  let count = 0;
  for (const token of new Set(tokenize(phrase))) if (words.has(token)) count += 1;
  return count;
}
function phraseHit(haystack: string, phrase: string | undefined): boolean {
  if (!phrase) return false;
  const normalized = phrase.toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();
  return normalized.length > 2 && haystack.includes(normalized);
}
function relevanceScore(skill: Skill, haystack: string, words: Set<string>): number {
  const meta = skill.metadata;
  let score = 0;
  if (phraseHit(haystack, meta.name)) score += 12;
  else score += Math.min(9, wordOverlap(words, meta.name) * 3);
  if (phraseHit(haystack, meta.commandName)) score += 10;
  else if (meta.commandName !== meta.name) score += Math.min(6, wordOverlap(words, meta.commandName) * 2);
  score += Math.min(8, wordOverlap(words, meta.whenToUse) * 4);
  score += Math.min(6, wordOverlap(words, meta.description));
  score += Math.min(4, wordOverlap(words, meta.argumentHint));
  return score;
}
function unquote(value: string): string { return value.replace(/^['"]|['"]$/g, ''); }
function commandName(name: string): string { return name.toLowerCase().replace(/[^a-z0-9_-]/g, '-').replace(/-+/g, '-').replace(/^-|-$/g, '') || 'skill'; }
function defaultShell(): string { return process.platform === 'win32' ? 'powershell' : 'bash'; }

function findOverride(overrides: Record<string, SkillOverride>, skill: Skill): SkillOverride | undefined {
  const names = [skill.metadata.commandName, skill.metadata.name, skill.metadata.plugin ? `${skill.metadata.plugin}:${skill.metadata.name}` : ''];
  for (const name of names) if (name && overrides[name]) return overrides[name];
  return undefined;
}

function globMatches(cwd: string, pattern: string, candidate: string): boolean {
  const base = path.resolve(cwd);
  const resolvedPattern = path.isAbsolute(pattern) ? pattern : path.join(base, pattern);
  const absolute = path.isAbsolute(candidate) ? candidate : path.join(base, candidate);
  const escaped = escapeRegex(resolvedPattern)
    .replace(/\*\*\//g, '\u0001')
    .replace(/\*\*/g, '\u0002')
    .replace(/\*/g, '[^/]*')
    .replace(/\?/g, '[^/]')
    .replace(/\u0001/g, '(?:.*/)?')
    .replace(/\u0002/g, '.*');
  const regex = new RegExp(`^${escaped}$`, 'i');
  return regex.test(absolute.replace(/\\/g, '/'));
}
function escapeRegex(value: string): string { return value.replace(/\\/g, '/').replace(/[.+^${}()|[\]\\]/g, '\\$&'); }

async function listOptional(directory: string): Promise<string[]> { try { return (await fs.readdir(directory)).map((entry) => path.join(directory, entry)); } catch { return []; } }

import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const GIT_TIMEOUT_MS = 180_000;

export type MarketplaceSource =
  | string
  | { source: string; repo?: string; url?: string; path?: string; ref?: string; sha?: string; name?: string; command?: string; args?: string[]; package?: string; trusted?: boolean };

export interface MarketplaceOwner { name?: string; email?: string; url?: string }

export interface MarketplaceSkillEntry {
  name: string;
  description?: string;
  version?: string;
  source?: MarketplaceSource;
  directory?: string;
  trusted?: boolean;
}

export interface MarketplacePluginEntry {
  name: string;
  source: MarketplaceSource;
  description?: string;
  version?: string;
  type?: string[];
  orbitVersion?: string;
  permissions?: string[];
  main?: string;
  trusted?: boolean;
  /** Bundled skill directories, relative to the plugin root. */
  skills?: string[];
}

export interface Marketplace {
  name: string;
  description?: string;
  owner?: MarketplaceOwner;
  sourceRoot: string;
  source?: MarketplaceSource;
  skills: MarketplaceSkillEntry[];
  plugins: MarketplacePluginEntry[];
}

export interface MarketplaceRegistration { name: string; root: string; addedAt: number; source?: MarketplaceSource }

const MARKETPLACE_FILES = [
  '.orbit-plugin/marketplace.json',
  '.orbit/marketplace.json',
  '.claude-plugin/marketplace.json',
  'orbit-marketplace.json',
  'marketplace.json',
];

/** Catalog of installable skills/plugins. No arbitrary command sources; no plugin code is executed. */
export class MarketplaceRegistry {
  private readonly registrationsFile: string;
  private readonly marketplaceRoot: string;
  private readonly marketplaceClones = new Map<string, Promise<{ root: string; sourceRootForRegistration: string }>>();
  private readonly repositoryClones = new Map<string, Promise<{ root: string; sourceRootForRegistration: string }>>();

  constructor(private readonly storageRoot: string) {
    this.registrationsFile = path.join(storageRoot, 'marketplaces.json');
    this.marketplaceRoot = path.join(storageRoot, 'marketplaces');
  }

  async list(): Promise<Marketplace[]> {
    const registrations = await this.registrations();
    const marketplaces: Marketplace[] = [];
    for (const registration of registrations) {
      const marketplace = await readMarketplace(registration.root);
      if (marketplace) marketplaces.push({ ...marketplace, name: registration.name, sourceRoot: registration.root });
    }
    return marketplaces;
  }

  /** Read a marketplace source without registering or installing anything. */
  async preview(source: MarketplaceSource): Promise<Marketplace> {
    const { root } = await this.resolveSource(source);
    const marketplace = await readMarketplace(root);
    if (!marketplace) throw new Error('No marketplace.json found in source.');
    return marketplace;
  }

  async add(source: MarketplaceSource, name?: string): Promise<Marketplace> {
    const { root, sourceRootForRegistration } = await this.resolveSource(source);
    const marketplace = await readMarketplace(root);
    if (!marketplace) throw new Error('No marketplace.json found in source.');
    const registered: MarketplaceRegistration = {
      name: name ?? marketplace.name,
      root,
      addedAt: Date.now(),
      source,
    };
    const registrations = (await this.registrations()).filter((item) => item.name !== registered.name);
    registrations.push(registered);
    await atomicWrite(this.registrationsFile, `${JSON.stringify(registrations, null, 2)}\n`);
    void sourceRootForRegistration;
    return { ...marketplace, name: registered.name };
  }

  async remove(name: string): Promise<boolean> {
    const registrations = await this.registrations();
    const next = registrations.filter((item) => item.name !== name);
    if (next.length === registrations.length) return false;
    await atomicWrite(this.registrationsFile, `${JSON.stringify(next, null, 2)}\n`);
    return true;
  }

  async installSkill(selector: string, targetRoot: string, marketplaceName?: string): Promise<{ name: string; directory: string }> {
    const { entry, marketplace } = await this.findSkill(selector, marketplaceName);
    const sourceDir = await this.resolveEntryDirectory(marketplace, entry.source ?? `./skills/${entry.name}`, entry.directory);
    if (!(await isDirectory(sourceDir))) throw new Error(`Marketplace skill ${entry.name} has no directory at ${sourceDir}.`);
    const name = safeName(entry.name || path.basename(sourceDir));
    const target = path.join(targetRoot, name);
    await fs.rm(target, { recursive: true, force: true });
    await copyDirectory(sourceDir, target);
    const skillFile = await firstExisting([path.join(target, 'SKILL.md'), path.join(sourceDir, 'SKILL.md')]);
    if (!skillFile) throw new Error(`Installed skill ${name} has no SKILL.md.`);
    return { name, directory: target };
  }

  async installPlugin(selector: string, targetRoot: string, marketplaceName?: string): Promise<{ name: string; directory: string }> {
    const { entry, marketplace } = await this.findPlugin(selector, marketplaceName);
    const sourceDir = await this.resolveEntryDirectory(marketplace, entry.source, undefined);
    if (!(await isDirectory(sourceDir))) throw new Error(`Marketplace plugin ${entry.name} has no directory at ${sourceDir}.`);
    const name = safeName(entry.name);
    const target = path.join(targetRoot, name);
    await fs.rm(target, { recursive: true, force: true });
    await copyDirectory(sourceDir, target);
    await ensurePluginManifest(target, entry);
    return { name, directory: target };
  }

  /**
   * Install a marketplace plugin entry. Entries whose source is a single skill
   * directory are installed as regular skills so they appear directly in `/`.
   */
  async installPluginOrSkill(
    selector: string,
    roots: { pluginRoot: string; skillRoot: string },
    marketplaceName?: string,
  ): Promise<{ kind: 'skill' | 'plugin'; name: string; directory: string }> {
    const { entry, marketplace } = await this.findPlugin(selector, marketplaceName);
    const sourceDir = await this.resolveEntryDirectory(marketplace, entry.source, undefined);
    if (!(await isDirectory(sourceDir))) throw new Error(`Marketplace item ${entry.name} has no directory at ${sourceDir}.`);
    const name = safeName(entry.name);
    if (await isFile(path.join(sourceDir, 'SKILL.md'))) {
      const target = path.join(roots.skillRoot, name);
      await fs.rm(target, { recursive: true, force: true });
      await copyDirectory(sourceDir, target);
      return { kind: 'skill', name, directory: target };
    }
    const target = path.join(roots.pluginRoot, name);
    await fs.rm(target, { recursive: true, force: true });
    await copyDirectory(sourceDir, target);
    await ensurePluginManifest(target, entry);
    return { kind: 'plugin', name, directory: target };
  }

  private async findSkill(selector: string, marketplaceName?: string): Promise<{ entry: MarketplaceSkillEntry; marketplace: Marketplace }> {
    const { name, marketplace } = splitSelector(selector, marketplaceName);
    for (const m of await this.list()) {
      if (marketplace && m.name !== marketplace) continue;
      const entry = m.skills.find((item) => item.name === name || safeName(item.name) === name);
      if (entry) return { entry, marketplace: m };
    }
    throw new Error(`Unknown skill in marketplace: ${selector}`);
  }

  private async findPlugin(selector: string, marketplaceName?: string): Promise<{ entry: MarketplacePluginEntry; marketplace: Marketplace }> {
    const { name, marketplace } = splitSelector(selector, marketplaceName);
    for (const m of await this.list()) {
      if (marketplace && m.name !== marketplace) continue;
      const entry = m.plugins.find((item) => item.name === name || safeName(item.name) === name);
      if (entry) return { entry, marketplace: m };
    }
    throw new Error(`Unknown plugin in marketplace: ${selector}`);
  }

  private async registrations(): Promise<MarketplaceRegistration[]> {
    try {
      const raw = JSON.parse(await fs.readFile(this.registrationsFile, 'utf8')) as MarketplaceRegistration[];
      return Array.isArray(raw) ? raw : [];
    } catch { return []; }
  }

  private async resolveSource(source: MarketplaceSource): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (typeof source === 'string') {
      const trimmed = source.trim();
      if (!trimmed) throw new Error('Marketplace source is required.');
      const localRoot = await marketplaceRootFor(trimmed);
      const localStat = await fs.stat(localRoot).catch(() => undefined);
      if (localStat) return { root: localRoot, sourceRootForRegistration: trimmed };
      if (isGitSource(trimmed)) return this.cloneMarketplace(gitUrlFor(trimmed), undefined);
      return { root: localRoot, sourceRootForRegistration: trimmed };
    }
    const kind = source.source;
    if (kind === 'github') return this.cloneMarketplace(`https://github.com/${source.repo}.git`, source.ref ?? source.sha);
    if (kind === 'git' || kind === 'url') return this.cloneMarketplace(source.url ?? source.repo ?? '', source.ref ?? source.sha);
    if (kind === 'git-subdir') {
      const cloned = await this.cloneMarketplace(gitUrlFor(source.url ?? source.repo ?? ''), source.ref ?? source.sha);
      const root = path.join(cloned.root, source.path ?? '');
      return { root, sourceRootForRegistration: cloned.sourceRootForRegistration };
    }
    if (kind === 'local' || kind === 'path' || kind === 'relative') return { root: await marketplaceRootFor(source.path ?? source.url ?? ''), sourceRootForRegistration: source.path ?? source.url ?? '' };
    if (kind === 'archive') return this.fetchArchiveMarketplace(source.url ?? '');
    if (kind === 'npm') return this.npmMarketplace(source.package ?? source.name ?? '');
    if (kind === 'command') return this.commandMarketplace(source);
    throw new Error(`Unsupported marketplace source type: ${kind}. Supported: local, github, git, git-subdir, archive, npm, command.`);
  }

  private cloneMarketplace(url: string, ref?: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    const key = `${url}\0${ref ?? ''}`;
    const cached = this.marketplaceClones.get(key);
    if (cached) return cached;
    const pending = this.cloneMarketplaceUncached(url, ref).catch((error: unknown) => {
      this.marketplaceClones.delete(key);
      throw cloneError('marketplace', url, error);
    });
    this.marketplaceClones.set(key, pending);
    return pending;
  }

  private async cloneMarketplaceUncached(url: string, ref?: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (!url) throw new Error('Git marketplace source requires a url/repo.');
    await fs.mkdir(this.marketplaceRoot, { recursive: true });
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.clone-'));
    try {
      await execFileAsync('git', gitCloneArguments(url, tmp, ref), { timeout: GIT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
      const tmpRoot = await marketplaceRootFor(tmp);
      const marketplace = await readMarketplace(tmpRoot);
      if (!marketplace) throw new Error('Cloned marketplace has no marketplace.json.');
      const root = path.join(this.marketplaceRoot, safeName(marketplace.name));
      await fs.rm(root, { recursive: true, force: true });
      await copyDirectory(tmpRoot, root);
      return { root, sourceRootForRegistration: url };
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /**
   * Clone a plugin/skill repository (no marketplace.json required). Clones are
   * cached under a content hash so repeated installs reuse the same checkout.
   */
  private cloneRepository(url: string, ref?: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (!url) return Promise.reject(new Error('Git source requires a url/repo.'));
    const key = `${url}\0${ref ?? ''}`;
    const cached = this.repositoryClones.get(key);
    if (cached) return cached;
    const pending = this.cloneRepositoryUncached(url, ref).catch((error: unknown) => {
      this.repositoryClones.delete(key);
      throw cloneError('repository', url, error);
    });
    this.repositoryClones.set(key, pending);
    return pending;
  }

  private async cloneRepositoryUncached(url: string, ref?: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    const hash = createHash('sha256').update(`${url}\0${ref ?? ''}`).digest('hex').slice(0, 20);
    const root = path.join(this.marketplaceRoot, 'repos', hash);
    if (await isDirectory(path.join(root, '.git'))) return { root, sourceRootForRegistration: url };
    await fs.mkdir(path.dirname(root), { recursive: true });
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.repo-'));
    try {
      await execFileAsync('git', gitCloneArguments(url, tmp, ref), { timeout: GIT_TIMEOUT_MS, maxBuffer: 32 * 1024 * 1024 });
      await fs.rm(root, { recursive: true, force: true });
      await fs.rename(tmp, root);
      return { root, sourceRootForRegistration: url };
    } finally {
      await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  private async fetchArchiveMarketplace(url: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (!/^https:\/\//i.test(url)) throw new Error('Archive marketplace source must be an https URL.');
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.archive-'));
    try {
      const file = path.join(tmp, 'marketplace-archive');
      await download(url, file);
      const extracted = path.join(tmp, 'extracted');
      await extractArchive(file, extracted);
      const tmpRoot = await marketplaceRootFor(extracted);
      const marketplace = await readMarketplace(tmpRoot);
      if (!marketplace) throw new Error('Archive has no marketplace.json.');
      const root = path.join(this.marketplaceRoot, safeName(marketplace.name));
      await fs.rm(root, { recursive: true, force: true });
      await copyDirectory(tmpRoot, root);
      return { root, sourceRootForRegistration: url };
    } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined); }
  }

  private async npmMarketplace(packageName: string): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(packageName)) throw new Error('Invalid npm package name.');
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.npm-'));
    try {
      await execFileAsync('npm', ['pack', packageName, '--pack-destination', tmp], { timeout: 120_000 });
      const archive = (await fs.readdir(tmp)).find((file) => file.endsWith('.tgz'));
      if (!archive) throw new Error('npm pack produced no tarball.');
      const extracted = path.join(tmp, 'extracted');
      await extractArchive(path.join(tmp, archive), extracted);
      const pkgRoot = path.join(extracted, 'package');
      const tmpRoot = await marketplaceRootFor(pkgRoot);
      const marketplace = await readMarketplace(tmpRoot);
      if (!marketplace) throw new Error('npm package has no marketplace.json.');
      const root = path.join(this.marketplaceRoot, safeName(marketplace.name));
      await fs.rm(root, { recursive: true, force: true });
      await copyDirectory(tmpRoot, root);
      return { root, sourceRootForRegistration: `npm:${packageName}` };
    } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined); }
  }

  private async commandMarketplace(source: Extract<MarketplaceSource, { source: string }>): Promise<{ root: string; sourceRootForRegistration: string }> {
    if (source.trusted !== true) throw new Error('Command marketplace source requires trusted=true.');
    const command = source.command?.trim();
    if (!command) throw new Error('Command marketplace source requires a command.');
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.command-'));
    try {
      const { executable, args } = commandExecutable(command, source.args);
      const { stdout } = await execFileAsync(executable, args, { cwd: tmp, timeout: 120_000 });
      const directory = stdout.trim().split(/\r?\n/).pop() ?? tmp;
      const rootFromCommand = path.resolve(tmp, directory);
      if (!path.relative(tmp, rootFromCommand).startsWith('..') && !path.isAbsolute(path.relative(tmp, rootFromCommand))) {
        const tmpRoot = await marketplaceRootFor(rootFromCommand);
        const marketplace = await readMarketplace(tmpRoot);
        if (marketplace) {
          const root = path.join(this.marketplaceRoot, safeName(marketplace.name));
          await fs.rm(root, { recursive: true, force: true });
          await copyDirectory(tmpRoot, root);
          return { root, sourceRootForRegistration: `command:${command}` };
        }
      }
      throw new Error('Command source did not produce a marketplace under its working directory.');
    } finally { await fs.rm(tmp, { recursive: true, force: true }).catch(() => undefined); }
  }

  private async resolveEntryDirectory(marketplace: Marketplace, source: MarketplaceSource | undefined, fallback?: string): Promise<string> {
    const root = marketplace.sourceRoot;
    if (!source && fallback) return safeJoin(root, fallback);
    if (typeof source === 'string') return safeJoin(root, source);
    if (source?.source === 'local' || source?.source === 'path' || source?.source === 'relative') return safeJoin(root, source.path ?? source.url ?? '');
    if (source?.source === 'github') {
      const cloned = await this.cloneRepository(`https://github.com/${source.repo}.git`, source.ref ?? source.sha);
      return source.path ? safeJoin(cloned.root, source.path) : cloned.root;
    }
    if (source?.source === 'git' || source?.source === 'url') {
      const cloned = await this.cloneRepository(source.url ?? source.repo ?? '', source.ref ?? source.sha);
      return source.path ? safeJoin(cloned.root, source.path) : cloned.root;
    }
    if (source?.source === 'git-subdir') {
      const cloned = await this.cloneRepository(gitUrlFor(source.url ?? source.repo ?? ''), source.ref ?? source.sha);
      return safeJoin(cloned.root, source.path ?? '');
    }
    if (source?.source === 'archive') return this.downloadDirectory(source.url ?? '');
    if (source?.source === 'npm') return this.npmDirectory(source.package ?? source.name ?? '');
    if (source?.source === 'command') return this.commandDirectory(source);
    throw new Error('Unsupported plugin source type.');
  }

  private async downloadDirectory(url: string): Promise<string> {
    if (!/^https:\/\//i.test(url)) throw new Error('Archive source must be an https URL.');
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.archive-entry-'));
    const file = path.join(tmp, 'archive');
    await download(url, file);
    const extracted = path.join(tmp, 'extracted');
    await extractArchive(file, extracted);
    return extracted;
  }

  private async npmDirectory(packageName: string): Promise<string> {
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.npm-entry-'));
    await execFileAsync('npm', ['pack', packageName, '--pack-destination', tmp], { timeout: 120_000 });
    const archive = (await fs.readdir(tmp)).find((file) => file.endsWith('.tgz'));
    if (!archive) throw new Error('npm pack produced no tarball.');
    const extracted = path.join(tmp, 'extracted');
    await extractArchive(path.join(tmp, archive), extracted);
    return path.join(extracted, 'package');
  }

  private async commandDirectory(source: Extract<MarketplaceSource, { source: string }>): Promise<string> {
    if (source.trusted !== true) throw new Error('Command source requires trusted=true.');
    const command = source.command?.trim();
    if (!command) throw new Error('Command source requires a command.');
    const tmp = await fs.mkdtemp(path.join(this.marketplaceRoot, '.command-entry-'));
    const { executable, args } = commandExecutable(command, source.args);
    const { stdout } = await execFileAsync(executable, args, { cwd: tmp, timeout: 120_000 });
    const output = stdout.trim().split(/\r?\n/).pop() ?? tmp;
    const candidate = path.resolve(tmp, output);
    const rel = path.relative(tmp, candidate);
    if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Command source output escapes its working directory.');
    return candidate;
  }
}

async function readMarketplace(root: string): Promise<Marketplace | undefined> {
  for (const file of MARKETPLACE_FILES) {
    try {
      const raw = JSON.parse(await fs.readFile(path.join(root, file), 'utf8')) as Record<string, unknown>;
      const name = typeof raw.name === 'string' ? raw.name : undefined;
      if (!name) return undefined;
      const sourceRoot = file.endsWith('marketplace.json') ? root : path.dirname(path.join(root, file));
      return {
        name,
        description: typeof raw.description === 'string' ? raw.description : undefined,
        owner: raw.owner as MarketplaceOwner | undefined,
        sourceRoot,
        source: raw.source as MarketplaceSource | undefined,
        skills: Array.isArray(raw.skills) ? raw.skills.filter(isSkillEntry) : [],
        plugins: Array.isArray(raw.plugins) ? raw.plugins.filter(isPluginEntry) : [],
      };
    } catch { /* try next */ }
  }
  return undefined;
}

function isSkillEntry(value: unknown): value is MarketplaceSkillEntry {
  const v = value as Partial<MarketplaceSkillEntry>;
  return Boolean(v && typeof v.name === 'string');
}
function isPluginEntry(value: unknown): value is MarketplacePluginEntry {
  const v = value as Partial<MarketplacePluginEntry>;
  return Boolean(v && typeof v.name === 'string' && v.source);
}

async function marketplaceRootFor(input: string): Promise<string> {
  const resolved = path.resolve(input);
  const stat = await fs.stat(resolved).catch(() => undefined);
  if (stat?.isFile()) return path.dirname(resolved);
  return resolved;
}

function safeJoin(root: string, relative: string): string {
  const target = path.resolve(root, relative);
  const rel = path.relative(path.resolve(root), target);
  if (rel.startsWith('..') || path.isAbsolute(rel)) throw new Error('Marketplace source path escapes marketplace root.');
  return target;
}

function safeName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_.-]/g, '-').replace(/^[-.]+|[-.]+$/g, '') || 'marketplace';
}

function splitSelector(selector: string, marketplaceName?: string): { name: string; marketplace?: string } {
  const trimmed = selector.trim();
  const at = trimmed.lastIndexOf('@');
  if (at > 0) return { name: trimmed.slice(0, at), marketplace: trimmed.slice(at + 1) };
  return { name: trimmed, marketplace: marketplaceName };
}

function isGitSource(value: string): boolean {
  return /^(https?:\/\/|git@|ssh:\/\/)/.test(value) || /^[^\s/]+\/[^\s/]+$/.test(value);
}
function gitUrlFor(value: string): string {
  if (/^(https?:\/\/|git@|ssh:\/\/)/.test(value)) return value;
  return `https://github.com/${value}.git`;
}

async function download(url: string, file: string): Promise<void> {
  const response = await fetch(url);
  if (!response.ok) throw new Error(`Download failed: ${response.status} ${response.statusText}`);
  await fs.mkdir(path.dirname(file), { recursive: true });
  await fs.writeFile(file, Buffer.from(await response.arrayBuffer()));
}

async function extractArchive(archive: string, target: string): Promise<void> {
  await fs.mkdir(target, { recursive: true });
  await execFileAsync('tar', ['-xf', archive, '-C', target], { timeout: 120_000 });
}

function commandExecutable(command: string, args?: string[]): { executable: string; args: string[] } {
  if (process.platform === 'win32') {
    return { executable: 'powershell', args: ['-NoProfile', '-Command', command, ...(args ?? [])] };
  }
  return { executable: 'bash', args: ['-lc', command, ...(args ?? [])] };
}

async function copyDirectory(source: string, target: string): Promise<void> {
  await fs.mkdir(path.dirname(target), { recursive: true });
  await fs.cp(source, target, {
    recursive: true,
    force: true,
    filter: (entry) => path.basename(entry) !== '.git',
  });
}
async function atomicWrite(file: string, contents: string): Promise<void> {
  await fs.mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp`;
  await fs.writeFile(tmp, contents);
  await fs.rename(tmp, file);
}
async function firstExisting(files: string[]): Promise<string | undefined> {
  for (const file of files) { try { await fs.access(file); return file; } catch { /* next */ } }
  return undefined;
}

async function isFile(file: string): Promise<boolean> {
  try { return (await fs.stat(file)).isFile(); } catch { return false; }
}
async function isDirectory(directory: string): Promise<boolean> {
  try { return (await fs.stat(directory)).isDirectory(); } catch { return false; }
}

function gitCloneArguments(url: string, target: string, ref?: string): string[] {
  // core.longpaths lets Git for Windows create paths longer than MAX_PATH.
  const args = ['-c', 'core.longpaths=true', 'clone', '--depth', '1'];
  if (ref) args.push('--branch', ref);
  args.push('--', url, target);
  return args;
}

function cloneError(label: string, url: string, error: unknown): Error {
  const detail = error instanceof Error ? error.message : String(error);
  const stderr = typeof error === 'object' && error && 'stderr' in error ? String((error as { stderr?: unknown }).stderr ?? '') : '';
  const text = `${detail}\n${stderr}`;
  if (/Filename too long|path too long/i.test(text)) {
    return new Error(`Could not clone ${label} ${url}: Windows path limit reached. Orbit enabled Git core.longpaths; enable Long Paths in Windows or set a shorter Orbit storage path.`);
  }
  const line = text
    .split(/\r?\n/)
    .map((item) => item.trim())
    .filter((item) => item && !/^(update|receiving|resolving|remote:|cloning into)/i.test(item))
    .reverse()
    .find((item) => /^(fatal|error):/i.test(item)) ?? 'git clone failed.';
  return new Error(`Could not clone ${label} ${url}: ${line.replace(/^(fatal|error):\s*/i, '')}`);
}

/** Bundle skills in winning order without duplicates. */
function uniquePaths(values: string[]): string[] {
  return [...new Set(values)];
}
function toPosix(value: string): string {
  return value.split(path.sep).join('/');
}
async function skillDirectories(root: string): Promise<string[]> {
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return []; }
  const names: string[] = [];
  for (const entry of entries) {
    if (!entry.isDirectory() || entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    if (await isFile(path.join(root, entry.name, 'SKILL.md'))) names.push(entry.name);
  }
  return names;
}

/**
 * Marketplaces often declare bundled skills on a plugin entry but do not ship a
 * plugin.json. Orbit writes a small manifest so the existing plugin/skill
 * discovery can expose those skills as `/plugin:skill` commands.
 */
async function ensurePluginManifest(target: string, entry: MarketplacePluginEntry): Promise<void> {
  const manifestFile = await firstExisting([
    path.join(target, '.claude-plugin', 'plugin.json'),
    path.join(target, 'orbit-plugin.json'),
    path.join(target, 'plugin.json'),
  ]);
  const skills = await detectPluginSkills(target, entry);
  if (manifestFile) {
    try {
      const manifest = JSON.parse(await fs.readFile(manifestFile, 'utf8')) as Record<string, unknown>;
      let changed = false;
      if (!manifest.version) { manifest.version = entry.version ?? '1.0.0'; changed = true; }
      if ((!Array.isArray(manifest.skills) || manifest.skills.length === 0) && skills.length > 0) {
        manifest.skills = skills;
        changed = true;
      }
      if (changed) await atomicWrite(manifestFile, `${JSON.stringify(manifest, null, 2)}\n`);
    } catch { /* malformed manifests are ignored by discovery */ }
    return;
  }
  await atomicWrite(path.join(target, '.claude-plugin', 'plugin.json'), `${JSON.stringify({
    name: safeName(entry.name),
    version: entry.version ?? '1.0.0',
    description: entry.description,
    skills,
  }, null, 2)}\n`);
}

async function detectPluginSkills(target: string, entry: MarketplacePluginEntry): Promise<string[]> {
  const declared: string[] = [];
  for (const item of entry.skills ?? []) {
    if (typeof item !== 'string') continue;
    const absolute = path.resolve(target, item);
    const relative = path.relative(target, absolute);
    if (relative.startsWith('..') || path.isAbsolute(relative)) continue;
    if (await isDirectory(absolute)) declared.push(toPosix(relative || '.'));
  }
  if (declared.length > 0) return uniquePaths(declared);
  if (await isFile(path.join(target, 'SKILL.md'))) return ['.'];
  const skillsRoot = path.join(target, 'skills');
  if (await isDirectory(skillsRoot)) {
    const nested = await skillDirectories(skillsRoot);
    return nested.length > 0 ? nested.map((name) => toPosix(path.join('skills', name))) : ['skills'];
  }
  return skillDirectories(target);
}

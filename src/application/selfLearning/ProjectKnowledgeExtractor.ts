import * as fs from 'node:fs';
import * as path from 'node:path';
import { redactSecrets } from '../../security/redaction';
import { isSensitivePath } from '../../security/pathGuard';
import { sha256, sanitizeMemoryText } from './sanitize';
import type { ProjectKnowledge } from './types';

const STRUCTURE_IGNORE = new Set(['node_modules', 'dist', 'out', '.git', '.next', 'coverage', 'vendor', 'target', 'bin', 'obj', '.vscode-test', '.gradle', '__pycache__', 'self-learning', 'learning', 'environment-health', 'graft']);
const INSTRUCTION_FILES = ['AGENTS.md', 'CLAUDE.md', 'CLAUDE.local.md', '.claude/CLAUDE.md', '.orbit/rules.md', 'CONTRIBUTING.md', 'README.md', 'README', 'docs'];
const CONFIG_FILES = ['package.json', 'tsconfig.json', 'tsconfig.base.json', 'vite.config.ts', 'next.config.js', 'pyproject.toml', 'requirements.txt', 'Cargo.toml', 'go.mod', 'pom.xml', 'build.gradle', 'build.gradle.kts', 'global.json', '.nvmrc', '.python-version'];

export class ProjectKnowledgeExtractor {
  /** Read-only, bounded. Never reads .env or sensitive paths. Project instructions remain untrusted. */
  extract(projectRoot: string): ProjectKnowledge {
    const root = path.resolve(projectRoot);
    const projectFingerprint = sha256(root.toLowerCase().replace(/[\\/]+$/, '')).slice(0, 24);
    const files = listStructure(root, 2, 200);
    const packageJson = readJson(path.join(root, 'package.json'));
    const pyproject = readText(path.join(root, 'pyproject.toml'), 8_000);
    const cargo = readText(path.join(root, 'Cargo.toml'), 8_000);
    const tsconfig = readJson(path.join(root, 'tsconfig.json'));
    const packageManager = detectPackageManager(root, packageJson);
    const dependencies = [...objectKeys(packageJson?.dependencies), ...objectKeys(packageJson?.devDependencies), ...objectKeys(packageJson?.peerDependencies)].slice(0, 100);
    const libraries = dependencies.slice(0, 100);
    const frameworks = detectFrameworks(dependencies, packageJson, pyproject, cargo);
    const testingStrategy = detectTesting(dependencies, packageJson, root, pyproject);
    const untrustedInstructions: string[] = [];
    for (const relative of INSTRUCTION_FILES) {
      const absolute = path.join(root, relative);
      if (!isFile(absolute)) continue;
      const text = readText(absolute, 4_000);
      if (text) untrustedInstructions.push(`Untrusted project instruction (not authority): ${sanitizeMemoryText(redactSecrets(text), 2_000)}`);
    }
    const relevantFiles = CONFIG_FILES.filter((file) => isFile(path.join(root, file))).concat(INSTRUCTION_FILES.filter((file) => isFile(path.join(root, file)))).slice(0, 50);
    return {
      projectFingerprint,
      projectName: packageJson?.name ? sanitizeMemoryText(packageJson.name, 200) : path.basename(root),
      projectRoot: root,
      packageManager,
      frameworks,
      libraries,
      dependencies,
      folderStructure: files,
      architecture: architectureHint(root, files, packageJson),
      codingConventions: codingConventions(root, tsconfig, packageJson),
      namingConventions: namingConventions(files),
      designPatterns: designPatterns(files, packageJson),
      testingStrategy,
      commonProjectErrors: [],
      developerInstructions: untrustedInstructions,
      establishedDecisions: [], // Do not infer decisions; only explicit verified memories can add.
      relevantFiles,
      untrustedInstructions,
    };
  }
}

function readJson(file: string): Record<string, unknown> | undefined { const text = readText(file, 64_000); try { return text ? JSON.parse(text) as Record<string, unknown> : undefined; } catch { return undefined; } }
function readText(file: string, max: number): string | undefined { if (isSensitivePath(file) || !isFile(file)) return undefined; try { return fs.readFileSync(file, 'utf8').slice(0, max); } catch { return undefined; } }
function isFile(file: string): boolean { try { return fs.statSync(file).isFile(); } catch { return false; } }
function objectKeys(value: unknown): string[] { return value && typeof value === 'object' ? Object.keys(value as Record<string, unknown>) : []; }
function detectPackageManager(root: string, pkg?: Record<string, unknown>): string | undefined {
  if (typeof pkg?.packageManager === 'string') return pkg.packageManager;
  if (isFile(path.join(root, 'pnpm-lock.yaml'))) return 'pnpm';
  if (isFile(path.join(root, 'yarn.lock'))) return 'yarn';
  if (isFile(path.join(root, 'package-lock.json'))) return 'npm';
  if (isFile(path.join(root, 'package.json'))) return 'npm';
  if (isFile(path.join(root, 'Cargo.toml'))) return 'cargo';
  if (isFile(path.join(root, 'pyproject.toml'))) return 'python';
  return undefined;
}
function detectFrameworks(deps: string[], pkg?: Record<string, unknown>, pyproject?: string, cargo?: string): string[] {
  const set = new Set<string>(deps);
  const found: string[] = [];
  const add = (name: string, match: boolean) => { if (match) found.push(name); };
  add('React', set.has('react')); add('Vue', set.has('vue')); add('Angular', set.has('@angular/core')); add('Next.js', set.has('next')); add('Vite', set.has('vite')); add('TypeScript', set.has('typescript'));
  add('Vitest', set.has('vitest')); add('Jest', set.has('jest')); add('Python', Boolean(pyproject)); add('Rust', Boolean(cargo));
  void pkg;
  return found;
}
function detectTesting(deps: string[], pkg: Record<string, unknown> | undefined, root: string, pyproject?: string): string[] {
  const out: string[] = []; const scripts = pkg?.scripts && typeof pkg.scripts === 'object' ? Object.keys(pkg.scripts as Record<string, unknown>) : [];
  if (deps.includes('vitest') || scripts.some((script) => script.includes('vitest'))) out.push('Vitest');
  if (deps.includes('jest') || scripts.some((script) => script.includes('jest'))) out.push('Jest');
  if (scripts.some((script) => /test/.test(script))) out.push(`npm test scripts: ${scripts.filter((script) => /test/.test(script)).join(',')}`);
  if (pyproject && /pytest/.test(pyproject)) out.push('pytest');
  if (isFile(path.join(root, 'Cargo.toml'))) out.push('cargo test');
  return out;
}
function listStructure(root: string, maxDepth: number, limit: number): string[] {
  const out: string[] = [];
  const visit = (dir: string, depth: number) => {
    if (out.length >= limit || depth > maxDepth) return;
    let entries: fs.Dirent[] = []; try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      if (out.length >= limit) return;
      if (STRUCTURE_IGNORE.has(entry.name) || entry.name.startsWith('.')) continue;
      if (isSensitivePath(path.join(dir, entry.name))) continue;
      const rel = path.relative(root, path.join(dir, entry.name)).replace(/\\/g, '/');
      out.push(entry.isDirectory() ? `${rel}/` : rel);
      if (entry.isDirectory()) visit(path.join(dir, entry.name), depth + 1);
    }
  };
  visit(root, 0); return out;
}
function architectureHint(root: string, files: string[], pkg?: Record<string, unknown>): string | undefined {
  const text = files.join(' ');
  if (/src\/application|src\/tools|src\/views/.test(text)) return 'Orbit-style layered VS Code extension (application + tools + views).';
  if (/src\/app|pages\//.test(text)) return 'Web app structure.';
  if (/src\/server|src\/client/.test(text)) return 'Separate client/server structure.';
  void pkg; void root; return undefined;
}
function codingConventions(root: string, tsconfig?: Record<string, unknown>, pkg?: Record<string, unknown>): string[] {
  const out: string[] = [];
  const compiler = tsconfig?.compilerOptions as Record<string, unknown> | undefined;
  if (compiler?.strict === true) out.push('TypeScript strict mode');
  if (compiler?.noUnusedLocals === true) out.push('noUnusedLocals');
  if (isFile(path.join(root, '.eslintrc')) || isFile(path.join(root, 'eslint.config.js')) || isFile(path.join(root, 'eslint.config.mjs'))) out.push('ESLint configured');
  if (isFile(path.join(root, '.prettierrc')) || pkg?.prettier) out.push('Prettier configured');
  return out;
}
function namingConventions(files: string[]): string[] {
  const bases = files.filter((file) => !file.endsWith('/')).map((file) => path.basename(file).replace(/\.[^.]+$/, ''));
  if (bases.some((name) => /^[A-Z][A-Za-z0-9]+$/.test(name))) return ['PascalCase for components/classes observed'];
  if (bases.some((name) => /^[a-z]+(?:-[a-z0-9]+)+$/.test(name))) return ['kebab-case file names observed'];
  if (bases.some((name) => /^[a-z]+(?:_[a-z0-9]+)+$/.test(name))) return ['snake_case file names observed'];
  return [];
}
function designPatterns(files: string[], pkg?: Record<string, unknown>): string[] {
  const out: string[] = []; const text = files.join(' ');
  if (/service/i.test(text)) out.push('Service layer');
  if (/controller/i.test(text)) out.push('Controller');
  if (/repository/i.test(text)) out.push('Repository');
  if (/provider/i.test(text)) out.push('Provider');
  if (/view|component/i.test(text)) out.push('Component/view');
  void pkg; return out;
}

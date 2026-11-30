import * as fs from 'node:fs/promises';
import * as path from 'node:path';

export interface OrbitPluginManifest { name: string; version: string; orbitVersion?: string; type?: Array<'tool' | 'skill' | 'agent' | 'context-provider' | 'ui' | 'model-adapter'>; permissions?: string[]; main?: string; skills?: string[]; agents?: string[]; hooks?: unknown; mcp?: unknown }
export interface OrbitPlugin { manifest: OrbitPluginManifest; directory: string; compatible: boolean; trusted: boolean }

/** Manifest-only plugin discovery. No arbitrary dynamic code execution. */
export class PluginRegistry {
  private readonly plugins = new Map<string, OrbitPlugin>();

  async discover(roots: Array<string | { root: string; trusted?: boolean }>, orbitVersion = '0.1.14'): Promise<OrbitPlugin[]> {
    this.plugins.clear();
    for (const item of roots) {
      const root = typeof item === 'string' ? item : item.root;
      const trusted = typeof item === 'string' ? true : item.trusted ?? true;
      await scan(root, orbitVersion, this.plugins, trusted);
    }
    return this.list();
  }

  list(): OrbitPlugin[] { return [...this.plugins.values()]; }
  get(name: string): OrbitPlugin | undefined { return this.plugins.get(name); }
  /** Loading is explicit; no silently executed plugin code. */
  async resolveEntrypoint(name: string): Promise<string | undefined> { const plugin = this.plugins.get(name); return plugin?.manifest.main ? path.resolve(plugin.directory, plugin.manifest.main) : undefined; }
}

async function scan(root: string, orbitVersion: string, output: Map<string, OrbitPlugin>, trusted: boolean): Promise<void> {
  let entries: import('node:fs').Dirent[] = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  for (const entry of entries) {
    const directory = path.join(root, entry.name);
    if (!entry.isDirectory()) continue;
    for (const manifestName of ['orbit-plugin.json', '.claude-plugin/plugin.json', 'package.json']) {
      try {
        const raw = await fs.readFile(path.join(directory, manifestName), 'utf8');
        const manifest = JSON.parse(raw) as OrbitPluginManifest & { orbit?: OrbitPluginManifest };
        const resolved = manifestName === 'package.json' ? manifest.orbit ?? manifest : manifest;
        if (!resolved.name || !resolved.version) continue;
        output.set(resolved.name, { manifest: resolved, directory, compatible: isCompatible(resolved.orbitVersion, orbitVersion), trusted });
        break;
      } catch { /* try next manifest */ }
    }
  }
}

function isCompatible(required: string | undefined, actual: string): boolean { return !required || required === actual || required === '*'; }

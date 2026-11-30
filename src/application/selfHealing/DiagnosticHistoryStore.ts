import * as fs from 'node:fs';
import * as path from 'node:path';
import type * as vscode from 'vscode';
import { redactSecrets } from '../../security/redaction';
import type { EnvironmentHistoryEntry } from './types';

const KEY = 'orbit.environmentHealth.v1';
const MAX = 300;

export class DiagnosticHistoryStore {
  private readonly file?: string;
  constructor(private readonly state: vscode.Memento, storageRoot?: string) {
    if (storageRoot) this.file = path.join(storageRoot, 'history.json');
  }

  list(workspaceRoot?: string): EnvironmentHistoryEntry[] {
    const scope = workspaceRoot ? path.resolve(workspaceRoot).toLowerCase() : undefined;
    return this.read().filter((item) => !item.workspaceRoot || !scope || item.workspaceRoot === scope).sort((a, b) => b.timestamp - a.timestamp);
  }

  async append(entry: EnvironmentHistoryEntry): Promise<void> {
    const cleaned: EnvironmentHistoryEntry = {
      ...entry,
      title: redactSecrets(entry.title).slice(0, 300),
      detail: entry.detail ? redactSecrets(entry.detail).slice(0, 1_000) : undefined,
      workspaceRoot: entry.workspaceRoot ? path.resolve(entry.workspaceRoot).toLowerCase() : undefined,
    };
    const next = [...this.read(), cleaned].sort((a, b) => b.timestamp - a.timestamp).slice(0, MAX);
    this.write(next);
  }

  async clear(): Promise<void> { this.write([]); }

  private read(): EnvironmentHistoryEntry[] {
    if (this.file) {
      try {
        const parsed = JSON.parse(fs.readFileSync(this.file, 'utf8')) as { version?: number; entries?: EnvironmentHistoryEntry[] } | EnvironmentHistoryEntry[];
        const items = Array.isArray(parsed) ? parsed : parsed.entries;
        return Array.isArray(items) ? items.slice(0, MAX) : [];
      } catch { /* fall through */ }
    }
    try { const raw = this.state.get<EnvironmentHistoryEntry[]>(KEY); return Array.isArray(raw) ? raw.slice(0, MAX) : []; } catch { return []; }
  }

  private write(items: EnvironmentHistoryEntry[]): void {
    const payload = { version: 1, entries: items.slice(0, MAX) };
    if (this.file) {
      try { fs.mkdirSync(path.dirname(this.file), { recursive: true }); atomicWrite(this.file, `${JSON.stringify(payload, null, 2)}\n`); return; } catch { /* memento fallback */ }
    }
    void this.state.update(KEY, payload.entries);
  }
}

function atomicWrite(file: string, contents: string): void { const tmp = `${file}.tmp`; fs.writeFileSync(tmp, contents); fs.renameSync(tmp, file); }

import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import * as path from 'node:path';

const execFileAsync = promisify(execFile);

export interface PathRepairResult {
  ok: boolean;
  before?: string;
  after?: string;
  message: string;
  restartRequired: boolean;
}

/** Windows user-PATH repair. Preserves all unrelated entries; never touches machine PATH. */
export class PathRepair {
  async readUserPath(): Promise<string> {
    if (process.platform !== 'win32') return '';
    return readWindowsPath('HKCU\\Environment', 'Path');
  }

  async readMachinePath(): Promise<string> {
    if (process.platform !== 'win32') return '';
    return readWindowsPath('HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment', 'Path');
  }

  async setUserPathEntry(mode: 'add' | 'remove', entry: string): Promise<PathRepairResult> {
    if (process.platform !== 'win32') return { ok: false, message: 'User PATH repair is only supported on Windows.', restartRequired: false };
    const normalizedEntry = normalizeEntry(entry);
    if (!normalizedEntry) return { ok: false, message: 'PATH entry is empty.', restartRequired: false };
    const before = await this.readUserPath();
    const entries = splitPath(before);
    let next: string[];
    if (mode === 'add') {
      if (entries.some((item) => normalizeEntry(item).toLowerCase() === normalizedEntry.toLowerCase())) {
        return { ok: true, before, after: before, message: 'Entry already present; no change.', restartRequired: false };
      }
      next = [...entries, normalizedEntry];
    } else {
      next = entries.filter((item) => normalizeEntry(item).toLowerCase() !== normalizedEntry.toLowerCase());
      if (next.length === entries.length) return { ok: true, before, after: before, message: 'Entry not present; no change.', restartRequired: false };
    }
    const after = next.join(';');
    const write = await this.writeUserPath(after);
    if (!write.ok) return { ok: false, before, after, message: write.message, restartRequired: false };
    const verified = await this.readUserPath();
    const ok = mode === 'add'
      ? splitPath(verified).some((item) => normalizeEntry(item).toLowerCase() === normalizedEntry.toLowerCase())
      : !splitPath(verified).some((item) => normalizeEntry(item).toLowerCase() === normalizedEntry.toLowerCase());
    return { ok, before, after: verified, message: ok ? 'User PATH updated; restart VS Code/terminal.' : 'Could not verify user PATH update.', restartRequired: true };
  }

  async restoreUserPath(value: string): Promise<PathRepairResult> {
    if (process.platform !== 'win32') return { ok: false, message: 'User PATH restore is only supported on Windows.', restartRequired: false };
    const before = await this.readUserPath();
    const write = await this.writeUserPath(value);
    if (!write.ok) return { ok: false, before, after: value, message: write.message, restartRequired: false };
    const verified = await this.readUserPath();
    const ok = verified === value || splitPath(verified).join(';') === splitPath(value).join(';');
    return { ok, before, after: verified, message: ok ? 'User PATH restored; restart VS Code/terminal.' : 'Could not verify PATH restore.', restartRequired: true };
  }

  private async writeUserPath(value: string): Promise<{ ok: boolean; message: string }> {
    const powershell = await findPowerShell();
    if (!powershell) return { ok: false, message: 'PowerShell not found; cannot update user PATH safely.' };
    try {
      await execFileAsync(powershell, ['-NoProfile', '-Command', '[Environment]::SetEnvironmentVariable("Path", $env:ORBIT_NEW_PATH, "User")'], {
        timeout: 15_000,
        windowsHide: true,
        env: { ...process.env, ORBIT_NEW_PATH: value },
      });
      return { ok: true, message: 'ok' };
    } catch (error) {
      return { ok: false, message: error instanceof Error ? error.message : String(error) };
    }
  }
}

export function splitPath(value?: string): string[] { return (value ?? '').split(';').map((item) => item.trim()).filter(Boolean); }
export function normalizeEntry(entry: string): string { return expandWindows(entry.trim()).replace(/[\\/]+$/, ''); }
export function expandWindows(entry: string): string {
  return entry.replace(/%([^%]+)%/g, (match, key: string) => process.env[key] ?? match);
}
export function duplicatePathEntries(entries: string[]): string[] {
  const first = new Map<string, string>(); const duplicates = new Set<string>();
  for (const entry of entries.map(normalizeEntry)) {
    const key = entry.toLowerCase();
    if (first.has(key)) duplicates.add(first.get(key) ?? entry);
    else first.set(key, entry);
  }
  return [...duplicates];
}
export async function invalidPathEntries(entries: string[]): Promise<string[]> {
  const invalid: string[] = [];
  for (const raw of entries) {
    const entry = normalizeEntry(raw);
    if (!entry || /["<>|?*]/.test(entry)) { invalid.push(raw); continue; }
    try {
      const stat = await import('node:fs/promises').then((fs) => fs.stat(path.resolve(entry)));
      if (!stat.isDirectory()) invalid.push(raw);
    } catch { invalid.push(raw); }
  }
  return invalid;
}

async function readWindowsPath(key: string, valueName: string): Promise<string> {
  try {
    const { stdout } = await execFileAsync('reg.exe', ['query', key, '/v', valueName], { timeout: 10_000, windowsHide: true });
    const lines = stdout.split(/\r?\n/);
    const line = lines.find((item) => item.toLowerCase().includes(valueName.toLowerCase()));
    if (!line) return '';
    const match = /REG_(?:EXPAND_)?SZ\s+(.*)$/i.exec(line);
    return match?.[1]?.trim() ?? '';
  } catch { return ''; }
}

async function findPowerShell(): Promise<string | undefined> {
  const systemRoot = process.env.SystemRoot ?? 'C:\\Windows';
  const candidates = [
    path.join(systemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
    'powershell.exe',
    'pwsh.exe',
  ];
  for (const candidate of candidates) {
    try { await import('node:fs/promises').then((fs) => fs.access(candidate)); return candidate; } catch { /* next */ }
  }
  return undefined;
}

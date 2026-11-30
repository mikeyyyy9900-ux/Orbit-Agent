import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import * as net from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { AgentToolDoctor } from './doctors/AgentToolDoctor';
import { GitDoctor } from './doctors/GitDoctor';
import { PackageDoctor } from './doctors/PackageDoctor';
import { PathDoctor } from './doctors/PathDoctor';
import { PermissionDoctor } from './doctors/PermissionDoctor';
import { PortDoctor } from './doctors/PortDoctor';
import { ApprovalManager } from './ApprovalManager';
import { DiagnosticHistoryStore } from './DiagnosticHistoryStore';
import { RecommendationEngine } from './RecommendationEngine';
import { SelfHealingEngine } from './SelfHealingEngine';
import { isSafeCommand } from './safeCommand';
import { splitPath, duplicatePathEntries } from './PathRepair';
import type { EnvironmentEvent, EnvironmentSnapshot, RepairProposal } from './types';

function snapshot(overrides: Partial<EnvironmentSnapshot> = {}): EnvironmentSnapshot {
  return {
    scannedAt: Date.now(), platform: 'win32', osRelease: '11', arch: 'x64', workspaceRoot: 'D:\\repo', workspaceTrusted: true,
    shell: { kind: 'powershell', executable: 'powershell.exe', notes: [] }, terminalProfiles: [],
    path: { currentPath: [], duplicateEntries: [], invalidEntries: [], missingEntries: [], staleProcessEntries: [], userPath: [], machinePath: [] },
    executables: [
      { name: 'node', found: true, onPath: true, version: 'v20.0.0' },
      { name: 'npm', found: true, onPath: true, version: '10.0.0' },
      { name: 'python', found: true, onPath: true, version: 'Python 3.12' },
      { name: 'git', found: true, onPath: true, version: 'git 2.45' },
    ],
    project: { root: 'D:\\repo', trusted: true, files: ['package.json'], packageManager: 'npm' },
    ...overrides,
  };
}

function proposal(overrides: Partial<RepairProposal> = {}): RepairProposal {
  return { id: 'prop-1', issueId: 'env-1', description: 'test', actions: [{ type: 'manual', description: 'manual' }], risk: 'read-only', requiresApproval: false, expectedOutcome: 'ok', verificationSteps: [], ...overrides };
}

describe('self-healing environment', () => {
  it('scenario 1: missing npm is diagnosed without inventing a fix', async () => {
    const snap = snapshot({ executables: [{ name: 'node', found: true, onPath: true }, { name: 'npm', found: false, onPath: false }, { name: 'git', found: true, onPath: true }] });
    const issues = await new PathDoctor().diagnose({ type: 'command-failed', timestamp: Date.now(), command: { executable: 'npm', args: ['install'], stderr: "'npm' is not recognized", readOnly: false } }, snap);
    expect(issues.some((item) => item.title === 'npm not found')).toBe(true);
    const rec = new RecommendationEngine().createProposal(issues.find((item) => item.title === 'npm not found')!, snap);
    expect(rec.actions.some((action) => action.type === 'set-user-path-entry')).toBe(false);
  });

  it('scenario 2: incorrect PATH gets targeted add, preserves unrelated entries', async () => {
    const snap = snapshot({ executables: [{ name: 'npm', found: true, onPath: false, path: 'C:\\tools\\nodejs\\npm.cmd', source: 'known-install-location' }], path: { currentPath: ['C:\\Windows'], duplicateEntries: [], invalidEntries: [], missingEntries: [], staleProcessEntries: [], userPath: ['C:\\Windows'], machinePath: [] } });
    const issues = await new PathDoctor().diagnose({ type: 'executable-not-found', timestamp: Date.now() }, snap);
    const issue = issues.find((item) => item.title.includes('installed but not discoverable'))!;
    const rec = new RecommendationEngine().createProposal(issue, snap);
    const action = rec.actions.find((item) => item.type === 'set-user-path-entry');
    expect(action).toMatchObject({ type: 'set-user-path-entry', mode: 'add', entry: 'C:\\tools\\nodejs' });
    expect(rec.verificationSteps.some((step) => step.type === 'executable')).toBe(true);
    expect(splitPath('C:\\Windows;C:\\tools;C:\\tools')).toEqual(['C:\\Windows', 'C:\\tools', 'C:\\tools']);
    expect(duplicatePathEntries(['C:\\a', 'c:\\a\\'])).toEqual(['C:\\a']);
  });

  it('scenario 3: port conflict identifies occupant; no process killed', async () => {
    const server = net.createServer();
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    const address = server.address();
    const port = typeof address === 'object' && address ? address.port : 0;
    try {
      const issues = await new PortDoctor().diagnose({ type: 'port-conflict', timestamp: Date.now(), port, host: '127.0.0.1', message: `EADDRINUSE port ${port}` }, snapshot());
      expect(issues.some((item) => item.title === `Port ${port} is already in use`)).toBe(true);
      expect(issues.some((item) => item.recommendedSolution?.includes('will not kill'))).toBe(true);
    } finally { await new Promise((resolve) => server.close(resolve)); }
  });

  it('scenario 4: missing Python dependency suggests correct environment; no global install', async () => {
    const issues = await new PackageDoctor().diagnose({ type: 'command-failed', timestamp: Date.now(), command: { executable: 'python', args: ['-m', 'pytest'], stderr: 'No matching distribution found for requests', readOnly: true } }, snapshot({ project: { root: 'D:\\repo', trusted: true, files: ['pyproject.toml'], packageManager: 'unknown' } }));
    expect(issues.some((item) => item.title === 'Missing or incompatible dependency')).toBe(true);
    expect(issues.every((item) => !/(npm|pip)\s+install\s+(-g|--global)/i.test(item.recommendedSolution ?? ''))).toBe(true);
  });

  it('scenario 5: Git missing is reported; no destructive git', async () => {
    const issues = await new GitDoctor().diagnose({ type: 'command-failed', timestamp: Date.now(), message: 'git not found', command: { executable: 'git', args: ['status'], readOnly: true } }, snapshot({ executables: [{ name: 'git', found: false, onPath: false }], project: { root: 'D:\\repo', trusted: true, files: ['.git'], gitRepository: true, packageManager: 'unknown' } }));
    expect(issues.some((item) => item.title === 'Git executable missing')).toBe(true);
    expect(issues.some((item) => item.recommendedSolution?.includes('reset'))).toBe(false);
  });

  it('scenario 6: permission denied does not escalate admin', async () => {
    const issues = await new PermissionDoctor().diagnose({ type: 'permission-denied', timestamp: Date.now(), message: 'EACCES access denied', path: 'D:\\repo\\file' }, snapshot());
    expect(issues[0].category).toBe('permission');
    expect(issues[0].recommendedSolution?.toLowerCase()).toContain('not run agent as administrator');
  });

  it('scenario 7: blocked agent tool is not retried', async () => {
    const event: EnvironmentEvent = { type: 'agent-tool-failed', timestamp: Date.now(), tool: { name: 'run_terminal_command', operation: 'Running command', error: 'mode-forbidden: Terminal execution is not permitted', retrySafe: false } };
    const issues = await new AgentToolDoctor().diagnose(event, snapshot());
    expect(issues[0].rootCause).toMatch(/policy|rejection/i);
    expect(issues[0].recommendedSolution).toMatch(/not retry/i);
  });

  it('scenario 8: failed repair is never reported as successful', async () => {
    const issue = { id: 'env-1', category: 'path' as const, title: 'x', description: 'x', severity: 'high' as const, confidence: 0.8, evidence: [], detectedAt: Date.now(), status: 'detected' as const, fingerprint: 'x' };
    const engine = new SelfHealingEngine(
      { scan: async () => snapshot() } as never,
      { diagnose: async () => [issue] } as never,
      { analyze: (item: typeof issue) => item } as never,
      { createProposal: () => proposal({ id: 'prop-1', issueId: 'env-1', actions: [{ type: 'refresh-diagnostics', description: 'x' }], requiresApproval: true }) } as never,
      new ApprovalManager(),
      { execute: async () => ({ issueId: 'env-1', proposalId: 'prop-1', success: true, message: 'applied' }) } as never,
      { verify: async () => ({ verified: false, evidence: [], message: 'nope' }) } as never,
      new DiagnosticHistoryStore(memento(), join(mkdtempSync(join(tmpdir(), 'eh-')), 'h')),
    );
    await engine.handleEvent({ type: 'agent-tool-failed', timestamp: Date.now(), tool: { name: 'x', error: 'x' } });
    const prop = engine.snapshot().proposals[0];
    const result = await engine.applyRepair(prop.issueId, prop.id, { approved: true, approvedByUser: true, proposalId: prop.id, issueId: prop.issueId });
    expect(result.success).toBe(false);
    expect(result.verified).toBe(false);
    expect(engine.snapshot().issues.find((item) => item.id === prop.issueId)?.status).toBe('failed');
  });

  it('approval is explicit; silence/dismissal is not approval', () => {
    const manager = new ApprovalManager();
    const p = proposal({ requiresApproval: true, risk: 'requires-approval' });
    expect(manager.authorize(undefined, p)).toBe(false);
    expect(manager.authorize({ approved: false }, p)).toBe(false);
    expect(manager.authorize({ approved: true, approvedByUser: false, proposalId: p.id }, p)).toBe(false);
    expect(manager.authorize({ approved: true, approvedByUser: true, proposalId: p.id, issueId: p.issueId }, p)).toBe(true);
  });

  it('structured commands reject shells and destructive operations', () => {
    expect(isSafeCommand({ executable: 'node', args: ['--version'] })).toBe(true);
    expect(isSafeCommand({ executable: 'powershell', args: ['-Command', 'x'] })).toBe(false);
    expect(isSafeCommand({ executable: 'cmd', args: ['/c', 'del'] })).toBe(false);
    expect(isSafeCommand({ executable: 'git', args: ['reset', '--hard'] })).toBe(false);
    expect(isSafeCommand({ executable: 'npm', args: ['install'] })).toBe(true);
  });
});

describe('DiagnosticHistoryStore', () => {
  it('persists schema v1, redacts secrets, caps, clears', async () => {
    const tmp = mkdtempSync(join(tmpdir(), 'orbit-eh-'));
    try {
      const store = new DiagnosticHistoryStore(memento(), join(tmp, 'environment-health'));
      await store.append({ id: '1', timestamp: 1, kind: 'issue', title: 'problem', detail: `token ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234`, workspaceRoot: 'D:\\Repo' });
      const listed = store.list('d:\\repo');
      expect(listed[0].title).toBe('problem');
      expect(listed[0].detail).not.toContain('ghp_ABCDEFGHIJKLMNOPQRSTUVWXYZ1234');
      const raw = JSON.parse(readFileSync(join(tmp, 'environment-health', 'history.json'), 'utf8'));
      expect(raw.version).toBe(1);
      await store.clear();
      expect(store.list()).toHaveLength(0);
    } finally { rmSync(tmp, { recursive: true, force: true }); }
  });
});

function memento() {
  const values = new Map<string, unknown>();
  return { get: (key: string, fallback?: unknown) => (values.has(key) ? values.get(key) : fallback), update: async (key: string, value: unknown) => { values.set(key, value); } } as never;
}

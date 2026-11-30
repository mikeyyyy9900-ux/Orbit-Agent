import * as net from 'node:net';
import type { DiagnosticEvidence, EnvironmentEvent, RepairProposal, VerificationResult, VerificationStep } from './types';
import { evidence } from './DiagnosticModule';
import { runSafeCommand } from './safeCommand';
import { findExecutable } from './executableLocator';
import { PathRepair, normalizeEntry } from './PathRepair';

export class VerificationEngine {
  constructor(private readonly pathRepair = new PathRepair()) {}

  async verify(proposal: RepairProposal, event?: EnvironmentEvent, workspaceRoot?: string): Promise<VerificationResult> {
    const evidenceList: DiagnosticEvidence[] = [];
    let all = proposal.verificationSteps.length > 0;
    let manual = false;

    for (const step of proposal.verificationSteps) {
      const ok = await this.verifyStep(step, event, workspaceRoot, evidenceList);
      if (ok === 'manual') manual = true;
      if (ok !== true) all = false;
    }

    return {
      verified: all && !manual,
      evidence: evidenceList,
      message: all && !manual ? 'Verification passed.' : manual ? 'Manual verification required.' : 'Verification failed.',
      manualVerificationRequired: manual,
    };
  }

  private async verifyStep(step: VerificationStep, event: EnvironmentEvent | undefined, workspaceRoot: string | undefined, out: DiagnosticEvidence[]): Promise<true | false | 'manual'> {
    if (step.type === 'manual') { out.push(evidence('verification', step.description, 0.5)); return 'manual'; }
    if (step.type === 'command') {
      if (!step.command) return false;
      const result = await runSafeCommand(step.command, workspaceRoot ?? process.cwd(), await this.verificationEnv());
      const ok = result.exitCode === (step.expectedExitCode ?? 0);
      out.push(evidence('verification', `${step.description} exit=${result.exitCode}`, ok ? 0.9 : 0.8, { output: result.stderr || result.stdout }));
      return ok;
    }
    if (step.type === 'executable') {
      const name = step.executable ?? '';
      const userPath = await this.pathRepair.readUserPath();
      const found = await findExecutable(name, userPath ? userPath.split(';') : []);
      out.push(evidence('verification', `${name} discoverable=${Boolean(found)}`, found ? 0.9 : 0.8, { path: found }));
      return Boolean(found);
    }
    if (step.type === 'path-entry') {
      const userPath = await this.pathRepair.readUserPath();
      const entry = normalizeEntry(step.pathEntry ?? '').toLowerCase();
      const ok = userPath.split(';').some((item) => normalizeEntry(item).toLowerCase() === entry);
      out.push(evidence('verification', `PATH entry present=${ok}`, 0.9, { entry: step.pathEntry }));
      return ok;
    }
    if (step.type === 'port-free') {
      const ok = await portFree(step.host ?? '127.0.0.1', step.port ?? 0);
      out.push(evidence('verification', `port ${step.port} free=${ok}`, 0.85));
      return ok;
    }
    if (step.type === 'original-command') {
      const original = event?.command;
      if (!original) return 'manual';
      const readOnly = step.requireReadOnly === false ? false : original.readOnly === true;
      if (!readOnly) { out.push(evidence('verification', 'Original operation was not read-only; manual re-run required.', 0.6)); return 'manual'; }
      const result = await runSafeCommand({ executable: original.executable, args: original.args, cwd: original.cwd, timeoutMs: original.timeoutMs, outputLimit: original.outputLimit, readOnly: true }, workspaceRoot ?? process.cwd(), await this.verificationEnv());
      const ok = result.exitCode === (step.expectedExitCode ?? 0);
      out.push(evidence('verification', `original read-only command exit=${result.exitCode}`, ok ? 0.9 : 0.8, { output: result.stderr || result.stdout }));
      return ok;
    }
    return 'manual';
  }

  private async verificationEnv(): Promise<NodeJS.ProcessEnv> {
    const userPath = await this.pathRepair.readUserPath();
    const machinePath = await this.pathRepair.readMachinePath();
    const current = process.env.PATH ?? process.env.Path ?? '';
    const merged = [...current.split(';'), ...userPath.split(';'), ...machinePath.split(';')].filter(Boolean).join(';');
    return { PATH: merged, Path: merged };
  }
}

function portFree(host: string, port: number): Promise<boolean> {
  if (!port) return Promise.resolve(false);
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (free: boolean) => { socket.destroy(); resolve(free); };
    socket.setTimeout(1_000);
    socket.once('error', () => done(true));
    socket.once('timeout', () => done(true));
    socket.once('connect', () => done(false));
    socket.connect(port, host);
  });
}

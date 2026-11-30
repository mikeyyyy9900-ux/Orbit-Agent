import * as net from 'node:net';
import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { runSafeCommand } from '../safeCommand';

export class PortDoctor implements DiagnosticModule {
  readonly id = 'port-doctor';
  readonly name = 'Port & Server Doctor';
  readonly category = 'port' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'port-conflict' || event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed' || event.type === 'network-error';
  }

  async diagnose(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const issues: EnvironmentIssue[] = [];
    const text = [event.message, event.command?.stderr, event.tool?.error].filter(Boolean).join('\n');
    const port = event.port ?? extractPort(text);
    const host = event.host ?? '127.0.0.1';
    if (port === undefined) return issues;

    const free = await portFree(host, port);
    if (!free) {
      const occupant = await findPortOccupant(port);
      issues.push(makeIssue({
        category: 'port',
        title: `Port ${port} is already in use`,
        description: `Connecting to ${host}:${port} did not behave as a free port.${occupant ? ` Occupant: ${occupant}` : ''}`,
        rootCause: 'Another process is listening on or holding this port.',
        severity: 'high',
        confidence: 0.8,
        recommendedSolution: `Suggest alternative port or safe termination after confirming ownership. Orbit will not kill processes automatically.${occupant ? ` Process: ${occupant}` : ''}`,
        evidence: [evidence('net', 'Port not free.', 0.8, { port, host, occupant })],
      }));
    } else if (/port.*in use|EADDRINUSE/i.test(text)) {
      issues.push(makeIssue({ category: 'port', title: `Port ${port} reported occupied`, description: 'A command reported EADDRINUSE, but a quick check did not reproduce it.', rootCause: 'Transient process or another host/interface.', severity: 'medium', confidence: 0.55, recommendedSolution: 'Re-check listener; suggest another port. No process termination.', evidence: [evidence('command', 'EADDRINUSE output.', 0.55, { port })] }));
    }
    return issues;
  }
}

export function extractPort(text: string): number | undefined {
  const match = /(?:port|EADDRINUSE)[^\d]*(\d{2,5})/i.exec(text) ?? /(?:localhost|127\.0\.0\.1):(\d{2,5})/i.exec(text);
  const value = Number(match?.[1]);
  return Number.isFinite(value) && value > 0 && value < 65_536 ? value : undefined;
}

function portFree(host: string, port: number): Promise<boolean> {
  return new Promise((resolve) => {
    const socket = new net.Socket();
    const done = (free: boolean) => { socket.destroy(); resolve(free); };
    socket.setTimeout(1_500);
    socket.once('error', () => done(true));
    socket.once('timeout', () => done(true));
    socket.once('connect', () => done(false));
    socket.connect(port, host);
  });
}

async function findPortOccupant(port: number): Promise<string | undefined> {
  if (process.platform !== 'win32') return undefined;
  const result = await runSafeCommand({ executable: 'netstat.exe', args: ['-ano', '-p', 'tcp'], timeoutMs: 5_000, outputLimit: 16_000, readOnly: true }, process.cwd());
  if (result.exitCode !== 0) return undefined;
  const line = result.stdout.split(/\r?\n/).find((item) => new RegExp(`[:.]${port}\\s`).test(item));
  return line?.trim().slice(0, 200);
}

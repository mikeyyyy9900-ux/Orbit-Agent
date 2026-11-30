import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText } from '../sanitize';

export class NetworkDoctor implements DiagnosticModule {
  readonly id = 'network-doctor';
  readonly name = 'Network Doctor';
  readonly category = 'network' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean {
    return event.type === 'network-error' || event.type === 'command-failed' || event.type === 'agent-tool-failed' || event.type === 'original-operation-failed';
  }

  async diagnose(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const text = sanitizeDiagnosticText([event.message, event.command?.stderr, event.tool?.error].filter(Boolean).join('\n'), 2_000);
    const lower = text.toLowerCase();
    const issues: EnvironmentIssue[] = [];
    if (/enotfound|eai_again|dns|getaddrinfo/i.test(lower)) {
      issues.push(makeIssue({ category: 'network', title: 'DNS resolution failed', description: text.slice(0, 600), rootCause: 'DNS server or hostname resolution.', severity: 'medium', confidence: 0.75, recommendedSolution: 'Check network/DNS; no project files uploaded.', evidence: [evidence('network', 'DNS error.', 0.75)] }));
    }
    if (/proxy|econnrefused.*proxy|tunnel/i.test(lower)) {
      issues.push(makeIssue({ category: 'network', title: 'Proxy configuration problem', description: text.slice(0, 600), rootCause: 'Proxy env vars or proxy server.', severity: 'medium', confidence: 0.65, recommendedSolution: 'Check proxy settings; do not leak proxy credentials.', evidence: [evidence('network', 'Proxy error.', 0.65)] }));
    }
    if (/certificate|TLS|SSL|SELF_SIGNED|CERT_/i.test(lower)) {
      issues.push(makeIssue({ category: 'network', title: 'TLS certificate error', description: text.slice(0, 600), rootCause: 'Certificate chain/time issue.', severity: 'medium', confidence: 0.75, recommendedSolution: 'Fix clock/cert store; never disable TLS verification.', evidence: [evidence('network', 'TLS error.', 0.75)] }));
    }
    if (event.type === 'network-error' && issues.length === 0) {
      issues.push(makeIssue({ category: 'network', title: 'Development network error', description: text || 'Network operation failed.', rootCause: 'Network unavailable or endpoint failure.', severity: 'medium', confidence: 0.5, recommendedSolution: 'Bounded retry; check reachability. No external diagnostic upload.', evidence: [evidence('network', 'Network event.', 0.5)] }));
    }
    return issues;
  }
}

import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from './types';
import { sanitizeDiagnosticText, sanitizeDetails } from './sanitize';

export interface DiagnosticModule {
  readonly id: string;
  readonly name: string;
  readonly category: EnvironmentIssue['category'];
  appliesTo(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): boolean;
  diagnose(event: EnvironmentEvent, snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]>;
}

export function makeIssue(input: Omit<EnvironmentIssue, 'id' | 'fingerprint' | 'detectedAt' | 'status' | 'evidence'> & {
  evidence?: EnvironmentIssue['evidence'];
  detectedAt?: number;
  status?: EnvironmentIssue['status'];
}): EnvironmentIssue {
  const fingerprint = `${input.category}:${sanitizeDiagnosticText(input.title, 200)}:${sanitizeDiagnosticText(input.rootCause ?? input.description, 400)}`.toLowerCase();
  return {
    id: `env-${hash(fingerprint)}`,
    fingerprint,
    detectedAt: input.detectedAt ?? Date.now(),
    status: input.status ?? 'detected',
    evidence: input.evidence ?? [],
    ...input,
    title: sanitizeDiagnosticText(input.title, 300),
    description: sanitizeDiagnosticText(input.description, 2_000),
    rootCause: input.rootCause ? sanitizeDiagnosticText(input.rootCause, 1_000) : undefined,
    recommendedSolution: input.recommendedSolution ? sanitizeDiagnosticText(input.recommendedSolution, 1_000) : undefined,
    affectedTool: input.affectedTool ? sanitizeDiagnosticText(input.affectedTool, 200) : undefined,
  };
}

export function evidence(source: string, description: string, confidence: number, details?: Record<string, unknown>): EnvironmentIssue['evidence'][number] {
  return { source, description: sanitizeDiagnosticText(description, 1_000), timestamp: Date.now(), confidence, details: sanitizeDetails(details) as Record<string, unknown> | undefined };
}

function hash(value: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < value.length; i += 1) { h ^= value.charCodeAt(i); h = Math.imul(h, 0x01000193); }
  return (h >>> 0).toString(16).padStart(8, '0');
}

import type { ToolCallView } from '../../shared/protocol';
import { redactSecrets } from '../../security/redaction';
import type { VerificationReport } from '../execution/orbitEvents';
import { stableHash, type LearningInput, type LearningSeverity } from './LearningStore';

/** Only safe, bounded argument keys are hashed. Content/edits are never stored. */
const SAFE_ARGUMENT_KEYS = [
  'path', 'command', 'query', 'pattern', 'glob', 'name', 'id', 'tool', 'url', 'regex', 'kind', 'server', 'method',
];
const HASHED_ARGUMENT_KEYS = ['content', 'oldText', 'newText', 'edits', 'text', 'body'];

export function toolArgsFingerprint(name: string, args?: Record<string, unknown>): string {
  const parts = Object.entries(args ?? {})
    .sort(([a], [b]) => a.localeCompare(b))
    .flatMap(([key, value]) => {
      if (SAFE_ARGUMENT_KEYS.includes(key)) return [`${key}=${redactSecrets(String(value)).slice(0, 160)}`];
      if (HASHED_ARGUMENT_KEYS.includes(key)) return [`${key}#${stableHash([canonicalJson(value)]).slice(0, 24)}`];
      return [];
    });
  return stableHash([name, ...parts]).slice(0, 16);
}

function canonicalJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return String(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${k}:${canonicalJson(v)}`).join(',')}}`;
}

export function toolLearning(tool: ToolCallView, workspaceRoot?: string): LearningInput | undefined {
  const detail = redactSecrets(tool.detail ?? tool.summary ?? '').trim();
  const argsFingerprint = toolArgsFingerprint(tool.name, tool.args);
  const evidence = detail ? `${tool.name}: ${detail.slice(0, 200)}` : undefined;
  if (tool.status === 'rejected') {
    return {
      category: 'approval-rejected',
      tool: tool.name,
      code: 'approval-rejected',
      signature: detail || 'rejected by user',
      rule: `The user rejected ${tool.name} with this exact input. Do not retry it unless the user explicitly asks.`,
      severity: 'critical',
      workspaceRoot,
      argsFingerprint,
      evidence,
    };
  }
  if (tool.status === 'cancelled') {
    return {
      category: 'cancelled',
      tool: tool.name,
      code: 'cancelled',
      signature: detail || 'cancelled by user',
      rule: `The user cancelled ${tool.name}. Do not restart it without a new request.`,
      severity: 'critical',
      workspaceRoot,
      argsFingerprint,
      evidence,
    };
  }
  if (tool.status !== 'error') return undefined;
  const rule = ruleForToolError(tool.name, detail);
  const code = errorCode(detail);
  return {
    category: 'tool-error',
    tool: tool.name,
    code,
    signature: detail || `${tool.name} failed`,
    rule,
    severity: /permission|denied|forbidden/i.test(detail) ? 'critical' : 'warning',
    workspaceRoot,
    argsFingerprint,
    evidence,
  };
}

export function abortLearning(code: string, message: string, workspaceRoot?: string): LearningInput {
  const text = redactSecrets(message).replace(/\s+/g, ' ').trim().slice(0, 300);
  return {
    category: code === 'loop-detected' ? 'loop' : code === 'cancelled' ? 'cancelled' : code.includes('provider') || code.includes('rate') ? 'provider' : 'recovery',
    code,
    signature: `${code}: ${text}`,
    rule: ruleForAbort(code, text),
    severity: code === 'loop-detected' || code === 'permission-denied' ? 'critical' : 'warning',
    workspaceRoot,
    evidence: text,
  };
}

export function verificationLearning(report: VerificationReport, workspaceRoot?: string): LearningInput | undefined {
  const problems = [
    ...report.failedCriteria.map((item) => `failed: ${item}`),
    ...report.diagnostics.map((item) => `diagnostic: ${item}`),
    ...report.remainingRisks.filter((item) => /review|failed|not confirm/i.test(item)).map((item) => `risk: ${item}`),
  ].map((item) => redactSecrets(item).slice(0, 200));
  if (problems.length === 0) return undefined;
  return {
    category: 'verification',
    code: 'verification-failed',
    signature: problems.join(' | '),
    rule: 'A previous run failed verification. Run tests and re-check diagnostics before claiming completion; do not repeat the same unverified approach.',
    severity: 'warning',
    workspaceRoot,
    evidence: problems.slice(0, 3).join(' | '),
  };
}

export function userCorrectionLearning(text: string, workspaceRoot?: string): LearningInput | undefined {
  const cleaned = redactSecrets(text).replace(/\s+/g, ' ').trim().slice(0, 240);
  if (!/^(?:no,?\s*)?(?:don't|do not|stop|never|that's wrong|wrong|you should not|avoid)\b/i.test(cleaned)) return undefined;
  return {
    category: 'user-correction',
    code: 'explicit-correction',
    signature: cleaned,
    rule: `User correction: ${cleaned}`,
    severity: 'critical',
    workspaceRoot,
    evidence: cleaned,
  };
}

function ruleForToolError(name: string, detail: string): string {
  if (name === 'apply_patch' || name === 'create_or_edit_file') {
    return 'Read the current file text first and use an exact, unique oldText; do not repeat the same failed edit.';
  }
  if (name === 'run_terminal_command' || name === 'run_test' || name === 'run_related_tests') {
    return 'Check command policy, workspace trust and approval requirements before retrying this command.';
  }
  if (/not found|no such file|ENOENT/i.test(detail)) {
    return 'Verify the path or symbol exists before retrying; do not guess paths.';
  }
  if (/argument|invalid|validation/i.test(detail)) {
    return 'Correct the tool arguments before retrying instead of resending the same call.';
  }
  return `Inspect the ${name} error and change approach before retrying; do not repeat the identical call.`;
}

function ruleForAbort(code: string, text: string): string {
  if (code === 'loop-detected') return 'A loop was detected previously. Change strategy after repeated identical calls instead of retrying them.';
  if (code === 'permission-denied') return `The host previously denied an action: ${text}. Do not attempt it again in this mode.`;
  if (code === 'budget-exceeded') return 'A previous run was stopped by its execution budget. Work in smaller steps and summarise earlier.';
  return `A previous run failed (${code}). Avoid repeating the same approach without new information: ${text}`;
}

function errorCode(detail: string): string {
  const match = /\b(fatal|error|E[A-Z]+|HTTP\s+\d{3}|approval-rejected|permission-denied|not found)\b/i.exec(detail);
  return match ? match[1].toLowerCase() : 'tool-error';
}

export function severityForRepeated(count: number): LearningSeverity {
  return count >= 3 ? 'critical' : count >= 2 ? 'warning' : 'info';
}

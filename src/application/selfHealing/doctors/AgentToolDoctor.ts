import type { DiagnosticModule } from '../DiagnosticModule';
import { evidence, makeIssue } from '../DiagnosticModule';
import type { EnvironmentEvent, EnvironmentIssue, EnvironmentSnapshot } from '../types';
import { sanitizeDiagnosticText, sanitizeDetails } from '../sanitize';

export class AgentToolDoctor implements DiagnosticModule {
  readonly id = 'agent-tool-doctor';
  readonly name = 'AI Agent Tool Doctor';
  readonly category = 'agent-tool' as const;

  appliesTo(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): boolean { return event.type === 'agent-tool-failed'; }

  async diagnose(event: EnvironmentEvent, _snapshot: EnvironmentSnapshot): Promise<EnvironmentIssue[]> {
    const tool = event.tool;
    const error = sanitizeDiagnosticText(tool?.error ?? event.message ?? 'Agent tool failed.', 1_500);
    const lower = error.toLowerCase();
    let rootCause = 'Unknown agent tool failure.';
    let category: EnvironmentIssue['category'] = 'agent-tool';
    let severity: EnvironmentIssue['severity'] = 'medium';
    let retrySafe = tool?.retrySafe === true;

    if (/not permitted|permission-denied|mode-forbidden|approval-rejected|rejected|denied/i.test(lower)) { rootCause = 'Security policy, mode restriction, or user rejection.'; severity = 'high'; retrySafe = false; }
    else if (/enoent|not found|unknown executable/i.test(lower)) { rootCause = 'Executable not found.'; category = 'path'; severity = 'high'; }
    else if (/timeout|etimedout/i.test(lower)) { rootCause = 'Tool timed out.'; severity = 'medium'; }
    else if (/invalid|argument|schema|zod/i.test(lower)) { rootCause = 'Invalid tool arguments.'; severity = 'medium'; retrySafe = true; }
    else if (/terminal-disabled|terminal execution/i.test(lower)) { rootCause = 'Terminal disabled or mode forbids terminal.'; severity = 'high'; retrySafe = false; }
    else if (/workspace-trust/i.test(lower)) { rootCause = 'Workspace not trusted.'; severity = 'high'; retrySafe = false; }
    else if (/network|econnrefused|dns/i.test(lower)) { rootCause = 'Network/localhost connectivity.'; category = 'network'; }
    else if (/cancelled/i.test(lower)) { rootCause = 'Cancelled by user/runtime.'; severity = 'low'; retrySafe = false; }

    return [makeIssue({
      category,
      title: `Agent tool failed: ${tool?.name ?? 'unknown'}`,
      description: error,
      rootCause,
      severity,
      confidence: 0.7,
      affectedTool: tool?.name,
      recommendedSolution: retrySafe ? 'Correct arguments/environment; bounded retry only if safe. Do not retry rejected or destructive operations.' : 'Do not retry rejected, blocked, cancelled, or destructive operations. Use a safe alternative after fixing the environment; respect approvals.',
      evidence: [evidence('agent-runtime', 'Tool failure event.', 0.7, sanitizeDetails({
        tool: tool?.name, operation: tool?.operation, exitCode: tool?.exitCode, cwd: tool?.cwd,
        timestamp: tool?.timestamp ?? event.timestamp, retrySafe, argsKeys: tool?.args ? Object.keys(tool.args) : [],
      }) as Record<string, unknown>)],
    })];
  }
}

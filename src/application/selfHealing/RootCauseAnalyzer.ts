import type { EnvironmentIssue } from './types';

export class RootCauseAnalyzer {
  analyze(issue: EnvironmentIssue): EnvironmentIssue {
    if (issue.rootCause) return issue;
    const text = `${issue.title} ${issue.description}`.toLowerCase();
    let rootCause = 'Insufficient evidence; no definitive root cause established.';
    let confidence = Math.min(issue.confidence, 0.5);
    if (/not found|enoent|command not found|not recognized/.test(text)) { rootCause = 'Executable not found or missing dependency.'; confidence = Math.max(issue.confidence, 0.7); }
    else if (/eacces|eperm|access denied|permission/.test(text)) { rootCause = 'Permission or policy restriction.'; confidence = Math.max(issue.confidence, 0.7); }
    else if (/port.*in use|eaddrinuse/.test(text)) { rootCause = 'Port already occupied.'; confidence = Math.max(issue.confidence, 0.75); }
    else if (/network|dns|tls|certificate|proxy/.test(text)) { rootCause = 'Network/connectivity/TLS issue.'; confidence = Math.max(issue.confidence, 0.65); }
    return { ...issue, rootCause, confidence };
  }
}

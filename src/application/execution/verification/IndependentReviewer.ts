import type { ToolCallView } from '../../../shared/protocol';
import type { VerificationReport } from '../orbitEvents';

export interface ReviewFinding {
  severity: 'critical' | 'warning' | 'note';
  message: string;
  file?: string;
  location?: string;
  evidence?: string;
  suggestedFix?: string;
}

export interface ReviewResult {
  satisfied: boolean;
  findings: ReviewFinding[];
  unreviewed: string[];
  readOnly: true;
  reviewerModel?: string;
  independentModel: boolean;
  incomplete?: boolean;
}

interface ParsedReview {
  satisfied?: unknown;
  findings?: unknown;
  unverified?: unknown;
}

/** Parse a strict JSON review. No keyword heuristics: ambiguity fails closed. */
function parseReview(raw: string): ParsedReview | undefined {
  const fenced = raw.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = [fenced?.[1] ?? raw, raw.slice(raw.indexOf('{'), raw.lastIndexOf('}') + 1)];
  for (const candidate of candidates) {
    if (!candidate?.trim().startsWith('{')) continue;
    try {
      const parsed = JSON.parse(candidate) as ParsedReview;
      if (parsed && typeof parsed === 'object') return parsed;
    } catch { /* try next candidate */ }
  }
  return undefined;
}

function normalizeFindings(value: unknown): ReviewFinding[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 30).map((item) => {
    const entry = (item && typeof item === 'object' ? item : {}) as Record<string, unknown>;
    const severity = entry.severity === 'critical' || entry.severity === 'warning' ? entry.severity : 'note';
    return {
      severity,
      message: typeof entry.finding === 'string' ? entry.finding : typeof entry.message === 'string' ? entry.message : 'Unspecified finding',
      ...(typeof entry.file === 'string' ? { file: entry.file } : {}),
      ...(typeof entry.location === 'string' ? { location: entry.location } : {}),
      ...(typeof entry.evidence === 'string' ? { evidence: entry.evidence } : {}),
      ...(typeof entry.suggestedCorrection === 'string' ? { suggestedFix: entry.suggestedCorrection } : typeof entry.suggestedFix === 'string' ? { suggestedFix: entry.suggestedFix } : {}),
    };
  });
}

/** Independent reviewer. Read-only; cannot modify workspace. */
export class IndependentReviewer {
  constructor(private readonly reviewerModelId?: string, private readonly runReview?: (prompt: string, reviewerModelId?: string) => Promise<string>) {}

  async review(input: { userRequest: string; changedFiles: string[]; diffSummary?: string; toolCalls: ToolCallView[]; verification?: VerificationReport }): Promise<ReviewResult> {
    // Without an actual reviewer call, review is explicitly incomplete. It is
    // never treated as approval.
    if (!this.runReview) {
      return {
        satisfied: false,
        findings: [{ severity: 'warning', message: 'Review is incomplete: no independent reviewer model was available.' }],
        unreviewed: input.changedFiles,
        readOnly: true,
        reviewerModel: this.reviewerModelId,
        independentModel: false,
        incomplete: true,
      };
    }

    const evidence = {
      userRequest: input.userRequest,
      changedFiles: input.changedFiles,
      diffs: input.diffSummary ?? '',
      toolEvidence: input.toolCalls.map((tool) => ({ name: tool.name, status: tool.status, summary: tool.summary, detail: tool.detail })),
      verification: input.verification,
    };
    const prompt = [
      'You are an independent READ-ONLY reviewer. Do not modify files.',
      'Return ONLY JSON: {"satisfied":boolean,"findings":[{"severity":"critical|warning|note","file":"path","location":"line/area","finding":"text","evidence":"text","suggestedCorrection":"text"}],"unverified":["item"]}.',
      'Set satisfied=true only when the actual diff and evidence demonstrate the user request is fulfilled.',
      'If you cannot inspect the diff or evidence, set satisfied=false and list what is unreviewed.',
      JSON.stringify(evidence).slice(0, 24_000),
    ].join('\n');

    try {
      const raw = await this.runReview(prompt, this.reviewerModelId);
      const parsed = parseReview(raw);
      if (!parsed || typeof parsed.satisfied !== 'boolean') {
        return {
          satisfied: false,
          findings: [{ severity: 'warning', message: 'Reviewer output could not be parsed as structured JSON; completion is not approved.' }],
          unreviewed: input.changedFiles,
          readOnly: true,
          reviewerModel: this.reviewerModelId,
          independentModel: Boolean(this.reviewerModelId),
          incomplete: true,
        };
      }
      const findings = normalizeFindings(parsed.findings);
      const blocking = findings.some((finding) => finding.severity === 'critical');
      return {
        satisfied: parsed.satisfied && !blocking,
        findings,
        unreviewed: Array.isArray(parsed.unverified) ? parsed.unverified.filter((item): item is string => typeof item === 'string').slice(0, 20) : [],
        readOnly: true,
        reviewerModel: this.reviewerModelId,
        independentModel: Boolean(this.reviewerModelId),
        incomplete: false,
      };
    } catch {
      return {
        satisfied: false,
        findings: [{ severity: 'warning', message: 'Reviewer model call failed; completion is not approved.' }],
        unreviewed: input.changedFiles,
        readOnly: true,
        reviewerModel: this.reviewerModelId,
        independentModel: Boolean(this.reviewerModelId),
        incomplete: true,
      };
    }
  }
}

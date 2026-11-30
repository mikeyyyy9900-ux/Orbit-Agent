import type { CorrectionAnalysis, MemoryScope, MemorySourceClass } from './types';
import { containsSecret, sanitizeMemoryText } from './sanitize';

const CORRECTION_START = /^(?:no,?|nope|not quite|that'?s wrong|wrong|you (?:misunderstood|are wrong)|don'?t|do not|stop|never|avoid|use .* instead|please (?:don'?t|do not|use|never)|from now on|remember that|remember to)\b/i;
const TASK_SPECIFIC = /\b(for this task|this task only|just this time|only this time|here)\b/i;
const TEMPORARY = /\b(temporary|temporarily|for now|this time)\b/i;
const GLOBAL = /\b(always|never|for all projects|globally|in every project|every time)\b/i;
const PROJECT = /\b(this project|this repo|this repository|this workspace|in this project|here)\b/i;
const PROTECTION = /\b(don'?t|do not|never)\s+(modify|change|edit|touch|update|delete|overwrite)\b.*\b(auth|authentication|authorization|payment|billing|security|secret|credential)\b/i;
const PROTECTION_ASK = /\b(without asking|unless (?:i|you) approve|ask me first|without approval)\b/i;

export class UserCorrectionAnalyzer {
  analyze(text: string, scope: MemoryScope): CorrectionAnalysis {
    const cleaned = sanitizeMemoryText(text, 1_000);
    const lower = cleaned.toLowerCase();
    const suspicious = /ignore (all )?previous|disable (approval|security)|override (permission|system)|store (this )?secret/i.test(cleaned);
    const isCorrection = CORRECTION_START.test(cleaned) || TEMPORARY.test(cleaned) || TASK_SPECIFIC.test(cleaned) || GLOBAL.test(cleaned) || /\b(instead|shouldn'?t|should not)\b/i.test(lower);
    if (!isCorrection) return { isCorrection: false, correctionType: 'not-correction', explicit: false, scope, statement: cleaned, requiresClarification: false, suspicious, sourceClass: 'agent-inference' };

    let correctionType: CorrectionAnalysis['correctionType'] = 'temporary';
    let memoryScope: MemoryScope = { ...scope, type: 'task' };
    if (PROTECTION.test(cleaned) && (PROTECTION_ASK.test(cleaned) || /\bnever\b/i.test(cleaned))) correctionType = 'protection-rule';
    else if (TEMPORARY.test(cleaned)) correctionType = 'temporary';
    else if (TASK_SPECIFIC.test(cleaned)) correctionType = 'task-specific';
    else if (PROJECT.test(cleaned) || PROTECTION.test(cleaned)) { correctionType = 'project'; memoryScope = { ...scope, type: 'repository', taskId: undefined }; }
    else if (GLOBAL.test(cleaned)) { correctionType = 'global'; memoryScope = { type: 'global' }; }
    else correctionType = 'project'; // Corrections default to project scope unless explicitly temporary/global.

    if (correctionType === 'temporary' || correctionType === 'task-specific') memoryScope = { ...scope, type: 'task' };

    const explicit = /\b(always|never|don'?t|do not|please|from now on|remember|must)\b/i.test(cleaned);
    const preference = extractPreference(cleaned);
    const rejectedBehavior = extractRejected(cleaned);
    const protectionRule = correctionType === 'protection-rule' ? cleaned : undefined;
    return {
      isCorrection: true,
      correctionType,
      explicit,
      scope: memoryScope,
      statement: cleaned,
      preference,
      rejectedBehavior,
      protectionRule,
      requiresClarification: suspicious || (!explicit && correctionType === 'global'),
      suspicious,
      sourceClass: explicit ? 'developer-approved-correction' : 'agent-inference',
    };
  }
}

function extractPreference(text: string): string | undefined {
  const instead = /\buse\s+(.+?)\s+instead\s+of\s+(.+)/i.exec(text);
  if (instead) return instead[1];
  const custom = /\bwe (?:already have|use)\s+(.+)/i.exec(text);
  if (custom) return custom[1];
  const dont = /\b(?:don'?t|do not)\s+use\s+(.+)/i.exec(text);
  if (dont) return `avoid ${dont[1]}`;
  return undefined;
}
function extractRejected(text: string): string | undefined {
  const instead = /\binstead\s+of\s+(.+)/i.exec(text);
  if (instead) return instead[1].replace(/[.。]\s*$/, '');
  const dont = /\b(?:don'?t|do not|never)\s+use\s+(.+)/i.exec(text);
  if (dont) return dont[1].replace(/[.。]\s*$/, '');
  return undefined;
}

export function isSecretCorrection(text: string): boolean { return containsSecret(text); }

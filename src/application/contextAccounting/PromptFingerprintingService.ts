import { createHash } from 'node:crypto';
import { estimateTokens } from '../../context/tokenBudget';
import type { PrefixFingerprint } from './types';

export const PROMPT_STRUCTURE_VERSION = 2;

/** Hashes prompt sections. Full prompts and workspace contents are never logged or persisted here. */
export class PromptFingerprintingService {
  fingerprint(stable: string, dynamic: string, toolSchemas: unknown[]): PrefixFingerprint {
    const toolSchemaVersion = hash(stableJson(toolSchemas));
    const fingerprint = hash(stableJson({
      v: PROMPT_STRUCTURE_VERSION,
      stable,
      tools: toolSchemaVersion,
    }));
    return {
      fingerprint,
      tokens: estimateTokens(stable),
      structureVersion: PROMPT_STRUCTURE_VERSION,
      toolSchemaVersion,
      stableLength: stable.length,
      dynamicLength: dynamic.length,
    };
  }

  invalidationReason(previous?: string, current?: string): string | undefined {
    if (!previous || !current) return previous ? 'no-previous-prefix' : 'first-request';
    if (previous === current) return undefined;
    return 'prompt-prefix-changed';
  }
}

function hash(value: string): string { return createHash('sha256').update(value).digest('hex'); }
function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

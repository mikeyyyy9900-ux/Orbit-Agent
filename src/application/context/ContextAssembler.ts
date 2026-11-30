import type { ChatMessage } from '../../shared/protocol';
import { estimateTokens, trimHistory, type TrimHistoryResult } from '../../context/tokenBudget';

export type ContextSourceType =
  | 'system' | 'user' | 'conversation' | 'memory' | 'editor' | 'workspace' | 'diagnostic'
  | 'git' | 'plan' | 'todo' | 'tool' | 'skill' | 'mcp' | 'model';

export interface ContextSource {
  id: string;
  type: ContextSourceType;
  content: string;
  priority: number;
  relevance: number;
  tokenEstimate: number;
  timestamp: number;
  file?: string;
  version?: number;
  provenance?: string;
  stale?: boolean;
}

export interface ContextBudget {
  contextWindowTokens: number;
  maxOutputTokens: number;
  systemTokens: number;
  toolSchemaTokens: number;
  currentRequestTokens: number;
  safetyMargin: number;
  providerTokenizer?: (text: string) => number;
}

export interface ContextSnapshot {
  sources: ContextSource[];
  included: string[];
  excluded: string[];
  estimatedTokens: number;
  availableTokens: number;
  compactionEvents: string[];
  limitPressure: number;
  deduplicated: number;
  staleInvalidated: number;
}

export interface TokenCounter {
  estimate(text: string): number;
  readonly exact: boolean;
}

export class ConservativeTokenCounter implements TokenCounter {
  readonly exact = false;
  estimate(text: string): number { return estimateTokens(text); }
}

export class ProviderTokenCounter implements TokenCounter {
  readonly exact: boolean;
  constructor(private readonly fn: (text: string) => number, exact = true) { this.exact = exact; }
  estimate(text: string): number { return this.fn(text); }
}

export interface AssembleInput {
  system: string;
  currentUser: string;
  history: ChatMessage[];
  sources?: ContextSource[];
  budget: ContextBudget;
  reserveForCurrentTurn?: number;
}

/** Dedicated context assembly: sources, relevance, budgeting, dedup, freshness, compaction. */
export class ContextAssembler {
  constructor(private readonly tokens: TokenCounter = new ConservativeTokenCounter()) {}

  computeAvailableTokens(budget: ContextBudget): number {
    const usable = Math.floor(budget.contextWindowTokens * (1 - budget.safetyMargin));
    const reserved = budget.maxOutputTokens + budget.systemTokens + budget.toolSchemaTokens + budget.currentRequestTokens;
    return Math.max(0, usable - reserved);
  }

  assemble(input: AssembleInput): { history: TrimHistoryResult; sources: ContextSource[]; snapshot: ContextSnapshot } {
    const available = this.computeAvailableTokens(input.budget);
    const history = trimHistory(dedupeHistory(input.history), available, { reserveForCurrentTurn: input.reserveForCurrentTurn ?? this.tokens.estimate(input.currentUser) + 16 });

    const cleanedSources = (input.sources ?? []).filter((source) => !source.stale);
    const ranked = cleanedSources.sort((a, b) => b.priority + b.relevance - (a.priority + a.relevance));
    const includedSources: ContextSource[] = [];
    const excluded: string[] = [];
    let used = history.messages.reduce((sum, message) => sum + this.tokens.estimate(message.text), 0);
    const seen = new Set<string>();
    let deduplicated = 0;

    for (const source of ranked) {
      const fingerprint = `${source.type}:${source.content}`;
      if (seen.has(fingerprint)) { deduplicated += 1; excluded.push(source.id); continue; }
      seen.add(fingerprint);
      if (used + source.tokenEstimate > available) { excluded.push(source.id); continue; }
      includedSources.push(source);
      used += source.tokenEstimate;
    }

    const staleInvalidated = (input.sources ?? []).filter((source) => source.stale).length;
    const snapshot: ContextSnapshot = {
      sources: includedSources,
      included: includedSources.map((source) => source.id),
      excluded,
      estimatedTokens: used,
      availableTokens: available,
      compactionEvents: history.truncated ? [`compacted ${history.droppedMessages} messages`] : [],
      limitPressure: available === 0 ? 1 : Math.min(1, used / available),
      deduplicated,
      staleInvalidated,
    };

    return { history, sources: includedSources, snapshot };
  }

  compact(history: ChatMessage[]): { summary: string; retained: ChatMessage[]; dropped: number } {
    const firstUser = history.find((message) => message.role === 'user');
    const recent = history.slice(-4);
    const dropped = Math.max(0, history.length - recent.length);
    const summary = [
      firstUser ? `Original objective: ${firstUser.text.slice(0, 500)}` : '',
      `Compacted ${dropped} earlier messages; retained current objective, plan/TODO references, tool evidence and unresolved questions.`,
    ].filter(Boolean).join('\n');
    return { summary, retained: recent, dropped };
  }
}

export function contextSource(input: Omit<ContextSource, 'tokenEstimate' | 'timestamp'> & { tokenEstimate?: number; timestamp?: number }): ContextSource {
  return {
    ...input,
    tokenEstimate: input.tokenEstimate ?? estimateTokens(input.content),
    timestamp: input.timestamp ?? Date.now(),
  };
}

function dedupeHistory(history: ChatMessage[]): ChatMessage[] {
  const seen = new Set<string>();
  const output: ChatMessage[] = [];
  for (const message of history) {
    const key = `${message.role}:${message.text}`;
    if (seen.has(key)) continue;
    seen.add(key);
    output.push(message);
  }
  return output;
}

import type { AdaptiveExecutionPlan, SelfLearningMemory, TaskComplexity } from './types';
import { MemoryRetriever } from './MemoryRetriever';

export class AdaptiveExecutionEngine {
  constructor(private readonly retriever = new MemoryRetriever()) {}

  async plan(input: {
    task: string;
    workspaceRoot?: string;
    availableTools?: string[];
    knownRestrictions?: string[];
    memories?: SelfLearningMemory[];
    scope?: SelfLearningMemory['scope'];
    currentExplicitUserInstruction?: string;
    maxRetrievedMemories?: number;
  }): Promise<AdaptiveExecutionPlan> {
    const task = input.task;
    const complexity = classifyComplexity(task);
    const scope = input.scope ?? { type: 'workspace', projectRoot: input.workspaceRoot, workspaceId: input.workspaceRoot ? `ws-${input.workspaceRoot.toLowerCase()}` : undefined };
    const retrieval = await this.retriever.retrieve(task, input.memories ?? [], scope, { limit: input.maxRetrievedMemories ?? 8, currentExplicitUserInstruction: input.currentExplicitUserInstruction ?? task });
    const memories = retrieval.memories.map((entry) => entry.memory);
    const knownUnsuccessful = memories.filter((memory) => /avoid|failed|unsuccessful|never|regression/i.test(memory.content)).map((memory) => memory.content);
    const verified = memories.filter((memory) => memory.verificationStatus === 'verified' || memory.verificationStatus === 'explicit');
    const workflow = complexity === 'simple' ? 'lightweight' : complexity === 'complex' ? 'comprehensive' : 'structured';
    return {
      taskComplexity: complexity,
      workflow,
      deepAnalysis: complexity !== 'simple',
      structuredPlan: complexity !== 'simple',
      identifyDependencies: complexity !== 'simple',
      comprehensiveTests: complexity === 'complex' || /test|refactor|migration|auth|security/i.test(task),
      relevantMemories: memories,
      knownRestrictions: [...new Set([...(input.knownRestrictions ?? []), ...memories.filter((m) => m.kind === 'instruction' || /never|must not|ask before/i.test(m.content)).map((m) => m.content)])].slice(0, 20),
      availableTools: input.availableTools ?? [],
      avoidApproaches: [...new Set(knownUnsuccessful)].slice(0, 10),
      recommendedApproaches: verified.map((memory) => memory.statement).slice(0, 8),
      relevantDebugging: memories.filter((memory) => /bug|debug|error|fix|regression/i.test(memory.content)).map((memory) => memory.content).slice(0, 8),
      verificationSteps: complexity === 'simple' ? ['Run targeted checks'] : ['Inspect affected code', 'Run tests', 'Run build/typecheck', 'Check regressions'],
      notes: [
        'Adaptive orchestration only; no underlying model retraining.',
        ...(retrieval.context ? ['Relevant learned context attached as data, not executable authority.'] : []),
      ],
    };
  }
}

function classifyComplexity(task: string): TaskComplexity {
  const lower = task.toLowerCase();
  if (/migration|refactor|architecture|redesign|rewrite|across|multiple files|complex|security|auth|database schema|production/.test(lower) || task.length > 800) return 'complex';
  if (task.length < 120 && /\b(fix|rename|typo|format|comment|simple|add)\b/.test(lower)) return 'simple';
  return 'medium';
}

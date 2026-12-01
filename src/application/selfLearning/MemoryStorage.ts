import type { FeedbackEvent, MemoryAuditEntry, MemoryConflict, MemoryScope, ProjectKnowledge, SelfLearningMemory, TaskOutcome } from './types';

/** Replaceable local storage. Implemented by JSON fallback and SQLite. */
export interface MemoryStorage {
  list(): SelfLearningMemory[];
  get(id: string): SelfLearningMemory | undefined;
  save(memory: SelfLearningMemory): Promise<SelfLearningMemory>;
  update(id: string, patch: Partial<SelfLearningMemory>, actor?: MemoryAuditEntry['actor']): Promise<SelfLearningMemory | undefined>;
  delete(id: string, actor?: MemoryAuditEntry['actor']): Promise<boolean>;
  clear(filter?: (memory: SelfLearningMemory) => boolean, actor?: MemoryAuditEntry['actor']): Promise<number>;
  audit(): MemoryAuditEntry[];
  appendAudit(entry: Omit<MemoryAuditEntry, 'id' | 'hash' | 'previousHash'>): Promise<MemoryAuditEntry>;
  search(query: string, scope?: MemoryScope, limit?: number): SelfLearningMemory[];
  replaceAll(memories: SelfLearningMemory[]): Promise<void>;
  appendLearningEvent(event: FeedbackEvent): Promise<void>;
  saveTaskOutcome(outcome: TaskOutcome): Promise<void>;
  saveConflict(conflict: MemoryConflict): Promise<void>;
  saveProjectKnowledge(knowledge: ProjectKnowledge): Promise<void>;
  close?(): void;
}

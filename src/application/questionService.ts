import * as crypto from 'node:crypto';
import type { HostEvent, QuestionAnswer, QuestionConfig, QuestionRequest } from '../shared/protocol';

interface PendingQuestion {
  request: QuestionRequest;
  resolve: (answers: QuestionAnswer[]) => void;
  settled: boolean;
}

/** Bridges an agent tool call to the webview question UI. */
export class QuestionService {
  private readonly pending = new Map<string, PendingQuestion>();

  constructor(
    private readonly send: (event: HostEvent) => void,
    private readonly onChange?: () => void,
  ) {}

  get current(): QuestionRequest | null {
    const first = this.pending.values().next();
    return first.done ? null : first.value.request;
  }

  async ask(questions: QuestionConfig[], signal?: AbortSignal): Promise<QuestionAnswer[]> {
    const id = `question-${crypto.randomBytes(5).toString('hex')}`;
    const request: QuestionRequest = { id, questions, createdAt: Date.now() };
    this.send({ type: 'question', request });

    return new Promise<QuestionAnswer[]>((resolve) => {
      const settle = (answers: QuestionAnswer[]) => {
        const entry = this.pending.get(id);
        if (!entry || entry.settled) return;
        entry.settled = true;
        this.pending.delete(id);
        signal?.removeEventListener('abort', abortHandler);
        this.send({ type: 'questionResolved', questionId: id });
        resolve(answers);
        this.onChange?.();
      };
      const abortHandler = () => settle([]);
      this.pending.set(id, { request, resolve: settle, settled: false });
      signal?.addEventListener('abort', abortHandler, { once: true });
    });
  }

  answer(questionId: string, answers: QuestionAnswer[]): boolean {
    const entry = this.pending.get(questionId);
    if (!entry) return false;
    entry.resolve(answers);
    return true;
  }

  cancelAll(): void {
    for (const entry of [...this.pending.values()]) entry.resolve([]);
  }
}

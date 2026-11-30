import { describe, expect, it } from 'vitest';
import type { HostEvent, QuestionConfig } from '../shared/protocol';
import { QuestionService } from './questionService';

const questions: QuestionConfig[] = [
  { id: 'q1', title: 'Which approach?', options: [{ id: 'a', label: 'Small patch' }, { id: 'b', label: 'Refactor' }] },
];

describe('QuestionService', () => {
  it('bridges a tool call to a user answer', async () => {
    const events: HostEvent[] = [];
    const service = new QuestionService((event) => events.push(event));
    const pending = service.ask(questions);
    expect(service.current?.questions[0].title).toBe('Which approach?');
    expect(events.some((event) => event.type === 'question')).toBe(true);

    const id = service.current!.id;
    expect(service.answer(id, [{ kind: 'select', questionId: 'q1', selectedIds: ['a'] }])).toBe(true);
    await expect(pending).resolves.toEqual([{ kind: 'select', questionId: 'q1', selectedIds: ['a'] }]);
    expect(events.some((event) => event.type === 'questionResolved')).toBe(true);
    expect(service.current).toBeNull();
  });

  it('ignores duplicate answers', async () => {
    const service = new QuestionService(() => undefined);
    const pending = service.ask(questions);
    const id = service.current!.id;
    expect(service.answer(id, [])).toBe(true);
    expect(service.answer(id, [])).toBe(false);
    await pending;
  });
});

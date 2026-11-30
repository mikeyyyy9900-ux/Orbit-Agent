import { describe, expect, it } from 'vitest';
import { LoopDetector } from './loopDetector';

describe('loop detection', () => {
  it('flags identical completed calls repeated without workspace change', () => {
    const detector = new LoopDetector(3);
    const call = { name: 'apply_patch', args: { path: 'a.ts', edits: [] }, status: 'done', at: 0 };
    expect(detector.registerCompleted(call).isLoop).toBe(false);
    expect(detector.registerCompleted(call).isLoop).toBe(false);
    const assessment = detector.registerCompleted(call);
    expect(assessment.isLoop).toBe(true);
    expect(assessment.repeatedCount).toBe(3);
    expect(assessment.recommendedAction).toBe('ADAPT_STRATEGY');
  });

  it('does not flag repeated calls when files changed', () => {
    const detector = new LoopDetector(3);
    const call = { name: 'run_tests', args: { path: 'a.ts' }, status: 'done', at: 0 };
    detector.registerCompleted(call);
    detector.registerCompleted(call);
    detector.noteFileChanged('a.ts');
    expect(detector.registerCompleted(call).isLoop).toBe(false);
  });

  it('does not flag task-list updates that change args but reuse Done output', () => {
    const detector = new LoopDetector(3);
    const todo = (content: string, status: string) => ({ name: 'update_todos', args: { todos: [{ content, status }] }, status: 'done', output: 'Done', at: 0 });
    expect(detector.registerCompleted(todo('a', 'in_progress')).isLoop).toBe(false);
    expect(detector.registerCompleted(todo('a', 'completed')).isLoop).toBe(false);
    expect(detector.registerCompleted(todo('b', 'in_progress')).isLoop).toBe(false);
    expect(detector.registerCompleted(todo('b', 'completed')).isLoop).toBe(false);
  });

  it('flags repeated failed tests with no intervening change', () => {
    const detector = new LoopDetector(3);
    const call = { name: 'vitest', args: { test: 'x' }, status: 'error', errorSignature: 'failed', at: 0 };
    detector.registerCompleted(call);
    detector.registerCompleted(call);
    expect(detector.registerCompleted(call).isLoop).toBe(true);
  });
});

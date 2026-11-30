import { describe, expect, it } from 'vitest';
import type { ChatMessage, QuestionRequest, ToolCallView } from '@shared/protocol';
import {
  chatStatusFor,
  planPartFor,
  questionPartFor,
  rendererFor,
  stepStateForTool,
  thoughtLabelFor,
  thinkingStepFor,
  todoPartFor,
  toProtocolAnswer,
  toolStepFor,
} from './agentElementsAdapter';

function tool(overrides: Partial<ToolCallView> = {}): ToolCallView {
  return {
    id: 'tool-1',
    name: 'read_file',
    label: 'Reading file',
    status: 'done',
    ...overrides,
  };
}

describe('stepStateForTool', () => {
  it('maps host statuses onto upstream step states', () => {
    expect(stepStateForTool(tool({ status: 'running' }), true)).toBe('animating');
    expect(stepStateForTool(tool({ status: 'awaiting-approval' }), true)).toBe('animating');
    expect(stepStateForTool(tool({ status: 'pending' }), true)).toBe('pending');
    expect(stepStateForTool(tool({ status: 'done' }), true)).toBe('complete');
    expect(stepStateForTool(tool({ status: 'error' }), true)).toBe('complete');
    // A stopped run must never leave a row shimmering.
    expect(stepStateForTool(tool({ status: 'running' }), false)).toBe('complete');
  });
});

describe('toolStepFor', () => {
  it('names tools in upstream vocabulary and derives the detail', () => {
    const step = toolStepFor(tool({ args: { path: 'src/a/b.ts' }, startedAt: 1000, endedAt: 3400 }));
    expect(step.toolName).toBe('Read');
    expect(step.toolDetail).toBe('b.ts');
    expect(step.duration).toBe(2400);
  });

  it('turns a unified diff into upstream diffLines without the file headers', () => {
    const diff = ['--- a/index.html', '+++ b/index.html', '@@ -1,3 +1,4 @@', ' keep', '-old', '+new', '+new2'].join('\n');
    const step = toolStepFor(tool({ name: 'apply_patch', args: { path: 'index.html' }, diff }));
    expect(step.toolName).toBe('Edit');
    expect(step.filePath).toBe('index.html');
    expect(step.diffLines).toEqual([
      { type: 'context', content: 'keep' },
      { type: 'remove', content: 'old' },
      { type: 'add', content: 'new' },
      { type: 'add', content: 'new2' },
    ]);
    expect(step.diffStats).toBe('+2 -1');
  });

  it('describes a terminal command as Bash with success from the exit code', () => {
    const step = toolStepFor(
      tool({
        name: 'run_terminal_command',
        args: { executable: 'npm', args: ['test'] },
        summary: 'exit 0',
        detail: 'all tests passed',
      }),
    );
    expect(step.toolName).toBe('Bash');
    expect(step.bashCommand).toBe('npm test');
    expect(step.bashSuccess).toBe(true);
    expect(step.bashOutput).toBe('all tests passed');
  });

  it('marks a failed command as unsuccessful', () => {
    const step = toolStepFor(tool({ name: 'run_terminal_command', args: { executable: 'npm', args: ['run', 'build'] }, summary: 'exit 2' }));
    expect(step.bashSuccess).toBe(false);
  });

  it('classifies workspace search as a search variant', () => {
    const step = toolStepFor(tool({ name: 'search_workspace', args: { query: 'className' } }));
    expect(step.toolName).toBe('Grep');
    expect(step.searchQuery).toBe('className');
    expect(step.searchSource).toBe('code');
    expect(step.toolVariant).toBe('search');
  });

  it('falls back to a humanised name for unknown tools', () => {
    const step = toolStepFor(tool({ name: 'get_diagnostics', summary: '0 diagnostics' }));
    expect(step.toolName).toBe('Diagnostics');
    expect(step.toolVariant).toBeUndefined();
  });
});

describe('thinkingStepFor and thoughtLabelFor', () => {
  it('carries the streamed thought text', () => {
    const step = thinkingStepFor({ id: 'r-1', text: 'Look at the file first.', startedAt: 0, endedAt: 4200 }, true);
    expect(step.toolName).toBe('Thinking');
    expect(step.thoughtContent).toBe('Look at the file first.');
    expect(step.toolVariant).toBe('thinking');
  });

  it('switches to the elapsed label as soon as the block closes, even mid-answer', () => {
    const block = { id: 'r-1', text: 'done', startedAt: 1000, endedAt: 4600 };
    expect(thoughtLabelFor(block, true)).toBe('Thought for 4s');
    expect(thoughtLabelFor(block, false)).toBe('Thought for 4s');
  });

  it('keeps the shimmer label while the block is still open', () => {
    expect(thoughtLabelFor({ id: 'r-1', text: 'x', startedAt: 1000 }, true)).toBe('Thinking');
  });

  it('omits the seconds for sub-second thoughts', () => {
    expect(thoughtLabelFor({ id: 'r-1', text: 'x', startedAt: 1000, endedAt: 1400 }, false)).toBe('Thought');
  });

  it('never reports seconds for a thought that is still open', () => {
    expect(thoughtLabelFor({ id: 'r-1', text: 'x', startedAt: 1000 }, false)).toBe('Thought');
  });
});

describe('planPartFor', () => {
  it('renders our ordered steps into the upstream plan shape', () => {
    const part = planPartFor(
      [
        { id: 's-1', title: 'Read the file', status: 'done' },
        { id: 's-2', title: 'Edit the file', status: 'in_progress' },
        { id: 's-3', title: 'Verify', status: 'pending' },
      ],
      { id: 'conv-1', approved: false },
    );
    if (!part) throw new Error('expected a plan part for a non-empty plan');
    expect(part.input?.plan?.title).toBeTruthy();
    expect(part.input?.plan?.summary).toContain('Read the file');
    expect(part.input?.plan?.summary).toContain('Edit the file');
    expect(part.input?.plan?.summary).toMatch(/1\.\s/);
    expect(part.state).toBe('output-available');
    expect(part.input?.approved).toBe(false);
  });

  it('returns null when there is nothing to plan', () => {
    expect(planPartFor([], { id: 'conv-1', approved: false })).toBeNull();
  });
});

describe('todoPartFor', () => {
  it('strips our ids down to the upstream todo fields', () => {
    const part = todoPartFor([{ id: 't-1', content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' }], true);
    expect(part.input?.todos).toEqual([{ content: 'Write tests', status: 'in_progress', activeForm: 'Writing tests' }]);
  });

  it('keeps a populated list in the output state so it renders live', () => {
    // Upstream swaps to a shimmer placeholder while state is "input-streaming".
    // Our conversation.todos is an authoritative live list, so collapsing it to
    // one shimmering line during a run would hide the very thing being tracked.
    const part = todoPartFor([{ id: 't-1', content: 'Write tests', status: 'pending' }], true);
    expect(part.state).toBe('output-available');
  });

  it('uses the streaming placeholder only when there is nothing to show yet', () => {
    expect(todoPartFor([], true).state).toBe('input-streaming');
    expect(todoPartFor([], false).state).toBe('output-available');
  });
});

describe('questionPartFor', () => {
  const request: QuestionRequest = {
    id: 'q-1',
    createdAt: 0,
    questions: [
      {
        id: 'q0',
        title: 'Which theme?',
        description: 'Pick one',
        options: [
          { id: 'opt-0', label: 'Dark' },
          { id: 'opt-1', label: 'Light', description: 'Bright' },
        ],
        allowText: true,
        allowSkip: true,
      },
      { id: 'q1', title: 'Name it', allowText: true },
    ],
  };

  it('maps our select question onto a single-choice upstream question', () => {
    const part = questionPartFor(request, { index: 1, onSubmitAnswer: () => {}, onNextQuestion: () => {} });
    const question = part.input?.questions?.[0];
    expect(question?.kind).toBe('single');
    expect(question?.title).toBe('Which theme?');
    expect(question?.options).toEqual([
      { id: 'opt-0', label: 'Dark' },
      { id: 'opt-1', label: 'Light', description: 'Bright' },
    ]);
    expect(question?.allowCustom).toBe(true);
    expect(part.input?.allowSkip).toBe(true);
  });

  it('maps a multi-select and a free-text question', () => {
    const part = questionPartFor(
      {
        id: 'q-2',
        createdAt: 0,
        questions: [
          { id: 'a', title: 'Pick several', multiSelect: true, options: [{ id: 'o1', label: 'One' }] },
          { id: 'b', title: 'Name it', allowText: true },
        ],
      },
      { index: 1, onSubmitAnswer: () => {}, onNextQuestion: () => {} },
    );
    expect(part.input?.questions?.[0]?.kind).toBe('multi');
    expect(part.input?.questions?.[1]?.kind).toBe('text');
  });

  it('runs the component controlled so answers carry their question index', () => {
    const submitted: Array<[number, string]> = [];
    const advanced: number[] = [];
    const part = questionPartFor(request, {
      index: 2,
      onSubmitAnswer: (index, answer) => submitted.push([index, answer.kind]),
      onNextQuestion: (index) => advanced.push(index),
    });
    expect(part.input?.questionIndex).toBe(2);
    expect(part.input?.totalQuestions).toBe(2);
    part.input?.onSubmitAnswer?.({ kind: 'text', text: 'ok' });
    part.input?.onNextQuestion?.();
    expect(submitted).toEqual([[2, 'text']]);
    expect(advanced).toEqual([2]);
  });

  it('clamps an out-of-range index instead of rendering a missing question', () => {
    const part = questionPartFor(request, { index: 9, onSubmitAnswer: () => {}, onNextQuestion: () => {} });
    expect(part.input?.questionIndex).toBe(2);
  });
});

describe('toProtocolAnswer', () => {
  it('converts a single choice into our select answer', () => {
    expect(toProtocolAnswer('q0', { kind: 'single', selectedIds: ['opt-1'] })).toEqual({
      kind: 'select',
      questionId: 'q0',
      selectedIds: ['opt-1'],
    });
  });

  it('keeps the typed text and drops the custom-option sentinel', () => {
    expect(toProtocolAnswer('q0', { kind: 'single', selectedIds: ['__custom__'], text: 'my own' })).toEqual({
      kind: 'select',
      questionId: 'q0',
      selectedIds: [],
      text: 'my own',
    });
  });

  it('maps free text and skip', () => {
    expect(toProtocolAnswer('q1', { kind: 'text', text: 'Orbit' })).toEqual({ kind: 'text', questionId: 'q1', text: 'Orbit' });
    expect(toProtocolAnswer('q1', { kind: 'skip' })).toEqual({ kind: 'skip', questionId: 'q1' });
  });
});

describe('chatStatusFor', () => {
  it('reports streaming only while a run is active', () => {
    expect(chatStatusFor(true)).toBe('streaming');
    expect(chatStatusFor(false)).toBe('ready');
  });
});

describe('rendererFor', () => {
  it('routes each tool family to the upstream component that fits it', () => {
    expect(rendererFor(tool({ name: 'create_or_edit_file' }))).toBe('edit');
    expect(rendererFor(tool({ name: 'apply_patch' }))).toBe('edit');
    expect(rendererFor(tool({ name: 'run_terminal_command' }))).toBe('bash');
    expect(rendererFor(tool({ name: 'read_file' }))).toBe('generic');
    expect(rendererFor(tool({ name: 'search_workspace' }))).toBe('generic');
    expect(rendererFor(tool({ name: 'remember' }))).toBe('generic');
  });
});

describe('adapter stays aligned with the message timeline', () => {
  it('produces one step per timeline entry, in order', () => {
    const message: ChatMessage = {
      id: 'm-1',
      role: 'assistant',
      text: 'Reading now.',
      createdAt: 0,
      reasoningBlocks: [{ id: 'r-1', text: 'Open the file.', startedAt: 0, endedAt: 1500 }],
      textSegments: [{ id: 's-1', text: 'Reading now.' }],
      toolCalls: [tool({ id: 't-1', args: { path: 'a.ts' } })],
      timeline: [
        { kind: 'reasoning', refId: 'r-1' },
        { kind: 'tool', refId: 't-1' },
        { kind: 'text', refId: 's-1' },
      ],
    };
    const kinds = (message.timeline ?? []).map((entry) => entry.kind);
    expect(kinds).toEqual(['reasoning', 'tool', 'text']);
    const step = toolStepFor(message.toolCalls![0]);
    expect(step.toolDetail).toBe('a.ts');
  });
});

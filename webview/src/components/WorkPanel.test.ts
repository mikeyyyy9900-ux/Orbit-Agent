import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { Conversation } from '@shared/protocol';
import { WorkPanel } from './WorkPanel';

function conversation(overrides: Partial<Conversation> = {}): Conversation {
  return {
    id: 'conv-1',
    title: 'Test conversation',
    createdAt: 0,
    updatedAt: 0,
    mode: 'agent',
    messages: [],
    ...overrides,
  };
}

function render(value: Conversation | null, mode: 'ask' | 'plan' | 'agent' = 'agent', running = false): string {
  return renderToStaticMarkup(
    React.createElement(WorkPanel, {
      conversation: value,
      mode,
      running,
      onApprovePlan: () => {},
    }),
  );
}

describe('WorkPanel', () => {
  it('renders the plan and the live task list', () => {
    const html = render(
      conversation({
        plan: [
          { id: 'step-1', title: 'Inspect the workspace', status: 'done' },
          { id: 'step-2', title: 'Apply the fix', status: 'in_progress' },
        ],
        todos: [
          { id: 'todo-1', content: 'Inspect the workspace', status: 'completed' },
          { id: 'todo-2', content: 'Apply the fix', status: 'in_progress' },
        ],
      }),
      'agent',
      true,
    );

    expect(html).toContain('Implementation plan');
    expect(html).toContain('Inspect the workspace');
    expect(html).toContain('Apply the fix');
    expect(html).toContain('Tasks');
    expect(html).toContain('1/2');
  });

  it('offers approval while in plan mode and marks the plan approved afterwards', () => {
    const value = conversation({
      plan: [{ id: 'step-1', title: 'Inspect the workspace', status: 'pending' }],
    });

    expect(render(value, 'plan')).toContain('Approve &amp; execute');
    expect(render(value, 'agent')).not.toContain('Approve &amp; execute');
    expect(render(value, 'agent')).toContain('Approved');
  });

  it('renders nothing when there is no plan or task list', () => {
    expect(render(conversation())).toBe('');
    expect(render(null)).toBe('');
  });
});

import { useState } from 'react';
import type { Conversation, Mode } from '@shared/protocol';
import { chatStatusFor, planPartFor, todoPartFor } from '@/lib/agentElementsAdapter';
import { PlanTool } from './agent-elements/tools/plan-tool';
import { TodoTool } from './agent-elements/tools/todo-tool';

const COLLAPSE_KEY = 'orbit.workPanel.collapsed';

/**
 * Persistent plan/task surface above the composer. It lives outside the
 * scrollable thread so live updates stay visible while the agent works, and it
 * uses the same agent-elements renderers as the rest of the timeline.
 *
 * Collapsible: when collapsed it still shows the current task so progress is
 * never hidden.
 */
export function WorkPanel({
  conversation,
  mode,
  running,
  onApprovePlan,
}: {
  conversation: Conversation | null;
  mode: Mode;
  running: boolean;
  onApprovePlan: () => void;
}) {
  const [collapsed, setCollapsed] = useState<boolean>(() => {
    try { return typeof localStorage !== 'undefined' && localStorage.getItem(COLLAPSE_KEY) === 'true'; } catch { return false; }
  });

  const plan = conversation?.plan ?? [];
  const todos = conversation?.todos ?? [];
  if (plan.length === 0 && todos.length === 0) return null;

  const approved = mode !== 'plan';
  const planPart =
    conversation && plan.length > 0
      ? planPartFor(plan, {
          id: conversation.id,
          // Don't offer approval while the planner is still writing.
          approved: approved || running,
          onApprove: onApprovePlan,
        })
      : null;
  const todoPart = todos.length > 0 ? todoPartFor(todos, running) : null;
  const done = todos.filter((todo) => todo.status === 'completed').length;

  const toggle = () => {
    setCollapsed((current) => {
      const next = !current;
      try { if (typeof localStorage !== 'undefined') localStorage.setItem(COLLAPSE_KEY, String(next)); } catch { /* ignore */ }
      return next;
    });
  };

  const currentTask = deriveCurrentTask(plan, todos);

  return (
    <section aria-label="Plan and tasks" className="orbit-work-panel shrink-0 max-h-[42vh] overflow-y-auto scrollbar-orbit px-2 pt-2">
      <div className="mb-1 flex items-center justify-between gap-2 text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
        <span className="min-w-0 flex-1 truncate">
          {collapsed ? (
            <span aria-label="Current task" className="normal-case tracking-normal text-foreground">
              {currentTask}
            </span>
          ) : (
            <span>Plan &amp; tasks</span>
          )}
        </span>
        <span className="flex shrink-0 items-center gap-2 normal-case tracking-normal">
          {todoPart ? <span className="font-mono">{done}/{todos.length}</span> : null}
          <button
            type="button"
            aria-expanded={!collapsed}
            aria-label={collapsed ? 'Expand task panel' : 'Collapse task panel'}
            className="rounded px-1 hover:bg-muted hover:text-foreground"
            onClick={toggle}
          >
            {collapsed ? '▸' : '▾'}
          </button>
        </span>
      </div>
      {!collapsed ? (
        <>
          {planPart ? (
            <div>
              <div className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                <span>Plan</span>
                <span className={approved ? 'text-orbit-mint' : undefined}>
                  {approved ? 'Approved' : 'Awaiting approval'}
                </span>
              </div>
              <PlanTool part={planPart} chatStatus={chatStatusFor(running)} />
            </div>
          ) : null}
          {todoPart ? (
            <div className={`rounded-lg border border-border/70 bg-card/70 px-2.5 py-2${planPart ? ' mt-1.5' : ''}`}>
              <div className="mb-1 flex items-center justify-between text-[10px] font-medium uppercase tracking-[0.08em] text-muted-foreground">
                <span>Tasks</span>
                <span className="font-mono normal-case tracking-normal">{done}/{todos.length}</span>
              </div>
              <div className="max-h-[132px] overflow-y-auto scrollbar-orbit pr-1">
                <TodoTool part={todoPart} chatStatus={chatStatusFor(running)} />
              </div>
            </div>
          ) : null}
        </>
      ) : null}
    </section>
  );
}

function deriveCurrentTask(plan: Conversation['plan'], todos: NonNullable<Conversation['todos']>): string {
  const activeTodo = todos.find((todo) => todo.status === 'in_progress');
  if (activeTodo) return activeTodo.activeForm ?? activeTodo.content;
  const activePlan = (plan ?? []).find((step) => step.status === 'in_progress');
  if (activePlan) return activePlan.title;
  const pendingTodo = todos.find((todo) => todo.status === 'pending');
  if (pendingTodo) return pendingTodo.content;
  const pendingPlan = (plan ?? []).find((step) => step.status === 'pending');
  if (pendingPlan) return pendingPlan.title;
  return 'No active task';
}

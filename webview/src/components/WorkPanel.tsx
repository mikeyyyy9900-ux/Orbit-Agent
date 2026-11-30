import type { Conversation, Mode } from '@shared/protocol';
import { chatStatusFor, planPartFor, todoPartFor } from '@/lib/agentElementsAdapter';
import { PlanTool } from './agent-elements/tools/plan-tool';
import { TodoTool } from './agent-elements/tools/todo-tool';

/**
 * Persistent plan/task surface above the composer. It lives outside the
 * scrollable thread so live updates stay visible while the agent works, and it
 * uses the same agent-elements renderers as the rest of the timeline.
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

  return (
    <section aria-label="Plan and tasks" className="orbit-work-panel shrink-0 max-h-[42vh] overflow-y-auto scrollbar-orbit px-2 pt-2">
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
            <span className="font-mono normal-case tracking-normal">
              {done}/{todos.length}
            </span>
          </div>
          <div className="max-h-[132px] overflow-y-auto scrollbar-orbit pr-1">
            <TodoTool part={todoPart} chatStatus={chatStatusFor(running)} />
          </div>
        </div>
      ) : null}
    </section>
  );
}

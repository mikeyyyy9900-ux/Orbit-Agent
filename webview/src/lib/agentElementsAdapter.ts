import type {
  PlanStep,
  QuestionAnswer,
  QuestionRequest,
  TodoItem,
  ToolCallView,
} from '@shared/protocol';
import type { StepState, TimelineStep } from '../components/agent-elements/types/timeline';
import type { PlanToolProps } from '../components/agent-elements/tools/plan-tool';
import type { QuestionToolPart } from '../components/agent-elements/question/question-tool';
import type {
  QuestionAnswer as UpstreamQuestionAnswer,
  QuestionConfig as UpstreamQuestionConfig,
} from '../components/agent-elements/question/question-prompt';

export type ToolStep = Extract<TimelineStep, { type: 'tool-call' }>;
export type DiffLine = { type: 'add' | 'remove' | 'context'; content: string };
export type ToolRenderer = 'edit' | 'bash' | 'generic';
export type PlanPart = PlanToolProps['part'];

export type TodoPart = {
  type: string;
  toolCallId: string;
  state: string;
  input: { todos: { content: string; status: TodoItem['status']; activeForm?: string }[] };
};

/**
 * Maps Orbit's wire protocol onto the prop shapes the vendored agent-elements
 * components declare. The components stay untouched; everything that is ours
 * lives here, so an upstream re-vendor cannot break a renderer.
 */

const TOOL_NAMES: Record<string, string> = {
  read_file: 'Read',
  create_or_edit_file: 'Write',
  apply_patch: 'Edit',
  run_terminal_command: 'Bash',
  search_workspace: 'Grep',
  list_workspace_files: 'Glob',
  get_diagnostics: 'Diagnostics',
  git_status: 'Git status',
  git_diff: 'Git diff',
  read_editor_context: 'Editor context',
  update_plan: 'Plan',
  update_todos: 'Todo',
  remember: 'Remember',
  ask_question: 'Question',
  web_search: 'Web search',
  get_project_map: 'Project map',
  search_symbols: 'Symbol search',
  find_definition: 'Definition',
  find_references: 'References',
  get_dependencies: 'Dependencies',
  analyze_impact: 'Impact analysis',
  get_related_tests: 'Related tests',
};

const EDIT_TOOLS = new Set(['create_or_edit_file', 'apply_patch']);

export function chatStatusFor(running: boolean): 'streaming' | 'ready' {
  return running ? 'streaming' : 'ready';
}

export function stepStateForTool(tool: ToolCallView, running: boolean): StepState {
  if (!running && tool.status !== 'pending') return 'complete';
  switch (tool.status) {
    case 'running':
    case 'awaiting-approval':
      return 'animating';
    case 'pending':
      return 'pending';
    default:
      return 'complete';
  }
}

export function rendererFor(tool: ToolCallView): ToolRenderer {
  if (EDIT_TOOLS.has(tool.name)) return 'edit';
  if (tool.name === 'run_terminal_command') return 'bash';
  return 'generic';
}

export function toolNameFor(name: string): string {
  return TOOL_NAMES[name] ?? name.replace(/_/g, ' ');
}

export function diffLinesFromUnified(diff: string): DiffLine[] {
  const lines: DiffLine[] = [];
  for (const raw of diff.split('\n')) {
    if (raw.startsWith('+++') || raw.startsWith('---') || raw.startsWith('@@')) continue;
    if (raw.startsWith('diff ') || raw.startsWith('index ') || raw === '') continue;
    if (raw.startsWith('+')) lines.push({ type: 'add', content: raw.slice(1) });
    else if (raw.startsWith('-')) lines.push({ type: 'remove', content: raw.slice(1) });
    else if (raw.startsWith(' ')) lines.push({ type: 'context', content: raw.slice(1) });
  }
  return lines;
}

function diffStatsFor(lines: DiffLine[]): string | undefined {
  const additions = lines.filter((line) => line.type === 'add').length;
  const deletions = lines.filter((line) => line.type === 'remove').length;
  if (additions === 0 && deletions === 0) return undefined;
  const parts: string[] = [];
  if (additions > 0) parts.push(`+${additions}`);
  if (deletions > 0) parts.push(`-${deletions}`);
  return parts.join(' ');
}

function basename(value: string): string {
  return value.split(/[\\/]/).filter(Boolean).pop() ?? value;
}

function elapsedFor(tool: ToolCallView): number {
  if (!tool.startedAt) return 0;
  return Math.max(0, (tool.endedAt ?? Date.now()) - tool.startedAt);
}

function commandFor(args: Record<string, unknown> | undefined): string {
  const executable = typeof args?.executable === 'string' ? args.executable : '';
  const list = Array.isArray(args?.args) ? (args.args as unknown[]).map(String) : [];
  return [executable, ...list].filter(Boolean).join(' ');
}

function exitCodeFor(summary: string | undefined): number | undefined {
  const match = /exit\s+(-?\d+)/i.exec(summary ?? '');
  return match ? Number(match[1]) : undefined;
}

export function toolStepFor(tool: ToolCallView): ToolStep {
  const args = tool.args ?? {};
  const pathArg = typeof args.path === 'string' ? args.path : undefined;
  const diff = tool.diff ?? tool.detail ?? '';
  const diffLines = EDIT_TOOLS.has(tool.name) ? diffLinesFromUnified(diff) : undefined;

  const step: ToolStep = {
    id: tool.id,
    type: 'tool-call',
    toolName: toolNameFor(tool.name),
    toolDetail: tool.summary ?? (pathArg ? basename(pathArg) : ''),
    duration: elapsedFor(tool),
  };

  if (pathArg) step.filePath = pathArg;
  if (diffLines) {
    step.diffLines = diffLines;
    step.diffStats = diffStatsFor(diffLines);
  }

  if (tool.name === 'run_terminal_command') {
    step.bashCommand = commandFor(args);
    step.bashOutput = tool.detail;
    const exitCode = exitCodeFor(tool.summary);
    if (exitCode !== undefined) step.bashSuccess = exitCode === 0;
  }

  if (tool.name === 'search_workspace') {
    step.searchQuery = typeof args.query === 'string' ? args.query : undefined;
    step.searchSource = 'code';
    step.toolVariant = 'search';
  }

  if (tool.name === 'list_workspace_files') {
    step.toolVariant = 'search';
  }

  return step;
}

export function thinkingStepFor(
  block: { id: string; text: string; startedAt: number; endedAt?: number },
  running: boolean,
): ToolStep {
  return {
    id: block.id,
    type: 'tool-call',
    toolName: 'Thinking',
    toolDetail: '',
    duration: Math.max(0, (block.endedAt ?? Date.now()) - block.startedAt),
    thoughtContent: block.text,
    toolVariant: 'thinking',
  };
}

/**
 * Upstream labels a finished thought with the bare word "Thought". Orbit adds
 * the elapsed seconds deliberately: it is the signal that a thought actually
 * happened and ended, which a static label cannot convey.
 */
export function thoughtLabelFor(
  block: { id: string; text: string; startedAt: number; endedAt?: number },
  running: boolean,
): string {
  // A block can close while the rest of the answer is still streaming, so the
  // block's own end timestamp decides the label, not the message's run state.
  if (!block.endedAt) return running ? 'Thinking' : 'Thought';
  const seconds = Math.round((block.endedAt - block.startedAt) / 1000);
  return seconds >= 1 ? `Thought for ${seconds}s` : 'Thought';
}

export function planPartFor(
  plan: PlanStep[],
  options: { id: string; approved: boolean; onApprove?: () => void },
): PlanPart | null {
  if (plan.length === 0) return null;
  const done = plan.filter((step) => step.status === 'done').length;
  const summary = [
    `**Progress:** ${done}/${plan.length} complete.`,
    '',
    ...plan.map((step, index) => {
      const marker = step.status === 'done' ? '✓' : step.status === 'in_progress' ? '→' : '·';
      return `${index + 1}. ${marker} ${step.title}`;
    }),
  ].join('\n');

  return {
    type: 'tool-Plan',
    toolCallId: `plan-${options.id}`,
    state: 'output-available',
    input: {
      plan: { id: options.id, title: 'Implementation plan', summary },
      approveLabel: 'Approve & execute',
      approved: options.approved,
      onApprove: options.onApprove,
    },
  };
}

export function todoPartFor(todos: TodoItem[], running: boolean): TodoPart {
  const items = todos.map((todo) => ({
    content: todo.content,
    status: todo.status,
    activeForm: todo.activeForm,
  }));
  return {
    type: 'tool-Todo',
    toolCallId: 'todos',
    state: items.length === 0 && running ? 'input-streaming' : 'output-available',
    input: { todos: items },
  };
}

function questionKind(question: QuestionRequest['questions'][number]): UpstreamQuestionConfig['kind'] {
  if (question.multiSelect) return 'multi';
  if (question.options && question.options.length > 0) return 'single';
  return 'text';
}

/**
 * Upstream's onSubmitAnswer hands back the answer but not the question it
 * belongs to, so the caller has to own the index. Passing questionIndex makes
 * the component controlled, and every answer then lands on the question we are
 * currently showing.
 */
export function questionPartFor(
  request: QuestionRequest,
  options: {
    index: number;
    onSubmitAnswer: (index: number, answer: UpstreamQuestionAnswer) => void;
    onNextQuestion: (index: number) => void;
  },
): QuestionToolPart {
  const total = request.questions.length;
  const clamped = Math.min(Math.max(1, options.index), Math.max(1, total));
  return {
    type: 'tool-Question',
    toolCallId: request.id,
    state: 'input-streaming',
    input: {
      questions: request.questions.map((question) => ({
        kind: questionKind(question),
        title: question.title,
        description: question.description,
        options: question.options?.map((option) => ({
          id: option.id,
          label: option.label,
          description: option.description,
        })),
        allowCustom: question.allowText,
      })),
      questionIndex: clamped,
      totalQuestions: total,
      allowSkip: request.questions.every((question) => question.allowSkip !== false),
      submitLabel: 'Submit',
      onNextQuestion: () => options.onNextQuestion(clamped),
      onSubmitAnswer: (answer) => options.onSubmitAnswer(clamped, answer),
    },
  };
}

/**
 * Upstream marks a typed-in alternative with the sentinel option id
 * "__custom__". That id means nothing to the model, so it is dropped and only
 * the text is carried across.
 */
export function toProtocolAnswer(questionId: string, answer: UpstreamQuestionAnswer): QuestionAnswer {
  if (answer.kind === 'skip') return { kind: 'skip', questionId };
  if (answer.kind === 'text') return { kind: 'text', questionId, text: answer.text ?? '' };
  const selectedIds = (answer.selectedIds ?? []).filter((id) => id !== '__custom__');
  return answer.text ? { kind: 'select', questionId, selectedIds, text: answer.text } : { kind: 'select', questionId, selectedIds };
}

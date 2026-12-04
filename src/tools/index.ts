import * as crypto from 'node:crypto';
import type { FunctionTool } from '@google/adk';
import { z } from 'zod';
import type { Mode } from '../shared/protocol';
import { bindTool } from './toolHelpers';
import { createFileTools } from './fileTools';
import { createTerminalTool } from './terminalTool';
import type { ToolRuntime } from './types';
import { assertMode } from './permissions';
import { createWebSearchTool } from './webSearchTool';
import { createWorkspaceTools } from './workspaceTools';
import { createCodebaseTools, workspaceCodebase } from './codebaseTools';
import { createRagTool } from './ragTool';
import { createTestingTools } from './testingTools';
import { createSkillTools } from './skillTools';
import { createSubagentTool } from './subagentTools';
import { createMcpTools } from './mcpTools';

const READ_ONLY_TOOLS = new Set([
  'list_workspace_files',
  'search_workspace',
  'read_file',
  'read_editor_context',
  'get_diagnostics',
  'git_status',
  'git_diff',
  'search_codebase',
]);

const PLAN_TOOLS = new Set([...READ_ONLY_TOOLS, 'update_plan']);

function createTodoTool(runtime: ToolRuntime): FunctionTool {
  return bindTool({
    name: 'update_todos',
    description:
      'Track the execution checklist in Agent mode. Call with the complete ordered list before starting multi-step work, then call again with the full list whenever a task starts or finishes. Exactly one task should be in_progress while working, and completed tasks stay in the list.',
    parameters: z.object({
      todos: z
        .array(
          z.object({
            content: z.string().min(1).max(240).describe('Short, concrete task description.'),
            status: z.enum(['pending', 'in_progress', 'completed']),
            activeForm: z.string().max(240).optional(),
          }),
        )
        .max(30)
        .describe('The full checklist, including tasks that are already completed.'),
    }),
    label: 'Updating tasks',
    runtime,
    run: async (args) => {
      // Host-enforced: task tracking is only permitted in AGENT mode.
      assertMode(runtime, 'agent', 'update_todos');
      const todos = args.todos.map((todo, index) => ({
        id: `todo-${index}-${crypto.randomBytes(3).toString('hex')}`,
        content: todo.content,
        status: todo.status,
        activeForm: todo.activeForm,
      }));
      runtime.setTodos(todos);
      return { ok: true, count: todos.length };
    },
  });
}

function createQuestionTool(runtime: ToolRuntime): FunctionTool {
  return bindTool({
    name: 'ask_question',
    description:
      'Ask the user one or more clarifying questions with selectable options. Use this when a decision is ambiguous and you need the user to choose before continuing.',
    parameters: z.object({
      questions: z
        .array(
          z.object({
            title: z.string().min(1).max(240),
            description: z.string().max(600).optional(),
            options: z
              .array(z.object({ label: z.string().min(1).max(200), description: z.string().max(300).optional() }))
              .max(8)
              .optional(),
            allowText: z.boolean().optional(),
            multiSelect: z.boolean().optional(),
            allowSkip: z.boolean().optional(),
          }),
        )
        .min(1)
        .max(6),
    }),
    label: 'Asking a question',
    runtime,
    run: async (args) => {
      const questions = args.questions.map((question, index) => ({
        id: `question-${index}-${crypto.randomBytes(3).toString('hex')}`,
        title: question.title,
        description: question.description,
        options: question.options?.map((option, optionIndex) => ({
          id: `option-${optionIndex}`,
          label: option.label,
          description: option.description,
        })),
        allowText: question.allowText,
        multiSelect: question.multiSelect,
        allowSkip: question.allowSkip,
      }));
      const answers = await runtime.askQuestion(questions);
      return {
        ok: answers.length > 0,
        answers: answers.map((answer) => ({
          questionId: answer.questionId,
          ...(answer.kind === 'select' ? { selected: answer.selectedIds, text: answer.text } : {}),
          ...(answer.kind === 'text' ? { text: answer.text } : {}),
          ...(answer.kind === 'skip' ? { skipped: true } : {}),
        })),
      };
    },
  });
}

function createRememberTool(runtime: ToolRuntime): FunctionTool {
  return bindTool({
    name: 'remember',
    description:
      'Store a durable fact in project memory so it is available in future conversations. Use only for user preferences, project decisions, or conventions. Never store API keys, tokens, passwords, or other secrets.',
    parameters: z.object({
      fact: z.string().min(1).max(600).describe('The fact to remember, written as a short standalone sentence.'),
    }),
    label: 'Saving to memory',
    runtime,
    run: async (args) => runtime.remember(args.fact),
  });
}

export function createAgentTools(runtime: ToolRuntime, mode: Mode): FunctionTool[] {
  const workspaceTools = createWorkspaceTools(runtime);
  const testingTools = createTestingTools(runtime);
  const readOnlyTesting = testingTools.filter((tool) =>
    ['discover_tests', 'get_test_results', 'get_test_failures', 'get_active_stack_trace'].includes(tool.name),
  );
  const common: FunctionTool[] = [
    createQuestionTool(runtime),
    createRememberTool(runtime),
    ...createCodebaseTools(runtime, workspaceCodebase),
    ...(runtime.rag ? [createRagTool(runtime)] : []),
    ...createSkillTools(runtime),
    ...readOnlyTesting,
  ];
  // Web search is read-only but network-capable; honor the existing network gate.
  if (runtime.enableNetworkTools) common.push(createWebSearchTool(runtime));
  if (mode === 'ask') {
    return [...workspaceTools.filter((tool) => READ_ONLY_TOOLS.has(tool.name)), ...common];
  }
  if (mode === 'plan') {
    // Plan mode is strictly read-only: no file edits, no terminal commands.
    // update_plan is the plan artifact the user reviews and approves.
    return [...workspaceTools.filter((tool) => PLAN_TOOLS.has(tool.name)), ...common];
  }
  // Agent mode tracks execution with update_todos; update_plan belongs to Plan
  // mode, so the model never has two competing task-list tools.
  return [
    ...workspaceTools.filter((tool) => tool.name !== 'update_plan'),
    ...createFileTools(runtime),
    ...createTerminalTool(runtime),
    ...testingTools.filter((tool) => !readOnlyTesting.includes(tool)),
    ...createSubagentTool(runtime),
    ...createMcpTools(runtime),
    createTodoTool(runtime),
    ...common,
  ];
}

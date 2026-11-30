import type { FunctionTool } from '@google/adk';
import * as vscode from 'vscode';
import { z } from 'zod';
import type { ToolRuntime } from './types';
import { bindTool } from './toolHelpers';
import { assertTrustedWorkspace } from './permissions';
import { CodebaseIndex } from '../application/codebase/CodebaseIndex';

export const CODEBASE_TOOL_NAMES = ['get_project_map', 'search_symbols', 'find_definition', 'find_references', 'get_dependencies', 'analyze_impact', 'get_related_tests'] as const;

/** Shared workspace index. Host-owned; model can query but cannot mutate it. */
export const workspaceCodebase = new CodebaseIndex();

export function createCodebaseTools(runtime: ToolRuntime, index: CodebaseIndex): FunctionTool[] {
  return [
    bindTool({ name: 'get_project_map', description: 'Return discovered project type, languages, frameworks, build/test systems and indexed dependency counts.', parameters: z.object({}), label: 'Reading project map', runtime, run: async () => { assertTrustedWorkspace(runtime, 'Codebase inspection'); return { ok: true, ...index.projectMap() }; } }),
    bindTool({ name: 'search_symbols', description: 'Search workspace symbols using VS Code language servers and the index.', parameters: z.object({ query: z.string().min(1).max(200) }), label: 'Searching symbols', runtime, run: async (args) => { assertTrustedWorkspace(runtime, 'Codebase inspection'); const results = await index.searchSymbols(args.query); return { ok: true, count: results.length, symbols: results.slice(0, 100) }; } }),
    bindTool({ name: 'find_definition', description: 'Find symbol definition(s) at a file position using VS Code language servers.', parameters: z.object({ path: z.string(), line: z.number().int().min(0), character: z.number().int().min(0) }), label: 'Finding definition', runtime, run: async (args) => { const uri = vscode.Uri.file(await safeResolve(runtime, args.path)); const definitions = await index.symbols.definition(uri, new vscode.Position(args.line, args.character)); return { ok: true, definitions }; } }),
    bindTool({ name: 'find_references', description: 'Find references at a file position using VS Code language servers.', parameters: z.object({ path: z.string(), line: z.number().int().min(0), character: z.number().int().min(0) }), label: 'Finding references', runtime, run: async (args) => { const uri = vscode.Uri.file(await safeResolve(runtime, args.path)); const references = await index.symbols.references(uri, new vscode.Position(args.line, args.character)); return { ok: true, references }; } }),
    bindTool({ name: 'get_dependencies', description: 'Return tracked dependencies for a workspace file.', parameters: z.object({ path: z.string() }), label: 'Reading dependencies', runtime, run: async (args) => { const file = await safeResolve(runtime, args.path); return { ok: true, dependencies: index.graph.dependencies(file) }; } }),
    bindTool({ name: 'analyze_impact', description: 'Analyze direct/transitive dependents and relevant tests for a changed file.', parameters: z.object({ path: z.string() }), label: 'Analyzing impact', runtime, run: async (args) => { const file = await safeResolve(runtime, args.path); return { ok: true, ...index.analyzeImpact(file) }; } }),
    bindTool({ name: 'get_related_tests', description: 'Return tests related to a source file by naming and dependency evidence.', parameters: z.object({ path: z.string() }), label: 'Finding related tests', runtime, run: async (args) => { const file = await safeResolve(runtime, args.path); return { ok: true, tests: index.relatedTests(file) }; } }),
  ];
}

async function safeResolve(runtime: ToolRuntime, input: string): Promise<string> {
  assertTrustedWorkspace(runtime, 'Codebase inspection');
  return runtime.pathGuard.resolveSafe(input);
}

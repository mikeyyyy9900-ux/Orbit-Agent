export type RiskCategory = 'read-only' | 'state-changing' | 'destructive' | 'terminal' | 'network' | 'secrets' | 'unknown';

export interface ToolPermission {
  toolName: string;
  description: string;
  riskCategory: RiskCategory;
  requiredPermission: string;
  workspaceBoundary: 'workspace-only' | 'external-network' | 'none';
  modifiesState: boolean;
  accessesNetwork: boolean;
  executesCode: boolean;
  destructive: boolean;
  approvalRequired: boolean;
  allowedModes: Array<'ask' | 'plan' | 'agent'>;
}

export interface PermissionContext {
  mode: 'ask' | 'plan' | 'agent';
  workspaceTrusted: boolean;
  terminalEnabled: boolean;
  networkEnabled: boolean;
  approvalGranted?: boolean;
}

export interface PermissionDecision {
  allowed: boolean;
  requiresApproval: boolean;
  reason?: string;
}

/**
 * Central capability registry. `check` enforces the hard, non-negotiable gates
 * (mode, workspace trust, terminal, network). Approval remains enforced by the
 * tool that performs the side effect, so a registry entry can never be used to
 * skip a user confirmation. `authorize` is the full check including approval.
 */
export class ToolPermissionRegistry {
  private readonly tools = new Map<string, ToolPermission>();

  register(permission: ToolPermission): void {
    this.tools.set(permission.toolName, permission);
  }

  unregister(toolName: string): void {
    this.tools.delete(toolName);
  }

  get(toolName: string): ToolPermission | undefined {
    return this.tools.get(toolName);
  }

  list(): ToolPermission[] {
    return [...this.tools.values()];
  }

  has(toolName: string): boolean {
    return this.tools.has(toolName);
  }

  /** Hard constraints only. Used by bindTool before a tool implementation runs. */
  check(toolName: string, context: PermissionContext): PermissionDecision {
    const permission = this.tools.get(toolName);
    if (!permission) return { allowed: false, requiresApproval: false, reason: `Unknown tool: ${toolName}` };
    if (!permission.allowedModes.includes(context.mode)) {
      return { allowed: false, requiresApproval: false, reason: `Tool ${toolName} is not allowed in ${context.mode.toUpperCase()} mode.` };
    }
    if (!context.workspaceTrusted && permission.workspaceBoundary !== 'none') {
      return { allowed: false, requiresApproval: false, reason: 'Workspace not trusted.' };
    }
    if (permission.executesCode && context.mode !== 'agent') {
      return { allowed: false, requiresApproval: false, reason: 'Code execution is only allowed in AGENT mode.' };
    }
    if (permission.executesCode && !context.terminalEnabled) {
      return { allowed: false, requiresApproval: false, reason: 'Terminal execution is disabled.' };
    }
    if (permission.accessesNetwork && !context.networkEnabled) {
      return { allowed: false, requiresApproval: false, reason: 'Network tools are disabled.' };
    }
    return {
      allowed: true,
      requiresApproval: permission.approvalRequired || permission.modifiesState || permission.destructive,
    };
  }

  /** Full authorization including approval state. */
  authorize(toolName: string, context: PermissionContext): PermissionDecision {
    const decision = this.check(toolName, context);
    if (!decision.allowed) return decision;
    if (decision.requiresApproval && !context.approvalGranted) {
      return { allowed: false, requiresApproval: true, reason: 'Approval required.' };
    }
    return decision;
  }
}

export function defaultToolPermissionRegistry(): ToolPermissionRegistry {
  const registry = new ToolPermissionRegistry();
  const readOnly = [
    'list_workspace_files',
    'search_workspace',
    'read_file',
    'read_editor_context',
    'get_diagnostics',
    'git_status',
    'git_diff',
    'get_project_map',
    'search_symbols',
    'find_definition',
    'find_references',
    'get_dependencies',
    'analyze_impact',
    'get_related_tests',
    'search_codebase',
    'list_skills',
    'load_skill',
    'discover_tests',
    'get_test_results',
    'get_test_failures',
    'get_active_stack_trace',
  ];
  for (const name of readOnly) {
    registry.register(permission(name, {
      riskCategory: 'read-only',
      requiredPermission: 'workspace.read',
      workspaceBoundary: 'workspace-only',
      allowedModes: ['ask', 'plan', 'agent'],
    }));
  }

  registry.register(permission('update_plan', {
    riskCategory: 'state-changing',
    requiredPermission: 'task.update',
    workspaceBoundary: 'none',
    modifiesState: true,
    allowedModes: ['plan'],
  }));
  registry.register(permission('update_todos', {
    riskCategory: 'state-changing',
    requiredPermission: 'task.update',
    workspaceBoundary: 'none',
    modifiesState: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('ask_question', {
    riskCategory: 'state-changing',
    requiredPermission: 'user.interact',
    workspaceBoundary: 'none',
    modifiesState: true,
    allowedModes: ['ask', 'plan', 'agent'],
  }));
  registry.register(permission('remember', {
    riskCategory: 'state-changing',
    requiredPermission: 'memory.write',
    workspaceBoundary: 'none',
    modifiesState: true,
    allowedModes: ['ask', 'plan', 'agent'],
  }));
  registry.register(permission('create_or_edit_file', {
    riskCategory: 'state-changing',
    requiredPermission: 'workspace.write',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('apply_patch', {
    riskCategory: 'state-changing',
    requiredPermission: 'workspace.write',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('run_terminal_command', {
    riskCategory: 'terminal',
    requiredPermission: 'terminal.execute',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    executesCode: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('run_test', {
    riskCategory: 'terminal',
    requiredPermission: 'terminal.test',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    executesCode: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('run_related_tests', {
    riskCategory: 'terminal',
    requiredPermission: 'terminal.test',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    executesCode: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('delegate_task', {
    riskCategory: 'state-changing',
    requiredPermission: 'subagent.dispatch',
    workspaceBoundary: 'workspace-only',
    modifiesState: true,
    executesCode: true,
    approvalRequired: true,
    allowedModes: ['agent'],
  }));
  registry.register(permission('web_search', {
    riskCategory: 'network',
    requiredPermission: 'network.read',
    workspaceBoundary: 'external-network',
    accessesNetwork: true,
    allowedModes: ['ask', 'plan', 'agent'],
  }));
  return registry;
}

function permission(
  toolName: string,
  input: {
    riskCategory: RiskCategory;
    requiredPermission: string;
    workspaceBoundary: ToolPermission['workspaceBoundary'];
    allowedModes: ToolPermission['allowedModes'];
    modifiesState?: boolean;
    accessesNetwork?: boolean;
    executesCode?: boolean;
    destructive?: boolean;
    approvalRequired?: boolean;
  },
): ToolPermission {
  return {
    toolName,
    description: toolName.replace(/_/g, ' '),
    riskCategory: input.riskCategory,
    requiredPermission: input.requiredPermission,
    workspaceBoundary: input.workspaceBoundary,
    modifiesState: input.modifiesState ?? false,
    accessesNetwork: input.accessesNetwork ?? false,
    executesCode: input.executesCode ?? false,
    destructive: input.destructive ?? false,
    approvalRequired: input.approvalRequired ?? false,
    allowedModes: input.allowedModes,
  };
}

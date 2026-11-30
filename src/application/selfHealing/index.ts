import * as path from 'node:path';
import * as vscode from 'vscode';
import { AgentToolDoctor } from './doctors/AgentToolDoctor';
import { GitDoctor } from './doctors/GitDoctor';
import { NetworkDoctor } from './doctors/NetworkDoctor';
import { PackageDoctor } from './doctors/PackageDoctor';
import { PathDoctor } from './doctors/PathDoctor';
import { PermissionDoctor } from './doctors/PermissionDoctor';
import { PortDoctor } from './doctors/PortDoctor';
import { ProjectDoctor } from './doctors/ProjectDoctor';
import { RuntimeDoctor } from './doctors/RuntimeDoctor';
import { TerminalDoctor } from './doctors/TerminalDoctor';
import { ApprovalManager } from './ApprovalManager';
import { DiagnosticEngine } from './DiagnosticEngine';
import { DiagnosticHistoryStore } from './DiagnosticHistoryStore';
import { EnvironmentScanner } from './EnvironmentScanner';
import { RecommendationEngine } from './RecommendationEngine';
import { RepairExecutor } from './RepairExecutor';
import { RollbackManager } from './RollbackManager';
import { RootCauseAnalyzer } from './RootCauseAnalyzer';
import { SelfHealingEngine } from './SelfHealingEngine';
import { VerificationEngine } from './VerificationEngine';
import { PathRepair } from './PathRepair';

export const SELF_HEALING_MODULES = [
  'terminal-doctor', 'path-doctor', 'runtime-doctor', 'package-doctor', 'git-doctor',
  'port-doctor', 'permission-doctor', 'network-doctor', 'project-doctor', 'agent-tool-doctor',
];

export function createSelfHealingEngine(context: vscode.ExtensionContext, workspaceRoot?: string): SelfHealingEngine {
  const pathRepair = new PathRepair();
  const scanner = new EnvironmentScanner(pathRepair);
  const modules = [
    new TerminalDoctor(),
    new PathDoctor(),
    new RuntimeDoctor(),
    new PackageDoctor(),
    new GitDoctor(),
    new PortDoctor(),
    new PermissionDoctor(),
    new NetworkDoctor(),
    new ProjectDoctor(),
    new AgentToolDoctor(),
  ];
  const enabledModules = new Set(vscode.workspace.getConfiguration('orbit.selfHealing').get<string[]>('enabledModules', SELF_HEALING_MODULES));
  const diagnostics = new DiagnosticEngine(modules, enabledModules);
  const history = new DiagnosticHistoryStore(context.globalState, path.join(context.globalStorageUri?.fsPath ?? context.extensionPath ?? process.cwd(), 'environment-health'));
  return new SelfHealingEngine(
    scanner,
    diagnostics,
    new RootCauseAnalyzer(),
    new RecommendationEngine(),
    new ApprovalManager(),
    new RepairExecutor(pathRepair, new RollbackManager(pathRepair), workspaceRoot),
    new VerificationEngine(pathRepair),
    history,
    workspaceRoot,
  );
}

export { SelfHealingEngine } from './SelfHealingEngine';
export * from './types';

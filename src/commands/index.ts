import * as vscode from 'vscode';
import type { ConfigService } from '../application/configService';
import type { ConversationController } from '../application/conversationController';
import type { UiBridge } from '../application/uiBridge';
import type { AgentViewProvider } from '../views/agentViewProvider';
import type { MessageRouter } from '../views/webviewMessageRouter';
import { OrbitEditorPanel } from '../views/editorPanel';
import { openEnvironmentHealthPanel } from '../views/EnvironmentHealthPanel';
import { openLearningCenterPanel } from '../views/LearningCenterPanel';

export interface CommandDependencies {
  provider: AgentViewProvider;
  controller: ConversationController;
  config: ConfigService;
  router: MessageRouter;
  bridge: UiBridge;
}

export function registerCommands(context: vscode.ExtensionContext, deps: CommandDependencies): void {
  const { provider, controller, config, router, bridge } = deps;

  const register = (command: string, handler: (...args: unknown[]) => unknown) => {
    context.subscriptions.push(vscode.commands.registerCommand(command, handler));
  };

  register('orbit.open', async () => {
    await provider.show();
  });

  register('orbit.openInEditor', async () => {
    await OrbitEditorPanel.createOrShow(context.extensionUri, bridge, router);
  });

  register('orbit.newChat', async () => {
    await provider.show();
    if (controller.isRunning) {
      const choice = await vscode.window.showWarningMessage(
        'Orbit Agent is still working. Stop the current run and start a new conversation?',
        { modal: true },
        'Stop and start new',
      );
      if (choice !== 'Stop and start new') return;
      controller.stop();
    }
    await controller.newConversation();
    bridge.broadcast({ type: 'focusComposer' });
  });

  register('orbit.configureProviders', async () => {
    await provider.show({ tab: 'providers' });
  });

  register('orbit.selectModel', async () => {
    await provider.openModelPicker();
  });

  register('orbit.stop', () => {
    controller.stop();
  });

  register('orbit.environmentHealth', () => {
    openEnvironmentHealthPanel(context.extensionUri, router);
  });

  register('orbit.scanEnvironment', async () => {
    if (!vscode.workspace.getConfiguration('orbit.selfHealing').get<boolean>('enabled', true)) return;
    await controller.scanEnvironmentHealth();
  });

  register('orbit.clearEnvironmentHealth', async () => {
    await controller.clearEnvironmentHealth();
  });

  register('orbit.openLearningCenter', () => {
    openLearningCenterPanel(context.extensionUri, router);
  });

  register('orbit.cleanSandboxGrants', async () => {
    if (controller.isRunning) {
      void vscode.window.showWarningMessage('Stop Orbit before cleaning sandbox grants.');
      return;
    }
    const removed = await controller.removeSandboxGrants();
    await controller.refreshState();
    void vscode.window.showInformationMessage(`Removed ${removed} Orbit sandbox ACL grant${removed === 1 ? '' : 's'}.`);
  });

  register('orbit.reindexRag', async () => {
    try {
      const view = await controller.reindexRag();
      void vscode.window.showInformationMessage(
        `Codebase retrieval index updated: ${view.files} files, ${view.chunks} chunks, ${view.embeddedChunks} vectors.`,
      );
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : 'Could not rebuild the codebase retrieval index.',
      );
    }
  });

  register('orbit.clearRagIndex', async () => {
    const choice = await vscode.window.showWarningMessage(
      'Clear the local codebase retrieval index? Workspace files are not changed.',
      { modal: true },
      'Clear index',
    );
    if (choice !== 'Clear index') return;
    try {
      await controller.clearRagIndex();
      void vscode.window.showInformationMessage('Codebase retrieval index cleared.');
    } catch (error) {
      void vscode.window.showErrorMessage(
        error instanceof Error ? error.message : 'Could not clear the codebase retrieval index.',
      );
    }
  });

  register('orbit.clearSelfLearning', async () => {
    const choice = await vscode.window.showWarningMessage('Clear ALL self-learning data? This cannot be undone.', { modal: true }, 'Clear learning data');
    if (choice !== 'Clear learning data') return;
    await controller.selfLearningClearAll();
  });

  register('orbit.clearConversation', async () => {
    const choice = await vscode.window.showWarningMessage(
      'Clear all Orbit Agent conversation history? Provider and model configuration will be kept.',
      { modal: true },
      'Clear conversations',
    );
    if (choice !== 'Clear conversations') return;
    await controller.clearConversations();
    void vscode.window.showInformationMessage('Orbit conversation history cleared.');
  });

  register('orbit.importConfig', async () => {
    const result = await config.importConfig();
    await controller.refreshState();
    if (result) {
      void vscode.window.showInformationMessage(
        `Imported ${result.imported} metadata record${result.imported === 1 ? '' : 's'} without secrets.`,
      );
      for (const warning of result.warnings) void vscode.window.showWarningMessage(warning);
    }
  });

  register('orbit.exportConfig', async () => {
    const saved = await config.exportConfig();
    if (saved) void vscode.window.showInformationMessage(`Exported Orbit metadata to ${saved}. Secrets were not included.`);
  });

  // Context-sensitive editor actions. They use actual editor state and workspace-relative paths.
  const submitEditorAction = async (mode: 'ask' | 'agent', buildText: (editor: vscode.TextEditor) => string) => {
    const editor = vscode.window.activeTextEditor;
    if (!editor) return;
    const selection = editor.document.getText(editor.selection);
    await provider.show();
    await controller.submitBackground({ text: buildText(editor) + (selection ? `\n\nSelection:\n${selection}` : ''), mode, attachments: [], });
  };

  register('orbit.explainSelection', () => submitEditorAction('ask', () => 'Explain this selection.'));
  register('orbit.improveSelection', () => submitEditorAction('agent', () => 'Improve this selection with a minimal targeted change.'));
  register('orbit.fixSelectedError', () => submitEditorAction('agent', () => 'Fix the selected error/code. Inspect diagnostics and verify.'));
  register('orbit.generateTests', () => submitEditorAction('agent', (editor) => `Generate tests for ${vscode.workspace.asRelativePath(editor.document.uri, false)}.`));
  register('orbit.refactorSelection', () => submitEditorAction('agent', () => 'Refactor this selection without changing behavior. Verify.'));
  register('orbit.reviewChanges', async () => { await provider.show(); await controller.submitBackground({ text: 'Review current Git changes with git_status and git_diff. Do not modify.', mode: 'ask', attachments: [] }); });
  register('orbit.explainDiagnostics', () => submitEditorAction('ask', (editor) => `Explain diagnostics for ${vscode.workspace.asRelativePath(editor.document.uri, false)} using get_diagnostics.`));
  register('orbit.askAboutThisFile', () => submitEditorAction('ask', (editor) => `Ask Orbit about ${vscode.workspace.asRelativePath(editor.document.uri, false)}. Summarize relevant structure and ask what to inspect next.`));
  register('orbit.explainError', async () => {
    const editor = vscode.window.activeTextEditor;
    const diagnostics = editor ? vscode.languages.getDiagnostics(editor.document.uri) : [];
    const first = diagnostics.find((d) => d.severity === vscode.DiagnosticSeverity.Error) ?? diagnostics[0];
    const message = first?.message ?? '';
    await provider.show();
    await controller.submitBackground({ text: `Explain this error and identify root cause without modifying files:\n${message}`, mode: 'ask', attachments: [] });
  });
}

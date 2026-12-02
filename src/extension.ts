import * as vscode from 'vscode';
import * as path from 'node:path';
import { AgentViewProvider } from './views/agentViewProvider';
import { EnvironmentHealthViewProvider } from './views/EnvironmentHealthViewProvider';
import { LearningCenterViewProvider } from './views/LearningCenterViewProvider';
import { MessageRouter } from './views/webviewMessageRouter';
import { OrbitEditorPanel } from './views/editorPanel';
import { UiBridge } from './application/uiBridge';
import { ConfigService } from './application/configService';
import { ConversationController } from './application/conversationController';
import { OrbitAgentRuntime } from './adk/orbitAgent';
import { SqliteSessionService } from './adk/SqliteSessionService';
import { DurableSessionService } from './adk/DurableSessionService';
import { ConfigStore } from './storage/configStore';
import { ConversationStore } from './storage/conversationStore';
import { MemoryStore } from './storage/memoryStore';
import { SecretService } from './security/secretService';
import { registerCommands } from './commands';

export function activate(context: vscode.ExtensionContext): void {
  const configStore = new ConfigStore(context.globalState);
  const conversationStore = new ConversationStore(context.globalState);
  const secrets = new SecretService(context.secrets);
  const bridge = new UiBridge();
  const configService = new ConfigService(context, configStore, conversationStore, secrets);
  // Prefer SQLite ADK session persistence; fall back to durable JSON when
  // node:sqlite is unavailable. Both are local; no hosted session dependency.
  const sessionStorageRoot = context.globalStorageUri.fsPath;
  let sessionService: import('@google/adk').InMemorySessionService;
  try {
    sessionService = new SqliteSessionService(path.join(sessionStorageRoot, 'adk-sessions.sqlite'));
  } catch {
    sessionService = new DurableSessionService(path.join(sessionStorageRoot, 'adk-sessions.json'));
  }
  const runtime = new OrbitAgentRuntime(undefined, { sessionService, durableSessions: true });
  const memoryStore = new MemoryStore(context.globalState, path.join(context.globalStorageUri.fsPath, 'memory'));
  const controller = new ConversationController(
    context,
    configService,
    conversationStore,
    bridge,
    runtime,
    memoryStore,
  );
  const router = new MessageRouter(controller, configService, bridge);
  const provider = new AgentViewProvider(context.extensionUri, bridge, router);

  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(AgentViewProvider.viewType, provider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const environmentHealthProvider = new EnvironmentHealthViewProvider(router);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(EnvironmentHealthViewProvider.viewType, environmentHealthProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  const learningCenterProvider = new LearningCenterViewProvider(router);
  context.subscriptions.push(
    vscode.window.registerWebviewViewProvider(LearningCenterViewProvider.viewType, learningCenterProvider, {
      webviewOptions: { retainContextWhenHidden: true },
    }),
  );

  registerCommands(context, { provider, controller, config: configService, router, bridge });

  context.subscriptions.push(
    vscode.workspace.onDidChangeWorkspaceFolders(() => {
      void controller.refreshState();
    }),
    vscode.workspace.onDidGrantWorkspaceTrust(() => {
      void controller.refreshState();
    }),
    vscode.workspace.onDidChangeConfiguration((event) => {
      if (event.affectsConfiguration('orbit')) {
        void controller.refreshState();
      }
    }),
  );

  context.subscriptions.push({
    dispose: () => {
      controller.stop();
      OrbitEditorPanel.disposeCurrent();
    },
  });

  // A stored conversation may reference a provider that was removed while the
  // extension was inactive. Surface a fresh state so the composer can recover.
  void controller.refreshState().catch(() => undefined);
}

export function deactivate(): void {
  // Controllers are disposed through context subscriptions.
}

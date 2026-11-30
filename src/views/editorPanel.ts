import * as vscode from 'vscode';
import type { UiBridge, WebviewSink } from '../application/uiBridge';
import type { MessageRouter } from './webviewMessageRouter';
import { assetRoots, getWebviewHtml } from './webviewHtml';

export class OrbitEditorPanel {
  private static current?: OrbitEditorPanel;
  private readonly panel: vscode.WebviewPanel;
  private readonly disposables: vscode.Disposable[] = [];

  static disposeCurrent(): void {
    OrbitEditorPanel.current?.panel.dispose();
    OrbitEditorPanel.current = undefined;
  }

  static async createOrShow(
    extensionUri: vscode.Uri,
    bridge: UiBridge,
    router: MessageRouter,
  ): Promise<OrbitEditorPanel> {
    if (OrbitEditorPanel.current) {
      OrbitEditorPanel.current.panel.reveal(vscode.ViewColumn.Active);
      return OrbitEditorPanel.current;
    }
    const panel = vscode.window.createWebviewPanel(
      'orbit.editor',
      'Orbit Agent',
      vscode.ViewColumn.Active,
      {
        enableScripts: true,
        retainContextWhenHidden: true,
        localResourceRoots: assetRoots(extensionUri),
      },
    );
    panel.iconPath = vscode.Uri.joinPath(extensionUri, 'media', 'orbit-activity.svg');
    const instance = new OrbitEditorPanel(panel, extensionUri, bridge, router);
    OrbitEditorPanel.current = instance;
    return instance;
  }

  private constructor(
    panel: vscode.WebviewPanel,
    extensionUri: vscode.Uri,
    bridge: UiBridge,
    router: MessageRouter,
  ) {
    this.panel = panel;
    panel.webview.options = {
      enableScripts: true,
      localResourceRoots: assetRoots(extensionUri),
    };

    const sink: WebviewSink = {
      postMessage: (message) => panel.webview.postMessage(message),
    };
    const sinkDisposable = bridge.register(sink);

    void getWebviewHtml(panel.webview, extensionUri).then((html) => {
      panel.webview.html = html;
    });

    this.disposables.push(
      sinkDisposable,
      panel.webview.onDidReceiveMessage((message) => {
        void router.handle(message, sink);
      }),
      panel.onDidDispose(() => {
        this.disposables.forEach((disposable) => disposable.dispose());
        this.disposables.length = 0;
        if (OrbitEditorPanel.current === this) OrbitEditorPanel.current = undefined;
      }),
    );
  }
}

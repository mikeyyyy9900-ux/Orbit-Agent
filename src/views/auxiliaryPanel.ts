import * as vscode from 'vscode';
import type { MessageRouter } from './webviewMessageRouter';

const openPanels = new Map<string, vscode.WebviewPanel>();

/**
 * Auxiliary tools (Environment Health, Learning Center) are not sidebar views.
 * They open as normal editor tabs on demand so the Orbit sidebar always has a
 * single "Agent" view, even when VS Code has a saved layout from an older
 * version that showed more views.
 */
export function showAuxiliaryPanel(options: {
  viewType: string;
  title: string;
  extensionUri: vscode.Uri;
  router: MessageRouter;
  html: string;
}): void {
  const existing = openPanels.get(options.viewType);
  if (existing) {
    existing.reveal(vscode.ViewColumn.Active);
    return;
  }

  const panel = vscode.window.createWebviewPanel(
    options.viewType,
    options.title,
    vscode.ViewColumn.Active,
    { enableScripts: true, retainContextWhenHidden: true },
  );
  panel.iconPath = vscode.Uri.joinPath(options.extensionUri, 'media', 'orbit-activity.svg');
  panel.webview.html = options.html;

  const disposables: vscode.Disposable[] = [];
  const sink = { postMessage: (message: unknown) => panel.webview.postMessage(message) };
  disposables.push(panel.webview.onDidReceiveMessage((message) => { void options.router.handle(message, sink); }));
  openPanels.set(options.viewType, panel);
  panel.onDidDispose(() => {
    for (const disposable of disposables) disposable.dispose();
    if (openPanels.get(options.viewType) === panel) openPanels.delete(options.viewType);
  });
}

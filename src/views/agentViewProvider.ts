import * as vscode from 'vscode';
import type { UiBridge, WebviewSink } from '../application/uiBridge';
import type { MessageRouter } from './webviewMessageRouter';
import { assetRoots, getWebviewHtml } from './webviewHtml';

export class AgentViewProvider implements vscode.WebviewViewProvider {
  public static readonly viewType = 'orbit.chat';
  private view?: vscode.WebviewView;
  private sinkDisposable?: { dispose: () => void };

  constructor(
    private readonly extensionUri: vscode.Uri,
    private readonly bridge: UiBridge,
    private readonly router: MessageRouter,
  ) {}

  async resolveWebviewView(webviewView: vscode.WebviewView): Promise<void> {
    this.view = webviewView;
    webviewView.webview.options = {
      enableScripts: true,
      localResourceRoots: assetRoots(this.extensionUri),
    };
    webviewView.webview.html = await getWebviewHtml(webviewView.webview, this.extensionUri);

    const sink: WebviewSink = {
      postMessage: (message) => webviewView.webview.postMessage(message),
    };
    this.sinkDisposable?.dispose();
    this.sinkDisposable = this.bridge.register(sink);

    const messageDisposable = webviewView.webview.onDidReceiveMessage((message) => {
      void this.router.handle(message, sink);
    });
    webviewView.onDidDispose(() => {
      messageDisposable.dispose();
      this.sinkDisposable?.dispose();
      this.sinkDisposable = undefined;
      this.view = undefined;
    });
  }

  async show(options?: { tab?: 'providers' | 'models' | 'defaults' | 'marketplace' | 'data' | 'execution' | 'retrieval' }): Promise<void> {
    await vscode.commands.executeCommand('orbit.chat.focus').then(undefined, () => undefined);
    this.view?.show(true);
    if (options?.tab) {
      this.bridge.broadcast({ type: 'openSettings', tab: options.tab });
    }
  }

  async focusComposer(): Promise<void> {
    await this.show();
    this.bridge.broadcast({ type: 'focusComposer' });
  }

  async openModelPicker(): Promise<void> {
    await this.show();
    this.bridge.broadcast({ type: 'openModelPicker' });
  }
}

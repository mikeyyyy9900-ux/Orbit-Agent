/* Local activation smoke test: load the built extension with a stubbed vscode module. */
const Module = require('node:module');
const path = require('node:path');

const disposable = { dispose() {} };
const vscodeStub = {
  window: {
    registerWebviewViewProvider: () => disposable,
    showTextDocument: async () => undefined,
    showWarningMessage: async () => undefined,
    showInformationMessage: async () => undefined,
    showSaveDialog: async () => undefined,
    showOpenDialog: async () => undefined,
    createWebviewPanel: () => ({
      webview: { options: {}, html: '', asWebviewUri: (u) => u, cspSource: 'vscode-resource:', postMessage: async () => true, onDidReceiveMessage: () => disposable },
      reveal: () => undefined,
      onDidDispose: () => disposable,
      dispose: () => undefined,
    }),
  },
  workspace: {
    isTrusted: true,
    workspaceFolders: undefined,
    name: undefined,
    getConfiguration: () => ({ get: (_k, fallback) => fallback }),
    onDidChangeWorkspaceFolders: () => disposable,
    onDidGrantWorkspaceTrust: () => disposable,
    onDidChangeConfiguration: () => disposable,
  },
  commands: { registerCommand: () => disposable, executeCommand: async () => undefined },
  env: { clipboard: { writeText: async () => undefined }, openExternal: async () => true, remoteName: undefined },
  Uri: {
    file: (value) => ({ fsPath: value, toString: () => value }),
    parse: (value) => ({ toString: () => value }),
    joinPath: (_base, ...parts) => ({ fsPath: parts.join('/'), toString: () => parts.join('/') }),
  },
  ViewColumn: { Active: -1 },
  DiagnosticSeverity: { Error: 0, Warning: 1, Information: 2, Hint: 3 },
  languages: { getDiagnostics: () => [] },
};

const originalLoad = Module._load;
Module._load = function (request, parent, isMain) {
  if (request === 'vscode') return vscodeStub;
  return originalLoad.call(this, request, parent, isMain);
};

const extensionPath = path.resolve(__dirname, '..', 'dist', 'extension.js');
console.log('[smoke] requiring', extensionPath);
try {
  const extension = require(extensionPath);
  console.log('[smoke] loaded. exports:', Object.keys(extension));
  const store = new Map();
  const context = {
    subscriptions: [],
    extensionUri: { fsPath: path.resolve(__dirname, '..'), toString: () => 'file:///extension' },
    extension: { packageJSON: { version: '0.1.0' } },
    globalState: {
      get: (key, fallback) => (store.has(key) ? store.get(key) : fallback),
      update: async (key, value) => { store.set(key, value); },
    },
    secrets: {
      get: async () => undefined,
      store: async () => undefined,
      delete: async () => undefined,
    },
  };
  Promise.resolve(extension.activate(context))
    .then(() => console.log('[smoke] activate() succeeded'))
    .catch((error) => { console.error('[smoke] activate() FAILED:', error); process.exitCode = 1; });
} catch (error) {
  console.error('[smoke] require FAILED:', error);
  process.exitCode = 1;
}

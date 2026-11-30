/** Minimal VS Code API stub so pure modules can be imported under Vitest. */
export const workspace = {
  isTrusted: true,
  workspaceFolders: [] as unknown[],
  getConfiguration: () => ({ get: (_key: string, fallback?: unknown) => fallback }),
  findFiles: async () => [],
  asRelativePath: (value: unknown) => String(value),
  getWorkspaceFolder: (_uri: unknown) => (workspace.workspaceFolders?.[0] ?? undefined),
  onDidChangeWorkspaceFolders: () => ({ dispose: () => undefined }),
  onDidGrantWorkspaceTrust: () => ({ dispose: () => undefined }),
  onDidChangeConfiguration: () => ({ dispose: () => undefined }),
};

export const commands = {
  executeCommand: async () => undefined,
  registerCommand: () => ({ dispose: () => undefined }),
};

export const window = {
  showTextDocument: async () => undefined,
  showWarningMessage: async () => undefined,
  showInformationMessage: async () => undefined,
  showSaveDialog: async () => undefined,
  showOpenDialog: async () => undefined,
  createWebviewPanel: () => ({
    webview: { options: {}, html: '', postMessage: async () => true, onDidReceiveMessage: () => ({ dispose: () => undefined }) },
    iconPath: undefined,
    reveal: () => undefined,
    onDidDispose: () => ({ dispose: () => undefined }),
    dispose: () => undefined,
  }),
  registerWebviewViewProvider: () => ({ dispose: () => undefined }),
};

export const env = {
  clipboard: { writeText: async () => undefined },
  openExternal: async () => true,
  remoteName: undefined,
};

function pathOf(value: unknown): string {
  if (typeof value === 'string') return value;
  if (value && typeof value === 'object') {
    const candidate = value as { fsPath?: string; path?: string };
    return candidate.fsPath ?? candidate.path ?? '';
  }
  return '';
}

export const Uri = {
  file: (value: string) => ({ fsPath: value, path: value, scheme: 'file', toString: () => value }),
  parse: (value: string) => ({ scheme: 'https', fsPath: value, path: value, toString: () => value }),
  // Real Uri.joinPath appends each segment to the base; the stub must too, or
  // two-step joins silently lose the prefix and readers hit the wrong path.
  joinPath: (base: unknown, ...parts: string[]) => {
    const joined = [pathOf(base).replace(/[\\/]+$/, ''), ...parts.filter(Boolean)].filter(Boolean).join('/');
    return { fsPath: joined, path: joined, scheme: 'file', toString: () => joined };
  },
};

export enum DiagnosticSeverity {
  Error = 0,
  Warning = 1,
  Information = 2,
  Hint = 3,
}

export const languages = {
  getDiagnostics: () => [],
};

export const ViewColumn = { Active: -1 };

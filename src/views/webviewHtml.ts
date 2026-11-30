import * as crypto from 'node:crypto';
import * as fs from 'node:fs/promises';
import * as path from 'node:path';
import * as vscode from 'vscode';

export async function getWebviewHtml(webview: vscode.Webview, extensionUri: vscode.Uri): Promise<string> {
  const distRoot = vscode.Uri.joinPath(extensionUri, 'dist', 'webview');
  const indexPath = vscode.Uri.joinPath(distRoot, 'index.html');
  let html: string;
  try {
    html = await fs.readFile(indexPath.fsPath, 'utf8');
  } catch {
    return missingBuildHtml(webview);
  }

  const nonce = crypto.randomBytes(16).toString('hex');
  const baseUri = webview.asWebviewUri(distRoot).toString().replace(/\/?$/, '/');
  html = html.replace(
    /(src|href)="(\.?\/?assets\/[^"]+)"/g,
    (_match, attribute: string, assetPath: string) => {
      const clean = assetPath.replace(/^\.?\//, '').replace(/^\/+/, '');
      const assetUri = webview.asWebviewUri(vscode.Uri.joinPath(distRoot, ...clean.split('/'))).toString();
      return `${attribute}="${assetUri}"`;
    },
  );
  html = html.replace(/<script(?![^>]*\bnonce=)/g, `<script nonce="${nonce}"`);
  html = html.replace(/<head>/i, `<head>
    <meta charset="UTF-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1.0" />
    <meta name="color-scheme" content="dark light" />
    <meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src ${webview.cspSource} data: https:; style-src ${webview.cspSource} 'unsafe-inline'; font-src ${webview.cspSource}; script-src 'nonce-${nonce}' ${webview.cspSource}; connect-src 'none'; media-src ${webview.cspSource} data:; worker-src 'none';" />
    <base href="${baseUri}" />
    ${startupWatchdog(nonce)}`);
  return html;
}

/**
 * Runs before the bundle, so it can still see the failures that leave the panel
 * blank: a chunk that 404s, a script the CSP refuses, or an exception thrown
 * before React ever mounts. If the app has not painted after five seconds, the
 * captured reason is shown instead of an empty panel.
 */
function startupWatchdog(nonce: string): string {
  const body = [
    '(function () {',
    '  var errors = [];',
    '  function record(message) { if (errors.length < 5 && message) errors.push(String(message)); }',
    '  window.__orbitBoot = { mounted: false, record: record };',
    "  window.addEventListener('error', function (event) {",
    '    var target = event.target;',
    "    if (target && target.tagName) { record('Failed to load ' + String(target.tagName).toLowerCase() + ': ' + (target.src || target.href || 'unknown')); return; }",
    "    record((event.message || 'script error') + ' @ ' + (event.filename || '') + ':' + (event.lineno || 0));",
    '  }, true);',
    "  window.addEventListener('unhandledrejection', function (event) {",
    '    var reason = event.reason;',
    "    record('Unhandled promise: ' + ((reason && reason.message) || String(reason)));",
    '  });',
    '  window.setTimeout(function () {',
    '    if (window.__orbitBoot.mounted) return;',
    "    var root = document.getElementById('root');",
    '    if (!root || root.childElementCount > 0) return;',
    "    var box = document.createElement('div');",
    "    box.setAttribute('style', 'padding:16px;font-family:monospace;font-size:12px;line-height:1.6;white-space:pre-wrap;color:#f14c4c');",
    "    box.textContent = 'Orbit UI failed to start.\\n\\n' + (errors.length",
    "      ? errors.join('\\n')",
    "      : 'No JavaScript error was captured - the bundle never executed (assets missing or blocked).');",
    '    root.appendChild(box);',
    '  }, 5000);',
    '})();',
  ].join('\n');
  return `<script nonce="${nonce}">${body}</script>`;
}

function missingBuildHtml(webview: vscode.Webview): string {
  const nonce = crypto.randomBytes(16).toString('hex');
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; script-src 'nonce-${nonce}';" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <style>
    body { font-family: var(--vscode-font-family); color: var(--vscode-foreground); background: var(--vscode-sideBar-background); padding: 24px; line-height: 1.5; }
    code { background: var(--vscode-textCodeBlock-background); padding: 2px 6px; border-radius: 4px; }
    h1 { font-size: 18px; font-weight: 600; }
    p { color: var(--vscode-descriptionForeground); }
  </style>
</head>
<body>
  <h1>Orbit Agent is not built yet</h1>
  <p>Run <code>npm install</code> and <code>npm run build</code> in the extension folder, then reload the window.</p>
  <p>The extension host is running; only the webview assets are missing.</p>
</body>
</html>`;
}

export function assetRoots(extensionUri: vscode.Uri): vscode.Uri[] {
  return [
    vscode.Uri.joinPath(extensionUri, 'dist', 'webview'),
    vscode.Uri.joinPath(extensionUri, 'media'),
  ];
}

export function safeJoin(root: string, candidate: string): string {
  const resolved = path.resolve(root, candidate);
  if (!resolved.startsWith(path.resolve(root))) return root;
  return resolved;
}

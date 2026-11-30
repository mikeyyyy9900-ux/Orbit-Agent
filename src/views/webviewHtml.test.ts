import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import * as path from 'node:path';
import { describe, expect, it } from 'vitest';
import { getWebviewHtml } from './webviewHtml';

/** A Vite-shaped built webview folder, so the test does not depend on dist/. */
function fixtureExtension(): { uri: never; dir: string } {
  const dir = mkdtempSync(path.join(tmpdir(), 'orbit-ext-'));
  const webviewDir = path.join(dir, 'dist', 'webview');
  mkdirSync(path.join(webviewDir, 'assets'), { recursive: true });
  writeFileSync(
    path.join(webviewDir, 'index.html'),
    [
      '<!doctype html>',
      '<html lang="en">',
      '  <head>',
      '    <title>Orbit Agent</title>',
      '    <script type="module" crossorigin src="./assets/index-abc123.js"></script>',
      '    <link rel="stylesheet" crossorigin href="./assets/style-def456.css">',
      '  </head>',
      '  <body>',
      '    <div id="root"></div>',
      '  </body>',
      '</html>',
      '',
    ].join('\n'),
  );
  writeFileSync(path.join(webviewDir, 'assets', 'index-abc123.js'), 'console.log(1);');
  writeFileSync(path.join(webviewDir, 'assets', 'style-def456.css'), 'body{}');
  return { uri: { fsPath: dir, toString: () => `file://${dir}` } as never, dir };
}

/** Mirrors the real API: a webview URI rooted at the extension, not a concatenation. */
function makeWebview(root: string) {
  return {
    cspSource: 'vscode-webview://orbit',
    asWebviewUri: (uri: { fsPath: string }) => {
      const relative = path.relative(root, uri.fsPath).replace(/\\/g, '/');
      return { toString: () => `vscode-webview://orbit/${relative}` };
    },
  } as never;
}

describe('getWebviewHtml', () => {
  it('reads the built entry and rewrites asset URLs through the webview scheme', async () => {
    const { uri, dir } = fixtureExtension();
    const html = await getWebviewHtml(makeWebview(dir), uri);
    expect(html).toContain('<div id="root">');
    expect(html).toContain('vscode-webview://orbit/dist/webview/assets/index-abc123.js');
    expect(html).toContain('vscode-webview://orbit/dist/webview/assets/style-def456.css');
  });

  it('nonces every script tag', async () => {
    const { uri, dir } = fixtureExtension();
    const html = await getWebviewHtml(makeWebview(dir), uri);
    const scripts = html.match(/<script[^>]*>/g) ?? [];
    expect(scripts.length).toBeGreaterThan(0);
    for (const tag of scripts) expect(tag).toMatch(/nonce="[0-9a-f]+"/);
  });

  /**
   * A blank panel with no console open is the worst possible failure mode for a
   * webview, and the causes (missing chunk, blocked script, throw before mount)
   * all happen before React can report anything. The bootstrap runs first,
   * captures whatever went wrong, and paints it if the app never mounted.
   */
  it('installs a startup watchdog that reports why the UI never mounted', async () => {
    const { uri, dir } = fixtureExtension();
    const html = await getWebviewHtml(makeWebview(dir), uri);
    expect(html).toContain('unhandledrejection');
    expect(html).toContain('Orbit UI failed to start');
    expect(html).toContain('assets missing or blocked');
    const nonce = /nonce="([0-9a-f]+)"/.exec(html)?.[1] ?? '';
    expect(nonce.length).toBeGreaterThan(0);
    expect(html, 'the watchdog must be an inline script carrying the page nonce').toContain(
      `<script nonce="${nonce}">(function () {`,
    );
  });

  it('tells the user to build when the assets are absent', async () => {
    const dir = mkdtempSync(path.join(tmpdir(), 'orbit-empty-'));
    const html = await getWebviewHtml(makeWebview(dir), { fsPath: dir, toString: () => `file://${dir}` } as never);
    expect(html).toContain('not built yet');
  });
});

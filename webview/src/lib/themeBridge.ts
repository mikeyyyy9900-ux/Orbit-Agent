/**
 * VS Code marks the webview theme with classes on <body>, but the vendored
 * agent-elements components read a `dark` class on <html>: agent-ui.css scopes
 * its dark tokens to `.dark`, and EditToolDiffCard decides which diff theme to
 * hand @pierre/diffs by looking for `dark` on the document element. Without
 * this bridge every component renders with upstream's light defaults inside a
 * dark editor.
 *
 * syncTheme runs at module scope in the entry file, so every step degrades to
 * "no theme class set" rather than throwing: an exception here would take the
 * whole webview down, not just the colours.
 */

const LIGHT = new Set(['vscode-light', 'vscode-high-contrast-light']);
const DARK = new Set(['vscode-dark', 'vscode-high-contrast']);

export function isDarkTheme(classes: Iterable<string>): boolean {
  const names = [...classes];
  // A light variant always wins: VS Code can leave a stale base class behind
  // when it switches between high-contrast and high-contrast-light.
  if (names.some((name) => LIGHT.has(name))) return false;
  return names.some((name) => DARK.has(name));
}

function classNamesOf(element: unknown): string[] {
  const list = (element as { classList?: unknown } | null | undefined)?.classList;
  if (!list || typeof list !== 'object') return [];
  try {
    return [...(list as Iterable<string>)].filter((name) => typeof name === 'string');
  } catch {
    return [];
  }
}

function toggleClass(element: unknown, name: string, on: boolean): void {
  const list = (element as { classList?: { toggle?: (value: string, force: boolean) => unknown } } | null | undefined)?.classList;
  if (list && typeof list.toggle === 'function') list.toggle(name, on);
}

export function syncTheme(target: Document): void {
  const body = (target as unknown as { body?: unknown }).body;
  let dark = false;
  try {
    dark = isDarkTheme(classNamesOf(body));
  } catch {
    dark = false;
  }
  toggleClass(target?.documentElement, 'dark', dark);
  toggleClass(target?.documentElement, 'light', !dark);
}

export function watchTheme(target: Document): () => void {
  syncTheme(target);
  const body = (target as unknown as { body?: unknown }).body;
  if (!body || typeof MutationObserver === 'undefined') return () => undefined;
  const observer = new MutationObserver(() => syncTheme(target));
  try {
    observer.observe(body as Node, { attributes: true, attributeFilter: ['class'] });
  } catch {
    return () => undefined;
  }
  return () => observer.disconnect();
}

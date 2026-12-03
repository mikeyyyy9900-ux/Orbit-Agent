/**
 * Escape untrusted text before inserting it into webview HTML.
 *
 * This deliberately does not parse HTML with a DOM: the callers render the
 * result as text or inside a quoted attribute, so escaping every HTML-significant
 * character is the complete operation and keeps the extension bundle free of
 * jsdom (whose dynamic `xhr-sync-worker.js` require breaks VS Code activation).
 */
export function webviewText(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

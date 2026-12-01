import { sanitize } from 'isomorphic-dompurify';

/** Escape all untrusted text before insertion into webview HTML. */
export function webviewText(value: unknown): string {
  const cleaned = sanitize(String(value ?? ''), { ALLOWED_TAGS: [], ALLOWED_ATTR: [] });
  return cleaned.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

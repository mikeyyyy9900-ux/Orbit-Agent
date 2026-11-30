import { describe, expect, it } from 'vitest';
import { isDarkTheme, syncTheme, watchTheme } from './themeBridge';

class TokenList extends Set<string> {
  toggle(name: string, force?: boolean): boolean {
    const on = force === undefined ? !this.has(name) : !!force;
    if (on) this.add(name);
    else this.delete(name);
    return on;
  }
}

type FakeDocument = { documentElement: { classList: TokenList }; body: unknown };

function fakeDocument(body: unknown, documentElementClasses: string[] = []): FakeDocument {
  return { documentElement: { classList: new TokenList(documentElementClasses) }, body };
}

describe('syncTheme', () => {
  /**
   * syncTheme runs at module scope in the webview entry. Anything it can throw
   * on takes the whole UI down with it, so a missing or class-less body has to
   * degrade rather than explode.
   */
  it('survives a body that is missing or has no classList', () => {
    expect(() => syncTheme(fakeDocument(null) as never)).not.toThrow();
    expect(() => syncTheme(fakeDocument({}) as never)).not.toThrow();
    expect(() => syncTheme(fakeDocument({ classList: 'not-a-token-list' }) as never)).not.toThrow();
  });

  it('marks the document element from the body classes', () => {
    const target = fakeDocument({ classList: new TokenList(['vscode-dark']) });
    syncTheme(target as never);
    expect(target.documentElement.classList.has('dark')).toBe(true);
  });

  it('does not install an observer when there is no body to watch', () => {
    expect(() => watchTheme(fakeDocument(null) as never)).not.toThrow();
  });
});

describe('isDarkTheme', () => {
  it('reads the VS Code body classes', () => {
    expect(isDarkTheme(['vscode-dark'])).toBe(true);
    expect(isDarkTheme(['vscode-light'])).toBe(false);
    expect(isDarkTheme(['vscode-high-contrast'])).toBe(true);
    expect(isDarkTheme(['vscode-high-contrast-light'])).toBe(false);
  });

  it('lets a light variant win over a stale base class', () => {
    expect(isDarkTheme(['vscode-high-contrast', 'vscode-high-contrast-light'])).toBe(false);
    expect(isDarkTheme(['vscode-dark', 'vscode-light'])).toBe(false);
  });

  it('defaults to light when VS Code has not marked the body', () => {
    expect(isDarkTheme([])).toBe(false);
    expect(isDarkTheme(['some-other-class'])).toBe(false);
  });
});

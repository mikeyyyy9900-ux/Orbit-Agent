import { describe, expect, it } from 'vitest';
import { chunkFile } from './chunker';

describe('symbol-aware chunking', () => {
  it('groups a small class and keeps adjacent functions as symbols', () => {
    const content = [
      'export class LedgerService {',
      '  authorize(input: string) {',
      '    if (!input) return false;',
      '    return true;',
      '  }',
      '',
      '  settle() {',
      '    return this.authorize("ok");',
      '  }',
      '}',
      '',
      'export function isEligibleForReversal(amount: number) {',
      '  return amount > 0;',
      '}',
    ].join('\n');
    const chunks = chunkFile('src/ledger.ts', content);
    const symbols = chunks.map((chunk) => chunk.symbol);
    expect(symbols).toContain('LedgerService');
    expect(symbols).toContain('isEligibleForReversal');
    expect(chunks.some((chunk) => chunk.content.includes('settle()'))).toBe(true);
    expect(chunks.every((chunk) => chunk.startLine >= 1 && chunk.endLine >= chunk.startLine)).toBe(true);
  });

  it('splits oversized classes into member chunks instead of losing methods', () => {
    const body = Array.from({ length: 14 }, (_, index) => `  method${index}() { return ${index}; }`);
    const content = ['export class HugeService {', ...body, '}'].join('\n');
    const chunks = chunkFile('src/huge.ts', content, { maxLines: 8, overlapLines: 2 });
    const symbols = chunks.map((chunk) => chunk.symbol).filter(Boolean);
    expect(symbols.some((symbol) => symbol?.startsWith('method'))).toBe(true);
    expect(chunks.every((chunk) => chunk.endLine - chunk.startLine + 1 <= 10)).toBe(true);
  });

  it('chunks markdown by heading with a heading symbol', () => {
    const content = [
      '# Retrieval',
      'Orbit combines lexical and dense ranking.',
      '',
      '## Security',
      'Only trusted workspaces are indexed.',
      'Sensitive files are excluded.',
      '',
      '## Configuration',
      'Use Settings > Retrieval.',
    ].join('\n');
    const chunks = chunkFile('docs/RAG.md', content);
    expect(chunks.map((chunk) => chunk.symbol)).toEqual(expect.arrayContaining(['Retrieval', 'Security', 'Configuration']));
    expect(chunks.some((chunk) => chunk.content.includes('lexical and dense'))).toBe(true);
  });

  it('uses indentation for Python blocks', () => {
    const content = [
      'class Billing:',
      '    def refund(self, amount):',
      '        if amount <= 0:',
      '            return False',
      '        return True',
      '',
      'def helper():',
      '    return 1',
    ].join('\n');
    const chunks = chunkFile('billing.py', content);
    expect(chunks.map((chunk) => chunk.symbol)).toEqual(expect.arrayContaining(['Billing', 'helper']));
    expect(chunks.find((chunk) => chunk.symbol === 'Billing')?.content).toContain('def refund');
  });
});

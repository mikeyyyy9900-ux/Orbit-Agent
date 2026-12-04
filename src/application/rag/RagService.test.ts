import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { RagService } from './RagService';
import type { EmbeddingClient, EmbeddingContext, RagSettings } from './types';

const roots: string[] = [];
const services: RagService[] = [];

afterEach(async () => {
  for (const service of services.splice(0)) service.dispose();
  await Promise.all(roots.splice(0).map((root) => fs.rm(root, { recursive: true, force: true })));
});

function settings(overrides: Partial<RagSettings> = {}): RagSettings {
  return {
    enabled: true,
    autoIndex: false,
    autoInject: true,
    respectGitignore: true,
    extraExcludes: [],
    maxFileBytes: 400_000,
    maxFiles: 2_000,
    maxChunkLines: 80,
    chunkOverlapLines: 8,
    topK: 8,
    candidateLimit: 60,
    tokenBudget: 1_800,
    embeddingBackend: 'none',
    embeddingModel: 'fake-embed',
    embeddingDimensions: 8,
    ...overrides,
  };
}

function fakeEmbedding(): EmbeddingContext {
  const client: EmbeddingClient = {
    backend: 'openai-compatible',
    model: 'fake-embed',
    dimensions: 8,
    async embed(texts: string[]) {
      return texts.map((text) => {
        const vector = new Array<number>(8).fill(0);
        if (/refund|reversal|eligible/i.test(text)) vector[0] = 1;
        if (/auth|token/i.test(text)) vector[1] = 1;
        if (/settle|payment/i.test(text)) vector[2] = 1;
        if (!vector.some((value) => value !== 0)) vector[7] = 1;
        return vector;
      });
    },
  };
  return { client, key: 'openai-compatible:fake-embed:8' };
}

function serviceFor(options: ConstructorParameters<typeof RagService>[0]): RagService {
  const service = new RagService(options);
  services.push(service);
  return service;
}

async function workspace(): Promise<string> {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'orbit-rag-service-'));
  roots.push(root);
  await fs.mkdir(path.join(root, 'src'), { recursive: true });
  await fs.mkdir(path.join(root, 'docs'), { recursive: true });
  await fs.mkdir(path.join(root, 'node_modules'), { recursive: true });
  await fs.writeFile(path.join(root, 'src', 'billing.ts'), [
    'export function isEligibleForReversal(amount: number) {',
    '  return amount > 0;',
    '}',
    '',
    'export function settleRefund(amount: number) {',
    '  return isEligibleForReversal(amount) ? amount : 0;',
    '}',
  ].join('\n'), 'utf8');
  await fs.writeFile(path.join(root, 'src', 'consumer.ts'), [
    'import { settleRefund } from "./billing";',
    '',
    'export function handleSettlement(amount: number) {',
    '  return settleRefund(amount);',
    '}',
  ].join('\n'), 'utf8');
  await fs.writeFile(path.join(root, 'docs', 'RAG.md'), '# Retrieval\n\nHybrid lexical and dense retrieval.\n', 'utf8');
  await fs.writeFile(path.join(root, '.env'), 'SUPER_SECRET_VALUE=do-not-index\n', 'utf8');
  await fs.writeFile(path.join(root, 'node_modules', 'hidden.ts'), 'export const hidden = "node_modules";\n', 'utf8');
  return root;
}

describe('RAG service', () => {
  it('indexes safely, retrieves hybrid evidence and renders bounded provenance', async () => {
    const root = await workspace();
    const service = serviceFor({
      root,
      storageRoot: path.join(root, '.orbit', 'rag'),
      settings: () => settings({ embeddingBackend: 'openai-compatible' }),
      resolveEmbedding: async () => fakeEmbedding(),
    });
    await service.reindex(true);
    const status = service.status();
    expect(status.files).toBeGreaterThanOrEqual(3);
    expect(status.chunks).toBeGreaterThan(0);
    expect(status.embeddedChunks).toBeGreaterThan(0);
    expect(status.semanticReady).toBe(true);

    const results = await service.search('reversal eligibility', { limit: 5, includeContent: true });
    expect(results.length).toBeGreaterThan(0);
    expect(results[0]?.path).toBe('src/billing.ts');
    expect(results.some((result) => result.sources.includes('semantic'))).toBe(true);

    const context = await service.retrieveForPrompt('refund reversal eligibility', { tokenBudget: 900 });
    expect(context.context).toContain('[RETRIEVED CODEBASE CONTEXT');
    expect(context.context).toContain('src/billing.ts');
    expect(context.context).toContain('[END RETRIEVED CODEBASE CONTEXT]');
    expect(context.context).not.toContain('SUPER_SECRET_VALUE');
    expect(context.tokens).toBeLessThanOrEqual(920);

    const secretResults = await service.search('SUPER_SECRET_VALUE');
    expect(secretResults.every((result) => !(result.content ?? '').includes('SUPER_SECRET_VALUE'))).toBe(true);
    expect(secretResults.some((result) => result.path === '.env')).toBe(false);
    expect(secretResults.some((result) => result.path.includes('node_modules'))).toBe(false);
    expect(status.files).toBe(3);
    service.dispose();
  });

  it('adds direct dependency context through the graph expansion hook', async () => {
    const root = await workspace();
    const service = serviceFor({
      root,
      storageRoot: path.join(root, '.orbit', 'rag'),
      settings: () => settings(),
      getRelatedFiles: (relative) => relative === 'src/billing.ts' ? ['src/consumer.ts'] : [],
    });
    await service.reindex(false);
    const results = await service.search('isEligibleForReversal', { limit: 8 });
    expect(results.some((result) => result.path === 'src/consumer.ts')).toBe(true);
    expect(results.some((result) => result.sources.includes('graph'))).toBe(true);
    service.dispose();
  });

  it('updates one file incrementally and removes deleted files', async () => {
    const root = await workspace();
    const service = serviceFor({
      root,
      storageRoot: path.join(root, '.orbit', 'rag'),
      settings: () => settings(),
    });
    await service.reindex(false);
    expect(await service.search('outstandingBalance')).toEqual([]);

    const billing = path.join(root, 'src', 'billing.ts');
    await fs.writeFile(billing, [
      'export function isEligibleForReversal(amount: number) { return amount > 0; }',
      'export function outstandingBalance(amount: number) { return amount; }',
    ].join('\n'), 'utf8');
    await service.updateFile(billing);
    const updated = await service.search('outstandingBalance', { limit: 3 });
    expect(updated[0]?.path).toBe('src/billing.ts');

    await fs.rm(billing);
    await service.removeFile(billing);
    expect(await service.search('outstandingBalance')).toEqual([]);
    service.dispose();
  });

  it('clears the index without touching workspace files', async () => {
    const root = await workspace();
    const service = serviceFor({
      root,
      storageRoot: path.join(root, '.orbit', 'rag'),
      settings: () => settings(),
    });
    await service.reindex(false);
    expect(service.status().chunks).toBeGreaterThan(0);
    await service.clear();
    expect(service.status().chunks).toBe(0);
    expect((await fs.stat(path.join(root, 'src', 'billing.ts'))).isFile()).toBe(true);
    service.dispose();
  });
});

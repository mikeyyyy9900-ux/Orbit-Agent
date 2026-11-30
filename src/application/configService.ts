import * as fs from 'node:fs/promises';
import * as vscode from 'vscode';
import {
  emptyConfig,
  type DiscoveryResult,
  type ModelDraft,
  type ModelTestResult,
  type OrbitConfig,
  type ProviderDraft,
  type ProviderTestResult,
  type PublicConfig,
  type PublicProvider,
} from '../shared/protocol';
import { OrbitError } from '../shared/errors';
import { parseImportedConfig } from '../shared/schemas';
import { ConfigStore } from '../storage/configStore';
import { ConversationStore } from '../storage/conversationStore';
import { SecretService } from '../security/secretService';
import { redactSecrets } from '../security/redaction';
import {
  discoverProviderModels,
  testModel,
  testProviderConnection,
  testToolCalling,
} from '../providers/connectionTester';
import { OpenAiChatCompletionsLlm } from '../providers/adapters/openaiChatCompletions/llm';
import type { LlmRequest } from '@google/adk';

export class ConfigService {
  constructor(
    private readonly context: vscode.ExtensionContext,
    private readonly store: ConfigStore,
    private readonly conversations: ConversationStore,
    private readonly secrets: SecretService,
  ) {}

  get config(): OrbitConfig {
    return this.store.load();
  }

  async getPublicConfig(): Promise<PublicConfig> {
    const config = this.store.load();
    const providers: PublicProvider[] = [];
    for (const provider of config.providers) {
      providers.push({
        ...provider,
        hasApiKey: await this.secrets.hasApiKey(provider),
        hasCustomHeaders: await this.secrets.hasHeaders(provider),
      });
    }
    return {
      providers,
      models: config.models,
      defaults: config.defaults,
      recentModelIds: config.recentModelIds,
    };
  }

  async saveProvider(draft: ProviderDraft): Promise<PublicConfig> {
    const config = this.store.load();
    const existing = draft.id ? config.providers.find((provider) => provider.id === draft.id) : undefined;
    const headerNames = draft.customHeaders
      ? draft.customHeaders.map((header) => header.name.trim()).filter(Boolean)
      : existing?.customHeaderNames ?? [];
    const { config: next, provider } = await this.store.upsertProvider(config, {
      id: draft.id,
      displayName: draft.displayName,
      providerType: draft.providerType,
      baseUrl: draft.baseUrl,
      authType: draft.authType,
      enabled: draft.enabled,
      customHeaderNames: headerNames,
    });
    if (draft.apiKey !== undefined) {
      await this.secrets.setApiKey(provider, draft.apiKey);
    }
    if (draft.customHeaders !== undefined) {
      // Values are never sent back to the webview. Blank values keep the
      // previously stored value for a header with the same name.
      const previous = await this.secrets.getHeaders(provider);
      const merged = draft.customHeaders
        .map((header) => ({
          name: header.name.trim(),
          value: header.value || previous[header.name.trim()] || '',
        }))
        .filter((header) => header.name && header.value);
      await this.secrets.setHeaders(provider, merged);
    }
    void next;
    return this.getPublicConfig();
  }

  async deleteProvider(providerId: string): Promise<PublicConfig> {
    const config = this.store.load();
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new OrbitError('missing-provider', 'Provider not found.');
    await this.store.deleteProvider(config, providerId);
    await this.secrets.deleteProviderSecrets(provider);
    return this.getPublicConfig();
  }

  async testProvider(providerId: string): Promise<ProviderTestResult> {
    const config = this.store.load();
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new OrbitError('missing-provider', 'Provider not found.');
    const apiKey = await this.secrets.getApiKey(provider);
    const headers = await this.secrets.getHeaders(provider);
    const result = await testProviderConnection(provider, { apiKey, headers });
    const providers = config.providers.map((item) =>
      item.id === provider.id
        ? {
            ...item,
            lastTest: {
              at: result.at,
              ok: result.ok,
              latencyMs: result.latencyMs,
              message: redactSecrets(result.message),
              category: result.category,
              protocol: item.protocol,
            },
            updatedAt: Date.now(),
          }
        : item,
    );
    await this.store.save({ ...config, providers });
    return result;
  }

  async discoverModels(providerId: string): Promise<DiscoveryResult> {
    const config = this.store.load();
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new OrbitError('missing-provider', 'Provider not found.');
    const apiKey = await this.secrets.getApiKey(provider);
    const headers = await this.secrets.getHeaders(provider);
    return discoverProviderModels(provider, { apiKey, headers });
  }

  async saveModel(draft: ModelDraft): Promise<PublicConfig> {
    const config = this.store.load();
    await this.store.upsertModel(config, {
      id: draft.id,
      providerId: draft.providerId,
      displayName: draft.displayName,
      remoteModelId: draft.remoteModelId,
      contextWindowTokens: draft.contextWindowTokens,
      maxOutputTokens: draft.maxOutputTokens,
      capabilities: draft.capabilities,
      enabled: draft.enabled,
      favourite: draft.favourite,
      pricing: draft.pricing,
    });
    return this.getPublicConfig();
  }

  async deleteModel(modelId: string): Promise<PublicConfig> {
    await this.store.deleteModel(this.store.load(), modelId);
    return this.getPublicConfig();
  }

  async cloneModel(modelId: string): Promise<PublicConfig> {
    await this.store.cloneModel(this.store.load(), modelId);
    return this.getPublicConfig();
  }

  async testModel(modelId: string, capability: 'text' | 'tools' = 'text'): Promise<ModelTestResult> {
    const config = this.store.load();
    const model = config.models.find((item) => item.id === modelId);
    if (!model) throw new OrbitError('missing-model', 'Model not found.');
    const provider = config.providers.find((item) => item.id === model.providerId);
    if (!provider) throw new OrbitError('missing-provider', 'The model has no provider.');
    const apiKey = await this.secrets.getApiKey(provider);
    const headers = await this.secrets.getHeaders(provider);
    const result =
      capability === 'tools'
        ? await testToolCalling(provider, model, { apiKey, headers })
        : await testModel(provider, model, { apiKey, headers });
    const models = config.models.map((item) =>
      item.id === model.id
        ? {
            ...item,
            lastTest: {
              at: result.at,
              ok: result.ok,
              latencyMs: result.latencyMs,
              message: redactSecrets(result.message),
              category: result.category,
              protocol: 'openai-chat-completions' as const,
              modelId: item.remoteModelId,
            },
            updatedAt: Date.now(),
          }
        : item,
    );
    await this.store.save({ ...config, models });
    return result;
  }

  async touchRecentModel(modelId: string): Promise<void> {
    const config = this.store.load();
    await this.store.touchRecentModel(config, modelId);
  }

  /**
   * One-off text completion on an explicit model. Used by the independent
   * reviewer; it never streams, never exposes tools, and never falls back to a
   * different model silently.
   */
  async completeText(
    modelId: string,
    prompt: string,
    maxOutputTokens = 900,
  ): Promise<{ ok: boolean; text: string; error?: string }> {
    const config = this.store.load();
    const model = config.models.find((item) => item.id === modelId);
    if (!model) return { ok: false, text: '', error: 'Reviewer model not found.' };
    if (!model.enabled) return { ok: false, text: '', error: 'Reviewer model is disabled.' };
    const provider = config.providers.find((item) => item.id === model.providerId);
    if (!provider || !provider.enabled) return { ok: false, text: '', error: 'Reviewer provider is unavailable.' };
    const apiKey = await this.secrets.getApiKey(provider);
    const headers = await this.secrets.getHeaders(provider);
    const llm = new OpenAiChatCompletionsLlm({ provider, model, apiKey, headers });
    const request: LlmRequest = {
      contents: [{ role: 'user', parts: [{ text: prompt }] }],
      config: {
        systemInstruction:
          'You are an independent, read-only code reviewer. Be strict and concise. Report correctness, security, regressions, and missing verification. Never claim to have run code or tests. End with SATISFIED or UNSATISFIED.',
        maxOutputTokens,
      },
      liveConnectConfig: {},
      toolsDict: {},
    };
    let text = '';
    try {
      for await (const response of llm.generateContentAsync(request, false)) {
        for (const part of response.content?.parts ?? []) {
          if (typeof part.text === 'string') text += part.text;
        }
      }
      return { ok: text.trim().length > 0, text: text.trim(), error: text.trim() ? undefined : 'Reviewer returned no text.' };
    } catch (error) {
      return { ok: false, text: '', error: redactSecrets(error instanceof Error ? error.message : String(error)) };
    }
  }

  async setDefaults(defaults: OrbitConfig['defaults']): Promise<PublicConfig> {
    const config = this.store.load();
    await this.store.setDefaults(config, defaults);
    return this.getPublicConfig();
  }

  async toggleFavourite(modelId: string): Promise<PublicConfig> {
    const config = this.store.load();
    await this.store.toggleFavourite(config, modelId);
    return this.getPublicConfig();
  }

  async setApprovalMode(mode: 'ask' | 'review' | 'trusted'): Promise<void> {
    await this.store.setApprovalMode(mode);
  }

  async exportConfig(): Promise<string | undefined> {
    const config = this.store.load();
    const target = await vscode.window.showSaveDialog({
      title: 'Export Orbit Agent configuration',
      defaultUri: vscode.Uri.joinPath(this.context.globalStorageUri, 'orbit-config.json'),
      filters: { JSON: ['json'] },
      saveLabel: 'Export metadata',
    });
    if (!target) return undefined;
    const payload = {
      schemaVersion: config.schemaVersion,
      exportedAt: new Date().toISOString(),
      note: 'Provider and model metadata only. API keys and custom header values are never exported.',
      providers: config.providers,
      models: config.models,
      defaults: config.defaults,
      recentModelIds: config.recentModelIds,
      createdAt: config.createdAt,
      updatedAt: config.updatedAt,
    };
    await fs.writeFile(target.fsPath, `${JSON.stringify(payload, null, 2)}\n`, 'utf8');
    return target.fsPath;
  }

  async importConfig(): Promise<{ imported: number; warnings: string[] } | undefined> {
    const picked = await vscode.window.showOpenDialog({
      title: 'Import Orbit Agent configuration',
      canSelectMany: false,
      filters: { JSON: ['json'] },
      openLabel: 'Import metadata',
    });
    if (!picked || picked.length === 0) return undefined;
    const text = await fs.readFile(picked[0].fsPath, 'utf8');
    let raw: unknown;
    try {
      raw = JSON.parse(text) as unknown;
    } catch (error) {
      throw new OrbitError('invalid-import', 'The selected file is not valid JSON.', String(error));
    }
    const { config: imported, warnings } = parseImportedConfig(raw);
    await this.store.importConfig(this.store.load(), imported);
    return { imported: imported.providers.length + imported.models.length, warnings };
  }

  async clearData(scope: 'conversations' | 'secrets' | 'all'): Promise<PublicConfig> {
    if (scope === 'conversations' || scope === 'all') {
      await this.conversations.clear();
    }
    if (scope === 'secrets' || scope === 'all') {
      const config = this.store.load();
      for (const provider of config.providers) {
        await this.secrets.deleteProviderSecrets(provider);
      }
    }
    if (scope === 'all') {
      const config = this.store.load();
      const empty = emptyConfig();
      empty.createdAt = config.createdAt;
      await this.store.save(empty);
      await this.store.setApprovalMode('ask');
    }
    return this.getPublicConfig();
  }

  async getAuth(providerId: string): Promise<{ apiKey?: string; headers: Record<string, string> }> {
    const config = this.store.load();
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new OrbitError('missing-provider', 'Provider not found.');
    return {
      apiKey: await this.secrets.getApiKey(provider),
      headers: await this.secrets.getHeaders(provider),
    };
  }

  getApprovalMode(): 'ask' | 'review' | 'trusted' {
    return this.store.getApprovalMode();
  }
}

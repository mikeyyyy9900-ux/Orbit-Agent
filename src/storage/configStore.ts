import * as crypto from 'node:crypto';
import type * as vscode from 'vscode';
import {
  CONFIG_SCHEMA_VERSION,
  emptyConfig,
  type ApprovalMode,
  type Capabilities,
  type ModelDefinition,
  type ModeDefaults,
  type OrbitConfig,
  type ProviderProfile,
  type ProviderType,
} from '../shared/protocol';
import { migrateConfig, validateModel, validateProvider } from '../shared/schemas';
import { OrbitError } from '../shared/errors';

const CONFIG_KEY = 'orbit.config.v1';
const APPROVAL_KEY = 'orbit.approvalMode';

export function newId(prefix: string): string {
  return `${prefix}-${crypto.randomBytes(6).toString('hex')}`;
}

export class ConfigStore {
  constructor(private readonly state: vscode.Memento) {}

  load(): OrbitConfig {
    const raw = this.state.get<unknown>(CONFIG_KEY);
    if (!raw) return emptyConfig();
    try {
      const config = migrateConfig(raw);
      // Older discovery inferred "unsupported" from metadata that merely
      // omitted a capability. Those models could never run in Agent mode.
      // Treat that specific case as unknown so tools are offered again.
      for (const model of config.models) {
        if (model.metadataSource !== 'provider-discovery') continue;
        if (model.capabilities.toolCalling === 'unsupported' || model.capabilities.streaming === 'unsupported') {
          model.capabilities = {
            ...model.capabilities,
            ...(model.capabilities.toolCalling === 'unsupported' ? { toolCalling: 'unknown' as const } : {}),
            ...(model.capabilities.streaming === 'unsupported' ? { streaming: 'unknown' as const } : {}),
          };
        }
      }
      return config;
    } catch (error) {
      // Preserve the previous configuration for recovery and start from an
      // empty catalogue rather than silently corrupting user data.
      void this.state.update(`${CONFIG_KEY}.failedBackup`, raw);
      const detail = error instanceof Error ? error.message : String(error);
      console.error('[Orbit] Failed to load configuration; a backup was preserved.', detail);
      return emptyConfig();
    }
  }

  async save(config: OrbitConfig): Promise<OrbitConfig> {
    const next: OrbitConfig = {
      ...config,
      schemaVersion: CONFIG_SCHEMA_VERSION,
      updatedAt: Date.now(),
    };
    await this.state.update(CONFIG_KEY, next);
    return next;
  }

  getApprovalMode(): ApprovalMode {
    const value = this.state.get<string>(APPROVAL_KEY);
    return value === 'review' || value === 'trusted' ? value : 'ask';
  }

  async setApprovalMode(mode: ApprovalMode): Promise<void> {
    await this.state.update(APPROVAL_KEY, mode);
  }

  async upsertProvider(
    config: OrbitConfig,
    draft: {
      id?: string;
      displayName: string;
      providerType: ProviderType;
      baseUrl: string;
      authType: ProviderProfile['authType'];
      enabled: boolean;
      customHeaderNames: string[];
    },
  ): Promise<{ config: OrbitConfig; provider: ProviderProfile }> {
    const now = Date.now();
    const existing = draft.id ? config.providers.find((provider) => provider.id === draft.id) : undefined;
    const id = existing?.id ?? newId('provider');
    const provider: ProviderProfile = {
      id,
      displayName: draft.displayName.trim(),
      providerType: draft.providerType,
      protocol: 'openai-chat-completions',
      baseUrl: draft.baseUrl.trim().replace(/\/+$/, ''),
      authType: draft.authType,
      secretRef: existing?.secretRef ?? `orbit.provider.${id}.apiKey`,
      customHeaderNames: draft.customHeaderNames,
      enabled: draft.enabled,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastTest: existing?.lastTest,
    };
    const errors = validateProvider(provider);
    if (errors.length > 0) throw new OrbitError('invalid-provider', errors.join('\n'));
    const providers = existing
      ? config.providers.map((item) => (item.id === provider.id ? provider : item))
      : [...config.providers, provider];
    const next = await this.save({ ...config, providers });
    return { config: next, provider };
  }

  async deleteProvider(config: OrbitConfig, providerId: string): Promise<OrbitConfig> {
    const provider = config.providers.find((item) => item.id === providerId);
    if (!provider) throw new OrbitError('missing-provider', 'Provider not found.');
    const providers = config.providers.filter((item) => item.id !== providerId);
    const removedModels = config.models.filter((model) => model.providerId === providerId).map((model) => model.id);
    const models = config.models.filter((model) => model.providerId !== providerId);
    const defaults: ModeDefaults = { ...config.defaults };
    for (const key of ['askModelId', 'planModelId', 'agentModelId'] as const) {
      if (defaults[key] && removedModels.includes(defaults[key]!)) delete defaults[key];
    }
    return this.save({
      ...config,
      providers,
      models,
      defaults,
      recentModelIds: config.recentModelIds.filter((id) => !removedModels.includes(id)),
    });
  }

  async upsertModel(
    config: OrbitConfig,
    draft: {
      id?: string;
      providerId: string;
      displayName: string;
      remoteModelId: string;
      contextWindowTokens: number;
      maxOutputTokens: number;
      capabilities: Capabilities;
      enabled: boolean;
      favourite: boolean;
      pricing?: ModelDefinition['pricing'];
    },
  ): Promise<{ config: OrbitConfig; model: ModelDefinition }> {
    if (!config.providers.some((provider) => provider.id === draft.providerId)) {
      throw new OrbitError('missing-provider', 'Select a provider for this model.');
    }
    const now = Date.now();
    const existing = draft.id ? config.models.find((model) => model.id === draft.id) : undefined;
    const model: ModelDefinition = {
      id: existing?.id ?? newId('model'),
      providerId: draft.providerId,
      displayName: draft.displayName.trim(),
      remoteModelId: draft.remoteModelId.trim(),
      contextWindowTokens: Math.round(draft.contextWindowTokens),
      maxOutputTokens: Math.round(draft.maxOutputTokens),
      maxInputTokens: Math.max(
        512,
        Math.round(draft.contextWindowTokens - draft.maxOutputTokens - draft.contextWindowTokens * 0.15),
      ),
      capabilities: draft.capabilities,
      pricing: draft.pricing ?? existing?.pricing,
      enabled: draft.enabled,
      favourite: draft.favourite,
      metadataSource: existing?.metadataSource ?? 'manual',
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
      lastTest: existing?.lastTest,
    };
    const errors = validateModel(model);
    if (errors.length > 0) throw new OrbitError('invalid-model', errors.join('\n'));
    const models = existing
      ? config.models.map((item) => (item.id === model.id ? model : item))
      : [...config.models, model];
    const next = await this.save({ ...config, models });
    return { config: next, model };
  }

  async deleteModel(config: OrbitConfig, modelId: string): Promise<OrbitConfig> {
    const models = config.models.filter((model) => model.id !== modelId);
    if (models.length === config.models.length) throw new OrbitError('missing-model', 'Model not found.');
    const defaults: ModeDefaults = { ...config.defaults };
    for (const key of ['askModelId', 'planModelId', 'agentModelId'] as const) {
      if (defaults[key] === modelId) delete defaults[key];
    }
    return this.save({
      ...config,
      models,
      defaults,
      recentModelIds: config.recentModelIds.filter((id) => id !== modelId),
    });
  }

  async cloneModel(config: OrbitConfig, modelId: string): Promise<{ config: OrbitConfig; model: ModelDefinition }> {
    const source = config.models.find((model) => model.id === modelId);
    if (!source) throw new OrbitError('missing-model', 'Model not found.');
    const now = Date.now();
    const clone: ModelDefinition = {
      ...source,
      id: newId('model'),
      displayName: `${source.displayName} (copy)`,
      favourite: false,
      metadataSource: 'manual',
      createdAt: now,
      updatedAt: now,
      lastTest: undefined,
    };
    return { config: await this.save({ ...config, models: [...config.models, clone] }), model: clone };
  }

  async setDefaults(config: OrbitConfig, defaults: ModeDefaults): Promise<OrbitConfig> {
    return this.save({ ...config, defaults });
  }

  async touchRecentModel(config: OrbitConfig, modelId: string): Promise<OrbitConfig> {
    const recent = [modelId, ...config.recentModelIds.filter((id) => id !== modelId)].slice(0, 8);
    return this.save({ ...config, recentModelIds: recent });
  }

  async toggleFavourite(config: OrbitConfig, modelId: string): Promise<OrbitConfig> {
    const models = config.models.map((model) =>
      model.id === modelId ? { ...model, favourite: !model.favourite, updatedAt: Date.now() } : model,
    );
    return this.save({ ...config, models });
  }

  async importConfig(config: OrbitConfig, imported: OrbitConfig): Promise<OrbitConfig> {
    const providers = [...config.providers];
    for (const provider of imported.providers) {
      const index = providers.findIndex((item) => item.id === provider.id);
      if (index >= 0) providers[index] = { ...providers[index], ...provider, secretRef: providers[index].secretRef };
      else providers.push(provider);
    }
    const models = [...config.models];
    for (const model of imported.models) {
      if (!providers.some((provider) => provider.id === model.providerId)) continue;
      const index = models.findIndex((item) => item.id === model.id);
      if (index >= 0) models[index] = { ...models[index], ...model };
      else models.push(model);
    }
    const modelIds = new Set(models.map((model) => model.id));
    const defaults: ModeDefaults = { ...config.defaults };
    for (const key of ['askModelId', 'planModelId', 'agentModelId'] as const) {
      const candidate = imported.defaults[key];
      if (candidate && modelIds.has(candidate)) defaults[key] = candidate;
    }
    return this.save({ ...config, providers, models, defaults });
  }
}

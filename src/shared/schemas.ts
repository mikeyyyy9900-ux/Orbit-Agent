import { z } from 'zod';
import {
  CAPABILITY_KEYS,
  CONFIG_SCHEMA_VERSION,
  type Capabilities,
  type ModelDefinition,
  type OrbitConfig,
  type ProviderProfile,
} from './protocol';
import { OrbitError } from './errors';

const triState = z.enum(['supported', 'unsupported', 'unknown']);
const capabilityShape = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, triState])) as Record<
  string,
  typeof triState
>;

export const capabilitiesSchema = z.object(capabilityShape);

export const providerProfileSchema = z
  .object({
    id: z.string().min(1),
    displayName: z.string().min(1).max(120),
    providerType: z.enum(['openrouter', 'nvidia', 'openai', 'custom', 'self-hosted']),
    protocol: z.literal('openai-chat-completions'),
    baseUrl: z.string().min(1),
    authType: z.enum(['bearer', 'api-key-header', 'none']),
    secretRef: z.string().min(1),
    customHeaderNames: z.array(z.string()).default([]),
    enabled: z.boolean(),
    createdAt: z.number(),
    updatedAt: z.number(),
    lastTest: z
      .object({
        at: z.number(),
        ok: z.boolean(),
        latencyMs: z.number().optional(),
        message: z.string().optional(),
        category: z.string().optional(),
        protocol: z.literal('openai-chat-completions').optional(),
        modelId: z.string().optional(),
      })
      .optional(),
    caching: z
      .object({
        support: triState.optional(),
        strategy: z.enum(['automatic-prefix', 'explicit', 'none', 'unknown']).optional(),
        includeStreamUsage: z.boolean().optional(),
        promptCacheKey: z.boolean().optional(),
        minCacheableTokens: z.number().int().nonnegative().optional(),
        ttlSeconds: z.number().int().nonnegative().optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    let parsed: URL;
    try {
      parsed = new URL(value.baseUrl);
    } catch {
      ctx.addIssue({ code: 'custom', message: 'Base URL must be a valid absolute URL.', path: ['baseUrl'] });
      return;
    }
    if (!['https:', 'http:'].includes(parsed.protocol)) {
      ctx.addIssue({ code: 'custom', message: 'Base URL must use http or https.', path: ['baseUrl'] });
    }
    const local = ['localhost', '127.0.0.1', '::1', '0.0.0.0'].includes(parsed.hostname) || isPrivateHost(parsed.hostname);
    if (parsed.protocol === 'http:' && !local) {
      ctx.addIssue({
        code: 'custom',
        message: 'Use HTTPS for public endpoints. HTTP is only allowed for local or private-network endpoints.',
        path: ['baseUrl'],
      });
    }
    if (!value.secretRef.startsWith('orbit.provider.') || !value.secretRef.endsWith('.apiKey')) {
      ctx.addIssue({ code: 'custom', message: 'Invalid secret reference.', path: ['secretRef'] });
    }
  });

export const modelDefinitionSchema = z
  .object({
    id: z.string().min(1),
    providerId: z.string().min(1),
    displayName: z.string().min(1).max(160),
    remoteModelId: z.string().min(1).max(300),
    contextWindowTokens: z.number().int().positive(),
    maxOutputTokens: z.number().int().positive(),
    maxInputTokens: z.number().int().positive().optional(),
    capabilities: capabilitiesSchema,
    rateLimits: z
      .object({
        rpm: z.number().positive().optional(),
        tpm: z.number().positive().optional(),
        dailyRequests: z.number().positive().optional(),
        dailyTokens: z.number().positive().optional(),
      })
      .optional(),
    pricing: z
      .object({
        inputPerMillion: z.number().nonnegative().optional(),
        outputPerMillion: z.number().nonnegative().optional(),
        cachedInputPerMillion: z.number().nonnegative().optional(),
        currency: z.string().optional(),
      })
      .optional(),
    enabled: z.boolean(),
    favourite: z.boolean(),
    metadataSource: z.enum(['manual', 'provider-discovery', 'verified-test']),
    promptCaching: triState.optional(),
    createdAt: z.number(),
    updatedAt: z.number(),
    lastTest: z
      .object({
        at: z.number(),
        ok: z.boolean(),
        latencyMs: z.number().optional(),
        message: z.string().optional(),
        category: z.string().optional(),
        protocol: z.literal('openai-chat-completions').optional(),
        modelId: z.string().optional(),
      })
      .optional(),
  })
  .superRefine((value, ctx) => {
    if (value.maxOutputTokens > value.contextWindowTokens) {
      ctx.addIssue({
        code: 'custom',
        message: 'Maximum output tokens cannot exceed the context window.',
        path: ['maxOutputTokens'],
      });
    }
    if (value.contextWindowTokens < 256) {
      ctx.addIssue({ code: 'custom', message: 'Context window must be at least 256 tokens.', path: ['contextWindowTokens'] });
    }
    if (value.maxOutputTokens < 16) {
      ctx.addIssue({ code: 'custom', message: 'Maximum output must be at least 16 tokens.', path: ['maxOutputTokens'] });
    }
  });

export const orbitConfigSchema = z
  .object({
    schemaVersion: z.number().int().positive(),
    providers: z.array(providerProfileSchema),
    models: z.array(modelDefinitionSchema),
    defaults: z.object({
      askModelId: z.string().optional(),
      planModelId: z.string().optional(),
      agentModelId: z.string().optional(),
    }),
    recentModelIds: z.array(z.string()).default([]),
    createdAt: z.number(),
    updatedAt: z.number(),
  })
  .superRefine((value, ctx) => {
    const providerIds = new Set(value.providers.map((p) => p.id));
    const modelIds = new Set(value.models.map((m) => m.id));
    if (providerIds.size !== value.providers.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate provider IDs.', path: ['providers'] });
    }
    if (modelIds.size !== value.models.length) {
      ctx.addIssue({ code: 'custom', message: 'Duplicate model IDs.', path: ['models'] });
    }
    for (const model of value.models) {
      if (!providerIds.has(model.providerId)) {
        ctx.addIssue({
          code: 'custom',
          message: `Model "${model.displayName}" references a missing provider.`,
          path: ['models'],
        });
      }
    }
    for (const [key, modelId] of Object.entries(value.defaults)) {
      if (modelId && !modelIds.has(modelId)) {
        ctx.addIssue({ code: 'custom', message: `Default ${key} references a missing model.`, path: ['defaults'] });
      }
    }
  });

export function isPrivateHost(hostname: string): boolean {
  const host = hostname.toLowerCase();
  if (host.endsWith('.local') || host.endsWith('.internal')) return true;
  if (/^10\.\d+\.\d+\.\d+$/.test(host)) return true;
  if (/^192\.168\.\d+\.\d+$/.test(host)) return true;
  if (/^172\.(1[6-9]|2\d|3[01])\.\d+\.\d+$/.test(host)) return true;
  if (/^169\.254\.\d+\.\d+$/.test(host)) return true;
  return false;
}

export function validateProvider(provider: ProviderProfile): string[] {
  const result = providerProfileSchema.safeParse(provider);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

export function validateModel(model: ModelDefinition): string[] {
  const result = modelDefinitionSchema.safeParse(model);
  return result.success ? [] : result.error.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`);
}

export function normalizeCapabilities(input: Partial<Capabilities> | undefined): Capabilities {
  const base = Object.fromEntries(CAPABILITY_KEYS.map((key) => [key, 'unknown'])) as Capabilities;
  if (!input) return base;
  for (const key of CAPABILITY_KEYS) {
    const value = input[key];
    if (value === 'supported' || value === 'unsupported' || value === 'unknown') base[key] = value;
  }
  return base;
}

export interface ImportResult {
  config: OrbitConfig;
  warnings: string[];
}

export function parseImportedConfig(raw: unknown): ImportResult {
  const parsed = orbitConfigSchema.safeParse(raw);
  if (!parsed.success) {
    const detail = parsed.error.issues.map((issue) => `${issue.path.join('.') || 'config'}: ${issue.message}`).join('\n');
    throw new OrbitError('invalid-import', 'The configuration file is not valid.', detail);
  }
  const config = parsed.data as OrbitConfig;
  const warnings: string[] = [];
  if (config.schemaVersion > CONFIG_SCHEMA_VERSION) {
    throw new OrbitError(
      'unsupported-version',
      'This configuration was created by a newer version of Orbit Agent.',
      `File schema ${config.schemaVersion}; supported ${CONFIG_SCHEMA_VERSION}.`,
    );
  }
  config.schemaVersion = CONFIG_SCHEMA_VERSION;
  for (const provider of config.providers) {
    const rawProvider = provider as unknown as Record<string, unknown>;
    if ('apiKey' in rawProvider || 'key' in rawProvider) {
      warnings.push(`Removed a secret field from provider "${provider.displayName}". Secrets are never imported.`);
      delete rawProvider.apiKey;
      delete rawProvider.key;
    }
    if (provider.customHeaderNames.length > 0) {
      warnings.push(`Provider "${provider.displayName}" has custom header names; re-enter their values after import.`);
    }
  }
  return { config, warnings };
}

export function migrateConfig(raw: unknown): OrbitConfig {
  const parsed = parseImportedConfig(raw);
  return parsed.config;
}

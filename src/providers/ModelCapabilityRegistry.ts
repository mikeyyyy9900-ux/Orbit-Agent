import type { Capabilities, Mode, ModelDefinition, ProviderProfile, TriState } from '../shared/protocol';

export type CapabilitySource = 'provider-reported' | 'user-configured' | 'adapter-supported' | 'tested' | 'unknown';
export type CapabilityKeyName = Extract<keyof Capabilities, string>;
export interface ExtendedModelCapabilities extends Capabilities {
  parallelToolCalling?: TriState;
  toolStreaming?: TriState;
  cancellation?: TriState;
  systemMessage?: TriState;
  nativeReasoning?: TriState;
  tokenizer?: TriState;
  source?: CapabilitySource;
}
export interface ModelDiagnostics {
  modelId?: string;
  providerId?: string;
  provider: string;
  model: string;
  connectionStatus: 'ok' | 'error' | 'unknown';
  latencyMs?: number;
  lastSuccessfulRequest?: number;
  errorCategory?: string;
  rateLimited?: boolean;
  streamingHealthy?: boolean;
  toolCallHealthy?: boolean;
  contextWindowTokens: number;
  maxOutputTokens: number;
}
export interface ModelProfile { id: string; modelId: string; tasks: Array<'main' | 'reviewer' | 'summarization' | 'vision' | 'research'>; }
export interface ModelRoutingPolicy {
  enabled: boolean;
  transparent: boolean;
  allowFallback: boolean;
  fastModelId?: string;
  reasoningModelId?: string;
  codingModelId?: string;
  visionModelId?: string;
  reviewerModelId?: string;
}

export class ModelCapabilityRegistry {
  private readonly extended = new Map<string, ExtendedModelCapabilities>();
  private readonly diagnostics = new Map<string, ModelDiagnostics>();
  private readonly profiles: ModelProfile[] = [];

  register(model: ModelDefinition, capabilities?: Partial<ExtendedModelCapabilities>, source: CapabilitySource = 'unknown'): void {
    this.extended.set(model.id, { ...model.capabilities, ...capabilities, source });
  }

  /** Re-register configured models without discarding tested capability results. */
  sync(models: ModelDefinition[]): void {
    for (const model of models) {
      const existing = this.extended.get(model.id);
      this.extended.set(model.id, {
        ...model.capabilities,
        ...(existing ?? {}),
        source: existing?.source ?? 'user-configured',
      });
    }
  }

  get(modelId: string): ExtendedModelCapabilities | undefined { return this.extended.get(modelId); }
  isSupported(modelId: string, key: CapabilityKeyName): boolean { return this.extended.get(modelId)?.[key] === 'supported'; }
  isUnknown(modelId: string, key: CapabilityKeyName): boolean { const value = this.extended.get(modelId)?.[key]; return value === undefined || value === 'unknown'; }

  async probeBasicGeneration(provider: ProviderProfile, model: ModelDefinition, probe: (provider: ProviderProfile, model: ModelDefinition) => Promise<boolean>): Promise<TriState> {
    try {
      const ok = await probe(provider, model);
      this.markTested(model.id, 'textOutput', ok ? 'supported' : 'unsupported');
      return ok ? 'supported' : 'unsupported';
    } catch {
      this.markTested(model.id, 'textOutput', 'unknown');
      return 'unknown';
    }
  }
  markTested(modelId: string, key: CapabilityKeyName, value: TriState): void {
    const current = this.extended.get(modelId) ?? ({} as ExtendedModelCapabilities);
    this.extended.set(modelId, { ...current, [key]: value, source: 'tested' });
  }

  recordDiagnostics(modelId: string, diagnostics: ModelDiagnostics): void {
    this.diagnostics.set(modelId, redact({ ...diagnostics, modelId }));
  }
  getDiagnostics(modelId: string): ModelDiagnostics | undefined { return this.diagnostics.get(modelId); }
  listDiagnostics(): ModelDiagnostics[] { return [...this.diagnostics.values()]; }

  addProfile(profile: ModelProfile): void { this.profiles.push(profile); }
  listProfiles(): ModelProfile[] { return [...this.profiles]; }

  route(task: ModelProfile['tasks'][number], policy: ModelRoutingPolicy, selectedModelId: string): string {
    if (!policy.enabled) return selectedModelId; // user-selected model remains default; never silently switch
    const routed = this.profiles.find((profile) => profile.tasks.includes(task))?.modelId;
    return routed ?? selectedModelId;
  }

  /**
   * Optional, explicit routing. Disabled by default. The caller must surface the
   * routed model in the UI; `transparent` is required for any switch.
   */
  routeForMode(mode: Mode, policy: ModelRoutingPolicy, selectedModelId: string): string {
    if (!policy.enabled || !policy.transparent) return selectedModelId;
    const candidate =
      mode === 'agent'
        ? policy.codingModelId ?? policy.reasoningModelId
        : mode === 'plan'
          ? policy.reasoningModelId ?? policy.codingModelId
          : policy.fastModelId;
    return candidate ?? selectedModelId;
  }
}

function redact(diagnostics: ModelDiagnostics): ModelDiagnostics {
  return { ...diagnostics, errorCategory: diagnostics.errorCategory?.replace(/key|token|secret/gi, '[redacted]') };
}

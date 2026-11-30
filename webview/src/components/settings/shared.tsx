import type { Capabilities, CapabilityKey, ProviderType, PublicConfig, RemoteModel } from '@shared/protocol';
import { CAPABILITY_KEYS, CAPABILITY_LABELS, DEFAULT_CAPABILITIES } from '@shared/protocol';
import { Check, X } from 'lucide-react';
import { cn, formatContextWindow, providerFor } from '@/lib/utils';
import { Badge } from '../ui/badge';

export interface ProviderPreset {
  baseUrl: string;
  authType: 'bearer' | 'api-key-header' | 'none';
  hint: string;
}

export const PROVIDER_PRESETS: Record<ProviderType, ProviderPreset> = {
  openrouter: {
    baseUrl: 'https://openrouter.ai/api/v1',
    authType: 'bearer',
    hint: 'Hundreds of models behind one API. Keys start with sk-or-v1-.',
  },
  nvidia: {
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    authType: 'bearer',
    hint: 'NVIDIA NIM build endpoints. Keys start with nvapi-.',
  },
  openai: {
    baseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    hint: 'OpenAI platform keys. Use a project key with the models you need.',
  },
  custom: {
    baseUrl: '',
    authType: 'bearer',
    hint: 'Any endpoint that implements OpenAI Chat Completions.',
  },
  'self-hosted': {
    baseUrl: 'http://localhost:11434/v1',
    authType: 'none',
    hint: 'Ollama, vLLM, LM Studio, or another local OpenAI-compatible server.',
  },
};

export const PROVIDER_TYPES: ProviderType[] = ['openrouter', 'nvidia', 'openai', 'custom', 'self-hosted'];

export const PROVIDER_TYPE_LABEL: Record<ProviderType, string> = {
  openrouter: 'OpenRouter',
  nvidia: 'NVIDIA NIM',
  openai: 'OpenAI',
  custom: 'Custom',
  'self-hosted': 'Self-hosted',
};

export interface ProviderFormState {
  id?: string;
  displayName: string;
  providerType: ProviderType;
  baseUrl: string;
  authType: 'bearer' | 'api-key-header' | 'none';
  apiKey: string;
  customHeaders: Array<{ name: string; value: string }>;
  enabled: boolean;
  hasApiKey: boolean;
  hasCustomHeaders: boolean;
}

export interface ModelFormState {
  id?: string;
  providerId: string;
  displayName: string;
  remoteModelId: string;
  contextWindowTokens: string;
  maxOutputTokens: string;
  capabilities: Capabilities;
  enabled: boolean;
  favourite: boolean;
  inputPrice: string;
  outputPrice: string;
}

export function newProviderForm(providerType: ProviderType = 'openrouter'): ProviderFormState {
  const preset = PROVIDER_PRESETS[providerType];
  return {
    displayName: PROVIDER_TYPE_LABEL[providerType],
    providerType,
    baseUrl: preset.baseUrl,
    authType: preset.authType,
    apiKey: '',
    customHeaders: [],
    enabled: true,
    hasApiKey: false,
    hasCustomHeaders: false,
  };
}

export function providerFormFrom(config: PublicConfig, providerId: string): ProviderFormState | undefined {
  const provider = config.providers.find((item) => item.id === providerId);
  if (!provider) return undefined;
  return {
    id: provider.id,
    displayName: provider.displayName,
    providerType: provider.providerType,
    baseUrl: provider.baseUrl,
    authType: provider.authType,
    apiKey: '',
    customHeaders: provider.customHeaderNames.map((name) => ({ name, value: '' })),
    enabled: provider.enabled,
    hasApiKey: provider.hasApiKey,
    hasCustomHeaders: provider.hasCustomHeaders,
  };
}

export function newModelForm(config: PublicConfig): ModelFormState {
  const providerId = config.providers.find((provider) => provider.enabled)?.id ?? config.providers[0]?.id ?? '';
  return {
    providerId,
    displayName: '',
    remoteModelId: '',
    contextWindowTokens: '128000',
    maxOutputTokens: '8192',
    capabilities: { ...DEFAULT_CAPABILITIES },
    enabled: true,
    favourite: false,
    inputPrice: '',
    outputPrice: '',
  };
}

export function modelFormFrom(config: PublicConfig, modelId: string): ModelFormState | undefined {
  const model = config.models.find((item) => item.id === modelId);
  if (!model) return undefined;
  return {
    id: model.id,
    providerId: model.providerId,
    displayName: model.displayName,
    remoteModelId: model.remoteModelId,
    contextWindowTokens: String(model.contextWindowTokens),
    maxOutputTokens: String(model.maxOutputTokens),
    capabilities: { ...model.capabilities },
    enabled: model.enabled,
    favourite: model.favourite,
    inputPrice: model.pricing?.inputPerMillion !== undefined ? String(model.pricing.inputPerMillion) : '',
    outputPrice: model.pricing?.outputPerMillion !== undefined ? String(model.pricing.outputPerMillion) : '',
  };
}

export function capabilitiesFromRemote(remote: RemoteModel): Capabilities {
  return { ...DEFAULT_CAPABILITIES, ...remote.capabilities };
}

export function capabilitySupported(capabilities: Capabilities, key: CapabilityKey): boolean {
  return capabilities[key] === 'supported';
}

export function SectionHeader({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="mb-3 flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h3 className="text-[13px] font-semibold tracking-tight text-foreground">{title}</h3>
        {description ? (
          <p className="mt-0.5 text-[10.5px] leading-relaxed text-muted-foreground">{description}</p>
        ) : null}
      </div>
      {action ? <div className="shrink-0">{action}</div> : null}
    </div>
  );
}

export function ProviderAvatar({ name, type }: { name: string; type: ProviderType }) {
  const hue =
    type === 'openrouter'
      ? 'from-[#22d3ee] to-[#38bdf8]'
      : type === 'nvidia'
        ? 'from-[#76b900] to-[#a3e635]'
        : type === 'openai'
          ? 'from-[#a78bfa] to-[#e879f9]'
          : type === 'self-hosted'
            ? 'from-[#fbbf24] to-[#fb923c]'
            : 'from-[#94a3b8] to-[#64748b]';
  return (
    <span
      className={cn(
        'grid h-8 w-8 shrink-0 place-items-center rounded-lg bg-linear-to-br text-[13px] font-semibold text-black/80 shadow-xs',
        hue,
      )}
    >
      {name.slice(0, 1).toUpperCase()}
    </span>
  );
}

export function TestDot({ lastTest }: { lastTest?: { ok: boolean; latencyMs?: number; message?: string } }) {
  if (!lastTest) return <span className="text-[9.5px] text-muted-foreground">Not tested</span>;
  return (
    <span
      className={cn(
        'inline-flex items-center gap-1 text-[9.5px]',
        lastTest.ok ? 'text-[var(--orbit-success)]' : 'text-[var(--orbit-danger)]',
      )}
      title={lastTest.message}
    >
      {lastTest.ok ? <Check className="h-2.5 w-2.5" /> : <X className="h-2.5 w-2.5" />}
      {lastTest.ok ? `OK${lastTest.latencyMs ? ` · ${lastTest.latencyMs}ms` : ''}` : 'Failed'}
    </span>
  );
}

export function CapabilityBadges({ capabilities }: { capabilities: Capabilities }) {
  const supported = CAPABILITY_KEYS.filter(
    (key) => capabilities[key] === 'supported' && !['textInput', 'textOutput'].includes(key),
  ).slice(0, 4);
  return (
    <span className="flex flex-wrap items-center gap-1">
      {supported.map((key) => (
        <Badge key={key} variant="secondary">
          {CAPABILITY_LABELS[key].label}
        </Badge>
      ))}
    </span>
  );
}

export function ModelSummary({ model }: { model: { contextWindowTokens: number; maxOutputTokens: number } }) {
  return (
    <span className="font-mono text-[9.5px] text-muted-foreground">
      {formatContextWindow(model.contextWindowTokens)} · max {formatContextWindow(model.maxOutputTokens).replace(' context', '')}
    </span>
  );
}

export function ProviderLabel({ config, providerId }: { config: PublicConfig; providerId: string }) {
  const provider = config.providers.find((item) => item.id === providerId);
  return <>{provider?.displayName ?? 'Unknown provider'}</>;
}

export function modelProviderName(config: PublicConfig, providerId: string): string {
  return providerFor(config, config.models.find((model) => model.providerId === providerId))?.displayName ?? '';
}

export function EmptyPanel({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="rounded-xl border border-dashed border-border px-4 py-8 text-center">
      <div className="mx-auto grid h-9 w-9 place-items-center rounded-lg bg-muted text-muted-foreground">{icon}</div>
      <p className="mt-2 text-[12px] font-medium text-foreground">{title}</p>
      <p className="mx-auto mt-1 max-w-[300px] text-[10.5px] leading-relaxed text-muted-foreground">{description}</p>
      {action ? <div className="mt-3">{action}</div> : null}
    </div>
  );
}

import { clsx, type ClassValue } from 'clsx';
import { twMerge } from 'tailwind-merge';
import type {
  Capabilities,
  ModelDefinition,
  Mode,
  ProviderProfile,
  PublicConfig,
} from '@shared/protocol';

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs));
}

export function formatRelativeTime(timestamp: number): string {
  const diff = Date.now() - timestamp;
  if (diff < 45_000) return 'just now';
  if (diff < 3_600_000) return `${Math.round(diff / 60_000)}m ago`;
  if (diff < 86_400_000) return `${Math.round(diff / 3_600_000)}h ago`;
  if (diff < 7 * 86_400_000) return `${Math.round(diff / 86_400_000)}d ago`;
  return new Date(timestamp).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatDuration(startedAt?: number): string {
  if (!startedAt) return '';
  const seconds = Math.max(0, Math.floor((Date.now() - startedAt) / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  return `${minutes}m ${seconds % 60}s`;
}

export function formatTokens(value: number | undefined): string {
  if (value === undefined || Number.isNaN(value)) return '—';
  if (value >= 1_000_000) return `${(value / 1_000_000).toFixed(1)}M`;
  if (value >= 1_000) return `${(value / 1_000).toFixed(value >= 10_000 ? 0 : 1)}k`;
  return String(value);
}

export function formatContextWindow(tokens: number): string {
  if (tokens >= 1_000_000) return `${(tokens / 1_000_000).toFixed(tokens % 1_000_000 === 0 ? 0 : 1)}M context`;
  return `${Math.round(tokens / 1000)}k context`;
}

export function modeDefaultId(config: PublicConfig, mode: Mode): string | undefined {
  return mode === 'ask'
    ? config.defaults.askModelId
    : mode === 'plan'
      ? config.defaults.planModelId
      : config.defaults.agentModelId;
}

export function resolveModel(
  config: PublicConfig,
  modelId: string | undefined,
): ModelDefinition | undefined {
  if (!modelId) return undefined;
  return config.models.find((model) => model.id === modelId);
}

export function providerFor(
  config: PublicConfig,
  model: ModelDefinition | undefined,
): ProviderProfile | undefined {
  if (!model) return undefined;
  return config.providers.find((provider) => provider.id === model.providerId);
}

export function defaultModelFor(config: PublicConfig, mode: Mode): ModelDefinition | undefined {
  const configured = resolveModel(config, modeDefaultId(config, mode));
  if (configured?.enabled) return configured;
  const recent = config.recentModelIds
    .map((id) => config.models.find((model) => model.id === id))
    .find((model): model is ModelDefinition => Boolean(model?.enabled));
  return recent ?? config.models.find((model) => model.enabled);
}

export function capabilityLabel(value: Capabilities[keyof Capabilities]): string {
  return value === 'supported' ? 'Supported' : value === 'unsupported' ? 'Not supported' : 'Unknown';
}

export function truncate(value: string, max: number): string {
  return value.length > max ? `${value.slice(0, max).trimEnd()}…` : value;
}

export function isHttpUrl(value: string): boolean {
  return /^https?:\/\//i.test(value);
}

export function pluralize(count: number, singular: string, plural = `${singular}s`): string {
  return count === 1 ? singular : plural;
}

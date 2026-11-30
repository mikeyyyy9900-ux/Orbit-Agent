import {
  DEFAULT_CAPABILITIES,
  type Capabilities,
  type ModelDefinition,
  type RemoteModel,
} from '../shared/protocol';
import { newId } from '../storage/configStore';

export function defaultModelDraft(providerId: string): {
  providerId: string;
  displayName: string;
  remoteModelId: string;
  contextWindowTokens: number;
  maxOutputTokens: number;
  capabilities: Capabilities;
  enabled: boolean;
  favourite: boolean;
} {
  return {
    providerId,
    displayName: '',
    remoteModelId: '',
    contextWindowTokens: 128_000,
    maxOutputTokens: 8_192,
    capabilities: { ...DEFAULT_CAPABILITIES },
    enabled: true,
    favourite: false,
  };
}

export function remoteToModel(providerId: string, remote: RemoteModel): Omit<ModelDefinition, 'id' | 'createdAt' | 'updatedAt'> {
  const contextWindowTokens = remote.contextWindowTokens && remote.contextWindowTokens > 0 ? remote.contextWindowTokens : 128_000;
  const maxOutputTokens = Math.min(
    remote.maxOutputTokens && remote.maxOutputTokens > 0 ? remote.maxOutputTokens : 8_192,
    contextWindowTokens,
  );
  return {
    providerId,
    displayName: remote.displayName || remote.id,
    remoteModelId: remote.id,
    contextWindowTokens,
    maxOutputTokens,
    maxInputTokens: Math.max(512, contextWindowTokens - maxOutputTokens - Math.ceil(contextWindowTokens * 0.15)),
    capabilities: { ...DEFAULT_CAPABILITIES, ...remote.capabilities },
    pricing: remote.pricing,
    enabled: true,
    favourite: false,
    metadataSource: 'provider-discovery',
  };
}

export function newModelFromRemote(providerId: string, remote: RemoteModel): ModelDefinition {
  const now = Date.now();
  const base = remoteToModel(providerId, remote);
  return { ...base, id: newId('model'), createdAt: now, updatedAt: now };
}

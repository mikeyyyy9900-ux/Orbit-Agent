import type { AuthType, ProviderType } from '../shared/protocol';

export interface ProviderPreset {
  type: ProviderType;
  label: string;
  shortLabel: string;
  description: string;
  baseUrl: string;
  authType: AuthType;
  requiresKey: boolean;
  privateNetwork: boolean;
  accent: string;
  docsUrl: string;
  protocol: 'openai-chat-completions';
  modelHint: string;
}

export const PROVIDER_PRESETS: Record<ProviderType, ProviderPreset> = {
  openrouter: {
    type: 'openrouter',
    label: 'OpenRouter',
    shortLabel: 'OR',
    description: 'One key, many models. Uses the OpenAI Chat Completions protocol.',
    baseUrl: 'https://openrouter.ai/api/v1',
    authType: 'bearer',
    requiresKey: true,
    privateNetwork: false,
    accent: '#8b5cf6',
    docsUrl: 'https://openrouter.ai/docs',
    protocol: 'openai-chat-completions',
    modelHint: 'e.g. anthropic/claude-sonnet-4',
  },
  nvidia: {
    type: 'nvidia',
    label: 'NVIDIA NIM',
    shortLabel: 'NV',
    description: 'Hosted NIM endpoints with an OpenAI-compatible API.',
    baseUrl: 'https://integrate.api.nvidia.com/v1',
    authType: 'bearer',
    requiresKey: true,
    privateNetwork: false,
    accent: '#76b900',
    docsUrl: 'https://docs.nvidia.com/nim/',
    protocol: 'openai-chat-completions',
    modelHint: 'e.g. meta/llama-3.3-70b-instruct',
  },
  openai: {
    type: 'openai',
    label: 'OpenAI',
    shortLabel: 'OA',
    description: 'OpenAI and Azure-compatible endpoints using Chat Completions.',
    baseUrl: 'https://api.openai.com/v1',
    authType: 'bearer',
    requiresKey: true,
    privateNetwork: false,
    accent: '#10a37f',
    docsUrl: 'https://platform.openai.com/docs',
    protocol: 'openai-chat-completions',
    modelHint: 'e.g. gpt-4.1',
  },
  custom: {
    type: 'custom',
    label: 'Custom endpoint',
    shortLabel: 'CU',
    description: 'Any endpoint that implements the OpenAI Chat Completions contract.',
    baseUrl: 'https://',
    authType: 'bearer',
    requiresKey: true,
    privateNetwork: false,
    accent: '#f59e0b',
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
    protocol: 'openai-chat-completions',
    modelHint: 'Exact remote model ID',
  },
  'self-hosted': {
    type: 'self-hosted',
    label: 'Self-hosted',
    shortLabel: 'SH',
    description: 'A local or private OpenAI-compatible server such as vLLM, Ollama, or NIM.',
    baseUrl: 'http://localhost:11434/v1',
    authType: 'none',
    requiresKey: false,
    privateNetwork: true,
    accent: '#22d3ee',
    docsUrl: 'https://platform.openai.com/docs/api-reference/chat',
    protocol: 'openai-chat-completions',
    modelHint: 'e.g. qwen2.5-coder:32b',
  },
};

export const PROVIDER_ORDER: ProviderType[] = ['openrouter', 'nvidia', 'openai', 'custom', 'self-hosted'];

export function presetFor(type: ProviderType): ProviderPreset {
  return PROVIDER_PRESETS[type];
}

import type { FunctionDeclaration, Schema } from '@google/genai';
import type { LlmRequest } from '@google/adk';
import type { ModelDefinition } from '../../../shared/protocol';
import { ProviderError } from '../../../shared/errors';
import { PROMPT_SPLIT_MARKER } from '../../../adk/prompts';

export interface OpenAiToolCall {
  id: string;
  type: 'function';
  function: { name: string; arguments: string };
}

export interface OpenAiMessage {
  role: 'system' | 'user' | 'assistant' | 'tool';
  content: string | Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> | null;
  tool_calls?: OpenAiToolCall[];
  tool_call_id?: string;
  name?: string;
}

export interface OpenAiTool {
  type: 'function';
  function: {
    name: string;
    description?: string;
    parameters: Record<string, unknown>;
  };
}

export interface ChatCompletionBody {
  model: string;
  messages: OpenAiMessage[];
  stream: boolean;
  stream_options?: { include_usage: boolean };
  max_tokens?: number;
  temperature?: number;
  top_p?: number;
  stop?: string[];
  tools?: OpenAiTool[];
  tool_choice?: 'auto' | 'none' | 'required';
  response_format?: { type: 'json_object' };
  /** Explicit provider-native cache key. Only sent when provider capability allows it. */
  prompt_cache_key?: string;
}

export interface ChatBodyOptions {
  includeStreamUsage?: boolean;
  promptCacheKey?: string;
}

export interface ConversionResult {
  messages: OpenAiMessage[];
  tools: OpenAiTool[];
  warnings: string[];
}

export function convertLlmRequest(request: LlmRequest, model: ModelDefinition): ConversionResult {
  const warnings: string[] = [];
  const messages: OpenAiMessage[] = [];
  const systemText = extractSystemInstruction(request.config?.systemInstruction);
  if (systemText) {
    const [stable, ...dynamicParts] = systemText.split(PROMPT_SPLIT_MARKER);
    if (stable.trim()) messages.push({ role: 'system', content: stable.trim() });
    const dynamic = dynamicParts.join(PROMPT_SPLIT_MARKER).trim();
    if (dynamic) messages.push({ role: 'system', content: dynamic });
  }

  for (const content of request.contents ?? []) {
    const role = content.role === 'model' ? 'assistant' : 'user';
    const textParts: string[] = [];
    const images: string[] = [];
    const functionCalls: Array<{ id: string; name: string; args: Record<string, unknown> }> = [];
    const functionResponses: Array<{ id: string; name: string; response: unknown }> = [];

    for (const part of content.parts ?? []) {
      if (typeof part.text === 'string' && part.text.length > 0) {
        textParts.push(part.text);
      }
      if (part.functionCall) {
        functionCalls.push({
          id: part.functionCall.id ?? `call_${Math.random().toString(36).slice(2, 10)}`,
          name: part.functionCall.name ?? 'unknown_tool',
          args: part.functionCall.args ?? {},
        });
      }
      if (part.functionResponse) {
        functionResponses.push({
          id: part.functionResponse.id ?? 'unknown-call',
          name: part.functionResponse.name ?? 'unknown_tool',
          response: part.functionResponse.response ?? {},
        });
      }
      if (part.inlineData?.data) {
        if (model.capabilities.visionInput === 'unsupported') {
          warnings.push('An image was omitted because this model is marked as not supporting vision input.');
        } else {
          const mime = part.inlineData.mimeType || 'image/png';
          images.push(`data:${mime};base64,${part.inlineData.data}`);
        }
      }
      if (part.fileData?.fileUri) {
        warnings.push('A remote file reference was omitted because the provider protocol cannot fetch it.');
      }
    }

    if (functionResponses.length > 0) {
      for (const response of functionResponses) {
        messages.push({
          role: 'tool',
          tool_call_id: response.id,
          name: response.name,
          content: stringifyToolResponse(response.response),
        });
      }
      if (textParts.length > 0) {
        messages.push({ role: 'user', content: textParts.join('\n') });
      }
      continue;
    }

    if (functionCalls.length > 0) {
      messages.push({
        role: 'assistant',
        content: textParts.length > 0 ? textParts.join('\n') : null,
        tool_calls: functionCalls.map((call) => ({
          id: call.id,
          type: 'function' as const,
          function: { name: call.name, arguments: JSON.stringify(call.args ?? {}) },
        })),
      });
      continue;
    }

    if (images.length > 0 && role === 'user') {
      const parts: Array<{ type: 'text'; text: string } | { type: 'image_url'; image_url: { url: string } }> = [];
      if (textParts.length > 0) parts.push({ type: 'text', text: textParts.join('\n') });
      for (const url of images) parts.push({ type: 'image_url', image_url: { url } });
      messages.push({ role: 'user', content: parts });
      continue;
    }

    if (textParts.length > 0) {
      messages.push({ role, content: textParts.join('\n') });
    }
  }

  const tools = convertTools(request.config?.tools ?? []);
  if (tools.length > 0 && model.capabilities.toolCalling === 'unsupported') {
    warnings.push('The selected model is marked as not supporting tool calling; tools were not sent.');
  }

  return { messages, tools: model.capabilities.toolCalling === 'unsupported' ? [] : tools, warnings };
}

export function buildChatBody(
  request: LlmRequest,
  model: ModelDefinition,
  stream: boolean,
  options: ChatBodyOptions = {},
): { body: ChatCompletionBody; warnings: string[] } {
  const { messages, tools, warnings } = convertLlmRequest(request, model);
  const config = request.config;
  // Providers reject non-finite/non-integer `max_tokens`, values below 1, or
  // values above the model's advertised output cap. Some models advertise a
  // smaller limit than the old hard floor of 16; never exceed model max.
  const outputCapability = finitePositiveInteger(model.maxOutputTokens, DEFAULT_MAX_OUTPUT_TOKENS, MAX_SCHEMA_INTEGER);
  const requestedOutput =
    typeof config?.maxOutputTokens === 'number' && Number.isFinite(config.maxOutputTokens) && config.maxOutputTokens > 0
      ? config.maxOutputTokens
      : outputCapability;
  const maxTokens = Math.max(1, Math.min(outputCapability, Math.floor(requestedOutput)));

  const body: ChatCompletionBody = {
    model: model.remoteModelId,
    messages,
    stream,
    max_tokens: maxTokens,
  };
  if (stream && options.includeStreamUsage !== false) body.stream_options = { include_usage: true };
  if (options.promptCacheKey) body.prompt_cache_key = options.promptCacheKey;
  if (typeof config?.temperature === 'number') body.temperature = config.temperature;
  if (typeof config?.topP === 'number') body.top_p = config.topP;
  if (Array.isArray(config?.stopSequences) && config.stopSequences.length > 0) body.stop = config.stopSequences;
  if (tools.length > 0) {
    body.tools = tools;
    body.tool_choice = 'auto';
  }
  if (config?.responseMimeType === 'application/json' && model.capabilities.jsonMode === 'supported') {
    body.response_format = { type: 'json_object' };
  }
  return { body, warnings };
}

export function convertTools(tools: NonNullable<LlmRequest['config']>['tools']): OpenAiTool[] {
  const result: OpenAiTool[] = [];
  for (const group of tools ?? []) {
    const declarations = (group as { functionDeclarations?: FunctionDeclaration[] }).functionDeclarations;
    const sorted = [...(declarations ?? [])].sort((a, b) => (a.name ?? '').localeCompare(b.name ?? ''));
    for (const declaration of sorted) {
      if (!declaration.name) continue;
      result.push({
        type: 'function',
        function: {
          name: declaration.name,
          description: declaration.description,
          parameters: convertSchema(declaration.parameters) as Record<string, unknown>,
        },
      });
    }
  }
  return result;
}

export function convertSchema(schema: Schema | undefined): Record<string, unknown> {
  if (!schema) return { type: 'object', properties: {} };
  const output: Record<string, unknown> = {};
  const type = normalizeType(schema.type);
  if (type) output.type = type;
  if (schema.description) output.description = schema.description;
  if (schema.format) output.format = schema.format;
  if (schema.nullable !== undefined) output.nullable = schema.nullable;
  if (schema.enum) output.enum = schema.enum;
  if (schema.pattern) output.pattern = schema.pattern;
  if (isFiniteNumber(schema.minimum)) output.minimum = schema.minimum;
  if (isFiniteNumber(schema.maximum)) output.maximum = schema.maximum;
  const minItems = normalizeSchemaInteger(schema.minItems, 0, MAX_SCHEMA_INTEGER, 'ceil');
  if (minItems !== undefined) output.minItems = minItems;
  const maxItems = normalizeSchemaInteger(schema.maxItems, 0, MAX_SCHEMA_INTEGER, 'floor');
  if (maxItems !== undefined) output.maxItems = maxItems;
  const minLength = normalizeSchemaInteger(schema.minLength, 0, MAX_SCHEMA_INTEGER, 'ceil');
  if (minLength !== undefined) output.minLength = minLength;
  const maxLength = normalizeSchemaInteger(schema.maxLength, 0, MAX_SCHEMA_INTEGER, 'floor');
  if (maxLength !== undefined) output.maxLength = maxLength;
  if (schema.default !== undefined) output.default = schema.default;
  if (schema.example !== undefined) output.example = schema.example;
  if (schema.required) output.required = schema.required;

  if (schema.properties) {
    const properties: Record<string, unknown> = {};
    for (const [key, value] of Object.entries(schema.properties)) {
      properties[key] = convertSchema(value);
    }
    output.properties = properties;
  }
  if (schema.items) output.items = convertSchema(schema.items);
  if (schema.anyOf) output.anyOf = schema.anyOf.map((item) => convertSchema(item));
  // The genai type omits a few JSON Schema keywords that some providers
  // understand. Read them defensively rather than dropping valid schemas.
  const loose = schema as unknown as Record<string, unknown>;
  if (Array.isArray(loose.oneOf)) output.oneOf = loose.oneOf.map((item) => convertSchema(item as Schema));
  if (Array.isArray(loose.allOf)) output.allOf = loose.allOf.map((item) => convertSchema(item as Schema));
  if (loose.additionalProperties !== undefined) {
    output.additionalProperties =
      typeof loose.additionalProperties === 'object'
        ? convertSchema(loose.additionalProperties as Schema)
        : loose.additionalProperties;
  }
  if (!output.type && !output.anyOf && !output.oneOf && !output.allOf) {
    output.type = 'object';
    output.properties = output.properties ?? {};
  }
  return output;
}

const MAX_SCHEMA_INTEGER = 2_147_483_647;
const DEFAULT_MAX_OUTPUT_TOKENS = 8_192;

/** JSON Schema string/array limits are non-negative integers; providers cap at int32 max. */
function normalizeSchemaInteger(
  value: unknown,
  min: number,
  max: number,
  rounding: 'ceil' | 'floor',
): number | undefined {
  if (typeof value !== 'number' && typeof value !== 'string') return undefined;
  if (typeof value === 'string' && value.trim() === '') return undefined;
  const parsed = Number(value);
  if (!Number.isFinite(parsed)) return undefined;
  const integer = rounding === 'ceil' ? Math.ceil(parsed) : Math.floor(parsed);
  return Math.max(min, Math.min(max, integer));
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

function finitePositiveInteger(value: unknown, fallback: number, max: number): number {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return fallback;
  return Math.max(1, Math.min(max, Math.floor(value)));
}

function normalizeType(type: Schema['type'] | undefined): string | undefined {
  if (!type) return undefined;
  return String(type).toLowerCase();
}

function extractSystemInstruction(value: unknown): string {
  if (!value) return '';
  if (typeof value === 'string') return value;
  if (typeof value === 'object') {
    const candidate = value as { parts?: Array<{ text?: string }>; text?: string };
    if (typeof candidate.text === 'string') return candidate.text;
    if (Array.isArray(candidate.parts)) {
      return candidate.parts.map((part) => part.text ?? '').filter(Boolean).join('\n');
    }
  }
  return '';
}

function stringifyToolResponse(response: unknown): string {
  if (typeof response === 'string') return response;
  try {
    return JSON.stringify(response);
  } catch {
    return String(response);
  }
}

export function parseToolArguments(raw: string, toolName: string): Record<string, unknown> {
  if (!raw || raw.trim() === '') return {};
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new Error('Tool arguments must be a JSON object.');
    }
    return parsed as Record<string, unknown>;
  } catch (error) {
    throw new ProviderError(
      'malformed-response',
      `The provider returned malformed arguments for ${toolName}.`,
      { detail: error instanceof Error ? error.message : String(error) },
    );
  }
}

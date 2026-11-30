import { describe, expect, it } from 'vitest';
import { mapRemoteModels } from './connectionTester';

describe('mapRemoteModels', () => {
  it('does not mark tools as unsupported when /models omits supported_parameters detail', () => {
    const models = mapRemoteModels({
      data: [
        {
          id: 'anthropic/claude-sonnet-4',
          name: 'Claude Sonnet 4',
          context_length: 200_000,
          supported_parameters: ['max_tokens', 'temperature'],
        },
      ],
    });
    expect(models).toHaveLength(1);
    expect(models[0].capabilities?.toolCalling).toBe('unknown');
    expect(models[0].capabilities?.streaming).toBe('unknown');
    expect(models[0].capabilities?.visionInput).toBe('unknown');
  });

  it('records explicit positives', () => {
    const models = mapRemoteModels({
      data: [
        {
          id: 'gpt-4o',
          supported_parameters: ['tools', 'tool_choice', 'stream', 'response_format'],
          architecture: { input_modalities: ['text', 'image'] },
        },
      ],
    });
    expect(models[0].capabilities).toMatchObject({
      toolCalling: 'supported',
      streaming: 'supported',
      jsonMode: 'supported',
      visionInput: 'supported',
    });
  });
});

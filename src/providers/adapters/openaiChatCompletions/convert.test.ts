import { describe, expect, it } from 'vitest';
import { Type, type Schema } from '@google/genai';
import { convertSchema } from './convert';

describe('convertSchema JSON Schema sanitization', () => {
  it('emits minLength as a non-negative integer not exceeding int32 max', () => {
    const schema = (minLength: unknown): Schema => ({ type: Type.STRING, minLength: minLength as string });
    expect(convertSchema(schema(1)).minLength).toBe(1);
    expect(convertSchema(schema(0.5)).minLength).toBe(1);
    expect(convertSchema(schema(-3)).minLength).toBe(0);
    expect(convertSchema(schema(1e100)).minLength).toBe(2_147_483_647);
    expect(convertSchema(schema(Number.POSITIVE_INFINITY)).minLength).toBeUndefined();
    expect(convertSchema(schema(Number.NaN)).minLength).toBeUndefined();
    expect(convertSchema(schema(null)).minLength).toBeUndefined();
    expect(convertSchema(schema(undefined)).minLength).toBeUndefined();
    expect(convertSchema(schema('4')).minLength).toBe(4);
    expect(convertSchema(schema('nope')).minLength).toBeUndefined();
  });

  it('sanitizes maxLength/minItems/maxItems integers', () => {
    expect(convertSchema({ type: Type.STRING, maxLength: 1e100 as unknown as string }).maxLength).toBe(2_147_483_647);
    expect(convertSchema({ type: Type.STRING, maxLength: Number.POSITIVE_INFINITY as unknown as string }).maxLength).toBeUndefined();
    expect(convertSchema({ type: Type.ARRAY, minItems: 1.5 as unknown as string, maxItems: 1.5 as unknown as string }).minItems).toBe(2);
    expect(convertSchema({ type: Type.ARRAY, minItems: 1.5 as unknown as string, maxItems: 1.5 as unknown as string }).maxItems).toBe(1);
  });

  it('recursively sanitizes nested schemas', () => {
    const output = convertSchema({
      type: Type.OBJECT,
      properties: {
        name: { type: Type.STRING, minLength: 1e100 as unknown as string },
      },
      items: { type: Type.STRING, minLength: 1e100 as unknown as string },
    });
    expect((((output.properties ?? {}) as Record<string, unknown>).name as Record<string, unknown>).minLength).toBe(2_147_483_647);
    expect((output.items as Record<string, unknown>).minLength).toBe(2_147_483_647);
  });
});



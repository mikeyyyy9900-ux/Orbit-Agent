import { describe, expect, it } from 'vitest';
import { CURATED_MARKETPLACES } from './marketplaces';

describe('curated marketplaces', () => {
  it('lists verified free public catalogs with unique sources', () => {
    expect(CURATED_MARKETPLACES.length).toBeGreaterThanOrEqual(5);
    expect(new Set(CURATED_MARKETPLACES.map((item) => item.source)).size).toBe(CURATED_MARKETPLACES.length);
    for (const item of CURATED_MARKETPLACES) {
      expect(item.href).toMatch(/^https:\/\/github\.com\//);
      expect(item.source).toMatch(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);
      expect(item.highlights.length).toBeGreaterThan(0);
    }
  });
});

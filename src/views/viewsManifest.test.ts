import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const manifest = JSON.parse(readFileSync(resolve(process.cwd(), 'package.json'), 'utf8')) as {
  activationEvents: string[];
  contributes: { views: Record<string, Array<{ id: string }>> };
};

describe('Orbit sidebar views', () => {
  it('contributes only the Agent view to the Orbit container', () => {
    expect(manifest.contributes.views.orbit.map((view) => view.id)).toEqual(['orbit.chat']);
  });

  it('does not activate on the removed auxiliary sidebar views', () => {
    expect(manifest.activationEvents).not.toContain('onView:orbit.environmentHealth');
    expect(manifest.activationEvents).not.toContain('onView:orbit.learningCenter');
  });
});

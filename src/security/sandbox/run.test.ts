import { describe, expect, it } from 'vitest';
import { spawn } from 'node:child_process';
import { OrbitError } from '../../shared/errors';
import { captureProcess, minimalEnv, SANDBOX_OUTPUT_LIMIT } from './run';

describe('captureProcess', () => {
  it('caps output and marks truncation', async () => {
    const child = spawn(process.execPath, ['-e', `process.stdout.write('x'.repeat(${SANDBOX_OUTPUT_LIMIT + 5000}))`], {
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const result = await captureProcess(child, { signal: new AbortController().signal, timeoutMs: 10_000 });
    expect(result.stdout.length).toBe(SANDBOX_OUTPUT_LIMIT);
    expect(result.truncated).toBe(true);
  });

  it('kills and rejects on timeout with no retry', async () => {
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
    await expect(captureProcess(child, { signal: new AbortController().signal, timeoutMs: 50 }))
      .rejects.toMatchObject({ code: 'timeout' });
  });

  it('kills and rejects on cancellation', async () => {
    const controller = new AbortController();
    const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: ['ignore', 'pipe', 'pipe'] });
    const promise = captureProcess(child, { signal: controller.signal, timeoutMs: 10_000 });
    setTimeout(() => controller.abort(), 20);
    await expect(promise).rejects.toMatchObject({ code: 'cancelled' });
  });

  it('rejects immediately when already cancelled', async () => {
    const controller = new AbortController();
    controller.abort();
    const child = spawn(process.execPath, ['-e', 'process.exit(0)'], { stdio: ['ignore', 'pipe', 'pipe'] });
    await expect(captureProcess(child, { signal: controller.signal, timeoutMs: 1000 }))
      .rejects.toBeInstanceOf(OrbitError);
  });
});

describe('minimalEnv', () => {
  it('never forwards secrets or arbitrary environment variables', () => {
    const env = minimalEnv({
      PATH: '/bin',
      OPENAI_API_KEY: 'sk-secret',
      GITHUB_TOKEN: 'ghp_secret',
      ORBIT_API_KEY: 'secret',
    });
    expect(env.PATH).toBe('/bin');
    expect(env.OPENAI_API_KEY).toBeUndefined();
    expect(env.GITHUB_TOKEN).toBeUndefined();
    expect(env.ORBIT_API_KEY).toBeUndefined();
  });
});

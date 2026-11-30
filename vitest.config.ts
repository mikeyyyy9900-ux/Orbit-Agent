import * as path from 'node:path';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: {
    alias: {
      '@shared': path.resolve(__dirname, 'src/shared'),
      '@': path.resolve(__dirname, 'webview/src'),
      vscode: path.resolve(__dirname, 'tests/stubs/vscode.ts'),
    },
  },
  test: {
    environment: 'node',
    include: ['src/**/*.test.ts', 'webview/src/**/*.test.ts'],
    clearMocks: true,
  },
});

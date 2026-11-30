import * as path from 'node:path';
import * as esbuild from 'esbuild';

const watch = process.argv.includes('--watch');

/**
 * ADK ships optional integrations (A2A/MCP servers, cloud artifact stores,
 * SQL session stores) that are never used by Orbit Agent and are not shipped
 * with the extension. Resolve them to inert stubs so the published VSIX has
 * no runtime dependency on node_modules.
 */
const OPTIONAL_MODULES = new Set([
  'express',
  '@google-cloud/secret-manager',
  '@google-cloud/storage',
  '@google-cloud/aiplatform',
  '@mikro-orm/postgresql',
  '@mikro-orm/mysql',
  '@mikro-orm/mariadb',
  '@mikro-orm/sqlite',
  '@mikro-orm/mssql',
  '@modelcontextprotocol/sdk/client/index.js',
  '@modelcontextprotocol/sdk/client/sse.js',
  '@modelcontextprotocol/sdk/client/stdio.js',
  '@modelcontextprotocol/sdk/client/streamableHttp.js',
  'pg',
  'mysql2',
  'better-sqlite3',
]);

const optionalIntegrations = {
  name: 'orbit-optional-integrations',
  setup(build) {
    build.onResolve({ filter: /\.node$/ }, (args) => ({
      path: args.path,
      namespace: 'orbit-stub',
    }));
    build.onResolve({ filter: /.*/ }, (args) =>
      OPTIONAL_MODULES.has(args.path) ? { path: args.path, namespace: 'orbit-stub' } : undefined,
    );
    build.onLoad({ filter: /.*/, namespace: 'orbit-stub' }, () => ({
      loader: 'js',
      contents: `
        const stub = function () { return stub; };
        module.exports = new Proxy(stub, {
          get(_target, property) {
            if (property === '__esModule') return false;
            if (property === 'default') return stub;
            if (property === 'then') return undefined;
            if (property === Symbol.toPrimitive) return () => '';
            return stub;
          },
          apply() { return stub; },
          construct() { return stub; },
        });
      `,
    }));
  },
};

/** @type {esbuild.BuildOptions} */
const options = {
  entryPoints: [path.resolve('src/extension.ts')],
  outfile: path.resolve('dist/extension.js'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  sourcemap: true,
  minify: !watch,
  treeShaking: true,
  logLevel: 'info',
  legalComments: 'none',
  alias: {
    '@google/adk': path.resolve('node_modules/@google/adk/dist/cjs/index.js'),
  },
  // Only `vscode` stays external. ADK's optional integrations must be bundled
  // (or stubbed below) because the published VSIX contains no node_modules.
  external: ['vscode'],
  plugins: [optionalIntegrations],
  define: {
    'process.env.NODE_ENV': watch ? '"development"' : '"production"',
  },
};

if (watch) {
  const context = await esbuild.context(options);
  await context.watch();
  console.log('[orbit] watching extension bundle');
} else {
  await esbuild.build(options);
}

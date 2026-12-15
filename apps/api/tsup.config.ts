import { defineConfig } from 'tsup';

// Bundle workspace TypeScript packages into the API build; keep npm dependencies external.
export default defineConfig({
  entry: { index: 'src/index.ts', 'workers/pdf-text.worker': 'src/workers/pdf-text.worker.ts' },
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  clean: true,
  noExternal: [/^@roamtwice\//],
  // Every npm package stays external (resolved from node_modules at runtime); only workspace code is bundled.
  external: [/^(?!@roamtwice\/)[a-z@][^:]*$/],
  loader: { '.json': 'json' },
});

import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts'],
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

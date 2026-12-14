import { defineConfig } from 'tsup';

// Bundle workspace TypeScript packages into the API build; keep npm dependencies external.
export default defineConfig({
  entry: ['src/index.ts'],
  format: ['esm'],
  platform: 'node',
  target: 'node24',
  sourcemap: true,
  clean: true,
  noExternal: [/^@roamtwice\//],
  external: ['pg-native'],
  loader: { '.json': 'json' },
});

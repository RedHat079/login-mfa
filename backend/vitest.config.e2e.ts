import { defineConfig } from 'vitest/config';

export default defineConfig({
  resolve: { tsconfigPaths: true },
  test: {
    globals: true,
    root: './',
    include: ['**/*.e2e-spec.ts'],
    // argon2 es lento A PROPÓSITO y los archivos corren en paralelo: 5 s (por defecto) se queda corto.
    testTimeout: 30_000,
    hookTimeout: 30_000,
  },
});

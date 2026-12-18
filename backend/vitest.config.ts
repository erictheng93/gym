import { defineConfig } from 'vitest/config';
import { testDatabaseUrl } from './tests/test-database.js';

export default defineConfig({
  test: {
    globals: true,
    environment: 'node',
    setupFiles: ['./tests/setup.ts'],
    include: ['tests/**/*.test.ts'],
    // Run test files sequentially to avoid shared fixture conflicts
    fileParallelism: false,
    env: {
      NODE_ENV: 'test',
      DATABASE_URL: testDatabaseUrl,
    },
    coverage: {
      provider: 'v8',
      thresholds: { statements: 74, branches: 61, functions: 67, lines: 75 },
      reporter: ['text', 'html'],
      include: ['src/**/*.ts'],
      exclude: ['src/db/migrations/**', 'src/**/*.d.ts'],
    },
    testTimeout: 30000,
    hookTimeout: 30000,
  },
});

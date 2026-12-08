import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.ts'],
    environment: 'node',
    // Integration tests share one MySQL test database.
    fileParallelism: false,
    testTimeout: 30_000,
  },
});

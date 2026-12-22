import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    include: ['scripts/realtime-audio-reliability-test.ts'],
    reporters: ['verbose'],
    disableConsoleIntercept: true,
    testTimeout: 90_000,
    env: { NODE_ENV: 'development' },
  },
});

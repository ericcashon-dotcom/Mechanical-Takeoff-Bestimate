import { defineConfig } from 'vitest/config';

export default defineConfig({
  // The app version is compiled in by the builds (scripts/build-main.mjs, vite.config.ts);
  // unit tests get a fixed value.
  define: { __APP_VERSION__: JSON.stringify('0.0.0-test') },
  test: {
    // Unit tests live next to the core sources (*.test.ts) or under tests/unit (*.spec.ts).
    include: ['src/core/**/*.test.ts', 'tests/unit/**/*.spec.ts'],
    environment: 'node',
    // A forgotten `.only` would silently skip every other test in the file; make it an error.
    allowOnly: false,
    // Generous: other builds share this machine, and some tests start a child process or
    // type-check sample files.
    testTimeout: 60_000,
    hookTimeout: 60_000,
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/**/*.test.ts'],
      // tmp/ is git-ignored; coverage/ is not.
      reportsDirectory: 'tmp/coverage',
    },
  },
});

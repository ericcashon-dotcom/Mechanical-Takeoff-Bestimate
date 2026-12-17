import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // Unit tests live next to the core sources (*.test.ts) or under tests/unit (*.spec.ts).
    include: ['src/core/**/*.test.ts', 'tests/unit/**/*.spec.ts'],
    environment: 'node',
    // A forgotten `.only` would silently skip every other test in the file; make it an error.
    allowOnly: false,
    coverage: {
      provider: 'v8',
      include: ['src/core/**/*.ts'],
      exclude: ['src/core/**/*.test.ts'],
      // tmp/ is git-ignored; coverage/ is not.
      reportsDirectory: 'tmp/coverage',
    },
  },
});

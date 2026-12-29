import { defineConfig } from 'vitest/config';

// Date-math tests (DST transitions, local midnights) assume a zone with DST.
// Set before workers start so every test file sees the same zone.
process.env.TZ = 'America/New_York';

export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
});

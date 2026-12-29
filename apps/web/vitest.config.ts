import { defineConfig } from 'vitest/config';

// Date-math tests (DST transitions, local midnights) assume a zone with DST.
// Set before workers start so every test file sees the same zone.
process.env.TZ = 'America/New_York';

export default defineConfig({
  // .tsx tests render components with react-dom/server (no DOM needed).
  esbuild: { jsx: 'automatic' },
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts', 'test/**/*.test.tsx'],
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    projects: [
      { test: { name: 'unit', include: ['test/unit/**/*.test.ts'] } },
      // Každý soubor si pustí vlastní uzly na vlastních portech, běží proto souběžně, ale nejvýš dva.
      { test: { name: 'regtest', include: ['test/regtest/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 90_000, maxWorkers: 2 } },
      // Prohlížeč proti celé službě; před během musí být klient sestavený v režimu regtest.
      { test: { name: 'e2e', include: ['test/e2e/**/*.test.ts'], testTimeout: 60_000, hookTimeout: 90_000, maxWorkers: 2 } },
    ],
  },
});

import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    environment: 'node',
    env: {
      // Pin the optional NUSMODS_ACAD_YEAR override so test assertions never
      // depend on the current year in the shared scraper-period.json config.
      NUSMODS_ACAD_YEAR: '2017/2018',
    },
    include: ['src/**/*.test.ts'],
  },
});

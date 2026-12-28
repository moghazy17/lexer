import { cloudflareTest, readD1Migrations } from '@cloudflare/vitest-plugin';
import { defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    passWithNoTests: true,
    projects: [
      {
        test: {
          name: 'domain',
          environment: 'node',
          include: ['test/{domain,feeds,scripts}/**/*.test.ts'],
        },
      },
      {
        plugins: [
          cloudflareTest(async () => ({
            remoteBindings: false,
            miniflare: {
              compatibilityDate: '2026-10-01',
              modules: true,
              script: 'export default { fetch() { return new Response(null, { status: 204 }); } };',
              d1Databases: { DB: 'lexer-web-test' },
              bindings: { TEST_MIGRATIONS: await readD1Migrations('../pipeline/migrations') },
            },
          })),
        ],
        test: {
          name: 'workers',
          include: ['test/{store,admin}/**/*.test.ts'],
          setupFiles: ['./test/applyMigrations.ts'],
        },
      },
    ],
  },
});

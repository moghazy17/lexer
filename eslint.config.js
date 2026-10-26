import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**', 'tools/calibrate/data/**', '.e2e/**'],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // D1 access layer: may use domain/ and type-only ports/, never the orchestrator or Source adapters.
    files: ['apps/pipeline/src/store/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            { group: ['../run', '../run/*', '../sources', '../sources/*'], message: 'src/store must not import from run/ or sources/.' },
          ],
        },
      ],
    },
  },
  {
    // Pure domain: no bindings, network, storage or orchestration (Constitution II).
    files: ['apps/pipeline/src/domain/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../run', '../run/*', '../store', '../store/*', '../sources', '../sources/*', '../ports', '../ports/*'],
              message: 'src/domain must stay pure: no imports from run/, store/, sources/ or ports/.',
            },
            { group: ['cloudflare:*'], message: 'src/domain must not use Workers runtime modules.' },
          ],
        },
      ],
    },
  },
);

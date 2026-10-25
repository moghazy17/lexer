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

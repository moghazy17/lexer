import tseslint from 'typescript-eslint';

export default tseslint.config(
  {
    ignores: ['**/node_modules/**', '**/dist/**', '**/.wrangler/**', '**/.astro/**', 'tools/calibrate/data/**', '.e2e/**'],
  },
  ...tseslint.configs.recommended,
  {
    rules: {
      '@typescript-eslint/no-unused-vars': ['error', { argsIgnorePattern: '^_', varsIgnorePattern: '^_' }],
    },
  },
  {
    // Source ids come from seed/sources.json ('hf-models'); behaviour branches on the Source kind ('hf_models').
    files: ['apps/pipeline/src/**/*.ts', 'tools/calibrate/src/**/*.ts'],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector: "BinaryExpression[operator=/^[!=]==?$/]:matches([left.name=/^(sourceId|source_id)$/], [left.property.name=/^(sourceId|source_id)$/], [right.name=/^(sourceId|source_id)$/], [right.property.name=/^(sourceId|source_id)$/]):matches([left.type='Literal'], [right.type='Literal'])",
          message: 'Compare the Source kind (sourceKind / kind), not a hard-coded Source id.',
        },
      ],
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
  {
    // Pure web modules: no D1, admin identity or Workers runtime (Constitution II).
    files: ['apps/web/src/domain/**/*.ts', 'apps/web/src/feeds/**/*.ts'],
    rules: {
      'no-restricted-imports': [
        'error',
        {
          patterns: [
            {
              group: ['../store', '../store/*', '../admin', '../admin/*'],
              message: 'src/domain and src/feeds must stay pure: no imports from store/ or admin/.',
            },
            { group: ['cloudflare:*'], message: 'src/domain and src/feeds must not use Workers runtime modules.' },
          ],
        },
      ],
    },
  },
);

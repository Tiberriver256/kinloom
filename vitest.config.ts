import os from 'node:os';
import { defineConfig } from 'vitest/config';

const ISOLATED_MOCK_NODE_SUITES = ['packages/server/src/plugins/weeklyDigestPlugin.test.ts'];

const ISOLATED_MOCK_UI_SUITES = [
  'packages/ui/src/components/discussions/discussionsPerformance.test.tsx',
  'packages/ui/src/pages/deepInteractionsBehavioral.test.tsx',
  'packages/ui/src/pages/map/mapPageBehavioral.test.tsx',
  'packages/ui/src/pages/mapTreeTopBarAndPagesBehavioral.test.tsx',
  'packages/ui/src/pages/uiPagesBranchCoverage.test.tsx',
];

const JSDOM_TS_SUITES = ['packages/ui/src/machines/edgeStatesAndHelpersBehavioral.test.ts'];

const TYPST_PDF_SUITES = [
  'packages/server/src/plugins/bookPublishing/bookLayoutLinter.test.ts',
  'packages/server/src/plugins/bookPublishing/bookTypstArchivalParity.test.ts',
];

const ENV_MAX_WORKERS = Number.parseInt(
  process.env['VITEST_MAX_WORKERS'] ?? process.env['VITEST_MAX_THREADS'] ?? '',
  10
);
const DEFAULT_MAX_WORKERS =
  Number.isFinite(ENV_MAX_WORKERS) && ENV_MAX_WORKERS > 0
    ? ENV_MAX_WORKERS
    : Math.min(4, Math.max(2, os.availableParallelism()));

export default defineConfig({
  test: {
    passWithNoTests: false,
    testTimeout: 15_000,
    maxWorkers: DEFAULT_MAX_WORKERS,
    projects: [
      {
        test: {
          name: 'node',
          environment: 'node',
          pool: 'threads',
          isolate: false,
          setupFiles: ['scripts/vitest-node-setup.mjs'],
          include: [
            'packages/core/src/**/*.test.ts',
            'packages/book-backend-*/src/**/*.test.ts',
            'packages/server/src/**/*.test.ts',
            'packages/cli/src/**/*.test.ts',
            'packages/ui/src/**/*.test.ts',
            'scripts/**/*.test.ts',
            'tools/tutorials-video/src/**/*.test.ts',
          ],
          exclude: [...JSDOM_TS_SUITES, ...TYPST_PDF_SUITES, ...ISOLATED_MOCK_NODE_SUITES],
        },
      },
      {
        test: {
          name: 'node-isolated',
          environment: 'node',
          pool: 'threads',
          isolate: true,
          setupFiles: ['scripts/vitest-node-setup.mjs'],
          include: ISOLATED_MOCK_NODE_SUITES,
        },
      },
      {
        test: {
          name: 'typst-pdf',
          environment: 'node',
          pool: 'forks',
          isolate: true,
          fileParallelism: false,
          maxWorkers: 1,
          setupFiles: ['scripts/vitest-node-setup.mjs'],
          include: TYPST_PDF_SUITES,
        },
      },
      {
        test: {
          name: 'worker-miniflare',
          environment: 'node',
          pool: 'forks',
          isolate: true,
          fileParallelism: false,
          maxWorkers: 1,
          setupFiles: ['scripts/vitest-node-setup.mjs'],
          include: ['packages/worker/src/**/*.test.ts'],
        },
      },
      {
        test: {
          name: 'ui-jsdom',
          environment: 'jsdom',
          pool: 'threads',
          isolate: false,
          setupFiles: ['scripts/vitest-jsdom-setup.mjs'],
          include: ['packages/ui/src/**/*.test.tsx', ...JSDOM_TS_SUITES],
          exclude: ISOLATED_MOCK_UI_SUITES,
        },
      },
      {
        test: {
          name: 'ui-jsdom-isolated',
          environment: 'jsdom',
          pool: 'threads',
          isolate: true,
          setupFiles: ['scripts/vitest-jsdom-setup.mjs'],
          include: ISOLATED_MOCK_UI_SUITES,
        },
      },
    ],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'text-summary', 'json-summary'],
      include: ['packages/*/src/**/*.ts', 'packages/*/src/**/*.tsx'],
      exclude: [
        'packages/*/src/**/*.test.ts',
        'packages/*/src/**/*.test.tsx',
        'packages/*/src/**/index.ts',
        'packages/*/src/**/types.ts',
        'packages/server/src/testing/**',
        'packages/worker/src/testing/**',
      ],
      thresholds: {
        lines: 90,
        functions: 90,
        statements: 90,
        branches: 90,
        'packages/core/src/**': {
          lines: 90,
          functions: 90,
          statements: 90,
          branches: 90,
        },
        'packages/server/src/**': {
          lines: 90,
          functions: 90,
          statements: 90,
        },
        'packages/worker/src/**': {
          lines: 90,
          functions: 90,
          statements: 90,
        },
        'packages/ui/src/**': {
          lines: 90,
          functions: 90,
          statements: 90,
        },
        'packages/cli/src/**': {
          lines: 90,
          functions: 90,
          statements: 90,
          branches: 90,
        },
      },
    },
  },
});

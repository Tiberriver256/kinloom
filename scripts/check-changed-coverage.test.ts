import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  BYPASS_ENV_VAR,
  candidateProjectsForSource,
  classifyTestProject,
  collectChangedFiles,
  EMPTY_TREE_SHA,
  evaluateCoverageResults,
  extractDirectImportSpecifiers,
  extractUncoveredBranches,
  filterCoverageEligibleFiles,
  findDirectTestsForFiles,
  formatFailureReport,
  formatSuccessReport,
  isCoverageEligibleFile,
  parseCliArgs,
  parsePrePushStdin,
  resolveBaseSha,
  runChangedCoverageCheck,
} from './check-changed-coverage.mjs';

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

describe('check-changed-coverage stdin and git diff parsing', () => {
  it('parses standard pre-push stdin lines and ignores deleted refs', () => {
    const stdin = [
      'refs/heads/main 1111111111111111111111111111111111111111 refs/heads/main 2222222222222222222222222222222222222222',
      'refs/heads/old 0000000000000000000000000000000000000000 refs/heads/old 3333333333333333333333333333333333333333',
      'refs/heads/feat/x 4444444444444444444444444444444444444444 refs/heads/feat/x 0000000000000000000000000000000000000000',
      '',
    ].join('\n');

    expect(parsePrePushStdin(stdin)).toEqual([
      {
        localRef: 'refs/heads/main',
        localSha: '1111111111111111111111111111111111111111',
        remoteRef: 'refs/heads/main',
        remoteSha: '2222222222222222222222222222222222222222',
      },
      {
        localRef: 'refs/heads/feat/x',
        localSha: '4444444444444444444444444444444444444444',
        remoteRef: 'refs/heads/feat/x',
        remoteSha: '0000000000000000000000000000000000000000',
      },
    ]);
  });

  it('resolves base SHA from remoteSha, falls back to origin/main merge-base, then empty tree', () => {
    const existingRemote = resolveBaseSha(
      {
        localRef: 'refs/heads/main',
        localSha: 'aaaa',
        remoteRef: 'refs/heads/main',
        remoteSha: 'bbbb',
      },
      (args: string[]) => (args[0] === 'cat-file' ? '' : null)
    );
    expect(existingRemote).toBe('bbbb');

    const newBranch = resolveBaseSha(
      {
        localRef: 'refs/heads/feat/new',
        localSha: 'aaaa',
        remoteRef: 'refs/heads/feat/new',
        remoteSha: '0000000000000000000000000000000000000000',
      },
      (args: string[]) => (args[0] === 'merge-base' && args[1] === 'origin/main' ? 'cccc' : null)
    );
    expect(newBranch).toBe('cccc');

    const rootCommit = resolveBaseSha(
      {
        localRef: 'refs/heads/main',
        localSha: 'aaaa',
        remoteRef: 'refs/heads/main',
        remoteSha: '0000000000000000000000000000000000000000',
      },
      () => null
    );
    expect(rootCommit).toBe(EMPTY_TREE_SHA);
  });

  it('collects deduplicated ACMR changed files across multiple ref updates', () => {
    const calls: string[][] = [];
    const files = collectChangedFiles(
      [
        { localRef: 'refs/heads/a', localSha: 'sha1', remoteRef: 'refs/heads/a', remoteSha: 'base1' },
        { localRef: 'refs/heads/b', localSha: 'sha2', remoteRef: 'refs/heads/b', remoteSha: 'sha2' },
      ],
      (args: string[]) => {
        calls.push(args);
        if (args[0] === 'cat-file') return '';
        if (args[0] === 'diff') {
          return 'packages/core/src/domain/kinshipFinder.ts\ndocs/README.md\npackages/core/src/domain/kinshipFinder.ts\n';
        }
        return null;
      }
    );

    expect(files).toEqual(['docs/README.md', 'packages/core/src/domain/kinshipFinder.ts']);
    expect(calls.some((args) => args.includes('base1..sha1'))).toBe(true);
    expect(calls.some((args) => args.includes('sha2..sha2'))).toBe(false);
  });
});

describe('check-changed-coverage file filtering and Vitest project routing', () => {
  it('filters strictly to coverage-eligible production source files', () => {
    const candidates = [
      'packages/core/src/domain/kinshipFinder.ts',
      'packages/ui/src/plugins/bookPublishing/BookDownloadPage.tsx',
      'packages/core/src/domain/kinshipFinder.test.ts',
      'packages/ui/src/pages/MapPage.test.tsx',
      'packages/core/src/index.ts',
      'packages/core/src/types.ts',
      'packages/core/src/ambient.d.ts',
      'packages/server/src/testing/fixtures.ts',
      'packages/worker/src/testing/harness.ts',
      'packages/ui/src/generated/icons.ts',
      'docs/README.md',
      'scripts/check-changed-coverage.mjs',
      '.github/workflows/ci.yml',
      'package.json',
    ];

    expect(filterCoverageEligibleFiles(candidates)).toEqual([
      'packages/core/src/domain/kinshipFinder.ts',
      'packages/ui/src/plugins/bookPublishing/BookDownloadPage.tsx',
    ]);
    expect(isCoverageEligibleFile('packages/cli/src/commands/build.ts')).toBe(true);
    expect(isCoverageEligibleFile('packages/cli/src/commands/build.spec.ts')).toBe(false);
  });

  it('classifies test files and source files to exact Vitest projects', () => {
    expect(classifyTestProject('packages/core/src/domain/domain.test.ts')).toBe('node');
    expect(classifyTestProject('packages/ui/src/plugins/bookPublishing/bookDownloadHelpers.test.ts')).toBe(
      'node'
    );
    expect(classifyTestProject('packages/ui/src/plugins/bookPublishing/BookDownloadPage.test.tsx')).toBe(
      'ui-jsdom'
    );
    expect(classifyTestProject('packages/ui/src/machines/edgeStatesAndHelpersBehavioral.test.ts')).toBe(
      'ui-jsdom'
    );
    expect(classifyTestProject('packages/ui/src/pages/uiPagesBranchCoverage.test.tsx')).toBe(
      'ui-jsdom-isolated'
    );
    expect(classifyTestProject('packages/worker/src/index.test.ts')).toBe('worker-miniflare');
    expect(classifyTestProject('packages/server/src/plugins/weeklyDigestPlugin.test.ts')).toBe(
      'node-isolated'
    );
    expect(classifyTestProject('packages/server/src/plugins/bookPublishing/bookLayoutLinter.test.ts')).toBe(
      'typst-pdf'
    );

    expect(candidateProjectsForSource('packages/core/src/domain/kinshipFinder.ts')).toEqual(['node']);
    expect(candidateProjectsForSource('packages/worker/src/router.ts')).toEqual(['worker-miniflare']);
    expect(candidateProjectsForSource('packages/ui/src/components/Button.tsx')).toEqual([
      'node',
      'ui-jsdom',
      'ui-jsdom-isolated',
    ]);
    expect(candidateProjectsForSource('packages/server/src/plugins/bookPublishing/render.ts')).toEqual([
      'node',
      'node-isolated',
      'typst-pdf',
    ]);
  });

  it('extracts runtime relative imports while skipping type-only imports', () => {
    const sample = `
      import type { Foo } from './fooOnlyType.js';
      import { type Bar, type Baz } from './inlineTypeOnly.js';
      import {
        findKinshipPath,
        type KinshipStep,
      } from './kinshipFinder.js';
      import helper from '../shared/helper.ts';
      vi.mock('./mockedDep.js');
      const dyn = await import('./dynamicDep.js');
    `;

    expect(extractDirectImportSpecifiers(sample)).toEqual([
      './kinshipFinder.js',
      '../shared/helper.ts',
      './mockedDep.js',
      './dynamicDep.js',
    ]);
  });

  it('discovers fast node tests separately from jsdom and hegel direct tests', () => {
    const root = makeTempDir('kinloom-cov-discover-');
    const pkgDir = path.join(root, 'packages', 'ui', 'src', 'widgets');
    fs.mkdirSync(pkgDir, { recursive: true });

    fs.writeFileSync(path.join(pkgDir, 'badge.ts'), 'export const badge = (x: boolean) => (x ? 1 : 0);');
    fs.writeFileSync(
      path.join(pkgDir, 'badge.test.ts'),
      "import { badge } from './badge.js';\nexport const ok = badge(true);"
    );
    fs.writeFileSync(
      path.join(pkgDir, 'BadgeView.test.tsx'),
      "import { badge } from './badge.js';\nexport const ui = badge(false);"
    );
    fs.writeFileSync(
      path.join(pkgDir, 'badgeTypeOnly.test.ts'),
      "import type { Badge } from './badge.js';\nexport type T = Badge;"
    );

    const found = findDirectTestsForFiles(['packages/ui/src/widgets/badge.ts'], root);
    expect(found.get('packages/ui/src/widgets/badge.ts')).toEqual({
      fastTests: ['packages/ui/src/widgets/badge.test.ts'],
      otherTests: ['packages/ui/src/widgets/BadgeView.test.tsx'],
    });
  });
});

describe('check-changed-coverage threshold evaluation and formatting', () => {
  it('extracts sorted uncovered branch line numbers and types from coverage-final data', () => {
    const uncovered = extractUncoveredBranches({
      branchMap: {
        '1': {
          type: 'if',
          loc: { start: { line: 42 } },
          locations: [{ start: { line: 42 } }, { start: { line: 45 } }],
        },
        '2': {
          type: 'binary-expr',
          loc: { start: { line: 12 } },
          locations: [{ start: { line: 12 } }, { start: { line: 12 } }],
        },
      },
      b: {
        '1': [3, 0],
        '2': [0, 2],
      },
    });

    expect(uncovered).toEqual([
      { line: 12, type: 'binary-expr' },
      { line: 45, type: 'if' },
    ]);
  });

  it('fails when any changed file drops below 90% branch coverage and formats actionable diagnostics', () => {
    const file = 'packages/core/src/domain/kinshipFinder.ts';
    const evaluation = evaluateCoverageResults({
      changedFiles: [file],
      summaryData: {
        [`/repo/${file}`]: {
          branches: { total: 40, covered: 33, pct: 82.5 },
          statements: { total: 34, covered: 32, pct: 94.12 },
          functions: { total: 4, covered: 4, pct: 100 },
          lines: { total: 33, covered: 31, pct: 93.94 },
        },
      },
      finalData: {
        [`/repo/${file}`]: {
          branchMap: {
            '0': { type: 'if', locations: [{ start: { line: 88 } }, { start: { line: 92 } }] },
          },
          b: { '0': [1, 0] },
        },
      },
      threshold: 90,
      repoRoot: '/repo',
    });

    expect(evaluation.passed).toBe(false);
    expect(evaluation.fileResults[0]?.failedMetrics).toEqual(['branches']);

    const report = formatFailureReport(evaluation, 1850);
    expect(report).toContain('FAILED: V8 coverage below 90% threshold');
    expect(report).toContain(`FAIL ${file}`);
    expect(report).toContain('Branches:   82.50% (33/40)  [need >= 90%]');
    expect(report).toContain('Uncovered branches: L92 (if)');
    expect(report).toContain(`npx vitest run --coverage --coverage.include=${file}`);
    expect(report).toContain(`${BYPASS_ENV_VAR}=1 git push`);
  });

  it('fails cleanly when 0 related tests cover a newly added production file', () => {
    const file = 'packages/core/src/domain/newUntestedHelper.ts';
    const evaluation = evaluateCoverageResults({
      changedFiles: [file],
      summaryData: { total: {} },
      ranTestSuites: 0,
      threshold: 90,
      repoRoot: '/repo',
    });

    expect(evaluation.passed).toBe(false);
    expect(evaluation.fileResults[0]?.noTestsOrUncovered).toBe(true);
    expect(formatFailureReport(evaluation, 950)).toContain('0 related tests found');
  });

  it('passes when all metrics meet 90% (including files with 0 branches)', () => {
    const file = 'packages/core/src/domain/pureConstants.ts';
    const evaluation = evaluateCoverageResults({
      changedFiles: [file],
      summaryData: {
        [`/repo/${file}`]: {
          branches: { total: 0, covered: 0, pct: 100 },
          statements: { total: 10, covered: 10, pct: 100 },
          functions: { total: 2, covered: 2, pct: 100 },
          lines: { total: 10, covered: 10, pct: 100 },
        },
      },
      threshold: 90,
      repoRoot: '/repo',
    });

    expect(evaluation.passed).toBe(true);
    expect(formatSuccessReport(evaluation, 1230)).toBe(
      '[pre-push coverage] PASS: 1 file checked (Branches 100.00% | Stmts 100.00% | Funcs 100.00% | Lines 100.00%) in 1.23s'
    );
  });
});

describe('check-changed-coverage end-to-end orchestration', () => {
  it('honors KINLOOM_SKIP_PREPUSH_COVERAGE=1 without running git or Vitest', () => {
    let vitestCalled = false;
    const result = runChangedCoverageCheck({
      explicitFiles: ['packages/core/src/domain/kinshipFinder.ts'],
      env: { [BYPASS_ENV_VAR]: '1' },
      runVitest: () => {
        vitestCalled = true;
        throw new Error('should not run');
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.message).toContain(`${BYPASS_ENV_VAR}=1`);
    expect(vitestCalled).toBe(false);
  });

  it('exits 0 immediately without calling Vitest when only non-src files changed', () => {
    let vitestCalled = false;
    const result = runChangedCoverageCheck({
      stdinText: 'refs/heads/main aaaa1111 refs/heads/main bbbb2222\n',
      env: {},
      runGit: (args: string[]) => {
        if (args[0] === 'cat-file') return '';
        if (args[0] === 'diff') return 'docs/README.md\npackages/core/src/domain/domain.test.ts\n';
        return null;
      },
      runVitest: () => {
        vitestCalled = true;
        throw new Error('should not run');
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.message).toBeNull();
    expect(vitestCalled).toBe(false);
  });

  it('short-circuits after Tier 1 direct tests when coverage already meets 90%', () => {
    const invocations: Array<{ mode: string; projects: string[]; targets: string[] }> = [];
    const file = 'packages/ui/src/plugins/bookPublishing/bookDownloadHelpers.ts';

    const result = runChangedCoverageCheck({
      explicitFiles: [file],
      env: {},
      findDirectTests: () =>
        new Map([
          [
            file,
            {
              fastTests: ['packages/ui/src/plugins/bookPublishing/bookDownloadHelpers.test.ts'],
              otherTests: ['packages/ui/src/plugins/bookPublishing/BookDownloadPage.test.tsx'],
            },
          ],
        ]),
      runVitest: (opts) => {
        invocations.push({ mode: opts.mode, projects: opts.projects, targets: opts.targets });
        return {
          exitCode: 0,
          stdout: '',
          stderr: '',
          testResults: { numTotalTestSuites: 1, numFailedTestSuites: 0, numFailedTests: 0 },
          summaryData: {
            [file]: {
              branches: { total: 95, covered: 89, pct: 93.68 },
              statements: { total: 75, covered: 74, pct: 98.66 },
              functions: { total: 14, covered: 14, pct: 100 },
              lines: { total: 74, covered: 73, pct: 98.64 },
            },
          },
          finalData: null,
        };
      },
      now: (() => {
        let t = 0;
        return () => {
          t += 1400;
          return t;
        };
      })(),
    });

    expect(result.exitCode).toBe(0);
    expect(result.message).toContain('PASS: 1 file checked');
    expect(invocations).toEqual([
      {
        mode: 'run',
        projects: ['node'],
        targets: ['packages/ui/src/plugins/bookPublishing/bookDownloadHelpers.test.ts'],
      },
    ]);
  });

  it('escalates from Tier 1 to Tier 2 related tests when direct tests are below 90%', () => {
    const invocations: string[] = [];
    const file = 'packages/core/src/domain/kinshipFinder.ts';

    const result = runChangedCoverageCheck({
      explicitFiles: [file],
      env: {},
      findDirectTests: () =>
        new Map([[file, { fastTests: ['packages/core/src/domain/domain.test.ts'], otherTests: [] }]]),
      runVitest: (opts) => {
        invocations.push(opts.mode);
        const branchPct = opts.mode === 'run' ? 63.87 : 96.33;
        const branchCovered = opts.mode === 'run' ? 122 : 184;
        return {
          exitCode: opts.mode === 'run' ? 1 : 0,
          stdout: '',
          stderr: '',
          testResults: { numTotalTestSuites: 1, numFailedTestSuites: 0, numFailedTests: 0 },
          summaryData: {
            [file]: {
              branches: { total: 191, covered: branchCovered, pct: branchPct },
              statements: { total: 260, covered: 259, pct: 99.61 },
              functions: { total: 14, covered: 14, pct: 100 },
              lines: { total: 258, covered: 257, pct: 99.61 },
            },
          },
          finalData: null,
        };
      },
    });

    expect(result.exitCode).toBe(0);
    expect(invocations).toEqual(['run', 'related']);
  });

  it('warns and skips cleanly when changed production files exceed the cap', () => {
    const manyFiles = Array.from({ length: 26 }, (_, i) => `packages/core/src/mod${i}.ts`);
    let vitestCalled = false;

    const result = runChangedCoverageCheck({
      explicitFiles: manyFiles,
      env: {},
      runVitest: () => {
        vitestCalled = true;
        throw new Error('should not run');
      },
    });

    expect(result.exitCode).toBe(0);
    expect(result.message).toContain('26 production files changed');
    expect(result.message).toContain('npm run test:coverage');
    expect(vitestCalled).toBe(false);
  });

  it('parses CLI arguments for --stdin, --base, and --files', () => {
    expect(parseCliArgs(['--stdin'])).toEqual({
      readStdin: true,
      baseRef: null,
      explicitFiles: null,
    });
    expect(parseCliArgs(['--base', 'origin/main'])).toEqual({
      readStdin: false,
      baseRef: 'origin/main',
      explicitFiles: null,
    });
    expect(parseCliArgs(['--files', 'packages/core/src/a.ts', 'packages/ui/src/b.tsx'])).toEqual({
      readStdin: false,
      baseRef: null,
      explicitFiles: ['packages/core/src/a.ts', 'packages/ui/src/b.tsx'],
    });
  });
});

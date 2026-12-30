#!/usr/bin/env node
/**
 * Fast diff-scoped V8 branch/line/statement/function coverage gate for git pre-push.
 *
 * Execution tiers:
 * 1. Fast-exit (<50 ms): skips Vitest completely when no coverage-eligible production
 *    files under `packages/<pkg>/src/` changed.
 * 2. Tier 1 direct tests (~1-4 s): statically resolves direct test importers and co-located
 *    tests in the changed package(s) and runs only their Vitest project(s). Because V8
 *    coverage is monotonic under test-set union, any file meeting >= 90% in Tier 1 is
 *    guaranteed to meet >= 90% under the full suite.
 * 3. Tier 2 related fallback: runs `vitest related` only for files still below threshold
 *    or without direct tests, avoiding false failures when indirect/integration/Hegel tests
 *    cover remaining branches.
 */
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import process from 'node:process';
import { fileURLToPath } from 'node:url';

const THIS_FILE = fileURLToPath(import.meta.url);
const REPO_ROOT = path.resolve(path.dirname(THIS_FILE), '..');

export const COVERAGE_THRESHOLD_PCT = 90;
export const MAX_DIFF_FILES_DEFAULT = 25;
export const BYPASS_ENV_VAR = 'KINLOOM_SKIP_PREPUSH_COVERAGE';
export const EMPTY_TREE_SHA = '4b825dc642cb6eb9a060e54bf8d69288f1497b36';
export const ZERO_SHA_RE = /^0+$/;

const ISOLATED_MOCK_NODE_SUITES = new Set(['packages/server/src/plugins/weeklyDigestPlugin.test.ts']);

const ISOLATED_MOCK_UI_SUITES = new Set([
  'packages/ui/src/components/discussions/discussionsPerformance.test.tsx',
  'packages/ui/src/pages/deepInteractionsBehavioral.test.tsx',
  'packages/ui/src/pages/map/mapPageBehavioral.test.tsx',
  'packages/ui/src/pages/mapTreeTopBarAndPagesBehavioral.test.tsx',
  'packages/ui/src/pages/uiPagesBranchCoverage.test.tsx',
]);

const JSDOM_TS_SUITES = new Set(['packages/ui/src/machines/edgeStatesAndHelpersBehavioral.test.ts']);

const TYPST_PDF_SUITES = new Set([
  'packages/server/src/plugins/bookPublishing/bookLayoutLinter.test.ts',
  'packages/server/src/plugins/bookPublishing/bookTypstArchivalParity.test.ts',
]);

const COVERAGE_ELIGIBLE_INCLUDE_RE = /^packages\/[^/]+\/src\/.+\.(?:ts|tsx)$/;
const COVERAGE_ELIGIBLE_EXCLUDE_RES = [
  /\.(?:test|spec)\.(?:ts|tsx)$/,
  /\.d\.ts$/,
  /(?:^|\/)(?:index|types)\.ts$/,
  /^packages\/(?:server|worker)\/src\/testing\//,
  /(?:^|\/)generated\//,
  /^packages\/core\/src\/changelogs\/builtinModuleChangelogs\.ts$/,
];

const METRIC_KEYS = ['branches', 'statements', 'functions', 'lines'];
const METRIC_LABELS = {
  branches: 'Branches',
  statements: 'Statements',
  functions: 'Functions',
  lines: 'Lines',
};

function toPosixPath(filePath) {
  return filePath.replaceAll('\\', '/').replace(/^\.\//, '');
}

/**
 * Parse git pre-push stdin lines: `<local_ref> <local_sha> <remote_ref> <remote_sha>`.
 * Skips blank lines and remote-ref deletions where `local_sha` is all zeroes.
 */
export function parsePrePushStdin(stdinText) {
  const updates = [];
  for (const rawLine of stdinText.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) {
      continue;
    }
    const parts = line.split(/\s+/);
    if (parts.length < 4) {
      continue;
    }
    const [localRef, localSha, remoteRef, remoteSha] = parts;
    if (!localSha || ZERO_SHA_RE.test(localSha)) {
      continue;
    }
    updates.push({ localRef, localSha, remoteRef, remoteSha });
  }
  return updates;
}

function defaultRunGit(args, repoRoot = REPO_ROOT) {
  try {
    return execFileSync('git', args, {
      cwd: repoRoot,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
    }).trim();
  } catch {
    return null;
  }
}

/**
 * Resolve the diff base commit for one pre-push ref update.
 * Uses `remoteSha` when it is non-zero and present locally; otherwise falls back to
 * `merge-base` against default branches, or git's empty tree for root pushes.
 */
export function resolveBaseSha(refUpdate, runGit = defaultRunGit) {
  const { localRef, localSha, remoteSha } = refUpdate;
  if (remoteSha && !ZERO_SHA_RE.test(remoteSha)) {
    const exists = runGit(['cat-file', '-e', `${remoteSha}^{commit}`]);
    if (exists !== null) {
      return remoteSha;
    }
  }

  const candidates = ['origin/main', 'origin/master'];
  if (localRef !== 'refs/heads/main') {
    candidates.push('main');
  }
  if (localRef !== 'refs/heads/master') {
    candidates.push('master');
  }

  for (const candidate of candidates) {
    const base = runGit(['merge-base', candidate, localSha]);
    if (base) {
      return base;
    }
  }

  return EMPTY_TREE_SHA;
}

/**
 * Collect deduplicated Added/Copied/Modified/Renamed file paths across all ref updates.
 */
export function collectChangedFiles(refUpdates, runGit = defaultRunGit) {
  const changed = new Set();
  for (const update of refUpdates) {
    const baseSha = resolveBaseSha(update, runGit);
    if (baseSha === update.localSha) {
      continue;
    }
    const diffRange = `${baseSha}..${update.localSha}`;
    const output = runGit(['diff', '--name-only', '--diff-filter=ACMR', diffRange]);
    if (!output) {
      continue;
    }
    for (const line of output.split(/\r?\n/)) {
      const normalized = toPosixPath(line.trim());
      if (normalized) {
        changed.add(normalized);
      }
    }
  }
  return [...changed].sort();
}

/**
 * Match the coverage eligibility rules in `vitest.config.ts`, excluding tests,
 * type declarations, barrels, testing helpers, and generated artifacts.
 */
export function isCoverageEligibleFile(filePath) {
  const normalized = toPosixPath(filePath);
  if (!COVERAGE_ELIGIBLE_INCLUDE_RE.test(normalized)) {
    return false;
  }
  return !COVERAGE_ELIGIBLE_EXCLUDE_RES.some((pattern) => pattern.test(normalized));
}

export function filterCoverageEligibleFiles(filePaths) {
  return [...new Set(filePaths.map(toPosixPath).filter(isCoverageEligibleFile))].sort();
}

/**
 * Map a test file path to the exact Vitest project name configured in `vitest.config.ts`.
 */
export function classifyTestProject(testFilePath) {
  const normalized = toPosixPath(testFilePath);
  if (ISOLATED_MOCK_NODE_SUITES.has(normalized)) {
    return 'node-isolated';
  }
  if (TYPST_PDF_SUITES.has(normalized)) {
    return 'typst-pdf';
  }
  if (normalized.startsWith('packages/worker/src/')) {
    return 'worker-miniflare';
  }
  if (ISOLATED_MOCK_UI_SUITES.has(normalized)) {
    return 'ui-jsdom-isolated';
  }
  if (JSDOM_TS_SUITES.has(normalized) || normalized.endsWith('.test.tsx')) {
    return 'ui-jsdom';
  }
  return 'node';
}

/**
 * Return the minimal list of Vitest projects that can execute tests for a production file.
 */
export function candidateProjectsForSource(sourceFilePath) {
  const normalized = toPosixPath(sourceFilePath);
  if (normalized.startsWith('packages/ui/src/')) {
    return ['node', 'ui-jsdom', 'ui-jsdom-isolated'];
  }
  if (normalized.startsWith('packages/worker/src/')) {
    return ['worker-miniflare'];
  }
  if (normalized.startsWith('packages/server/src/plugins/bookPublishing/')) {
    return ['node', 'node-isolated', 'typst-pdf'];
  }
  if (normalized.startsWith('packages/server/src/')) {
    return ['node', 'node-isolated'];
  }
  return ['node'];
}

function stripExtension(filePath) {
  return filePath.replace(/\.(?:tsx|ts|jsx|js|mjs|cjs)$/, '');
}

/**
 * Extract relative runtime import/mock specifiers from a TypeScript test file.
 * Skips `import type` and all-type named imports so type-only references do not
 * schedule unrelated tests.
 */
export function extractDirectImportSpecifiers(sourceCode) {
  const specifiers = new Set();

  const staticRe = /(?:^|[\n;{}])\s*(?:import|export)\s+(?!type\b)([\s\S]*?\s+from\s+)?['"](\.[^'"\n]+)['"]/g;
  let match;
  while ((match = staticRe.exec(sourceCode)) !== null) {
    const clause = match[1] ?? '';
    const spec = match[2];
    if (!spec) {
      continue;
    }
    const braceMatch = /\{([\s\S]*?)\}/.exec(clause);
    if (braceMatch && !/^[^{]*,\s*\{/.test(clause) && !/\*\s+as\s+/.test(clause)) {
      const names = braceMatch[1]
        .split(',')
        .map((entry) => entry.trim())
        .filter(Boolean);
      if (names.length > 0 && names.every((entry) => entry.startsWith('type '))) {
        continue;
      }
    }
    specifiers.add(spec);
  }

  const callRe = /(?:\bvi\.mock|\bimport)\s*\(\s*['"](\.[^'"\n]+)['"]/g;
  while ((match = callRe.exec(sourceCode)) !== null) {
    if (match[1]) {
      specifiers.add(match[1]);
    }
  }

  return [...specifiers];
}

export function resolveRelativeModuleTarget(fromFilePath, specifier) {
  const dir = path.posix.dirname(toPosixPath(fromFilePath));
  return stripExtension(path.posix.normalize(path.posix.join(dir, specifier)));
}

function walkTestFilesInDir(absDir, relPrefix, out = []) {
  if (!fs.existsSync(absDir)) {
    return out;
  }
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name === '.git') {
      continue;
    }
    const nextAbs = path.join(absDir, entry.name);
    const nextRel = `${relPrefix}/${entry.name}`;
    if (entry.isDirectory()) {
      walkTestFilesInDir(nextAbs, nextRel, out);
    } else if (/\.test\.(?:ts|tsx)$/.test(entry.name)) {
      out.push(nextRel);
    }
  }
  return out;
}

function packageSrcPrefix(filePath) {
  const match = /^(packages\/[^/]+\/src)\//.exec(toPosixPath(filePath));
  return match ? match[1] : null;
}

/**
 * Find direct test files inside each changed file's package.
 * Partitions discovered tests into fast node tests (non-hegel) and other direct tests
 * so pure helpers do not pay JSDOM or fuzz-suite startup cost when fast unit tests
 * already satisfy >= 90% coverage.
 */
export function findDirectTestsForFiles(changedFiles, repoRoot = REPO_ROOT) {
  const targetsByPackage = new Map();
  const targetMetaByNoExt = new Map();

  for (const file of changedFiles) {
    const normalized = toPosixPath(file);
    const pkgSrc = packageSrcPrefix(normalized);
    if (!pkgSrc) {
      continue;
    }
    const noExt = stripExtension(normalized);
    const dir = path.posix.dirname(normalized);
    const stem = path.posix.basename(noExt).toLowerCase();
    targetMetaByNoExt.set(noExt, { file: normalized, dir, stem });

    const list = targetsByPackage.get(pkgSrc) ?? [];
    list.push(noExt);
    targetsByPackage.set(pkgSrc, list);
  }

  const perFile = new Map();
  for (const file of changedFiles) {
    perFile.set(toPosixPath(file), { fastTests: [], otherTests: [] });
  }

  for (const [pkgSrc, targetNoExts] of targetsByPackage.entries()) {
    const targetSet = new Set(targetNoExts);
    const testFiles = walkTestFilesInDir(path.join(repoRoot, pkgSrc), pkgSrc);

    for (const testRel of testFiles) {
      const testDir = path.posix.dirname(testRel);
      const testBaseLower = path.posix.basename(testRel).toLowerCase();
      const matchedFiles = new Set();

      // Match co-located sibling tests even if they import via a package barrel.
      for (const noExt of targetNoExts) {
        const meta = targetMetaByNoExt.get(noExt);
        if (!meta || meta.dir !== testDir) {
          continue;
        }
        if (
          testBaseLower.startsWith(`${meta.stem}.`) ||
          testBaseLower.startsWith(`${meta.stem}branchcoverage.`)
        ) {
          matchedFiles.add(meta.file);
        }
      }

      let sourceCode = '';
      try {
        sourceCode = fs.readFileSync(path.join(repoRoot, testRel), 'utf8');
      } catch {
        continue;
      }

      for (const spec of extractDirectImportSpecifiers(sourceCode)) {
        const resolved = resolveRelativeModuleTarget(testRel, spec);
        if (targetSet.has(resolved)) {
          const meta = targetMetaByNoExt.get(resolved);
          if (meta) {
            matchedFiles.add(meta.file);
          }
        }
      }

      if (matchedFiles.size === 0) {
        continue;
      }

      const project = classifyTestProject(testRel);
      const isFastNode = project === 'node' && !testRel.endsWith('.hegel.test.ts');
      for (const targetFile of matchedFiles) {
        const bucket = perFile.get(targetFile);
        if (!bucket) {
          continue;
        }
        if (isFastNode) {
          bucket.fastTests.push(testRel);
        } else {
          bucket.otherTests.push(testRel);
        }
      }
    }
  }

  for (const bucket of perFile.values()) {
    bucket.fastTests.sort();
    bucket.otherTests.sort();
  }

  return perFile;
}

/**
 * Extract sorted, deduplicated uncovered branch locations from one file entry
 * in Istanbul/V8 `coverage-final.json`.
 */
export function extractUncoveredBranches(fileCoverageData) {
  if (!fileCoverageData?.b || !fileCoverageData.branchMap) {
    return [];
  }
  const seen = new Set();
  const uncovered = [];
  for (const [branchId, counts] of Object.entries(fileCoverageData.b)) {
    const meta = fileCoverageData.branchMap[branchId];
    if (!meta || !Array.isArray(counts)) {
      continue;
    }
    counts.forEach((hits, armIdx) => {
      if (hits !== 0) {
        return;
      }
      const loc = meta.locations?.[armIdx] ?? meta.loc;
      const line = loc?.start?.line ?? meta.line ?? null;
      if (typeof line !== 'number') {
        return;
      }
      const type = meta.type ?? 'branch';
      const key = `${line}:${type}`;
      if (seen.has(key)) {
        return;
      }
      seen.add(key);
      uncovered.push({ line, type });
    });
  }
  uncovered.sort((a, b) => a.line - b.line || a.type.localeCompare(b.type));
  return uncovered;
}

function computeTruncatedPct(covered, total) {
  if (total === 0) {
    return 100;
  }
  return Math.floor((covered / total) * 10000) / 100;
}

function normalizeMetric(metric) {
  if (!metric || typeof metric.total !== 'number') {
    return { total: 0, covered: 0, pct: 0 };
  }
  if (metric.total === 0) {
    return { total: 0, covered: 0, pct: 100 };
  }
  const pct = typeof metric.pct === 'number' ? metric.pct : computeTruncatedPct(metric.covered, metric.total);
  return { total: metric.total, covered: metric.covered, pct };
}

function findCoverageEntry(record, relFilePath, repoRoot) {
  if (!record || typeof record !== 'object') {
    return null;
  }
  const normalizedRel = toPosixPath(relFilePath);
  const absCandidate = path.resolve(repoRoot, normalizedRel);
  if (record[absCandidate]) {
    return record[absCandidate];
  }
  if (record[normalizedRel]) {
    return record[normalizedRel];
  }
  const suffix = `/${normalizedRel}`;
  for (const [key, value] of Object.entries(record)) {
    if (key === 'total') {
      continue;
    }
    const normalizedKey = toPosixPath(key);
    if (normalizedKey === normalizedRel || normalizedKey.endsWith(suffix)) {
      return value;
    }
  }
  return null;
}

/**
 * Evaluate per-file and aggregate coverage against the configured threshold.
 */
export function evaluateCoverageResults({
  changedFiles,
  summaryData,
  finalData = null,
  threshold = COVERAGE_THRESHOLD_PCT,
  ranTestSuites = 1,
  repoRoot = REPO_ROOT,
}) {
  const fileResults = [];
  const aggTotals = {
    branches: { total: 0, covered: 0 },
    statements: { total: 0, covered: 0 },
    functions: { total: 0, covered: 0 },
    lines: { total: 0, covered: 0 },
  };

  for (const rawFile of changedFiles) {
    const file = toPosixPath(rawFile);
    const summaryEntry = findCoverageEntry(summaryData, file, repoRoot);
    const finalEntry = findCoverageEntry(finalData, file, repoRoot);

    if (!summaryEntry) {
      fileResults.push({
        file,
        passed: false,
        noTestsOrUncovered: true,
        reason: ranTestSuites === 0 ? '0 related tests found' : 'file was not executed by any related test',
        metrics: {
          branches: { total: 0, covered: 0, pct: 0 },
          statements: { total: 0, covered: 0, pct: 0 },
          functions: { total: 0, covered: 0, pct: 0 },
          lines: { total: 0, covered: 0, pct: 0 },
        },
        failedMetrics: ['branches', 'statements', 'functions', 'lines'],
        uncoveredBranches: [],
      });
      continue;
    }

    const metrics = {};
    const failedMetrics = [];
    for (const key of METRIC_KEYS) {
      const normalized = normalizeMetric(summaryEntry[key]);
      metrics[key] = normalized;
      aggTotals[key].total += normalized.total;
      aggTotals[key].covered += normalized.covered;
      if (normalized.total > 0 && normalized.pct < threshold) {
        failedMetrics.push(key);
      }
    }

    fileResults.push({
      file,
      passed: failedMetrics.length === 0,
      noTestsOrUncovered: false,
      reason: null,
      metrics,
      failedMetrics,
      uncoveredBranches: extractUncoveredBranches(finalEntry),
    });
  }

  const aggregate = {};
  const aggregateFailedMetrics = [];
  for (const key of METRIC_KEYS) {
    const { total, covered } = aggTotals[key];
    const pct = computeTruncatedPct(covered, total);
    aggregate[key] = { total, covered, pct };
    if (total > 0 && pct < threshold) {
      aggregateFailedMetrics.push(key);
    }
  }

  const passed = fileResults.every((entry) => entry.passed) && aggregateFailedMetrics.length === 0;

  return {
    passed,
    threshold,
    fileResults,
    aggregate,
    aggregateFailedMetrics,
  };
}

function formatPct(pct) {
  return `${pct.toFixed(2)}%`;
}

export function formatSuccessReport(evaluation, elapsedMs) {
  const count = evaluation.fileResults.length;
  const noun = count === 1 ? 'file' : 'files';
  const agg = evaluation.aggregate;
  const seconds = (elapsedMs / 1000).toFixed(2);
  return `[pre-push coverage] PASS: ${count} ${noun} checked (Branches ${formatPct(agg.branches.pct)} | Stmts ${formatPct(agg.statements.pct)} | Funcs ${formatPct(agg.functions.pct)} | Lines ${formatPct(agg.lines.pct)}) in ${seconds}s`;
}

export function formatFailureReport(evaluation, elapsedMs) {
  const seconds = (elapsedMs / 1000).toFixed(2);
  const lines = [
    `[pre-push coverage] FAILED: V8 coverage below ${evaluation.threshold}% threshold on changed files (${seconds}s)`,
    '',
  ];

  for (const entry of evaluation.fileResults) {
    if (entry.passed) {
      continue;
    }
    lines.push(`  FAIL ${entry.file}`);
    if (entry.noTestsOrUncovered) {
      lines.push(`       Reason: ${entry.reason} (0.00% coverage; need >= ${evaluation.threshold}%)`);
    } else {
      for (const key of METRIC_KEYS) {
        const m = entry.metrics[key];
        const label = `${METRIC_LABELS[key]}:`.padEnd(12, ' ');
        const mark = entry.failedMetrics.includes(key) ? `  [need >= ${evaluation.threshold}%]` : '';
        lines.push(`       ${label}${formatPct(m.pct)} (${m.covered}/${m.total})${mark}`);
      }
      if (entry.uncoveredBranches.length > 0) {
        const preview = entry.uncoveredBranches
          .slice(0, 12)
          .map((item) => `L${item.line} (${item.type})`)
          .join(', ');
        const extra =
          entry.uncoveredBranches.length > 12 ? `, +${entry.uncoveredBranches.length - 12} more` : '';
        lines.push(`       Uncovered branches: ${preview}${extra}`);
      }
    }
    lines.push('       Inspect locally:');
    lines.push(`         npx vitest run --coverage --coverage.include=${entry.file}`);
    lines.push('');
  }

  const count = evaluation.fileResults.length;
  const noun = count === 1 ? 'file' : 'files';
  const agg = evaluation.aggregate;
  lines.push(
    `  Aggregate (${count} ${noun}): Branches ${formatPct(agg.branches.pct)} | Stmts ${formatPct(agg.statements.pct)} | Funcs ${formatPct(agg.functions.pct)} | Lines ${formatPct(agg.lines.pct)}`
  );
  lines.push('');
  lines.push('Bypass (emergencies only):');
  lines.push(`  ${BYPASS_ENV_VAR}=1 git push`);

  return lines.join('\n');
}

function defaultRunVitest({ mode, targets, projects, includeFiles, repoRoot }) {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-prepush-cov-'));
  const resultsFile = path.join(tmpDir, 'vitest-results.json');
  const vitestBin = path.join(
    repoRoot,
    'node_modules',
    '.bin',
    process.platform === 'win32' ? 'vitest.cmd' : 'vitest'
  );
  const cmd = fs.existsSync(vitestBin) ? vitestBin : 'npx';
  const args = fs.existsSync(vitestBin) ? [] : ['vitest'];

  if (mode === 'related') {
    args.push('related', ...targets, '--run', '--passWithNoTests');
  } else {
    args.push('run', ...targets);
  }

  for (const project of projects) {
    args.push('--project', project);
  }

  args.push(
    '--reporter=json',
    `--outputFile=${resultsFile}`,
    '--coverage',
    '--coverage.provider=v8',
    '--coverage.reporter=json-summary',
    '--coverage.reporter=json',
    `--coverage.reportsDirectory=${tmpDir}`,
    '--coverage.reportOnFailure=true',
    '--coverage.thresholds.lines=0',
    '--coverage.thresholds.functions=0',
    '--coverage.thresholds.statements=0',
    '--coverage.thresholds.branches=0'
  );

  for (const includeFile of includeFiles) {
    args.push(`--coverage.include=${includeFile}`);
  }

  try {
    const proc = spawnSync(cmd, args, {
      cwd: repoRoot,
      encoding: 'utf8',
      env: { ...process.env, NO_COLOR: '1' },
      maxBuffer: 32 * 1024 * 1024,
    });

    const readJson = (filePath) => {
      if (!fs.existsSync(filePath)) {
        return null;
      }
      try {
        return JSON.parse(fs.readFileSync(filePath, 'utf8'));
      } catch {
        return null;
      }
    };

    return {
      exitCode: proc.status ?? 1,
      stdout: proc.stdout ?? '',
      stderr: proc.stderr ?? '',
      testResults: readJson(resultsFile),
      summaryData: readJson(path.join(tmpDir, 'coverage-summary.json')),
      finalData: readJson(path.join(tmpDir, 'coverage-final.json')),
    };
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

function collectFailedTestDetails(testResults) {
  if (!testResults || !Array.isArray(testResults.testResults)) {
    return [];
  }
  const failures = [];
  for (const suite of testResults.testResults) {
    if (suite.status !== 'failed') {
      continue;
    }
    const failingAssertions = Array.isArray(suite.assertionResults)
      ? suite.assertionResults.filter((item) => item.status === 'failed')
      : [];
    if (failingAssertions.length === 0) {
      failures.push(`${toPosixPath(path.relative(REPO_ROOT, suite.name ?? ''))}: suite failed`);
      continue;
    }
    for (const assertion of failingAssertions.slice(0, 5)) {
      failures.push(
        `${toPosixPath(path.relative(REPO_ROOT, suite.name ?? ''))} > ${assertion.fullName ?? assertion.title}`
      );
    }
  }
  return failures;
}

function hasTestFailures(vitestOutcome) {
  const results = vitestOutcome.testResults;
  if (!results) {
    return vitestOutcome.exitCode !== 0 && !vitestOutcome.summaryData;
  }
  return (results.numFailedTestSuites ?? 0) > 0 || (results.numFailedTests ?? 0) > 0;
}

function mergeFinalEvaluation(changedFiles, resultsByFile, threshold) {
  const fileResults = [];
  const aggTotals = {
    branches: { total: 0, covered: 0 },
    statements: { total: 0, covered: 0 },
    functions: { total: 0, covered: 0 },
    lines: { total: 0, covered: 0 },
  };

  for (const file of changedFiles) {
    const entry = resultsByFile.get(file);
    if (!entry) {
      continue;
    }
    fileResults.push(entry);
    if (!entry.noTestsOrUncovered) {
      for (const key of METRIC_KEYS) {
        aggTotals[key].total += entry.metrics[key].total;
        aggTotals[key].covered += entry.metrics[key].covered;
      }
    }
  }

  const aggregate = {};
  const aggregateFailedMetrics = [];
  for (const key of METRIC_KEYS) {
    const { total, covered } = aggTotals[key];
    const pct = computeTruncatedPct(covered, total);
    aggregate[key] = { total, covered, pct };
    if (total > 0 && pct < threshold) {
      aggregateFailedMetrics.push(key);
    }
  }

  const passed = fileResults.every((entry) => entry.passed) && aggregateFailedMetrics.length === 0;

  return {
    passed,
    threshold,
    fileResults,
    aggregate,
    aggregateFailedMetrics,
  };
}

/**
 * Execute the diff-scoped pre-push coverage check and return `{ exitCode, message }`.
 */
export function runChangedCoverageCheck({
  stdinText = '',
  explicitFiles = null,
  baseRef = null,
  repoRoot = REPO_ROOT,
  env = process.env,
  runGit = (args) => defaultRunGit(args, repoRoot),
  runVitest = defaultRunVitest,
  findDirectTests = findDirectTestsForFiles,
  now = () => performance.now(),
} = {}) {
  const startedAt = now();

  if (env[BYPASS_ENV_VAR] === '1') {
    return {
      exitCode: 0,
      message: `[pre-push coverage] Skipped because ${BYPASS_ENV_VAR}=1 is set.`,
    };
  }

  const parsedThreshold = Number.parseFloat(env.KINLOOM_COVERAGE_THRESHOLD ?? '');
  const threshold =
    Number.isFinite(parsedThreshold) && parsedThreshold >= 0 && parsedThreshold <= 100
      ? parsedThreshold
      : COVERAGE_THRESHOLD_PCT;

  const parsedMaxFiles = Number.parseInt(env.KINLOOM_PREPUSH_MAX_FILES ?? '', 10);
  const maxFiles =
    Number.isFinite(parsedMaxFiles) && parsedMaxFiles > 0 ? parsedMaxFiles : MAX_DIFF_FILES_DEFAULT;

  let rawChangedFiles = [];
  if (Array.isArray(explicitFiles)) {
    rawChangedFiles = explicitFiles;
  } else if (baseRef) {
    const output = runGit(['diff', '--name-only', '--diff-filter=ACMR', `${baseRef}..HEAD`]);
    rawChangedFiles = output ? output.split(/\r?\n/).filter(Boolean) : [];
  } else {
    const updates = parsePrePushStdin(stdinText);
    rawChangedFiles = collectChangedFiles(updates, runGit);
  }

  const eligibleFiles = filterCoverageEligibleFiles(rawChangedFiles).filter((relPath) => {
    if (explicitFiles && runVitest !== defaultRunVitest) {
      return true;
    }
    return fs.existsSync(path.join(repoRoot, relPath));
  });

  if (eligibleFiles.length === 0) {
    return {
      exitCode: 0,
      message: null,
    };
  }

  if (eligibleFiles.length > maxFiles) {
    return {
      exitCode: 0,
      message: [
        `[pre-push coverage] Warning: ${eligibleFiles.length} production files changed (above fast-hook cap of ${maxFiles}).`,
        'Skipping targeted pre-push coverage so push does not stall. Run `npm run test:coverage` to verify full thresholds.',
      ].join('\n'),
    };
  }

  const resultsByFile = new Map();
  const directTestsMap = findDirectTests(eligibleFiles, repoRoot);

  const tier1Tests = new Set();
  const tier1Files = [];
  const remainingForTier2 = [];

  for (const file of eligibleFiles) {
    const bucket = directTestsMap.get(file);
    const selected =
      bucket && bucket.fastTests.length > 0
        ? bucket.fastTests
        : bucket && bucket.otherTests.length > 0
          ? bucket.otherTests
          : [];
    if (selected.length > 0) {
      tier1Files.push(file);
      for (const testFile of selected) {
        tier1Tests.add(testFile);
      }
    } else {
      remainingForTier2.push(file);
    }
  }

  if (tier1Tests.size > 0) {
    const testList = [...tier1Tests].sort();
    const projects = [...new Set(testList.map(classifyTestProject))];
    const tier1Outcome = runVitest({
      mode: 'run',
      targets: testList,
      projects,
      includeFiles: tier1Files,
      repoRoot,
    });

    if (hasTestFailures(tier1Outcome)) {
      const failedNames = collectFailedTestDetails(tier1Outcome.testResults);
      const detailLines =
        failedNames.length > 0
          ? failedNames.map((name) => `  - ${name}`)
          : [tier1Outcome.stderr.trim() || tier1Outcome.stdout.trim() || 'Vitest exited non-zero.'];
      return {
        exitCode: 1,
        message: [
          '[pre-push coverage] FAILED: unit tests failed while measuring changed-file coverage.',
          ...detailLines,
        ].join('\n'),
      };
    }

    const tier1Eval = evaluateCoverageResults({
      changedFiles: tier1Files,
      summaryData: tier1Outcome.summaryData,
      finalData: tier1Outcome.finalData,
      threshold,
      ranTestSuites: tier1Outcome.testResults?.numTotalTestSuites ?? testList.length,
      repoRoot,
    });

    for (const entry of tier1Eval.fileResults) {
      if (entry.passed) {
        resultsByFile.set(entry.file, entry);
      } else {
        remainingForTier2.push(entry.file);
      }
    }
  }

  if (remainingForTier2.length > 0) {
    const projects = [...new Set(remainingForTier2.flatMap((file) => candidateProjectsForSource(file)))];
    const tier2Outcome = runVitest({
      mode: 'related',
      targets: remainingForTier2,
      projects,
      includeFiles: remainingForTier2,
      repoRoot,
    });

    if (hasTestFailures(tier2Outcome)) {
      const failedNames = collectFailedTestDetails(tier2Outcome.testResults);
      const detailLines =
        failedNames.length > 0
          ? failedNames.map((name) => `  - ${name}`)
          : [tier2Outcome.stderr.trim() || tier2Outcome.stdout.trim() || 'Vitest exited non-zero.'];
      return {
        exitCode: 1,
        message: [
          '[pre-push coverage] FAILED: related tests failed while measuring changed-file coverage.',
          ...detailLines,
        ].join('\n'),
      };
    }

    const tier2Eval = evaluateCoverageResults({
      changedFiles: remainingForTier2,
      summaryData: tier2Outcome.summaryData,
      finalData: tier2Outcome.finalData,
      threshold,
      ranTestSuites: tier2Outcome.testResults?.numTotalTestSuites ?? 0,
      repoRoot,
    });

    for (const entry of tier2Eval.fileResults) {
      resultsByFile.set(entry.file, entry);
    }
  }

  const finalEval = mergeFinalEvaluation(eligibleFiles, resultsByFile, threshold);
  const elapsedMs = Math.max(0, now() - startedAt);

  if (!finalEval.passed) {
    return {
      exitCode: 1,
      message: formatFailureReport(finalEval, elapsedMs),
    };
  }

  return {
    exitCode: 0,
    message: formatSuccessReport(finalEval, elapsedMs),
  };
}

export function parseCliArgs(argv) {
  let readStdin = false;
  let baseRef = null;
  let explicitFiles = null;

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--stdin') {
      readStdin = true;
    } else if (arg === '--base' && argv[i + 1]) {
      baseRef = argv[i + 1];
      i += 1;
    } else if (arg === '--files') {
      explicitFiles = [];
      while (i + 1 < argv.length && !argv[i + 1].startsWith('--')) {
        explicitFiles.push(argv[i + 1]);
        i += 1;
      }
    }
  }

  return { readStdin, baseRef, explicitFiles };
}

function main() {
  const { readStdin, baseRef, explicitFiles } = parseCliArgs(process.argv.slice(2));
  let stdinText = '';
  if (readStdin || (!baseRef && !explicitFiles && !process.stdin.isTTY)) {
    try {
      stdinText = fs.readFileSync(0, 'utf8');
    } catch {
      stdinText = '';
    }
  }

  const result = runChangedCoverageCheck({
    stdinText,
    explicitFiles,
    baseRef,
  });

  if (result.message) {
    const stream = result.exitCode === 0 ? process.stdout : process.stderr;
    stream.write(`${result.message}\n`);
  }
  process.exit(result.exitCode);
}

if (process.argv[1] && path.resolve(process.argv[1]) === THIS_FILE) {
  main();
}

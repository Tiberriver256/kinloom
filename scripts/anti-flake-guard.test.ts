import { readdirSync, readFileSync } from 'node:fs';
import { dirname, join, relative, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const REPO_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const E2E_DIR = join(REPO_ROOT, 'e2e');
const PACKAGES_DIR = join(REPO_ROOT, 'packages');

const ALLOW_ANNOTATION_RE = /\/\/\s*anti-flake-allow:\s*\S.{11,}/;
const WAIT_FOR_TIMEOUT_RE = /\.waitForTimeout\s*\(/;
const SUB_100MS_TIMEOUT_OPTION_RE =
  /\b(?:timeoutMs|readyTimeoutMs|idleTimeoutMs|connectTimeoutMs|pingTimeoutMs|lockTimeoutMs)\s*:\s*([1-9]\d?)\b/;
const FAKE_TIMERS_START_RE = /\buseFakeTimers\s*\(/;
const FAKE_TIMERS_END_RE = /\buseRealTimers\s*\(/;
const INJECTED_CLOCK_OPTION_RE = /\b(?:nowMs\s*:|sleepFn\s*:|clock\s*:)/;
const SUB_100MS_WALL_CLOCK_CEILING_RE =
  /expect\(\s*(?:performance\.now\(\)\s*-\s*\w+|\w*[Ee]lapsed\w*)\s*\)\.toBeLessThan\(\s*([1-9]\d?)\s*\)/;

interface GuardViolation {
  readonly file: string;
  readonly line: number;
  readonly snippet: string;
  readonly guidance: string;
}

function collectFiles(dir: string, predicate: (name: string) => boolean): string[] {
  const results: string[] = [];
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.')) {
      continue;
    }
    const fullPath = join(dir, entry.name);
    if (entry.isDirectory()) {
      results.push(...collectFiles(fullPath, predicate));
    } else if (entry.isFile() && predicate(entry.name)) {
      results.push(fullPath);
    }
  }
  return results.sort();
}

function hasAllowAnnotation(lines: readonly string[], lineIdx: number): boolean {
  const current = lines[lineIdx] ?? '';
  if (ALLOW_ANNOTATION_RE.test(current)) {
    return true;
  }
  for (let i = lineIdx - 1; i >= Math.max(0, lineIdx - 2); i -= 1) {
    const prev = (lines[i] ?? '').trim();
    if (prev.length === 0) {
      continue;
    }
    return ALLOW_ANNOTATION_RE.test(prev);
  }
  return false;
}

function hasNearbyInjectedClock(lines: readonly string[], lineIdx: number): boolean {
  const start = Math.max(0, lineIdx - 12);
  const end = Math.min(lines.length, lineIdx + 10);
  for (let i = start; i < end; i += 1) {
    if (INJECTED_CLOCK_OPTION_RE.test(lines[i] ?? '')) {
      return true;
    }
  }
  return false;
}

function findUnapprovedWaitForTimeouts(file: string, content: string): GuardViolation[] {
  const lines = content.split('\n');
  const violations: GuardViolation[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (!WAIT_FOR_TIMEOUT_RE.test(line)) {
      continue;
    }
    if (hasAllowAnnotation(lines, i)) {
      continue;
    }
    violations.push({
      file,
      line: i + 1,
      snippet: line.trim(),
      guidance:
        'Replace waitForTimeout with waitForResponse, locator state assertions, waitForLayoutSettled, or waitForScrollSettled (or add `// anti-flake-allow: <reason>` for real physical gesture/timer-window tests).',
    });
  }
  return violations;
}

function findBrittleSub100msTimeouts(file: string, content: string): GuardViolation[] {
  const lines = content.split('\n');
  const violations: GuardViolation[] = [];
  let inFakeTimers = false;
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i] ?? '';
    if (FAKE_TIMERS_START_RE.test(line)) {
      inFakeTimers = true;
    }
    if (FAKE_TIMERS_END_RE.test(line)) {
      inFakeTimers = false;
    }
    const timeoutMatch = SUB_100MS_TIMEOUT_OPTION_RE.exec(line);
    if (timeoutMatch && !inFakeTimers && !hasAllowAnnotation(lines, i) && !hasNearbyInjectedClock(lines, i)) {
      violations.push({
        file,
        line: i + 1,
        snippet: line.trim(),
        guidance: `Sub-100ms timeout (${timeoutMatch[0]}) races under CI CPU load. Wrap the test in vi.useFakeTimers() or inject deterministic nowMs/sleepFn.`,
      });
    }
    const ceilingMatch = SUB_100MS_WALL_CLOCK_CEILING_RE.exec(line);
    if (ceilingMatch && !hasAllowAnnotation(lines, i)) {
      violations.push({
        file,
        line: i + 1,
        snippet: line.trim(),
        guidance: `Sub-100ms wall-clock ceiling (< ${ceilingMatch[1]}ms) flakes on a single V8 GC pause under CI load. Use a deferred synchronization gate or raise ReDoS ceilings to >= 500ms.`,
      });
    }
  }
  return violations;
}

function formatViolations(violations: readonly GuardViolation[]): string {
  return violations.map((v) => `${v.file}:${v.line}\n  ${v.snippet}\n  Fix: ${v.guidance}`).join('\n\n');
}

describe('anti-flake structural guard', () => {
  it('catches unapproved waitForTimeout, sub-100ms real-clock timeouts, and sub-100ms wall-clock ceilings on synthetic violations', () => {
    const e2eSample = [
      "await page.getByRole('button', { name: 'Save' }).click();",
      'await page.waitForTimeout(150);',
      '// anti-flake-allow: CDP synthetic touch gesture hold-start pacing',
      'await page.waitForTimeout(holdStartMs);',
    ].join('\n');
    const e2eViolations = findUnapprovedWaitForTimeouts('synthetic.spec.ts', e2eSample);
    expect(e2eViolations).toHaveLength(1);
    expect(e2eViolations[0]?.line).toBe(2);

    const unitSample = [
      'await ensureBridgeRunning({ readyTimeoutMs: 45, pollIntervalMs: 10 });',
      'expect(pingElapsedMs).toBeLessThan(50);',
      'vi.useFakeTimers();',
      'const pending = ensureBridgeRunning({ readyTimeoutMs: 45, pollIntervalMs: 10 });',
      'vi.useRealTimers();',
    ].join('\n');
    const unitViolations = findBrittleSub100msTimeouts('synthetic.test.ts', unitSample);
    expect(unitViolations.map((v) => v.line)).toEqual([1, 2]);
  });

  it('enforces zero unapproved waitForTimeout calls across e2e/', () => {
    const files = collectFiles(E2E_DIR, (name) => name.endsWith('.ts') || name.endsWith('.tsx'));
    const violations: GuardViolation[] = [];
    for (const fullPath of files) {
      const relPath = relative(REPO_ROOT, fullPath);
      violations.push(...findUnapprovedWaitForTimeouts(relPath, readFileSync(fullPath, 'utf8')));
    }
    expect(
      violations,
      `Unapproved E2E waitForTimeout calls found:\n\n${formatViolations(violations)}`
    ).toEqual([]);
  });

  it('enforces zero brittle sub-100ms real-clock timeouts or wall-clock ceilings across packages/ unit tests', () => {
    const files = collectFiles(
      PACKAGES_DIR,
      (name) => name.endsWith('.test.ts') || name.endsWith('.test.tsx')
    );
    const violations: GuardViolation[] = [];
    for (const fullPath of files) {
      const relPath = relative(REPO_ROOT, fullPath);
      violations.push(...findBrittleSub100msTimeouts(relPath, readFileSync(fullPath, 'utf8')));
    }
    expect(
      violations,
      `Brittle sub-100ms real-clock unit test timing found:\n\n${formatViolations(violations)}`
    ).toEqual([]);
  });
});

import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { afterAll, describe, expect, it } from 'vitest';
import { type NativeRecordCommandSpec, RECORD_COMMAND_SPECS } from '../registry.js';
import type { ExecFileFn, RecordCommandOutcome } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedPayloadGen,
  DEFAULT_HEGEL_SEED,
  genealogyQueryGen,
  type HistoricalYearRange,
  historicalYearRangeGen,
  netemFaultScheduleGen,
} from './hegelArbitraries.js';
import { composeNetemFaults, createNetemContext, type NetemFault } from './netem.js';

interface ClientProbeProfile {
  readonly buildArgs: (query: string, years: HistoricalYearRange) => readonly string[];
  readonly probeArgs: readonly string[];
  readonly expectNetworkOnProbe?: boolean;
  readonly baseEnv?: Readonly<Record<string, string>>;
}

const NATIVE_SPECS: readonly NativeRecordCommandSpec[] = RECORD_COMMAND_SPECS.filter(
  (spec): spec is NativeRecordCommandSpec => spec.kind === 'native'
);

const DUMMY_SECRET_ENV_KEYS = [
  'DPLA_API_KEY',
  'KINLOOM_API_KEY',
  'NARA_API_KEY',
  'GOOGLE_CLOUD_TTS_API_KEY',
  'KINLOOM_TOKEN',
  'KINLOOM_FAMILYSEARCH_ACCESS_TOKEN',
  'KINLOOM_FAMILYSEARCH_CLIENT_ID',
  'KINLOOM_GRPL_COOKIE',
] as const;

function sanitizeFlagSafeQuery(query: string): string {
  const trimmed = query.trim();
  if (!trimmed) {
    return 'Alden Mercer';
  }
  return trimmed.startsWith('-') ? `Mercer ${trimmed}` : trimmed;
}

function normalizeYearPair(years: HistoricalYearRange): { from: string; to: string } {
  const from = Math.max(1700, Math.min(2020, Math.min(years.from, years.to)));
  const to = Math.max(from, Math.min(2025, Math.max(years.from, years.to)));
  return { from: String(from), to: String(to) };
}

const CLIENT_PROBES: Readonly<Record<string, ClientProbeProfile>> = {
  // Federal & general (16)
  nara: {
    buildArgs: (q) => ['aad', '--db', 'numident', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['aad', '--db', 'numident', '--query', 'Alden Mercer', '--limit', '5', '--json'],
  },
  'archive-org': {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Alden Mercer', '--limit', '5', '--json'],
  },
  chronam: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Alden Mercer', '--limit', '5', '--json'],
  },
  hathi: {
    buildArgs: (q) => ['bib', 'oclc', sanitizeFlagSafeQuery(q).replace(/\s+/g, '') || '424023', '--json'],
    probeArgs: ['bib', 'oclc', '424023', '--json'],
  },
  findagrave: {
    buildArgs: (q) => ['search', '--last', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--last', 'Mercer', '--limit', '5', '--json'],
  },
  gnis: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--state', 'MI', '--limit', '5', '--json'],
    probeArgs: ['search', 'Springfield', '--state', 'MI', '--limit', '5', '--json'],
  },
  wikitree: {
    buildArgs: (q) => ['search', '--last', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--last', 'Mercer', '--limit', '5', '--json'],
  },
  persi: {
    buildArgs: (q) => ['surname', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['surname', 'Mercer', '--limit', '5', '--json'],
  },
  yearbooks: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Mercer', '--limit', '5', '--json'],
  },
  books: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Alden Mercer', '--limit', '5', '--json'],
  },
  military: {
    buildArgs: (q) => ['birls', '--last', q, '--limit', '5', '--json'],
    probeArgs: ['birls', '--last', 'Mercer', '--limit', '5', '--json'],
  },
  obituaries: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Alden Mercer', '--limit', '5', '--json'],
  },
  wikimedia: {
    buildArgs: (q) => ['search', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Springfield Depot', '--limit', '5', '--json'],
  },
  dpla: {
    buildArgs: (q, yrs) => {
      const { from, to } = normalizeYearPair(yrs);
      return ['search', '--query', q, '--from', from, '--to', to, '--limit', '5', '--json'];
    },
    probeArgs: ['search', '--query', 'Alden Mercer', '--limit', '5', '--json'],
    baseEnv: { DPLA_API_KEY: 'kl_probe_dpla_token_0001' },
  },
  'nps-nrhp': {
    buildArgs: (q) => ['search', '--query', q, '--state', 'PA', '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Mercer Mill', '--state', 'PA', '--limit', '5', '--json'],
  },
  familysearch: {
    buildArgs: (q, yrs) => {
      const { from } = normalizeYearPair(yrs);
      return [
        'search',
        '--scope',
        'records',
        '--query',
        sanitizeFlagSafeQuery(q),
        '--birth-year',
        from,
        '--limit',
        '5',
        '--json',
      ];
    },
    probeArgs: [
      'search',
      '--scope',
      'records',
      '--given',
      'Alden',
      '--surname',
      'Mercer',
      '--limit',
      '5',
      '--json',
    ],
    baseEnv: { KINLOOM_FAMILYSEARCH_ACCESS_TOKEN: 'kl_probe_fs_token_0001' },
  },

  // State archives (22)
  'ca-archives': {
    buildArgs: (q) => ['mjc', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['mjc', 'Alden Mercer', '--limit', '5', '--json'],
  },
  'calvin-banner': {
    buildArgs: (q) => ['index', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['index', '--limit', '5', '--json'],
  },
  'de-archives': {
    buildArgs: (q) => ['search', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Alden Mercer', '--limit', '5', '--json'],
  },
  'digital-commonwealth': {
    buildArgs: (q, yrs) => {
      const { from, to } = normalizeYearPair(yrs);
      return ['search', '--query', q, '--from', from, '--to', to, '--limit', '5', '--json'];
    },
    probeArgs: ['search', '--query', 'Boston', '--limit', '5', '--json'],
  },
  grpl: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--refresh', '--json'],
    probeArgs: ['search', 'Grand Rapids City Hall', '--limit', '5', '--refresh', '--json'],
    baseEnv: { KINLOOM_GRPL_COOKIE: 'kl_probe_grpl_cookie_0001' },
  },
  'hi-archives': {
    buildArgs: (q) => ['evols', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['evols', '--query', 'Honolulu', '--limit', '5', '--json'],
  },
  'in-archives': {
    buildArgs: (q) => ['search', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--surname', 'Mercer', '--limit', '5', '--json'],
  },
  'ky-archives': {
    buildArgs: (q) => ['cdm', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['cdm', 'Mercer', '--limit', '5', '--json'],
  },
  michiganology: {
    buildArgs: (q) => ['digmichnews', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['digmichnews', '--query', 'Mercer', '--limit', '5', '--json'],
  },
  'mn-archives': {
    buildArgs: (q) => ['death', '--last', q, '--limit', '5', '--json'],
    probeArgs: ['death', '--last', 'Mercer', '--limit', '5', '--json'],
  },
  'mo-archives': {
    buildArgs: (q) => ['shsmo', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['shsmo', 'Mercer', '--limit', '5', '--json'],
  },
  'nh-archives': {
    buildArgs: (q) => ['search', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Concord', '--limit', '5', '--json'],
  },
  'nj-archives': {
    buildArgs: (q) => ['search', 'land', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['search', 'land', '--surname', 'Mercer', '--limit', '5', '--json'],
  },
  'ny-archives': {
    buildArgs: (q) => ['search', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Albany', '--limit', '5', '--json'],
  },
  'oh-archives': {
    buildArgs: (q) => ['memory', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['memory', '--query', 'Mercer', '--limit', '5', '--json'],
  },
  'ok-archives': {
    buildArgs: (q) => ['search', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--query', 'Mercer', '--limit', '5', '--json'],
  },
  'texas-archives': {
    buildArgs: (q) => ['portal', 'search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['portal', 'search', 'Mercer', '--limit', '5', '--json'],
  },
  'va-archives': {
    buildArgs: (q) => ['catalog', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['catalog', 'Mercer', '--limit', '5', '--json'],
  },
  'vt-archives': {
    buildArgs: (q) => ['preservica', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['preservica', '--query', 'Montpelier', '--limit', '5', '--json'],
  },
  'wa-archives': {
    buildArgs: (q) => ['search', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['search', '--surname', 'Mercer', '--limit', '5', '--json'],
  },
  wmgs: {
    buildArgs: (q) => ['newspapers', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['newspapers', '--surname', 'Bakker', '--limit', '5', '--json'],
  },
  'wv-archives': {
    buildArgs: (q) => ['births', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['births', '--surname', 'Mercer', '--limit', '5', '--json'],
  },

  // International (6)
  'fi-archives': {
    buildArgs: (q) => ['emigrants', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['emigrants', '--surname', 'Virtanen', '--limit', '5', '--json'],
  },
  'nl-archives': {
    buildArgs: (q) => ['zeeland', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['zeeland', '--query', 'Bakker', '--limit', '5', '--json'],
  },
  'no-archives': {
    buildArgs: (q) => ['nb', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['nb', '--query', 'Lindholm', '--limit', '5', '--json'],
  },
  openarchieven: {
    buildArgs: (q) => ['search', sanitizeFlagSafeQuery(q), '--limit', '5', '--json'],
    probeArgs: ['search', 'Hendrik Bakker', '--limit', '5', '--json'],
  },
  'se-archives': {
    buildArgs: (q) => ['kb-news', '--query', q, '--limit', '5', '--json'],
    probeArgs: ['kb-news', '--query', 'Lindholm', '--limit', '5', '--json'],
  },
  'uk-archives': {
    buildArgs: (q) => ['freebmd', '--surname', q, '--limit', '5', '--json'],
    probeArgs: ['freebmd', '--surname', 'Mercer', '--limit', '5', '--json'],
  },

  // Local media, scan prep & OCR (4)
  'narrative-audio': {
    buildArgs: (q) => ['extract', sanitizeFlagSafeQuery(q), '--dir', '/nonexistent-kinloom-dir'],
    probeArgs: ['list', '--dir', '/nonexistent-kinloom-dir'],
    expectNetworkOnProbe: false,
  },
  'prep-scan': {
    buildArgs: (q) => ['info', path.join('/nonexistent-kinloom-dir', `${sanitizeFlagSafeQuery(q)}.png`)],
    probeArgs: ['info', '/nonexistent-kinloom-dir/missing.png'],
    expectNetworkOnProbe: false,
  },
  ocr: {
    buildArgs: (q) => [path.join('/nonexistent-kinloom-dir', `${sanitizeFlagSafeQuery(q)}.png`)],
    probeArgs: ['/nonexistent-kinloom-dir/missing.png'],
    expectNetworkOnProbe: false,
  },
  'pdf-grep': {
    buildArgs: (q) => [
      'https://archive.example.org/nonexistent-sample.pdf',
      '--pattern',
      sanitizeFlagSafeQuery(q),
    ],
    probeArgs: ['https://archive.example.org/nonexistent-sample.pdf', '--pattern', 'Alden Mercer'],
    expectNetworkOnProbe: true,
  },
};

const FAKE_EXEC_FILE: ExecFileFn = async () => ({
  stdout: Buffer.alloc(0),
  stderr: Buffer.from('mocked execFile in Hegel+NetEm test'),
});

const CHAOTIC_NETEM_MATRIX: ReadonlyArray<{ readonly label: string; readonly fault: NetemFault }> = [
  {
    label: 'latency-jitter-plus-econnreset',
    fault: composeNetemFaults(
      { kind: 'delay', delayMs: 250, jitterMs: 120 },
      { kind: 'tcp_reset', code: 'ECONNRESET' }
    ),
  },
  {
    label: 'http-429-rate-limit',
    fault: { kind: 'http_status', status: 429, retryAfter: '2', body: 'Too Many Requests' },
  },
  {
    label: 'http-503-service-unavailable',
    fault: { kind: 'http_status', status: 503, body: 'Service Unavailable' },
  },
  {
    label: 'cloudflare-403-challenge',
    fault: { kind: 'cloudflare_challenge', status: 403 },
  },
  {
    label: 'truncated-body',
    fault: composeNetemFaults(
      {
        kind: 'http_status',
        status: 200,
        contentType: 'application/json',
        body: '{"records":[{"name":"Alden Mercer"}]}',
      },
      { kind: 'truncated_body', maxBytes: 12, preserveContentLength: true }
    ),
  },
];

const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-all-clients-hegel-'));
let seqCounter = 0;

function makeIsolatedEnv(
  baseEnv: Readonly<Record<string, string>> = {},
  extraEnv: Readonly<Record<string, string>> = {}
): NodeJS.ProcessEnv {
  seqCounter += 1;
  const homeDir = path.join(tmpRoot, `home-${seqCounter}`);
  return {
    ...baseEnv,
    HOME: homeDir,
    XDG_CONFIG_HOME: path.join(homeDir, '.config'),
    XDG_CACHE_HOME: path.join(homeDir, '.cache'),
    APPDATA: path.join(homeDir, 'AppData', 'Roaming'),
    KINLOOM_FAMILYSEARCH_CONFIG_DIR: path.join(homeDir, '.config', 'kinloom', 'familysearch'),
    KINLOOM_GRPL_CONFIG_DIR: path.join(homeDir, '.config', 'kinloom', 'grpl'),
    KINLOOM_GRPL_CACHE_DIR: path.join(homeDir, '.cache', 'kinloom-grpl'),
    ...extraEnv,
  };
}

function assertValidOutcome(command: string, label: string, outcome: RecordCommandOutcome): void {
  expect(Number.isInteger(outcome.exitCode), `${command} (${label}) integer exitCode`).toBe(true);
  expect(outcome.exitCode, `${command} (${label}) exitCode >= 0`).toBeGreaterThanOrEqual(0);
  expect(outcome.exitCode, `${command} (${label}) exitCode <= 255`).toBeLessThanOrEqual(255);
  expect(Number.isFinite(outcome.bytesOut), `${command} (${label}) finite bytesOut`).toBe(true);
  expect(outcome.bytesOut, `${command} (${label}) bytesOut >= 0`).toBeGreaterThanOrEqual(0);
}

afterAll(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('Master Cross-Client Hegel + NetEm Property Test Suite', () => {
  it('covers every native record client registered in RECORD_COMMAND_SPECS without omissions', () => {
    expect(NATIVE_SPECS.length).toBeGreaterThanOrEqual(47);
    const registeredCommands = NATIVE_SPECS.map((s) => s.command).sort();
    const profiledCommands = Object.keys(CLIENT_PROBES).sort();
    expect(profiledCommands).toEqual(registeredCommands);
  });

  it('guarantees --help exits 0 with non-empty usage and zero network calls for every native client', async () => {
    for (const spec of NATIVE_SPECS) {
      const handler = await spec.loadHandler();
      const netem = createNetemContext({
        maxCalls: 1,
        env: makeIsolatedEnv(),
        execFileImpl: FAKE_EXEC_FILE,
      });

      const outcome = await handler(['--help'], netem.ctx);
      assertValidOutcome(spec.command, '--help', outcome);
      expect(outcome.exitCode, `${spec.command} --help exitCode`).toBe(0);
      expect(netem.stdout.join('\n').trim().length, `${spec.command} --help stdout`).toBeGreaterThan(0);
      expect(netem.stderr, `${spec.command} --help stderr`).toEqual([]);
      expect(netem.calls.length, `${spec.command} --help network calls`).toBe(0);
    }
  });

  describe.each(NATIVE_SPECS)('native client $command', (spec) => {
    it('survives Hegel queries, NetEm chaotic faults, bounded retries, and secret hygiene without crashing or leaking', async () => {
      const handler = await spec.loadHandler();
      const profile = CLIENT_PROBES[spec.command] ?? {
        buildArgs: (q: string) => ['search', sanitizeFlagSafeQuery(q), '--json'],
        probeArgs: ['search', 'Alden Mercer', '--json'],
      };

      // 1. Deterministic chaotic fault matrix + secret leak guard.
      for (const scenario of CHAOTIC_NETEM_MATRIX) {
        const injectedSecrets: Record<string, string> = {};
        const secretValues: string[] = [];
        for (const [idx, key] of DUMMY_SECRET_ENV_KEYS.entries()) {
          const val = `kl_chaos_secret_${idx}_${spec.command.replace(/[^a-z0-9]/gi, '')}_Z9X8`;
          injectedSecrets[key] = val;
          secretValues.push(val);
        }

        const netem = createNetemContext({
          faults: [scenario.fault],
          onExhausted: 'repeat_last',
          maxCalls: 24,
          env: makeIsolatedEnv(profile.baseEnv, injectedSecrets),
          execFileImpl: FAKE_EXEC_FILE,
        });

        const outcome = await handler(profile.probeArgs, netem.ctx);
        assertValidOutcome(spec.command, scenario.label, outcome);
        expect(netem.callLimitExceeded, `${spec.command} (${scenario.label}) unbounded loop`).toBe(false);
        expect(
          netem.totalSimulatedDelayMs,
          `${spec.command} (${scenario.label}) virtual hang`
        ).toBeLessThanOrEqual(300_000);

        const combined = `${netem.stdout.join('\n')}\n${netem.stderr.join('\n')}`;
        for (const secretVal of secretValues) {
          expect(combined, `${spec.command} (${scenario.label}) raw secret leak`).not.toContain(secretVal);
          expect(combined, `${spec.command} (${scenario.label}) encoded secret leak`).not.toContain(
            encodeURIComponent(secretVal)
          );
        }

        if (profile.expectNetworkOnProbe !== false) {
          expect(
            netem.calls.length,
            `${spec.command} (${scenario.label}) probeArgs must execute at least one network call (stderr=${netem.stderr.join(' | ')})`
          ).toBeGreaterThan(0);
        }

        if (scenario.label === 'cloudflare-403-challenge' && profile.expectNetworkOnProbe !== false) {
          expect(
            outcome.exitCode,
            `${spec.command} must fail cleanly on 403 cf-mitigated: challenge`
          ).not.toBe(0);
        }
      }

      // 2. Hegel property-based fuzzing over queries, year ranges, NetEm schedules, corrupted bodies, and secrets.
      await hegel.testAsync(
        async (tc) => {
          const query = tc.draw(genealogyQueryGen(), 'query');
          const years = tc.draw(historicalYearRangeGen(), 'years');
          const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 3 }), 'faults');
          const useCorruptedBody = tc.draw(gs.booleans(), 'useCorruptedBody');
          const payload = useCorruptedBody ? tc.draw(corruptedPayloadGen(), 'payload') : undefined;
          const secretSuffix = tc.draw(
            gs.text({ minSize: 10, maxSize: 16, alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789' }),
            'secretSuffix'
          );

          const injectedSecrets: Record<string, string> = {};
          const secretValues: string[] = [];
          for (const [idx, key] of DUMMY_SECRET_ENV_KEYS.entries()) {
            const val = `kl_hegel_secret_${idx}_${secretSuffix}`;
            injectedSecrets[key] = val;
            secretValues.push(val);
          }

          const baseFetch: typeof fetch | undefined = payload
            ? async () =>
                new Response(payload.body, {
                  status: 200,
                  headers: { 'content-type': payload.contentType },
                })
            : undefined;

          const netem = createNetemContext({
            faults,
            baseFetch,
            maxCalls: 24,
            env: makeIsolatedEnv(profile.baseEnv, injectedSecrets),
            execFileImpl: FAKE_EXEC_FILE,
          });

          const outcome = await handler(profile.buildArgs(query, years), netem.ctx);
          assertValidOutcome(spec.command, 'hegel-property', outcome);

          if (netem.callLimitExceeded) {
            throw new Error(`[${spec.command}] exceeded maxCalls limit (${netem.calls.length})`);
          }

          const combined = `${netem.stdout.join('\n')}\n${netem.stderr.join('\n')}`;
          for (const secretVal of secretValues) {
            if (combined.includes(secretVal) || combined.includes(encodeURIComponent(secretVal))) {
              throw new Error(`[${spec.command}] leaked injected secret into stdout/stderr`);
            }
          }
        },
        buildHegelSettings({ testCases: 8, seed: DEFAULT_HEGEL_SEED })
      );
    }, 30_000);
  });
});

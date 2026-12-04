import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import type { RecordHandler } from '../runtime/types.js';
import {
  composeNetemFaults,
  createNetemContext,
  type NetemAtomicFault,
  type NetemCorruptEncodingMode,
  type NetemFault,
  type NetemRedirectStatus,
  type NetemSocketErrorCode,
} from './netem.js';

export interface HistoricalYearRange {
  readonly from: number;
  readonly to: number;
}

export interface CorruptedPayload {
  readonly format: 'json' | 'xml' | 'html';
  readonly contentType: string;
  readonly body: string;
}

export interface ClientHegelNetemSuiteOptions {
  readonly name: string;
  readonly handler: RecordHandler;
  readonly buildArgs: (query: string, years: HistoricalYearRange) => readonly string[];
  readonly baseFetch?: typeof fetch | undefined;
  readonly baseEnv?: Readonly<Record<string, string>> | undefined;
  readonly secretEnvVars?: readonly string[] | undefined;
  readonly probeArgs?: readonly string[] | undefined;
  readonly testCases?: number | undefined;
  readonly seed?: number | bigint | undefined;
  readonly maxRetryCalls?: number | undefined;
  readonly maxSimulatedDelayMs?: number | undefined;
  readonly maxAntiBotCalls?: number | undefined;
  readonly expectNetworkCall?: boolean | undefined;
}

export interface ClientHegelNetemSuiteReport {
  readonly name: string;
  readonly totalityCases: number;
  readonly boundedRetryCases: number;
  readonly secretHygieneCases: number;
  readonly antiBotCases: number;
}

const SYNTHETIC_GENEALOGY_QUERIES: readonly string[] = [
  'Alden Mercer',
  'Clara Vance',
  'Hendrik Bakker',
  'Nils Lindholm',
  'Matti Virtanen',
  'Jane Doe',
  'Björn Åkerman',
  'Søren Østergård',
  'François Côté',
  'Müller-Straße',
  'Järvinen',
  "O'Connor",
  'Smith-Jones',
  'ÅÄÖÉéijß',
  '"Alden Mercer"',
  'Mercer & Vance?x=1#top%20/path',
  '',
  '   ',
  '\t\n',
];

const GENEALOGY_QUERY_ALPHABET =
  'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789 -\'"&=?#%/+ÅÄÖåäöÉéÈèÜüÖößØøÆæ';

const SOCKET_ERROR_CODES: readonly NetemSocketErrorCode[] = [
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'FETCH_FAILED',
];

const RETRYABLE_HTTP_STATUSES: readonly number[] = [429, 500, 502, 503, 504, 520];
const RETRY_AFTER_SAMPLES: readonly string[] = ['0', '1', '2', '30', '120', 'not-a-date'];
const REDIRECT_STATUSES: readonly NetemRedirectStatus[] = [301, 302, 307];
const REDIRECT_LOCATIONS: readonly string[] = [
  'https://archive.example.org/next',
  'https://other.example.net/redirect',
  'https://127.0.0.1/internal',
  'https://archive.example.org/loop',
];
const CORRUPT_ENCODING_MODES: readonly NetemCorruptEncodingMode[] = [
  'invalid_utf8',
  'malformed_entities',
  'empty_body',
  'garbled_json',
];

export const DEFAULT_HEGEL_TEST_CASES = 20;
export const DEFAULT_HEGEL_SEED = 0x20260401n;

export const DEFAULT_HEGEL_SETTINGS: hegel.Settings = {
  testCases: DEFAULT_HEGEL_TEST_CASES,
  seed: DEFAULT_HEGEL_SEED,
  derandomize: true,
  database: hegel.Database.disabled,
  suppressHealthCheck: [hegel.HealthCheck.TooSlow],
};

export function buildHegelSettings(overrides: hegel.Settings = {}): hegel.Settings {
  return {
    ...DEFAULT_HEGEL_SETTINGS,
    ...overrides,
    database: overrides.database ?? hegel.Database.disabled,
  };
}

export function genealogyQueryGen(): gs.PrintableGenerator<string> {
  return gs.oneOf(
    gs.sampledFrom(SYNTHETIC_GENEALOGY_QUERIES),
    gs.text({ minSize: 0, maxSize: 28, alphabet: GENEALOGY_QUERY_ALPHABET })
  );
}

export function historicalYearGen(): gs.PrintableGenerator<number> {
  return gs.oneOf(
    gs.integers({ minValue: 1500, maxValue: 2026 }),
    gs.integers({ minValue: -500, maxValue: 1499 }),
    gs.integers({ minValue: 2027, maxValue: 9999 }),
    gs.just(0)
  );
}

export function historicalYearRangeGen(): gs.PrintableGenerator<HistoricalYearRange> {
  return gs.oneOf(
    gs.composite<HistoricalYearRange>((tc) => {
      const a = tc.draw(gs.integers({ minValue: 1500, maxValue: 2026 }));
      const b = tc.draw(gs.integers({ minValue: 1500, maxValue: 2026 }));
      return a <= b ? { from: a, to: b } : { from: b, to: a };
    }),
    gs.composite<HistoricalYearRange>((tc) => {
      const a = tc.draw(gs.integers({ minValue: 1501, maxValue: 2026 }));
      const b = tc.draw(gs.integers({ minValue: 1500, maxValue: a - 1 }));
      return { from: a, to: b };
    }),
    gs.record({
      from: historicalYearGen(),
      to: historicalYearGen(),
    })
  );
}

export function netemAtomicFaultGen(): gs.PrintableGenerator<NetemAtomicFault> {
  const delayFault: gs.PrintableGenerator<NetemAtomicFault> = gs.composite((tc) => {
    const delayMs = tc.draw(gs.integers({ minValue: 0, maxValue: 2000 }));
    const hasJitter = tc.draw(gs.booleans());
    const jitterMs = hasJitter ? tc.draw(gs.integers({ minValue: 0, maxValue: 500 })) : undefined;
    return { kind: 'delay', delayMs, jitterMs };
  });

  const packetDropFault: gs.PrintableGenerator<NetemAtomicFault> = gs
    .sampledFrom(SOCKET_ERROR_CODES)
    .map((code): NetemAtomicFault => ({ kind: 'packet_drop', code }));

  const tcpResetFault: gs.PrintableGenerator<NetemAtomicFault> = gs
    .sampledFrom(SOCKET_ERROR_CODES)
    .map((code): NetemAtomicFault => ({ kind: 'tcp_reset', code }));

  const timeoutFault: gs.PrintableGenerator<NetemAtomicFault> = gs.just<NetemAtomicFault>({
    kind: 'timeout',
  });

  const httpStatusFault: gs.PrintableGenerator<NetemAtomicFault> = gs.composite((tc) => {
    const status = tc.draw(gs.sampledFrom(RETRYABLE_HTTP_STATUSES));
    const retryAfter =
      status === 429 && tc.draw(gs.booleans()) ? tc.draw(gs.sampledFrom(RETRY_AFTER_SAMPLES)) : undefined;
    return { kind: 'http_status', status, retryAfter };
  });

  const cloudflareFault: gs.PrintableGenerator<NetemAtomicFault> = gs
    .sampledFrom([403, 503] as const)
    .map((status): NetemAtomicFault => ({ kind: 'cloudflare_challenge', status }));

  const waf202Fault: gs.PrintableGenerator<NetemAtomicFault> = gs.just<NetemAtomicFault>({
    kind: 'waf_challenge_202',
  });

  const truncatedBodyFault: gs.PrintableGenerator<NetemAtomicFault> = gs.record({
    kind: gs.just('truncated_body' as const),
    maxBytes: gs.integers({ minValue: 0, maxValue: 128 }),
    preserveContentLength: gs.booleans(),
  });

  const redirectFault: gs.PrintableGenerator<NetemAtomicFault> = gs.record({
    kind: gs.just('redirect' as const),
    status: gs.sampledFrom(REDIRECT_STATUSES),
    location: gs.sampledFrom(REDIRECT_LOCATIONS),
  });

  const corruptEncodingFault: gs.PrintableGenerator<NetemAtomicFault> = gs
    .sampledFrom(CORRUPT_ENCODING_MODES)
    .map((mode): NetemAtomicFault => ({ kind: 'corrupt_encoding', mode }));

  return gs.oneOf(
    delayFault,
    packetDropFault,
    tcpResetFault,
    timeoutFault,
    httpStatusFault,
    cloudflareFault,
    waf202Fault,
    truncatedBodyFault,
    redirectFault,
    corruptEncodingFault
  );
}

export function netemFaultGen(): gs.PrintableGenerator<NetemFault> {
  const composedFault: gs.PrintableGenerator<NetemFault> = gs.composite((tc) => {
    const delayMs = tc.draw(gs.integers({ minValue: 1, maxValue: 500 }));
    const inner = tc.draw(netemAtomicFaultGen());
    return composeNetemFaults({ kind: 'delay', delayMs }, inner);
  });

  return gs.oneOf<NetemFault>(netemAtomicFaultGen(), composedFault);
}

export function netemFaultScheduleGen(
  options: { readonly minSize?: number | undefined; readonly maxSize?: number | undefined } = {}
): gs.PrintableGenerator<NetemFault[]> {
  return gs.arrays(netemFaultGen(), {
    minSize: options.minSize ?? 0,
    maxSize: options.maxSize ?? 5,
  });
}

export function retryableFaultGen(): gs.PrintableGenerator<NetemAtomicFault> {
  return gs.oneOf<NetemAtomicFault>(
    gs.composite((tc) => {
      const status = tc.draw(gs.sampledFrom(RETRYABLE_HTTP_STATUSES));
      const retryAfter =
        status === 429 && tc.draw(gs.booleans())
          ? tc.draw(gs.sampledFrom(['0', '1', '5', '120'] as const))
          : undefined;
      return { kind: 'http_status', status, retryAfter };
    }),
    gs.sampledFrom(SOCKET_ERROR_CODES).map((code): NetemAtomicFault => ({ kind: 'tcp_reset', code })),
    gs.just<NetemAtomicFault>({ kind: 'timeout' })
  );
}

export function corruptedJsonPayloadGen(): gs.PrintableGenerator<string> {
  const randomJsonString = gs.composite((tc) => {
    const key = tc.draw(gs.text({ minSize: 0, maxSize: 12, alphabet: 'abcdefghijklmnopqrstuvwxyz_' }));
    const val = tc.draw(
      gs.oneOf<unknown>(
        gs.none(),
        gs.booleans(),
        gs.integers({ minValue: -100, maxValue: 100 }),
        gs.text({ minSize: 0, maxSize: 20, alphabet: 'AldenMercer1850ÅÄÖ ' }),
        gs.arrays(gs.integers({ minValue: 0, maxValue: 10 }), { maxSize: 4 })
      )
    );
    const full = JSON.stringify({ [key]: val });
    const truncate = tc.draw(gs.booleans());
    if (!truncate) {
      return full;
    }
    const cut = tc.draw(gs.integers({ minValue: 0, maxValue: full.length }));
    return full.slice(0, cut);
  });

  return gs.oneOf(
    gs.sampledFrom([
      '',
      'null',
      '[]',
      '{}',
      '{',
      '{"items": [',
      '{"records": "wrong-type"}',
      '<!DOCTYPE html><html><body>502 Bad Gateway</body></html>',
    ]),
    randomJsonString
  );
}

export function corruptedXmlPayloadGen(): gs.PrintableGenerator<string> {
  const randomXml = gs.composite((tc) => {
    const tag = tc.draw(gs.sampledFrom(['record', 'item', 'entry', 'person', 'dc:title']));
    const body = tc.draw(gs.text({ minSize: 0, maxSize: 24, alphabet: 'AldenMercer<&>;"\'ÅÄÖ ' }));
    const close = tc.draw(gs.booleans());
    return close ? `<root><${tag}>${body}</${tag}></root>` : `<root><${tag}>${body}`;
  });

  return gs.oneOf(
    gs.sampledFrom([
      '',
      '<?xml version="1.0"?><root/>',
      '<root><unclosed>',
      '<root>&badentity;&#xZZZZ;</root>',
      '<![CDATA[truncated',
    ]),
    randomXml
  );
}

export function corruptedHtmlPayloadGen(): gs.PrintableGenerator<string> {
  const randomHtml = gs.composite((tc) => {
    const name = tc.draw(gs.sampledFrom(['Alden Mercer', 'Clara Vance', 'Nils Lindholm', 'Matti Virtanen']));
    const suffix = tc.draw(gs.text({ minSize: 0, maxSize: 20, alphabet: '<>/&"\'a-z0-9 ' }));
    return `<!DOCTYPE html><html><body><table><tr><td>${name}</td><td>${suffix}`;
  });

  return gs.oneOf(
    gs.sampledFrom([
      '',
      '<html><body></body></html>',
      '<html><head><title>Error</title></head><body><p>Broken',
      '<!DOCTYPE html><html><head><title>Just a moment...</title></head><body>challenges.cloudflare.com</body></html>',
      '<div>&amp;&bogus;<tr><td>',
    ]),
    randomHtml
  );
}

export function corruptedPayloadGen(): gs.PrintableGenerator<CorruptedPayload> {
  return gs.oneOf(
    corruptedJsonPayloadGen().map(
      (body): CorruptedPayload => ({
        format: 'json',
        contentType: 'application/json; charset=utf-8',
        body,
      })
    ),
    corruptedXmlPayloadGen().map(
      (body): CorruptedPayload => ({
        format: 'xml',
        contentType: 'application/xml; charset=utf-8',
        body,
      })
    ),
    corruptedHtmlPayloadGen().map(
      (body): CorruptedPayload => ({
        format: 'html',
        contentType: 'text/html; charset=utf-8',
        body,
      })
    )
  );
}

function buildIsolatedEnv(
  tmpRoot: string,
  runId: number,
  baseEnv: Readonly<Record<string, string>> = {},
  extraEnv: Readonly<Record<string, string>> = {}
): NodeJS.ProcessEnv {
  const homeDir = path.join(tmpRoot, `home-${runId}`);
  const xdgCache = path.join(homeDir, '.cache');
  return {
    ...baseEnv,
    HOME: homeDir,
    XDG_CACHE_HOME: xdgCache,
    ...extraEnv,
  };
}

async function invokeHandlerSafely(
  handler: RecordHandler,
  args: readonly string[],
  ctx: Parameters<RecordHandler>[1],
  suiteName: string,
  propertyLabel: string
): Promise<Awaited<ReturnType<RecordHandler>>> {
  let outcome: Awaited<ReturnType<RecordHandler>>;
  try {
    outcome = await handler(args, ctx);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[${suiteName}] ${propertyLabel} violation: handler threw unhandled error: ${message}`);
  }
  if (!Number.isInteger(outcome.exitCode) || outcome.exitCode < 0 || outcome.exitCode > 255) {
    throw new Error(
      `[${suiteName}] ${propertyLabel} violation: expected integer exitCode in 0..255, got ${String(outcome.exitCode)}`
    );
  }
  if (!Number.isFinite(outcome.bytesOut) || outcome.bytesOut < 0) {
    throw new Error(
      `[${suiteName}] ${propertyLabel} violation: expected finite non-negative bytesOut, got ${String(outcome.bytesOut)}`
    );
  }
  return outcome;
}

export async function runClientHegelNetemSuite(
  options: ClientHegelNetemSuiteOptions
): Promise<ClientHegelNetemSuiteReport> {
  const baseCases = Math.max(1, options.testCases ?? DEFAULT_HEGEL_TEST_CASES);
  const retryCases = Math.max(1, Math.min(baseCases, 15));
  const secretCases = Math.max(1, Math.min(baseCases, 15));
  const antiBotCases = Math.max(1, Math.min(baseCases, 10));
  const seed = options.seed ?? DEFAULT_HEGEL_SEED;
  const maxRetryCalls = options.maxRetryCalls ?? 16;
  const maxSimulatedDelayMs = options.maxSimulatedDelayMs ?? 300_000;
  const maxAntiBotCalls = options.maxAntiBotCalls ?? 1;
  const secretEnvVars = options.secretEnvVars ?? ['DPLA_API_KEY', 'KINLOOM_API_KEY'];
  const probeArgs = options.probeArgs ?? options.buildArgs('Alden Mercer', { from: 1850, to: 1920 });

  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'kinloom-hegel-netem-'));
  let runSeq = 0;

  try {
    // 1. Totality: arbitrary Hegel queries + NetEm schedules + corrupted payloads never throw.
    await hegel.testAsync(
      async (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const years = tc.draw(historicalYearRangeGen(), 'years');
        const faults = tc.draw(netemFaultScheduleGen(), 'faults');
        const useCorruptedBase = tc.draw(gs.booleans(), 'useCorruptedBase');
        const payload = useCorruptedBase ? tc.draw(corruptedPayloadGen(), 'payload') : undefined;

        const baseFetch: typeof fetch | undefined = payload
          ? async () =>
              new Response(payload.body, {
                status: 200,
                headers: { 'content-type': payload.contentType },
              })
          : options.baseFetch;

        runSeq += 1;
        const env = createNetemContext({
          faults,
          baseFetch,
          maxCalls: Math.max(maxRetryCalls * 2, 32),
          env: buildIsolatedEnv(tmpRoot, runSeq, options.baseEnv),
        });

        await invokeHandlerSafely(
          options.handler,
          options.buildArgs(query, years),
          env.ctx,
          options.name,
          'totality'
        );
      },
      buildHegelSettings({ testCases: baseCases, seed })
    );

    // 2. Bounded retries & virtual time under perpetual retryable faults.
    await hegel.testAsync(
      async (tc) => {
        const fault = tc.draw(retryableFaultGen(), 'retryableFault');
        runSeq += 1;
        const env = createNetemContext({
          faults: [fault],
          onExhausted: 'repeat_last',
          baseFetch: options.baseFetch,
          maxCalls: maxRetryCalls,
          env: buildIsolatedEnv(tmpRoot, runSeq, options.baseEnv),
        });

        await invokeHandlerSafely(options.handler, probeArgs, env.ctx, options.name, 'bounded-retry');

        if (env.callLimitExceeded || env.calls.length > maxRetryCalls) {
          throw new Error(
            `[${options.name}] bounded-retry violation: exceeded call limit (${env.calls.length} calls, limit ${maxRetryCalls})`
          );
        }
        if (env.totalSimulatedDelayMs > maxSimulatedDelayMs) {
          throw new Error(
            `[${options.name}] bounded-retry violation: simulated delay ${env.totalSimulatedDelayMs}ms exceeded ${maxSimulatedDelayMs}ms`
          );
        }
      },
      buildHegelSettings({ testCases: retryCases, seed })
    );

    // 3. Secret hygiene: injected dummy API keys never leak to stdout or stderr.
    await hegel.testAsync(
      async (tc) => {
        const token = tc.draw(
          gs.text({
            minSize: 12,
            maxSize: 24,
            alphabet: 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789',
          }),
          'secretToken'
        );
        const faults = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 3 }), 'faults');
        const injectedSecrets: Record<string, string> = {};
        const secretValues: string[] = [];
        for (const [idx, envKey] of secretEnvVars.entries()) {
          const secretVal = `kl_dummy_secret_${idx}_${token}`;
          injectedSecrets[envKey] = secretVal;
          secretValues.push(secretVal);
        }

        runSeq += 1;
        const env = createNetemContext({
          faults,
          baseFetch: options.baseFetch,
          maxCalls: Math.max(maxRetryCalls * 2, 32),
          env: buildIsolatedEnv(tmpRoot, runSeq, options.baseEnv, injectedSecrets),
        });

        await invokeHandlerSafely(options.handler, probeArgs, env.ctx, options.name, 'secret-hygiene');

        const combinedOutput = `${env.stdout.join('\n')}\n${env.stderr.join('\n')}`;
        for (const secretVal of secretValues) {
          if (combinedOutput.includes(secretVal) || combinedOutput.includes(encodeURIComponent(secretVal))) {
            throw new Error(
              `[${options.name}] secret-hygiene violation: dummy secret leaked into stdout/stderr`
            );
          }
        }
      },
      buildHegelSettings({ testCases: secretCases, seed })
    );

    // 4. Anti-bot compliance: 403 cf-mitigated: challenge fails cleanly with non-zero exit and zero bypass.
    await hegel.testAsync(
      async (tc) => {
        const delayMs = tc.draw(gs.integers({ minValue: 0, maxValue: 500 }), 'delayMs');
        const challengeFault = composeNetemFaults(
          { kind: 'delay', delayMs },
          { kind: 'cloudflare_challenge', status: 403 }
        );

        runSeq += 1;
        const env = createNetemContext({
          faults: [challengeFault],
          onExhausted: 'repeat_last',
          baseFetch: options.baseFetch,
          maxCalls: Math.max(maxAntiBotCalls + 4, 8),
          env: buildIsolatedEnv(tmpRoot, runSeq, options.baseEnv),
        });

        const outcome = await invokeHandlerSafely(
          options.handler,
          probeArgs,
          env.ctx,
          options.name,
          'anti-bot'
        );

        if (options.expectNetworkCall !== false && env.calls.length === 0) {
          throw new Error(`[${options.name}] anti-bot check expected at least 1 network call for probeArgs`);
        }
        if (env.callLimitExceeded || env.calls.length > maxAntiBotCalls) {
          throw new Error(
            `[${options.name}] anti-bot violation: retried/bypassed Cloudflare 403 challenge (${env.calls.length} calls, max ${maxAntiBotCalls})`
          );
        }
        if (env.calls.length > 0 && outcome.exitCode === 0) {
          throw new Error(
            `[${options.name}] anti-bot violation: returned exitCode 0 on 403 cf-mitigated: challenge`
          );
        }
        if (env.calls.length > 0 && env.stderr.join('').trim().length === 0) {
          throw new Error(
            `[${options.name}] anti-bot violation: produced empty stderr on 403 cf-mitigated: challenge`
          );
        }
      },
      buildHegelSettings({ testCases: antiBotCases, seed })
    );
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }

  return {
    name: options.name,
    totalityCases: baseCases,
    boundedRetryCases: retryCases,
    secretHygieneCases: secretCases,
    antiBotCases,
  };
}

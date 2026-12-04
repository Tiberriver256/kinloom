import type { ExecFileFn, RecordCommandContext } from '../runtime/types.js';

export type NetemSocketErrorCode = 'ECONNRESET' | 'ECONNREFUSED' | 'ETIMEDOUT' | 'FETCH_FAILED';
export type NetemRedirectStatus = 301 | 302 | 303 | 307 | 308;
export type NetemCorruptEncodingMode = 'invalid_utf8' | 'malformed_entities' | 'empty_body' | 'garbled_json';
export type NetemExhaustedBehavior = 'passthrough' | 'repeat_last';

export type NetemAtomicFault =
  | {
      readonly kind: 'delay';
      readonly delayMs: number;
      readonly jitterMs?: number | undefined;
    }
  | {
      readonly kind: 'packet_drop';
      readonly code?: NetemSocketErrorCode | undefined;
    }
  | {
      readonly kind: 'tcp_reset';
      readonly code?: NetemSocketErrorCode | undefined;
    }
  | {
      readonly kind: 'timeout';
      readonly message?: string | undefined;
    }
  | {
      readonly kind: 'http_status';
      readonly status: number;
      readonly retryAfter?: string | undefined;
      readonly body?: string | undefined;
      readonly contentType?: string | undefined;
    }
  | {
      readonly kind: 'cloudflare_challenge';
      readonly status?: 403 | 503 | undefined;
      readonly body?: string | undefined;
    }
  | {
      readonly kind: 'waf_challenge_202';
      readonly wafAction?: string | undefined;
    }
  | {
      readonly kind: 'truncated_body';
      readonly maxBytes: number;
      readonly preserveContentLength?: boolean | undefined;
    }
  | {
      readonly kind: 'redirect';
      readonly status?: NetemRedirectStatus | undefined;
      readonly location: string;
    }
  | {
      readonly kind: 'corrupt_encoding';
      readonly mode: NetemCorruptEncodingMode;
      readonly contentType?: string | undefined;
    };

export type NetemFault =
  | NetemAtomicFault
  | {
      readonly kind: 'compose';
      readonly faults: readonly NetemAtomicFault[];
    };

export interface NetemRecordedCall {
  readonly index: number;
  readonly url: string;
  readonly method: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly timestampMs: number;
  readonly faultApplied: NetemFault | null;
}

export interface NetemContextOptions {
  readonly faults?: readonly NetemFault[] | undefined;
  readonly onExhausted?: NetemExhaustedBehavior | undefined;
  readonly baseFetch?: typeof fetch | undefined;
  readonly baseDelayMs?: number | undefined;
  readonly baseJitterMs?: number | undefined;
  readonly startTimeMs?: number | undefined;
  readonly seed?: number | undefined;
  readonly maxCalls?: number | undefined;
  readonly env?: NodeJS.ProcessEnv | undefined;
  readonly cwd?: string | undefined;
  readonly execFileImpl?: ExecFileFn | undefined;
}

export interface NetemTestContext {
  readonly ctx: RecordCommandContext;
  readonly calls: readonly NetemRecordedCall[];
  readonly totalSimulatedDelayMs: number;
  readonly virtualNowMs: number;
  readonly callLimitExceeded: boolean;
  readonly stdout: readonly string[];
  readonly stderr: readonly string[];
}

export class NetemCallLimitError extends Error {
  readonly maxCalls: number;

  constructor(maxCalls: number) {
    super(`NetEm exceeded maxCalls safety limit (${maxCalls}); possible unbounded retry loop.`);
    this.name = 'NetemCallLimitError';
    this.maxCalls = maxCalls;
  }
}

export const DEFAULT_CLOUDFLARE_CHALLENGE_HTML =
  '<!DOCTYPE html><html><head><title>Just a moment...</title></head>' +
  '<body><div class="cf-browser-verification">Checking your browser via challenges.cloudflare.com</div></body></html>';

const DEFAULT_START_TIME_MS = 1_700_000_000_000;
const DEFAULT_SEED = 0x5eed1234;
const DEFAULT_MAX_CALLS = 100;

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 0x1_0000_0000;
  };
}

function resolveRequestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === 'string') {
    return input;
  }
  if (input instanceof URL) {
    return input.toString();
  }
  return input.url;
}

function resolveRequestMethod(input: Parameters<typeof fetch>[0], init: Parameters<typeof fetch>[1]): string {
  if (init?.method) {
    return init.method.toUpperCase();
  }
  if (typeof input !== 'string' && !(input instanceof URL)) {
    return input.method.toUpperCase();
  }
  return 'GET';
}

function resolveRequestHeaders(
  input: Parameters<typeof fetch>[0],
  init: Parameters<typeof fetch>[1]
): Readonly<Record<string, string>> {
  const merged = new Headers();
  if (typeof input !== 'string' && !(input instanceof URL)) {
    input.headers.forEach((value, key) => {
      merged.set(key.toLowerCase(), value);
    });
  }
  if (init?.headers) {
    new Headers(init.headers).forEach((value, key) => {
      merged.set(key.toLowerCase(), value);
    });
  }
  const out: Record<string, string> = {};
  merged.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

function createSocketError(code: NetemSocketErrorCode): TypeError {
  const err = new TypeError('fetch failed');
  if (code === 'FETCH_FAILED') {
    return err;
  }
  const cause = new Error(`socket error ${code}`);
  Object.defineProperty(cause, 'code', {
    value: code,
    enumerable: true,
    configurable: true,
  });
  Object.defineProperty(err, 'cause', {
    value: cause,
    enumerable: true,
    configurable: true,
  });
  return err;
}

function buildCorruptEncodingResponse(mode: NetemCorruptEncodingMode, contentType?: string): Response {
  switch (mode) {
    case 'invalid_utf8': {
      const invalidBytes = new Uint8Array([0xff, 0xfe, 0x80, 0xc3, 0x28, 0xe2, 0x82, 0x28]);
      return new Response(invalidBytes, {
        status: 200,
        headers: { 'content-type': contentType ?? 'text/html; charset=utf-8' },
      });
    }
    case 'malformed_entities':
      return new Response('<html><body><p>&bogus;&#xZZZZ;&amp;unclosed<div><span>Alden Mercer', {
        status: 200,
        headers: { 'content-type': contentType ?? 'text/html; charset=utf-8' },
      });
    case 'empty_body':
      return new Response('', {
        status: 200,
        headers: { 'content-type': contentType ?? 'application/json; charset=utf-8' },
      });
    case 'garbled_json':
      return new Response('{"records":[{"name":"Alden Mercer","year":18', {
        status: 200,
        headers: { 'content-type': contentType ?? 'application/json; charset=utf-8' },
      });
    default: {
      const _exhaustive: never = mode;
      return _exhaustive;
    }
  }
}

async function truncateResponse(
  response: Response,
  maxBytes: number,
  preserveContentLength: boolean
): Promise<Response> {
  const fullBytes = Buffer.from(await response.arrayBuffer());
  const clamped = Math.max(0, Math.min(fullBytes.length, Math.floor(maxBytes)));
  const sliced = fullBytes.subarray(0, clamped);
  const headers = new Headers(response.headers);
  if (preserveContentLength) {
    headers.set('content-length', String(fullBytes.length));
  } else {
    headers.delete('content-length');
  }
  return new Response(sliced, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function defaultBaseFetch(): Promise<Response> {
  return Promise.resolve(
    new Response(JSON.stringify({}), {
      status: 200,
      headers: { 'content-type': 'application/json; charset=utf-8' },
    })
  );
}

export function composeNetemFaults(...faults: readonly NetemAtomicFault[]): NetemFault {
  return { kind: 'compose', faults };
}

export function createNetemContext(options: NetemContextOptions = {}): NetemTestContext {
  const faultList = options.faults ?? [];
  const onExhausted: NetemExhaustedBehavior = options.onExhausted ?? 'passthrough';
  const baseFetch = options.baseFetch ?? defaultBaseFetch;
  const maxCalls = Math.max(1, options.maxCalls ?? DEFAULT_MAX_CALLS);
  const rng = createSeededRng(options.seed ?? DEFAULT_SEED);

  let virtualNowMs = options.startTimeMs ?? DEFAULT_START_TIME_MS;
  let totalSimulatedDelayMs = 0;
  let callIndex = 0;
  let callLimitExceeded = false;

  const calls: NetemRecordedCall[] = [];
  const stdout: string[] = [];
  const stderr: string[] = [];

  const sleepFn = async (ms: number): Promise<void> => {
    if (Number.isFinite(ms) && ms > 0) {
      const rounded = Math.round(ms);
      virtualNowMs += rounded;
      totalSimulatedDelayMs += rounded;
    }
  };

  const nowMs = (): number => virtualNowMs;

  const applyDelay = async (delayMs: number, jitterMs?: number): Promise<void> => {
    const base = Number.isFinite(delayMs) ? Math.max(0, delayMs) : 0;
    const jitterBound = jitterMs !== undefined && Number.isFinite(jitterMs) ? Math.max(0, jitterMs) : 0;
    const jitter = jitterBound > 0 ? Math.floor(rng() * (jitterBound + 1)) : 0;
    await sleepFn(base + jitter);
  };

  const applyAtomicFaults = async (
    atomicFaults: readonly NetemAtomicFault[],
    input: Parameters<typeof fetch>[0],
    init: Parameters<typeof fetch>[1]
  ): Promise<Response> => {
    let response: Response | undefined;

    for (const fault of atomicFaults) {
      switch (fault.kind) {
        case 'delay': {
          await applyDelay(fault.delayMs, fault.jitterMs);
          break;
        }
        case 'packet_drop': {
          throw createSocketError(fault.code ?? 'ETIMEDOUT');
        }
        case 'tcp_reset': {
          throw createSocketError(fault.code ?? 'ECONNRESET');
        }
        case 'timeout': {
          throw new DOMException(
            fault.message ?? 'The operation was aborted due to simulated network timeout.',
            'AbortError'
          );
        }
        case 'http_status': {
          const headers = new Headers();
          headers.set('content-type', fault.contentType ?? 'text/plain; charset=utf-8');
          if (fault.retryAfter !== undefined) {
            headers.set('retry-after', fault.retryAfter);
          }
          response = new Response(fault.body ?? `Simulated HTTP ${fault.status}`, {
            status: fault.status,
            headers,
          });
          break;
        }
        case 'cloudflare_challenge': {
          const status = fault.status ?? 403;
          response = new Response(fault.body ?? DEFAULT_CLOUDFLARE_CHALLENGE_HTML, {
            status,
            headers: {
              'cf-mitigated': 'challenge',
              'content-type': 'text/html; charset=utf-8',
              server: 'cloudflare',
            },
          });
          break;
        }
        case 'waf_challenge_202': {
          response = new Response('', {
            status: 202,
            headers: {
              'x-amzn-waf-action': fault.wafAction ?? 'challenge',
              'content-length': '0',
            },
          });
          break;
        }
        case 'truncated_body': {
          const source = response ?? (await baseFetch(input, init));
          response = await truncateResponse(source, fault.maxBytes, fault.preserveContentLength ?? false);
          break;
        }
        case 'redirect': {
          const status = fault.status ?? 302;
          response = new Response('', {
            status,
            headers: { location: fault.location },
          });
          break;
        }
        case 'corrupt_encoding': {
          response = buildCorruptEncodingResponse(fault.mode, fault.contentType);
          break;
        }
        default: {
          const _exhaustive: never = fault;
          return _exhaustive;
        }
      }
    }

    return response ?? (await baseFetch(input, init));
  };

  const selectFault = (index: number): NetemFault | null => {
    if (index < faultList.length) {
      return faultList[index] ?? null;
    }
    if (onExhausted === 'repeat_last' && faultList.length > 0) {
      return faultList[faultList.length - 1] ?? null;
    }
    return null;
  };

  const fetchImpl: typeof fetch = async (input, init) => {
    if (callIndex >= maxCalls) {
      callLimitExceeded = true;
      throw new NetemCallLimitError(maxCalls);
    }

    const currentIndex = callIndex;
    callIndex += 1;
    const fault = selectFault(currentIndex);

    calls.push({
      index: currentIndex,
      url: resolveRequestUrl(input),
      method: resolveRequestMethod(input, init),
      headers: resolveRequestHeaders(input, init),
      timestampMs: virtualNowMs,
      faultApplied: fault,
    });

    if (options.baseDelayMs !== undefined || options.baseJitterMs !== undefined) {
      await applyDelay(options.baseDelayMs ?? 0, options.baseJitterMs);
    }

    if (fault === null) {
      return baseFetch(input, init);
    }

    if (fault.kind === 'compose') {
      return applyAtomicFaults(fault.faults, input, init);
    }

    return applyAtomicFaults([fault], input, init);
  };

  const ctx: RecordCommandContext = {
    io: {
      stdout: (line) => {
        stdout.push(line);
      },
      stderr: (line) => {
        stderr.push(line);
      },
    },
    env: options.env ? { ...options.env } : {},
    cwd: options.cwd ?? process.cwd(),
    fetchImpl,
    execFileImpl: options.execFileImpl,
    sleepFn,
    nowMs,
  };

  return {
    ctx,
    calls,
    get totalSimulatedDelayMs(): number {
      return totalSimulatedDelayMs;
    },
    get virtualNowMs(): number {
      return virtualNowMs;
    },
    get callLimitExceeded(): boolean {
      return callLimitExceeded;
    },
    stdout,
    stderr,
  };
}

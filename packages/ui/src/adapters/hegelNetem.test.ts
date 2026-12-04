import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';

export type NetemFaultKind =
  | 'ok'
  | 'delay_reorder'
  | 'loss'
  | 'timeout'
  | 'corrupt_json'
  | 'http_401'
  | 'http_409'
  | 'http_429'
  | 'http_500'
  | 'http_502'
  | 'http_503'
  | 'duplicate_replay';

export interface NetemFaultStep {
  kind: NetemFaultKind;
  /** Deterministic async yield count (0..4) to trigger out-of-order resolution under concurrency. */
  delayTicks: number;
  /** Optional Retry-After seconds for 429/503 responses. */
  retryAfterSec: number;
  /** Corruption payload variant when kind === 'corrupt_json'. */
  corruptVariant: 0 | 1 | 2 | 3;
}

export interface NetemEvent {
  index: number;
  method: string;
  url: string;
  fault: NetemFaultStep;
  outcome: 'resolved' | 'rejected' | 'aborted';
  status?: number;
}

export interface NetemFetchHandle {
  fetch: typeof globalThis.fetch;
  events: NetemEvent[];
  callCount: () => number;
}

export const HEGEL_NETEM_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

const ALL_FAULT_KINDS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_409',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

/**
 * Hegel generator for a single deterministic `netem` fault step.
 * Designed so Hegel can shrink failing network schedules to the smallest
 * sequence of faults (favoring `'ok'` and `delayTicks: 0` first).
 */
export function netemFaultGen(
  allowedKinds: readonly NetemFaultKind[] = ALL_FAULT_KINDS
): gs.PrintableGenerator<NetemFaultStep> {
  return gs.record({
    kind: gs.sampledFrom([...allowedKinds]),
    delayTicks: gs.integers({ minValue: 0, maxValue: 4 }),
    retryAfterSec: gs.integers({ minValue: 0, maxValue: 5 }),
    corruptVariant: gs.sampledFrom([0, 1, 2, 3] as const),
  });
}

/**
 * Hegel generator for a bounded sequence of `netem` fault steps.
 */
export function netemScheduleGen(options?: {
  minSize?: number;
  maxSize?: number;
  allowedKinds?: readonly NetemFaultKind[];
}): gs.PrintableGenerator<NetemFaultStep[]> {
  return gs.arrays(netemFaultGen(options?.allowedKinds), {
    minSize: options?.minSize ?? 1,
    maxSize: options?.maxSize ?? 8,
  });
}

async function yieldTicks(ticks: number, signal?: AbortSignal | null): Promise<void> {
  for (let i = 0; i < ticks; i += 1) {
    if (signal?.aborted) {
      throw new DOMException('The operation was aborted.', 'AbortError');
    }
    await new Promise<void>((resolve) => {
      setTimeout(resolve, 0);
    });
  }
  if (signal?.aborted) {
    throw new DOMException('The operation was aborted.', 'AbortError');
  }
}

function makeCorruptResponse(variant: 0 | 1 | 2 | 3): Response {
  switch (variant) {
    case 0:
      return new Response('{"truncated": tru', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    case 1:
      return new Response('', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    case 2:
      return new Response('<html><body>502 Bad Gateway</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    case 3:
      return new Response('not-json-at-all-\uFFFD', {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
  }
}

function makeHttpErrorResponse(status: 401 | 409 | 429 | 500 | 502 | 503, retryAfterSec: number): Response {
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if ((status === 429 || status === 503) && retryAfterSec > 0) {
    headers['retry-after'] = String(retryAfterSec);
  }
  return new Response(
    JSON.stringify({
      error: `netem_injected_${status}`,
      message: `Injected HTTP ${status} fault`,
    }),
    { status, headers }
  );
}

/**
 * Wraps a base `fetch` handler with a deterministic Hegel-drawn `netem` fault schedule.
 * Models Linux `tc netem` impairments: delay/jitter/reordering, packet loss, timeout/abort,
 * payload corruption, duplicate replay, and transient HTTP 401/409/429/500/502/503 errors.
 */
export function createHegelNetemFetch(
  baseFetch: (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>,
  schedule: readonly NetemFaultStep[]
): NetemFetchHandle {
  const events: NetemEvent[] = [];
  let index = 0;

  const netemFetch = async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    const callIdx = index;
    index += 1;
    const fault: NetemFaultStep = schedule[callIdx % Math.max(1, schedule.length)] ?? {
      kind: 'ok',
      delayTicks: 0,
      retryAfterSec: 0,
      corruptVariant: 0,
    };
    const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase();
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined);

    try {
      if (fault.delayTicks > 0) {
        await yieldTicks(fault.delayTicks, signal);
      } else if (signal?.aborted) {
        throw new DOMException('The operation was aborted.', 'AbortError');
      }

      switch (fault.kind) {
        case 'ok':
        case 'delay_reorder': {
          const res = await baseFetch(input, init);
          if (fault.kind === 'delay_reorder' && fault.delayTicks > 0) {
            await yieldTicks(fault.delayTicks, signal);
          }
          events.push({ index: callIdx, method, url, fault, outcome: 'resolved', status: res.status });
          return res;
        }
        case 'loss': {
          events.push({ index: callIdx, method, url, fault, outcome: 'rejected' });
          throw new TypeError('Failed to fetch (netem packet loss)');
        }
        case 'timeout': {
          events.push({ index: callIdx, method, url, fault, outcome: 'aborted' });
          throw new DOMException('The operation was aborted (netem timeout).', 'AbortError');
        }
        case 'corrupt_json': {
          const res = makeCorruptResponse(fault.corruptVariant);
          events.push({ index: callIdx, method, url, fault, outcome: 'resolved', status: res.status });
          return res;
        }
        case 'http_401':
        case 'http_409':
        case 'http_429':
        case 'http_500':
        case 'http_502':
        case 'http_503': {
          const status = Number(fault.kind.slice(5)) as 401 | 409 | 429 | 500 | 502 | 503;
          const res = makeHttpErrorResponse(status, fault.retryAfterSec);
          events.push({ index: callIdx, method, url, fault, outcome: 'resolved', status });
          return res;
        }
        case 'duplicate_replay': {
          await baseFetch(input, init);
          const second = await baseFetch(input, init);
          events.push({
            index: callIdx,
            method,
            url,
            fault,
            outcome: 'resolved',
            status: second.status,
          });
          return second;
        }
      }
    } catch (err) {
      if (err instanceof DOMException && err.name === 'AbortError') {
        if (!events.some((e) => e.index === callIdx)) {
          events.push({ index: callIdx, method, url, fault, outcome: 'aborted' });
        }
      }
      throw err;
    }
  };

  return {
    fetch: netemFetch as typeof globalThis.fetch,
    events,
    callCount: () => index,
  };
}

describe('hegelNetem harness', () => {
  it('replays deterministic Hegel-drawn fault schedules cleanly', async () => {
    await hegel.testAsync(
      async (tc) => {
        const schedule = tc.draw(netemScheduleGen({ minSize: 1, maxSize: 4 }));
        let baseCalls = 0;
        const handle = createHegelNetemFetch(async () => {
          baseCalls += 1;
          return new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }, schedule);

        for (const step of schedule) {
          try {
            const res = await handle.fetch('https://example.test/api/health');
            if (step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay') {
              expect(res.status).toBe(200);
            } else if (step.kind === 'corrupt_json') {
              expect(res.status).toBe(200);
            } else {
              expect(res.status).toBeGreaterThanOrEqual(400);
            }
          } catch (err) {
            expect(['loss', 'timeout']).toContain(step.kind);
            expect(err).toBeDefined();
          }
        }
        expect(handle.callCount()).toBe(schedule.length);
        expect(handle.events.length).toBe(schedule.length);
        expect(baseCalls).toBeGreaterThanOrEqual(0);
      },
      { ...HEGEL_NETEM_SETTINGS, testCases: 25 }
    );
  });
});

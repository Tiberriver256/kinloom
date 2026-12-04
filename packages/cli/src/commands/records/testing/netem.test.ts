import { execFileSync } from 'node:child_process';
import path from 'node:path';
import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  AntiBotChallengeError,
  assertNotAntiBotChallenge,
  detectAntiBotChallenge,
  httpRequest,
} from '../runtime/http.js';
import { handleRecordCommandError } from '../runtime/primitives.js';
import { emitJsonStdout, type RecordHandler } from '../runtime/types.js';
import {
  buildHegelSettings,
  corruptedHtmlPayloadGen,
  corruptedJsonPayloadGen,
  corruptedPayloadGen,
  corruptedXmlPayloadGen,
  genealogyQueryGen,
  historicalYearGen,
  historicalYearRangeGen,
  netemAtomicFaultGen,
  netemFaultGen,
  netemFaultScheduleGen,
  retryableFaultGen,
  runClientHegelNetemSuite,
} from './hegelArbitraries.js';
import {
  composeNetemFaults,
  createNetemContext,
  DEFAULT_CLOUDFLARE_CHALLENGE_HTML,
  NetemCallLimitError,
} from './netem.js';

describe('netem network emulator', () => {
  it('advances virtual clock with zero real wall-clock delay for delay faults, jitter, and sleepFn', async () => {
    const startWall = Date.now();
    const env = createNetemContext({
      startTimeMs: 1_700_000_000_000,
      seed: 42,
      baseDelayMs: 100,
      baseJitterMs: 50,
      faults: [{ kind: 'delay', delayMs: 2_000, jitterMs: 500 }],
      baseFetch: async () => new Response('ok', { status: 200 }),
    });

    const res1 = await env.ctx.fetchImpl('https://archive.example.org/search');
    expect(await res1.text()).toBe('ok');

    const res2 = await env.ctx.fetchImpl(new URL('https://archive.example.org/next'), {
      method: 'post',
      headers: { 'X-Trace': 'demo' },
    });
    expect(res2.status).toBe(200);

    await env.ctx.sleepFn(10_000);
    await env.ctx.sleepFn(0);
    await env.ctx.sleepFn(-50);

    const elapsedWall = Date.now() - startWall;
    expect(elapsedWall).toBeLessThan(1_000);
    expect(env.totalSimulatedDelayMs).toBeGreaterThanOrEqual(12_200);
    expect(env.virtualNowMs).toBe(1_700_000_000_000 + env.totalSimulatedDelayMs);
    expect(env.ctx.nowMs()).toBe(env.virtualNowMs);
    expect(env.calls).toHaveLength(2);
    expect(env.calls[0]?.method).toBe('GET');
    expect(env.calls[1]?.method).toBe('POST');
    expect(env.calls[1]?.headers['x-trace']).toBe('demo');

    // Same seed produces identical deterministic jitter.
    const envRepeat = createNetemContext({
      startTimeMs: 1_700_000_000_000,
      seed: 42,
      baseDelayMs: 100,
      baseJitterMs: 50,
      faults: [{ kind: 'delay', delayMs: 2_000, jitterMs: 500 }],
      baseFetch: async () => new Response('ok', { status: 200 }),
    });
    await envRepeat.ctx.fetchImpl('https://archive.example.org/search');
    await envRepeat.ctx.fetchImpl('https://archive.example.org/next');
    await envRepeat.ctx.sleepFn(10_000);
    expect(envRepeat.totalSimulatedDelayMs).toBe(env.totalSimulatedDelayMs);
  });

  it('supports Request objects, default baseFetch, stdout/stderr capture, and call limits', async () => {
    const env = createNetemContext({ maxCalls: 2 });
    const req = new Request('https://archive.example.org/items', {
      method: 'HEAD',
      headers: { Accept: 'application/json' },
    });
    const r1 = await env.ctx.fetchImpl(req);
    expect(r1.status).toBe(200);
    expect(await r1.json()).toEqual({});
    expect(env.calls[0]?.method).toBe('HEAD');
    expect(env.calls[0]?.headers['accept']).toBe('application/json');

    await env.ctx.fetchImpl('https://archive.example.org/items/2');
    await expect(env.ctx.fetchImpl('https://archive.example.org/items/3')).rejects.toThrow(
      NetemCallLimitError
    );

    env.ctx.io.stdout('line-out');
    env.ctx.io.stderr('line-err');
    expect(env.stdout).toEqual(['line-out']);
    expect(env.stderr).toEqual(['line-err']);
  });

  it('simulates packet_drop, tcp_reset, and timeout AbortError faults', async () => {
    const env = createNetemContext({
      faults: [
        { kind: 'packet_drop' },
        { kind: 'packet_drop', code: 'ECONNREFUSED' },
        { kind: 'tcp_reset' },
        { kind: 'tcp_reset', code: 'FETCH_FAILED' },
        { kind: 'timeout' },
        { kind: 'timeout', message: 'custom abort' },
      ],
    });

    await expect(env.ctx.fetchImpl('https://archive.example.org/1')).rejects.toMatchObject({
      name: 'TypeError',
      message: 'fetch failed',
      cause: { code: 'ETIMEDOUT' },
    });
    await expect(env.ctx.fetchImpl('https://archive.example.org/2')).rejects.toMatchObject({
      name: 'TypeError',
      cause: { code: 'ECONNREFUSED' },
    });
    await expect(env.ctx.fetchImpl('https://archive.example.org/3')).rejects.toMatchObject({
      name: 'TypeError',
      cause: { code: 'ECONNRESET' },
    });
    await expect(env.ctx.fetchImpl('https://archive.example.org/4')).rejects.toThrow(TypeError);
    await expect(env.ctx.fetchImpl('https://archive.example.org/5')).rejects.toMatchObject({
      name: 'AbortError',
    });
    await expect(env.ctx.fetchImpl('https://archive.example.org/6')).rejects.toMatchObject({
      name: 'AbortError',
      message: 'custom abort',
    });
  });

  it('simulates http_status, cloudflare_challenge, waf_challenge_202, redirect, truncated_body, corrupt_encoding, and compose', async () => {
    const env = createNetemContext({
      faults: [
        { kind: 'http_status', status: 429, retryAfter: '3' },
        { kind: 'http_status', status: 520, body: 'origin down', contentType: 'text/plain' },
        { kind: 'cloudflare_challenge' },
        { kind: 'cloudflare_challenge', status: 503, body: '<html><title>Just a moment...</title></html>' },
        { kind: 'waf_challenge_202' },
        { kind: 'redirect', location: 'https://archive.example.org/target' },
        { kind: 'redirect', status: 307, location: 'https://127.0.0.1/blocked' },
        { kind: 'truncated_body', maxBytes: 10, preserveContentLength: false },
        { kind: 'truncated_body', maxBytes: 5, preserveContentLength: true },
        { kind: 'corrupt_encoding', mode: 'invalid_utf8' },
        { kind: 'corrupt_encoding', mode: 'malformed_entities' },
        { kind: 'corrupt_encoding', mode: 'empty_body' },
        { kind: 'corrupt_encoding', mode: 'garbled_json' },
        composeNetemFaults(
          { kind: 'delay', delayMs: 75 },
          { kind: 'truncated_body', maxBytes: 8, preserveContentLength: false }
        ),
      ],
      onExhausted: 'repeat_last',
      baseFetch: async () =>
        new Response('{"person":"Alden Mercer","year":1884}', {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });

    const r429 = await env.ctx.fetchImpl('https://archive.example.org/a');
    expect(r429.status).toBe(429);
    expect(r429.headers.get('retry-after')).toBe('3');

    const r520 = await env.ctx.fetchImpl('https://archive.example.org/b');
    expect(r520.status).toBe(520);
    expect(await r520.text()).toBe('origin down');

    const rCf403 = await env.ctx.fetchImpl('https://archive.example.org/c');
    expect(rCf403.status).toBe(403);
    expect(rCf403.headers.get('cf-mitigated')).toBe('challenge');
    expect(await rCf403.text()).toBe(DEFAULT_CLOUDFLARE_CHALLENGE_HTML);

    const rCf503 = await env.ctx.fetchImpl('https://archive.example.org/d');
    expect(rCf503.status).toBe(503);
    expect(rCf503.headers.get('cf-mitigated')).toBe('challenge');

    const rWaf = await env.ctx.fetchImpl('https://archive.example.org/e');
    expect(rWaf.status).toBe(202);
    expect(rWaf.headers.get('x-amzn-waf-action')).toBe('challenge');
    expect(await rWaf.text()).toBe('');

    const rRedir1 = await env.ctx.fetchImpl('https://archive.example.org/f');
    expect(rRedir1.status).toBe(302);
    expect(rRedir1.headers.get('location')).toBe('https://archive.example.org/target');

    const rRedir2 = await env.ctx.fetchImpl('https://archive.example.org/g');
    expect(rRedir2.status).toBe(307);
    expect(rRedir2.headers.get('location')).toBe('https://127.0.0.1/blocked');

    const rTrunc1 = await env.ctx.fetchImpl('https://archive.example.org/h');
    expect(await rTrunc1.text()).toBe('{"person":');
    expect(rTrunc1.headers.get('content-length')).toBeNull();

    const rTrunc2 = await env.ctx.fetchImpl('https://archive.example.org/i');
    expect(await rTrunc2.text()).toBe('{"per');
    expect(rTrunc2.headers.get('content-length')).toBe('37');

    const rUtf8 = await env.ctx.fetchImpl('https://archive.example.org/j');
    expect(Buffer.from(await rUtf8.arrayBuffer()).length).toBe(8);

    const rEnt = await env.ctx.fetchImpl('https://archive.example.org/k');
    expect(await rEnt.text()).toContain('&bogus;');

    const rEmpty = await env.ctx.fetchImpl('https://archive.example.org/l');
    expect(await rEmpty.text()).toBe('');

    const rGarbled = await env.ctx.fetchImpl('https://archive.example.org/m');
    expect(() => JSON.parse('{"records":[{"name":"Alden Mercer","year":18')).toThrow();
    expect(await rGarbled.text()).toBe('{"records":[{"name":"Alden Mercer","year":18');

    const rComposed = await env.ctx.fetchImpl('https://archive.example.org/n');
    expect(await rComposed.text()).toBe('{"person');
    expect(env.totalSimulatedDelayMs).toBe(75);

    // Exhausted schedule with repeat_last replays the composed fault.
    const rRepeat = await env.ctx.fetchImpl('https://archive.example.org/o');
    expect(await rRepeat.text()).toBe('{"person');
    expect(env.totalSimulatedDelayMs).toBe(150);
  });
});

describe('runtime http anti-bot challenge helpers', () => {
  it('detects Cloudflare header/HTML, AWS WAF 202 empty body, generic CAPTCHA, and allows normal responses', async () => {
    expect(
      detectAntiBotChallenge({
        status: 403,
        headers: new Headers({ 'cf-mitigated': 'challenge' }),
        bytes: Buffer.from('blocked'),
      })
    ).toBe('cloudflare');

    expect(
      detectAntiBotChallenge({
        status: 202,
        headers: new Headers(),
        bytes: Buffer.alloc(0),
      })
    ).toBe('waf');

    expect(
      detectAntiBotChallenge({
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        bytes: Buffer.from(DEFAULT_CLOUDFLARE_CHALLENGE_HTML),
      })
    ).toBe('cloudflare');

    expect(
      detectAntiBotChallenge({
        status: 200,
        headers: new Headers({ 'content-type': 'text/html' }),
        bytes: Buffer.from('<html><body><div class="g-recaptcha">Verify</div></body></html>'),
      })
    ).toBe('captcha');

    expect(
      detectAntiBotChallenge({
        status: 200,
        headers: new Headers({ 'content-type': 'application/json' }),
        bytes: Buffer.from('{"ok":true}'),
      })
    ).toBeNull();

    expect(() =>
      assertNotAntiBotChallenge(
        {
          status: 403,
          url: 'https://archive.example.org/search',
          headers: new Headers({ 'cf-mitigated': 'challenge' }),
          bytes: Buffer.from(DEFAULT_CLOUDFLARE_CHALLENGE_HTML),
        },
        'Archive search'
      )
    ).toThrow(AntiBotChallengeError);

    // httpRequest with rejectAntiBotChallenge fails immediately with zero retries even on HTTP 503 Cloudflare challenge.
    const cf503Env = createNetemContext({
      faults: [{ kind: 'cloudflare_challenge', status: 503 }],
      onExhausted: 'repeat_last',
    });
    await expect(
      httpRequest('https://archive.example.org/search', {
        fetchImpl: cf503Env.ctx.fetchImpl,
        sleepFn: cf503Env.ctx.sleepFn,
        nowMs: cf503Env.ctx.nowMs,
        maxAttempts: 4,
        rejectAntiBotChallenge: true,
      })
    ).rejects.toThrow(AntiBotChallengeError);
    expect(cf503Env.calls).toHaveLength(1);

    // httpRequest with rejectAntiBotChallenge also rejects empty 202 WAF challenge.
    const wafEnv = createNetemContext({
      faults: [{ kind: 'waf_challenge_202' }],
    });
    await expect(
      httpRequest('https://archive.example.org/search', {
        fetchImpl: wafEnv.ctx.fetchImpl,
        sleepFn: wafEnv.ctx.sleepFn,
        nowMs: wafEnv.ctx.nowMs,
        rejectAntiBotChallenge: true,
      })
    ).rejects.toThrow(AntiBotChallengeError);
  });
});

describe('hegel generators and real shrinking', () => {
  it('generates valid domain values across genealogy, year range, fault, and corrupted payload arbitraries', () => {
    const seenFaultKinds = new Set<string>();
    const seenFormats = new Set<string>();
    let sawInvertedRange = false;

    hegel.test(
      (tc) => {
        const query = tc.draw(genealogyQueryGen(), 'query');
        const year = tc.draw(historicalYearGen(), 'year');
        const range = tc.draw(historicalYearRangeGen(), 'range');
        const atomic = tc.draw(netemAtomicFaultGen(), 'atomic');
        const fault = tc.draw(netemFaultGen(), 'fault');
        const schedule = tc.draw(netemFaultScheduleGen(), 'schedule');
        const retryable = tc.draw(retryableFaultGen(), 'retryable');
        const jsonPayload = tc.draw(corruptedJsonPayloadGen(), 'json');
        const xmlPayload = tc.draw(corruptedXmlPayloadGen(), 'xml');
        const htmlPayload = tc.draw(corruptedHtmlPayloadGen(), 'html');
        const payload = tc.draw(corruptedPayloadGen(), 'payload');

        expect(typeof query).toBe('string');
        expect(Number.isInteger(year)).toBe(true);
        expect(Number.isInteger(range.from)).toBe(true);
        expect(Number.isInteger(range.to)).toBe(true);
        if (range.from > range.to) {
          sawInvertedRange = true;
        }
        seenFaultKinds.add(atomic.kind);
        seenFaultKinds.add(fault.kind);
        expect(schedule.length).toBeLessThanOrEqual(5);
        expect(['http_status', 'tcp_reset', 'timeout']).toContain(retryable.kind);
        expect(typeof jsonPayload).toBe('string');
        expect(typeof xmlPayload).toBe('string');
        expect(typeof htmlPayload).toBe('string');
        seenFormats.add(payload.format);
      },
      buildHegelSettings({ testCases: 40, seed: 0x123456n })
    );

    expect(seenFaultKinds.size).toBeGreaterThanOrEqual(8);
    expect(seenFormats).toEqual(new Set(['json', 'xml', 'html']));
    expect(sawInvertedRange).toBe(true);
  });

  it('shrinks failing properties to minimal counterexamples with real libhegel', () => {
    let lastFailedLength = Number.POSITIVE_INFINITY;
    let thrownMessage = '';

    try {
      hegel.test(
        (tc) => {
          const schedule = tc.draw(netemFaultScheduleGen({ minSize: 0, maxSize: 5 }), 'schedule');
          if (schedule.length >= 2) {
            lastFailedLength = schedule.length;
            throw new Error(`schedule too long: ${schedule.length}`);
          }
        },
        buildHegelSettings({ testCases: 50, seed: 99n })
      );
    } catch (err: unknown) {
      thrownMessage = err instanceof Error ? err.message : String(err);
    }

    expect(thrownMessage).toBe('schedule too long: 2');
    expect(lastFailedLength).toBe(2);

    let shrunkNumber = Number.POSITIVE_INFINITY;
    try {
      hegel.test(
        (tc) => {
          const n = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }), 'n');
          if (n >= 42) {
            shrunkNumber = n;
            throw new Error(`threshold exceeded: ${n}`);
          }
        },
        buildHegelSettings({ testCases: 50, seed: 7n })
      );
    } catch {
      // Expected failure after Hegel shrinks to boundary 42.
    }
    expect(shrunkNumber).toBe(42);
  });
});

describe('runClientHegelNetemSuite', () => {
  const compliantHandler: RecordHandler = async (args, ctx) => {
    try {
      const query = args[1] ?? '';
      const apiKey = ctx.env['DPLA_API_KEY'];
      const headers: Record<string, string> = {};
      if (apiKey) {
        headers['x-api-key'] = apiKey;
      }
      const res = await httpRequest(`https://archive.example.org/search?q=${encodeURIComponent(query)}`, {
        fetchImpl: ctx.fetchImpl,
        sleepFn: ctx.sleepFn,
        nowMs: ctx.nowMs,
        headers,
        maxAttempts: 3,
        baseBackoffMs: 250,
        rejectAntiBotChallenge: true,
        urlPolicy: { allowedSchemes: ['https:'], allowedHosts: ['archive.example.org'] },
      });
      let parsed: unknown;
      try {
        parsed = JSON.parse(res.bytes.toString('utf8'));
      } catch {
        ctx.io.stderr('Error: upstream returned non-JSON payload');
        return { exitCode: 1, bytesOut: 0 };
      }
      const bytesOut = emitJsonStdout(ctx.io, { query, result: parsed });
      return { exitCode: 0, bytesOut };
    } catch (err: unknown) {
      return handleRecordCommandError(err, ctx);
    }
  };

  it('passes all 4 resilience properties on a compliant record handler quickly', async () => {
    const startMs = Date.now();
    const report = await runClientHegelNetemSuite({
      name: 'synthetic-archive',
      handler: compliantHandler,
      buildArgs: (query, years) => ['search', query, '--from', String(years.from), '--to', String(years.to)],
      baseFetch: async () =>
        new Response(JSON.stringify({ items: [{ name: 'Alden Mercer', year: 1884 }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
      secretEnvVars: ['DPLA_API_KEY'],
      testCases: 15,
    });

    expect(report).toEqual({
      name: 'synthetic-archive',
      totalityCases: 15,
      boundedRetryCases: 15,
      secretHygieneCases: 15,
      antiBotCases: 10,
    });
    expect(Date.now() - startMs).toBeLessThan(10_000);
  });

  it('catches totality, bounded-retry, secret-hygiene, and anti-bot violations', async () => {
    const throwingHandler: RecordHandler = async () => {
      throw new Error('boom');
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'throws',
        handler: throwingHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/totality violation/);

    const badExitHandler: RecordHandler = async () => ({ exitCode: 999, bytesOut: 0 });
    await expect(
      runClientHegelNetemSuite({
        name: 'bad-exit',
        handler: badExitHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/integer exitCode/);

    const badBytesHandler: RecordHandler = async () => ({ exitCode: 0, bytesOut: -5 });
    await expect(
      runClientHegelNetemSuite({
        name: 'bad-bytes',
        handler: badBytesHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/bytesOut/);

    const excessiveDelayHandler: RecordHandler = async (_args, ctx) => {
      await ctx.sleepFn(500_000);
      try {
        await ctx.fetchImpl('https://archive.example.org/slow');
      } catch {
        // Ignore fault; only testing simulated delay cap.
      }
      ctx.io.stderr('slow');
      return { exitCode: 1, bytesOut: 0 };
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'slow-delay',
        handler: excessiveDelayHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
        maxSimulatedDelayMs: 1_000,
      })
    ).rejects.toThrow(/simulated delay/);

    const infiniteRetryHandler: RecordHandler = async (_args, ctx) => {
      for (let i = 0; i < 30; i += 1) {
        try {
          await ctx.fetchImpl('https://archive.example.org/loop');
        } catch {
          await ctx.sleepFn(100);
        }
      }
      return { exitCode: 1, bytesOut: 0 };
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'infinite-retry',
        handler: infiniteRetryHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
        maxRetryCalls: 6,
      })
    ).rejects.toThrow(/bounded-retry violation/);

    const leakingSecretHandler: RecordHandler = async (args, ctx) => {
      const key = ctx.env['DPLA_API_KEY'];
      if (key) {
        ctx.io.stderr(`Debug failed with key=${key}`);
      }
      return compliantHandler(args, ctx);
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'secret-leak',
        handler: leakingSecretHandler,
        buildArgs: (q) => ['search', q],
        secretEnvVars: ['DPLA_API_KEY'],
        testCases: 5,
      })
    ).rejects.toThrow(/secret-hygiene violation/);

    const antiBotBypassHandler: RecordHandler = async (_args, ctx) => {
      try {
        await ctx.fetchImpl('https://archive.example.org/a');
        await ctx.fetchImpl('https://archive.example.org/b');
      } catch {
        // Handled cleanly so properties 1-3 pass and only property 4 fails.
      }
      ctx.io.stderr('still failed');
      return { exitCode: 1, bytesOut: 0 };
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'antibot-retry',
        handler: antiBotBypassHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
        maxAntiBotCalls: 1,
      })
    ).rejects.toThrow(/anti-bot violation/);

    const antiBotSilentSuccessHandler: RecordHandler = async (_args, ctx) => {
      try {
        await ctx.fetchImpl('https://archive.example.org/a');
      } catch {
        // Handled cleanly.
      }
      return { exitCode: 0, bytesOut: 0 };
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'antibot-exit0',
        handler: antiBotSilentSuccessHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/exitCode 0/);

    const antiBotEmptyStderrHandler: RecordHandler = async (_args, ctx) => {
      try {
        await ctx.fetchImpl('https://archive.example.org/a');
      } catch {
        // Handled cleanly.
      }
      return { exitCode: 1, bytesOut: 0 };
    };
    await expect(
      runClientHegelNetemSuite({
        name: 'antibot-empty-stderr',
        handler: antiBotEmptyStderrHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/empty stderr/);

    const noNetworkHandler: RecordHandler = async () => ({ exitCode: 0, bytesOut: 0 });
    await expect(
      runClientHegelNetemSuite({
        name: 'no-network',
        handler: noNetworkHandler,
        buildArgs: (q) => ['search', q],
        testCases: 5,
      })
    ).rejects.toThrow(/at least 1 network call/);
  });
});

describe('netem-loopback-smoke.sh dry-run safety', () => {
  it('exits 0 in dry-run mode without modifying host loopback qdisc', () => {
    const scriptPath = path.resolve(import.meta.dirname, '../../../../../../scripts/netem-loopback-smoke.sh');
    const output = execFileSync('bash', [scriptPath, '--delay', '25ms', '--jitter', '5ms', '--loss', '1%'], {
      encoding: 'utf8',
    });
    expect(output).toContain('[dry-run]');
    expect(output).toContain('tc qdisc del dev lo root');
    expect(output).toContain('delay 25ms 5ms loss 1%');
  });
});

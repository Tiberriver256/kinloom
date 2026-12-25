import fs from 'node:fs';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it } from 'vitest';
import {
  AntiBotChallengeError,
  assertSafeUrl,
  CookieJar,
  CURL_META_MARKER,
  DEFAULT_USER_AGENT,
  fetchRecordJson,
  fetchRecordText,
  fetchWithCurl,
  HttpStatusError,
  httpGetBytes,
  httpGetJson,
  httpRequest,
  isPrivateOrReservedIp,
  looksLikeHtmlErrorPage,
  parseRetryAfterMs,
  SsrfBlockedError,
} from './http.js';
import { createRecordContext, RecordRuntimeError } from './types.js';

const instantSleep = async (): Promise<void> => {};

describe('records runtime http client', () => {
  it('blocks private/reserved IPv4, IPv6, localhost, non-HTTPS, and disallowed hosts', () => {
    expect(isPrivateOrReservedIp('127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('10.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('169.254.169.254')).toBe(true);
    expect(isPrivateOrReservedIp('172.16.5.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.168.1.10')).toBe(true);
    expect(isPrivateOrReservedIp('::1')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1')).toBe(true);
    expect(isPrivateOrReservedIp('::ffff:127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('93.184.216.34')).toBe(false);

    expect(() => assertSafeUrl('http://catalog.archives.gov/api')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://localhost/secret')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://169.254.169.254/latest/meta-data')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://evil.example/file.jpg', { allowedHosts: ['.archives.gov'] })).toThrow(
      SsrfBlockedError
    );
    expect(assertSafeUrl('https://catalog.archives.gov/api', { allowedHosts: ['.archives.gov'] }).host).toBe(
      'catalog.archives.gov'
    );
  });

  it('retries 429/503/522 and transient network failures, honoring Retry-After capped at 30s', async () => {
    const sleeps: number[] = [];
    let calls = 0;
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('rate limited', { status: 429, headers: { 'retry-after': '2' } });
      }
      if (calls === 2) {
        return new Response('cloudflare timeout', { status: 522 });
      }
      if (calls === 3) {
        throw new TypeError('socket hang up');
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };

    const { data } = await httpGetJson('https://api.example.org/search', {
      fetchImpl,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
      maxAttempts: 4,
      baseBackoffMs: 100,
    });
    expect(data).toEqual({ ok: true });
    expect(calls).toBe(4);
    expect(sleeps).toEqual([2000, 200, 400]);

    expect(parseRetryAfterMs('120', 0, 30_000)).toBe(30_000);
    expect(parseRetryAfterMs('Thu, 01 Jan 1970 00:00:05 GMT', 0, 30_000)).toBe(5_000);
  });

  it('blocks SSRF redirects BEFORE connecting to disallowed hosts and preserves cookies across safe redirects', async () => {
    const visited: string[] = [];
    const fetchBlocked: typeof fetch = async (input) => {
      const url = String(input);
      visited.push(url);
      return new Response('', {
        status: 302,
        headers: { location: 'https://127.0.0.1/internal' },
      });
    };

    await expect(
      httpRequest('https://proxy.archieven.nl/scan', {
        fetchImpl: fetchBlocked,
        sleepFn: instantSleep,
      })
    ).rejects.toThrow(SsrfBlockedError);
    expect(visited).toEqual(['https://proxy.archieven.nl/scan']);

    // Cookie jar tracks cookies across safe redirect hops.
    const jar = new CookieJar();
    const seenCookies: (string | null)[] = [];
    const fetchRedirect: typeof fetch = async (input, init) => {
      const url = String(input);
      const headers = new Headers(init?.headers);
      seenCookies.push(headers.get('cookie'));
      if (url.endsWith('/start')) {
        return new Response('', {
          status: 302,
          headers: {
            location: 'https://archive.example.org/final',
            'set-cookie': 'session_id=abc123; Path=/; HttpOnly',
          },
        });
      }
      return new Response('final-ok', { status: 200 });
    };

    const res = await httpRequest('https://archive.example.org/start', {
      fetchImpl: fetchRedirect,
      sleepFn: instantSleep,
      cookieJar: jar,
    });
    expect(res.bytes.toString('utf8')).toBe('final-ok');
    expect(jar.get('session_id')).toBe('abc123');
    expect(seenCookies).toEqual([null, 'session_id=abc123']);
  });

  it('rejects HTML error pages and truncated Content-Length payloads on binary fetches', async () => {
    expect(looksLikeHtmlErrorPage('<!DOCTYPE html><html><body>Denied</body></html>')).toBe(true);
    expect(looksLikeHtmlErrorPage(Buffer.from([0xff, 0xd8, 0xff, 0xe0]))).toBe(false);

    await expect(
      httpGetBytes('https://images.example.org/scan.jpg', {
        fetchImpl: async () => new Response('<html><body>403</body></html>', { status: 200 }),
        sleepFn: instantSleep,
      })
    ).rejects.toThrow(/HTML error page/);

    await expect(
      httpGetBytes('https://images.example.org/scan.jpg', {
        fetchImpl: async () =>
          new Response(Buffer.from([1, 2, 3]), {
            status: 200,
            headers: { 'content-length': '10' },
          }),
        sleepFn: instantSleep,
        verifyContentLength: true,
      })
    ).rejects.toThrow(/Incomplete download/);

    await expect(
      httpRequest('https://api.example.org/missing', {
        fetchImpl: async () => new Response('not found', { status: 404 }),
        sleepFn: instantSleep,
      })
    ).rejects.toThrow(HttpStatusError);
  });

  it('fetches via isolated curl transport with allowlist enforcement and transient retries', async () => {
    let calls = 0;
    const res = await fetchWithCurl('https://michigan.access.preservica.com/?s=smith', {
      urlPolicy: { allowedSchemes: ['https:'], allowedHosts: ['michigan.access.preservica.com'] },
      sleepFn: instantSleep,
      maxAttempts: 3,
      execFileImpl: async (_file, args) => {
        calls += 1;
        if (calls === 1) {
          const err = new Error('timeout') as Error & { code?: number };
          err.code = 28;
          throw err;
        }
        const target = args.at(-1) ?? '';
        return {
          stdout: Buffer.from(`<html>ok</html>\n${CURL_META_MARKER}\n200\n${target}`),
          stderr: Buffer.alloc(0),
        };
      },
    });
    expect(calls).toBe(2);
    expect(res.status).toBe(200);
    expect(res.bytes.toString('utf8')).toBe('<html>ok</html>');

    await expect(
      fetchWithCurl('https://evil.example/page', {
        urlPolicy: { allowedSchemes: ['https:'], allowedHosts: ['michigan.access.preservica.com'] },
        sleepFn: instantSleep,
        execFileImpl: async () => ({ stdout: Buffer.alloc(0), stderr: Buffer.alloc(0) }),
      })
    ).rejects.toThrow(SsrfBlockedError);
  });

  it('covers IPv4/IPv6 CIDR guards, host allowlist functions/regexes, CookieJar fallbacks, and Retry-After edge cases', () => {
    // Reserved IPv4 CIDRs
    expect(isPrivateOrReservedIp('0.1.2.3')).toBe(true);
    expect(isPrivateOrReservedIp('100.64.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('100.128.0.1')).toBe(false);
    expect(isPrivateOrReservedIp('192.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('192.0.2.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.18.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.19.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('198.51.100.1')).toBe(true);
    expect(isPrivateOrReservedIp('203.0.113.1')).toBe(true);
    expect(isPrivateOrReservedIp('224.0.0.1')).toBe(true);

    // IPv6 ranges: unspecified, ULA, multicast, doc prefix, bracketed, uncompressed 8-group, zone id, public
    expect(isPrivateOrReservedIp('::')).toBe(true);
    expect(isPrivateOrReservedIp('fc00::1')).toBe(true);
    expect(isPrivateOrReservedIp('ff02::1')).toBe(true);
    expect(isPrivateOrReservedIp('2001:db8::1')).toBe(true);
    expect(isPrivateOrReservedIp('[fe80::1]')).toBe(true);
    expect(isPrivateOrReservedIp('fe80::1%eth0')).toBe(true);
    expect(isPrivateOrReservedIp('2001:0db8:0000:0000:0000:0000:0000:0001')).toBe(true);
    expect(isPrivateOrReservedIp('64:ff9b::127.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('2002:7f00:0001::1')).toBe(true);
    expect(isPrivateOrReservedIp('fec0::1')).toBe(true);
    expect(isPrivateOrReservedIp('0x7f000001')).toBe(true);
    expect(isPrivateOrReservedIp('2130706433')).toBe(true);
    expect(isPrivateOrReservedIp('0177.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('012.0.0.1')).toBe(true);
    expect(isPrivateOrReservedIp('127.1')).toBe(true);
    expect(isPrivateOrReservedIp('[::ffff:7f00:1]')).toBe(true);
    expect(isPrivateOrReservedIp('2606:4700:4700::1111')).toBe(false);
    expect(isPrivateOrReservedIp('::ffff:93.184.216.34')).toBe(false);
    expect(isPrivateOrReservedIp('example.org')).toBe(false);
    expect(isPrivateOrReservedIp('')).toBe(false);

    // assertSafeUrl host allowlist rules (function & RegExp) and blockPrivateIps: false
    expect(() => assertSafeUrl('https://localhost./secret')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://0x7f000001/secret')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://0177.0.0.1/secret')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://127.1/secret')).toThrow(SsrfBlockedError);
    expect(() => assertSafeUrl('https://[64:ff9b::127.0.0.1]/secret')).toThrow(SsrfBlockedError);
    expect(
      assertSafeUrl('https://records.example.org/item', {
        allowedHosts: [(host) => host.endsWith('.example.org')],
      }).hostname
    ).toBe('records.example.org');
    expect(
      assertSafeUrl('https://sub.archives.example/item', {
        allowedHosts: [/\.archives\.example$/],
      }).hostname
    ).toBe('sub.archives.example');
    expect(assertSafeUrl('https://[::1]/local', { blockPrivateIps: false }).hostname).toBe('[::1]');
    expect(() => assertSafeUrl('https://[::1]/local')).toThrow(SsrfBlockedError);

    // HttpStatusError without bodySnippet
    const bareErr = new HttpStatusError(500, 'https://example.org/x');
    expect(bareErr.message).toBe('HTTP 500 fetching https://example.org/x');

    // CookieJar fallback when getSetCookie is absent, plus malformed/empty cookies
    const jar = new CookieJar();
    const fakeHeaders = {
      get: (name: string) => (name === 'set-cookie' ? 'tok=val123; Path=/' : null),
    } as unknown as Headers;
    jar.captureFromHeaders(fakeHeaders);
    expect(jar.get('tok')).toBe('val123');

    const emptyHeaders = { get: () => null } as unknown as Headers;
    jar.captureFromHeaders(emptyHeaders);

    const weirdHeaders = {
      getSetCookie: () => ['', '; Path=/', 'noequals', '=missingname', 'good=ok; Secure'],
    } as unknown as Headers;
    jar.captureFromHeaders(weirdHeaders);
    expect(jar.get('good')).toBe('ok');
    expect(jar.toHeaderValue()).toBe('tok=val123; good=ok');

    // parseRetryAfterMs blank & invalid values
    expect(parseRetryAfterMs(null, 0)).toBeUndefined();
    expect(parseRetryAfterMs('   ', 0)).toBeUndefined();
    expect(parseRetryAfterMs('not-a-date', 0)).toBeUndefined();
  });

  it('fetches labeled text and JSON responses with consistent defaults, cookie jars, and HTML/JSON guards', async () => {
    const policy = {
      allowedSchemes: ['https:'] as const,
      allowedHosts: ['archive.example.org'],
      blockPrivateIps: true,
    };
    const seenHeaders: Array<{ accept: string | null; userAgent: string | null; cookie: string | null }> = [];
    const jar = new CookieJar();

    const ctx = createRecordContext({
      sleepFn: instantSleep,
      fetchImpl: async (input, init) => {
        const url = String(input);
        const hdrs = new Headers(init?.headers);
        seenHeaders.push({
          accept: hdrs.get('accept'),
          userAgent: hdrs.get('user-agent'),
          cookie: hdrs.get('cookie'),
        });
        if (url.endsWith('/page')) {
          return new Response('<html>ok</html>', {
            status: 200,
            headers: { 'set-cookie': 'sid=xyz; Path=/' },
          });
        }
        if (url.endsWith('/search')) {
          return new Response(JSON.stringify({ hits: [1, 2] }), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          });
        }
        if (url.endsWith('/html-on-json')) {
          return new Response('<!DOCTYPE html><html><body>Maintenance</body></html>', { status: 200 });
        }
        if (url.endsWith('/bad-json')) {
          return new Response('{broken', { status: 200 });
        }
        if (url.endsWith('/challenge')) {
          return new Response('<html><title>Just a moment...</title></html>', {
            status: 403,
            headers: { 'cf-mitigated': 'challenge' },
          });
        }
        return new Response('missing', { status: 404 });
      },
    });

    const textRes = await fetchRecordText('https://archive.example.org/page', ctx, {
      label: 'Example Archive',
      urlPolicy: policy,
      cookieJar: jar,
    });
    expect(textRes.text).toBe('<html>ok</html>');
    expect(jar.get('sid')).toBe('xyz');

    const jsonRes = await fetchRecordJson('https://archive.example.org/search', ctx, {
      label: 'Example API',
      urlPolicy: policy,
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ q: 'test' }),
      cookieJar: jar,
    });
    expect(jsonRes.data).toEqual({ hits: [1, 2] });
    expect(seenHeaders[0]).toEqual({
      accept: 'text/html,application/xhtml+xml',
      userAgent: DEFAULT_USER_AGENT,
      cookie: null,
    });
    expect(seenHeaders[1]).toEqual({
      accept: 'application/json',
      userAgent: DEFAULT_USER_AGENT,
      cookie: 'sid=xyz',
    });

    await expect(
      fetchRecordText('https://archive.example.org/missing', ctx, {
        label: 'Example Archive',
        urlPolicy: policy,
      })
    ).rejects.toThrow('Example Archive returned HTTP 404 for https://archive.example.org/missing');

    await expect(
      fetchRecordJson('https://archive.example.org/html-on-json', ctx, {
        label: 'Example API',
        urlPolicy: policy,
      })
    ).rejects.toThrow(/Expected JSON from Example API .* received an HTML page \(HTTP 200\)/);

    await expect(
      fetchRecordJson('https://archive.example.org/html-on-json', ctx, {
        label: 'Example API',
        urlPolicy: policy,
        expectedFormat: 'HAL+JSON',
        htmlErrorDetail: 'received HTML',
      })
    ).rejects.toThrow(/Expected HAL\+JSON from Example API .* received HTML \(HTTP 200\)/);

    await expect(
      fetchRecordJson('https://archive.example.org/bad-json', ctx, {
        label: 'Example API',
        urlPolicy: policy,
      })
    ).rejects.toThrow(/Invalid JSON from Example API/);

    await expect(
      fetchRecordText('https://archive.example.org/challenge', ctx, {
        label: 'Example Archive',
        urlPolicy: policy,
      })
    ).rejects.toThrow(AntiBotChallengeError);
  });

  it('blocks direct and bounce SSRF redirects in fetchWithCurl before curl connects to disallowed hosts', async () => {
    let probeHits = 0;
    let originPort = 0;
    let probePort = 0;

    const probeServer = http.createServer((req, res) => {
      probeHits += 1;
      if (req.url === '/bounce') {
        res.writeHead(302, { Location: `http://127.0.0.1:${originPort}/done` });
        res.end();
        return;
      }
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('probe-reached');
    });

    const originServer = http.createServer((req, res) => {
      if (req.url === '/redirect-direct') {
        res.writeHead(302, { Location: `http://localhost:${probePort}/ssrf-probe` });
        res.end();
        return;
      }
      if (req.url === '/redirect-bounce') {
        res.writeHead(302, { Location: `http://localhost:${probePort}/bounce` });
        res.end();
        return;
      }
      if (req.url === '/hop-1') {
        res.writeHead(302, { Location: '/hop-2', 'X-Hop-Only': 'stale-from-hop-1' });
        res.end();
        return;
      }
      if (req.url === '/hop-2') {
        res.writeHead(307, { Location: `http://127.0.0.1:${originPort}/done` });
        res.end();
        return;
      }
      if (req.url === '/loop') {
        res.writeHead(302, { Location: '/loop' });
        res.end();
        return;
      }
      if (req.url === '/done') {
        res.writeHead(200, { 'Content-Type': 'text/plain', 'X-Final': 'ok' });
        res.end('redirect-ok');
        return;
      }
      res.writeHead(404);
      res.end('not found');
    });

    await new Promise<void>((resolve) => probeServer.listen(0, '127.0.0.1', resolve));
    await new Promise<void>((resolve) => originServer.listen(0, '127.0.0.1', resolve));
    probePort = (probeServer.address() as AddressInfo).port;
    originPort = (originServer.address() as AddressInfo).port;

    const policy = {
      allowedSchemes: ['http:'] as const,
      allowedHosts: ['127.0.0.1'],
      blockPrivateIps: false,
    };

    try {
      // Direct 302 to disallowed host: must throw SsrfBlockedError with 0 probe hits.
      await expect(
        fetchWithCurl(`http://127.0.0.1:${originPort}/redirect-direct`, {
          urlPolicy: policy,
          sleepFn: instantSleep,
          maxAttempts: 2,
        })
      ).rejects.toThrow(SsrfBlockedError);
      expect(probeHits).toBe(0);

      // Bounce 302 through disallowed host back to allowlisted host: must throw SsrfBlockedError with 0 probe hits.
      await expect(
        fetchWithCurl(`http://127.0.0.1:${originPort}/redirect-bounce`, {
          urlPolicy: policy,
          sleepFn: instantSleep,
          maxAttempts: 2,
        })
      ).rejects.toThrow(SsrfBlockedError);
      expect(probeHits).toBe(0);

      // Valid multi-hop allowlisted redirect (relative + absolute) succeeds without leaking stale hop headers.
      const okRes = await fetchWithCurl(`http://127.0.0.1:${originPort}/hop-1`, {
        urlPolicy: policy,
        sleepFn: instantSleep,
        maxAttempts: 1,
      });
      expect(okRes.status).toBe(200);
      expect(okRes.url).toBe(`http://127.0.0.1:${originPort}/done`);
      expect(okRes.bytes.toString('utf8')).toBe('redirect-ok');
      expect(okRes.headers.get('x-final')).toBe('ok');
      expect(okRes.headers.get('x-hop-only')).toBeNull();

      // Exceeding maxRedirects throws RecordRuntimeError.
      await expect(
        fetchWithCurl(`http://127.0.0.1:${originPort}/loop`, {
          urlPolicy: policy,
          sleepFn: instantSleep,
          maxRedirects: 2,
          maxAttempts: 2,
        })
      ).rejects.toThrow(RecordRuntimeError);
      await expect(
        fetchWithCurl(`http://127.0.0.1:${originPort}/loop`, {
          urlPolicy: policy,
          sleepFn: instantSleep,
          maxRedirects: 2,
          maxAttempts: 2,
        })
      ).rejects.toThrow(/Too many redirects \(2\)/);
    } finally {
      await new Promise<void>((resolve) => originServer.close(() => resolve()));
      await new Promise<void>((resolve) => probeServer.close(() => resolve()));
    }
  });

  it('passes -sS and --proto =http,https to curl and strips sensitive headers on cross-origin redirects', async () => {
    const seenCalls: Array<{ args: readonly string[]; target: string }> = [];
    const res = await fetchWithCurl('https://origin-a.example.org/start', {
      urlPolicy: {
        allowedSchemes: ['https:'],
        allowedHosts: ['origin-a.example.org', 'origin-b.example.org'],
      },
      headers: {
        Accept: 'application/octet-stream',
        Authorization: 'Bearer secret-token',
        Cookie: 'session=abc',
      },
      sleepFn: instantSleep,
      maxAttempts: 1,
      execFileImpl: async (_file, args) => {
        const target = args.at(-1) ?? '';
        seenCalls.push({ args, target });
        const dIdx = args.indexOf('-D');
        const hdrPath = dIdx !== -1 ? args[dIdx + 1] : '';
        if (target === 'https://origin-a.example.org/start') {
          if (hdrPath) {
            fs.writeFileSync(
              hdrPath,
              'HTTP/1.1 302 Found\r\nLocation: https://origin-b.example.org/file.jpg\r\n\r\n'
            );
          }
          return {
            stdout: Buffer.from(`\n${CURL_META_MARKER}\n302\n${target}`),
            stderr: Buffer.alloc(0),
          };
        }
        if (hdrPath) {
          fs.writeFileSync(hdrPath, 'HTTP/1.1 200 OK\r\nContent-Type: image/jpeg\r\n\r\n');
        }
        return {
          stdout: Buffer.from(`jpeg-bytes\n${CURL_META_MARKER}\n200\n${target}`),
          stderr: Buffer.alloc(0),
        };
      },
    });

    expect(res.status).toBe(200);
    expect(res.url).toBe('https://origin-b.example.org/file.jpg');
    expect(seenCalls).toHaveLength(2);

    for (const call of seenCalls) {
      expect(call.args).toContain('-sS');
      expect(call.args).not.toContain('-sSL');
      const protoIdx = call.args.indexOf('--proto');
      expect(protoIdx).toBeGreaterThan(-1);
      expect(call.args[protoIdx + 1]).toBe('=http,https');
    }

    // Hop 0 (same origin): includes Authorization, Cookie, and Accept.
    expect(seenCalls[0]?.args).toContain('Authorization: Bearer secret-token');
    expect(seenCalls[0]?.args).toContain('Cookie: session=abc');
    expect(seenCalls[0]?.args).toContain('Accept: application/octet-stream');

    // Hop 1 (cross origin): strips Authorization and Cookie, preserves Accept.
    expect(seenCalls[1]?.args).not.toContain('Authorization: Bearer secret-token');
    expect(seenCalls[1]?.args).not.toContain('Cookie: session=abc');
    expect(seenCalls[1]?.args).toContain('Accept: application/octet-stream');
  });
});

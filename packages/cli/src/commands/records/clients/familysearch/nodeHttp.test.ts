import { describe, expect, it, vi } from 'vitest';
import { createRecordContext } from '../../runtime/types.js';
import { performFamilySearchNodeHttp } from './nodeHttp.js';
import { FamilySearchError } from './types.js';

function createTestCtx(options: {
  readonly fetchImpl: typeof fetch;
  readonly sleepFn?: (ms: number) => Promise<void>;
  readonly nowMs?: () => number;
}) {
  return createRecordContext({
    io: {
      stdout: () => undefined,
      stderr: () => undefined,
    },
    env: {},
    cwd: process.cwd(),
    fetchImpl: options.fetchImpl,
    sleepFn: options.sleepFn ?? (async () => undefined),
    nowMs: options.nowMs ?? (() => 1_750_000_000_000),
  });
}

describe('performFamilySearchNodeHttp', () => {
  it('rejects disallowed hosts before making an HTTP request', async () => {
    const fetchSpy = vi.fn<typeof fetch>();
    const ctx = createTestCtx({ fetchImpl: fetchSpy });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://archive.example.com/memory.jpg',
        accept: '*/*',
        ctx,
      })
    ).rejects.toMatchObject({
      errorCode: 'UNSUPPORTED_HOST',
    });
    expect(fetchSpy).not.toHaveBeenCalled();
  });

  it('sends Accept and optional Authorization header, and forwards timeoutMs only when provided', async () => {
    const seenHeaders: Headers[] = [];
    const seenSignals: (AbortSignal | null | undefined)[] = [];
    const fetchImpl: typeof fetch = async (_input, init) => {
      seenHeaders.push(new Headers(init?.headers));
      seenSignals.push(init?.signal);
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const ctx = createTestCtx({ fetchImpl });

    const withAuth = await performFamilySearchNodeHttp({
      url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
      accept: 'application/x-gedcomx-v1+json',
      accessToken: 'synthetic-token',
      timeoutMs: 5_000,
      ctx,
    });
    expect(withAuth.status).toBe(200);
    expect(seenHeaders[0]?.get('accept')).toBe('application/x-gedcomx-v1+json');
    expect(seenHeaders[0]?.get('authorization')).toBe('Bearer synthetic-token');
    expect(seenSignals[0]).toBeDefined();

    const withoutAuth = await performFamilySearchNodeHttp({
      url: 'https://www.familysearch.org/platform/tree/persons/KWQS-BBQ',
      accept: 'application/json',
      ctx,
    });
    expect(withoutAuth.status).toBe(200);
    expect(seenHeaders[1]?.get('authorization')).toBeNull();
  });

  it('retries HTTP 429 using Retry-After and succeeds when a later attempt returns 200', async () => {
    let calls = 0;
    const sleeps: number[] = [];
    const fetchImpl: typeof fetch = async () => {
      calls += 1;
      if (calls === 1) {
        return new Response('Too many requests', {
          status: 429,
          headers: { 'retry-after': '2' },
        });
      }
      return new Response(JSON.stringify({ ok: true }), {
        status: 200,
        headers: { 'content-type': 'application/json' },
      });
    };
    const ctx = createTestCtx({
      fetchImpl,
      sleepFn: async (ms) => {
        sleeps.push(ms);
      },
    });

    const res = await performFamilySearchNodeHttp({
      url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
      accept: 'application/json',
      ctx,
      random: () => 0,
    });
    expect(res.status).toBe(200);
    expect(calls).toBe(2);
    expect(sleeps).toEqual([2_000]);
  });

  it('throws RATE_LIMITED after exhausting 429 retries and respects rateLimitRequestLabel', async () => {
    const fetchImpl: typeof fetch = async () =>
      new Response('Too many requests', {
        status: 429,
        headers: { 'retry-after': '1' },
      });
    const ctx = createTestCtx({ fetchImpl });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://familysearchcdn.org/artifact.jpg',
        accept: '*/*',
        ctx,
        binary: true,
        rateLimitRequestLabel: 'download request',
        random: () => 0,
      })
    ).rejects.toMatchObject({
      errorCode: 'RATE_LIMITED',
      status: 429,
      message: expect.stringContaining('rate limited download request (HTTP 429)'),
    });
  });

  it('converts AntiBotChallengeError and WAF response bodies to ANTI_BOT_CHALLENGE', async () => {
    const challengeFetch: typeof fetch = async () =>
      new Response('<html><title>Just a moment...</title><body>cf-browser-verification</body></html>', {
        status: 403,
        headers: { 'content-type': 'text/html', server: 'cloudflare' },
      });
    const ctx = createTestCtx({ fetchImpl: challengeFetch });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://www.familysearch.org/ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        accept: 'application/json',
        ctx,
      })
    ).rejects.toMatchObject({
      errorCode: 'ANTI_BOT_CHALLENGE',
      requiresInteractiveHuman: true,
    });

    const bodyChallengeFetch: typeof fetch = async () =>
      new Response('<html><body>Pardon Our Interruption - automated access blocked</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const ctx2 = createTestCtx({ fetchImpl: bodyChallengeFetch });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://www.familysearch.org/ark:/61903/3:1:3Q9M-EXAMPLE-0001',
        accept: 'application/json',
        ctx: ctx2,
      })
    ).rejects.toMatchObject({
      errorCode: 'ANTI_BOT_CHALLENGE',
      requiresInteractiveHuman: true,
    });
  });

  it('distinguishes treatForbiddenAsImageRestricted 403 from SESSION_EXPIRED 401/403/login redirect', async () => {
    const forbiddenFetch: typeof fetch = async () =>
      new Response('Forbidden', {
        status: 403,
        headers: { 'content-type': 'text/plain' },
      });
    const ctx = createTestCtx({ fetchImpl: forbiddenFetch });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://www.familysearch.org/das/v2/dgs:001234567',
        accept: 'application/json',
        treatForbiddenAsImageRestricted: true,
        resourceLabel: 'dgs:001234567',
        ctx,
      })
    ).rejects.toMatchObject({
      errorCode: 'IMAGE_RESTRICTED',
      status: 403,
      requiresInteractiveHuman: false,
    });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://www.familysearch.org/das/v2/dgs:001234567',
        accept: 'application/json',
        ctx,
      })
    ).rejects.toMatchObject({
      errorCode: 'SESSION_EXPIRED',
      status: 403,
      requiresInteractiveHuman: true,
    });

    const loginRedirectFetch: typeof fetch = async () =>
      new Response('<html><body>Sign in to FamilySearch</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const ctxLogin = createTestCtx({ fetchImpl: loginRedirectFetch });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://ident.familysearch.org/cis-web/oauth2/v3/authorization',
        accept: 'application/json',
        ctx: ctxLogin,
      })
    ).rejects.toMatchObject({
      errorCode: 'SESSION_EXPIRED',
      requiresInteractiveHuman: true,
    });
  });

  it('validates binary responses and returns bytes on valid binary payloads', async () => {
    const jpegBytes = Uint8Array.from([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x10]);
    const okFetch: typeof fetch = async () =>
      new Response(jpegBytes, {
        status: 200,
        headers: { 'content-type': 'image/jpeg' },
      });
    const ctx = createTestCtx({ fetchImpl: okFetch });

    const res = await performFamilySearchNodeHttp({
      url: 'https://familysearchcdn.org/example.jpg',
      accept: '*/*',
      binary: true,
      ctx,
    });
    expect(res.contentType).toBe('image/jpeg');
    expect(res.bytes.equals(Buffer.from(jpegBytes))).toBe(true);

    const htmlFetch: typeof fetch = async () =>
      new Response('<html><body>Not an image</body></html>', {
        status: 200,
        headers: { 'content-type': 'text/html' },
      });
    const ctxHtml = createTestCtx({ fetchImpl: htmlFetch });
    await expect(
      performFamilySearchNodeHttp({
        url: 'https://familysearchcdn.org/example.jpg',
        accept: '*/*',
        binary: true,
        ctx: ctxHtml,
      })
    ).rejects.toBeInstanceOf(FamilySearchError);
  });

  it('handles allowRedirectOrNotFound, 404, 410, 204 allowNoContent, and non-2xx TRANSPORT_ERROR', async () => {
    const makeCtx = (status: number) =>
      createTestCtx({
        fetchImpl: async () =>
          new Response(status === 204 ? null : 'body', {
            status,
            headers: { 'content-type': 'application/json' },
          }),
      });

    const allowed404 = await performFamilySearchNodeHttp({
      url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
      accept: 'application/json',
      allowRedirectOrNotFound: true,
      ctx: makeCtx(404),
    });
    expect(allowed404.status).toBe(404);

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
        accept: 'application/json',
        resourceLabel: 'KWQS-BBQ',
        ctx: makeCtx(404),
      })
    ).rejects.toMatchObject({
      errorCode: 'NOT_FOUND',
      status: 404,
      message: expect.stringContaining("Resource 'KWQS-BBQ' was not found"),
    });

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
        accept: 'application/json',
        ctx: makeCtx(410),
      })
    ).rejects.toMatchObject({
      errorCode: 'NOT_FOUND',
      status: 410,
      message: expect.stringContaining('retired or gone (HTTP 410)'),
    });

    const noContent = await performFamilySearchNodeHttp({
      url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ/memories',
      accept: 'application/json',
      allowNoContent: true,
      ctx: makeCtx(204),
    });
    expect(noContent.status).toBe(204);
    expect(noContent.bytes.length).toBe(0);

    await expect(
      performFamilySearchNodeHttp({
        url: 'https://api.familysearch.org/platform/tree/persons/KWQS-BBQ',
        accept: 'application/json',
        ctx: makeCtx(418),
      })
    ).rejects.toMatchObject({
      errorCode: 'TRANSPORT_ERROR',
      status: 418,
    });
  });
});

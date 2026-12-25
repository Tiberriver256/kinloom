import { describe, expect, it } from 'vitest';
import {
  buildSignedDigestPreviewMediaUrl,
  DIGEST_PREVIEW_MEDIA_ROUTE_PATH,
  DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS,
  signDigestPreviewMediaToken,
  verifyDigestPreviewMediaToken,
} from './previewMediaToken.js';
import { signDigestToken } from './unsubscribeToken.js';

const ORIGIN = 'https://archive.example.org';
const PRIMARY_SECRET = 'primary-secret-32-bytes-minimum-len';
const PREVIOUS_SECRET = 'previous-secret-32-bytes-minimum-len';
const NOW_UNIX = 1_765_000_000;

describe('previewMediaToken', () => {
  it('signs and verifies valid media and source preview tokens with 60-day TTL', async () => {
    const token = await signDigestPreviewMediaToken(
      {
        canonicalOrigin: `${ORIGIN}/`,
        mediaPath: '/media/thumbs/homestead-1924.jpg',
        issuedAtUnix: NOW_UNIX,
      },
      PRIMARY_SECRET
    );

    const okAtStart = await verifyDigestPreviewMediaToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: NOW_UNIX,
    });
    expect(okAtStart).toEqual({
      ok: true,
      claims: {
        canonicalOrigin: ORIGIN,
        mediaPath: '/media/thumbs/homestead-1924.jpg',
        issuedAtUnix: NOW_UNIX,
      },
    });

    const okAt60Days = await verifyDigestPreviewMediaToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: NOW_UNIX + DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS,
    });
    expect(okAt60Days.ok).toBe(true);

    const expiredAfter60Days = await verifyDigestPreviewMediaToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: NOW_UNIX + DIGEST_PREVIEW_MEDIA_TOKEN_TTL_SECONDS + 1,
    });
    expect(expiredAfter60Days).toEqual({ ok: false, code: 'EXPIRED' });
  });

  it('supports zero-downtime secret rotation via primary and previous secrets', async () => {
    const tokenSignedWithPrev = await signDigestPreviewMediaToken(
      {
        canonicalOrigin: ORIGIN,
        mediaPath: '/sources/census-1930-thumb.png',
        issuedAtUnix: NOW_UNIX,
      },
      PREVIOUS_SECRET
    );

    const withoutPrev = await verifyDigestPreviewMediaToken({
      token: tokenSignedWithPrev,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: NOW_UNIX,
    });
    expect(withoutPrev).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    const withPrev = await verifyDigestPreviewMediaToken({
      token: tokenSignedWithPrev,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      previousSecret: PREVIOUS_SECRET,
      nowUnixSeconds: NOW_UNIX,
    });
    expect(withPrev).toEqual({
      ok: true,
      claims: {
        canonicalOrigin: ORIGIN,
        mediaPath: '/sources/census-1930-thumb.png',
        issuedAtUnix: NOW_UNIX,
      },
    });
  });

  it('rejects tampered tokens, wrong origin, future skew, malformed payloads, and cross-purpose unsubscribe tokens', async () => {
    const validToken = await signDigestPreviewMediaToken(
      {
        canonicalOrigin: ORIGIN,
        mediaPath: '/media/photo.jpg',
        issuedAtUnix: NOW_UNIX,
      },
      PRIMARY_SECRET
    );

    // Tampered signature
    const [payloadPart, sigPart] = validToken.split('.');
    const tamperedSig = `${payloadPart}.${sigPart?.slice(0, -1)}${sigPart?.endsWith('A') ? 'B' : 'A'}`;
    expect(
      await verifyDigestPreviewMediaToken({
        token: tamperedSig,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: NOW_UNIX,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    // Wrong origin
    expect(
      await verifyDigestPreviewMediaToken({
        token: validToken,
        expectedOrigin: 'https://other-archive.example.org',
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: NOW_UNIX,
      })
    ).toEqual({ ok: false, code: 'WRONG_ORIGIN' });

    // Future clock skew (> 5 minutes)
    const futureToken = await signDigestPreviewMediaToken(
      {
        canonicalOrigin: ORIGIN,
        mediaPath: '/media/photo.jpg',
        issuedAtUnix: NOW_UNIX + 600,
      },
      PRIMARY_SECRET
    );
    expect(
      await verifyDigestPreviewMediaToken({
        token: futureToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: NOW_UNIX,
      })
    ).toEqual({ ok: false, code: 'FUTURE_SKEW' });

    // Cross-purpose unsubscribe token signed with the same secret must be rejected
    const unsubToken = await signDigestToken(
      {
        purpose: 'unsub',
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        subscriptionNonce: 1,
        issuedAtUnix: NOW_UNIX,
      },
      PRIMARY_SECRET
    );
    expect(
      await verifyDigestPreviewMediaToken({
        token: unsubToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: NOW_UNIX,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // Malformed / empty token
    expect(
      await verifyDigestPreviewMediaToken({
        token: 'not-a-valid-token',
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: NOW_UNIX,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // Reject path traversal at signing time
    await expect(
      signDigestPreviewMediaToken(
        {
          canonicalOrigin: ORIGIN,
          mediaPath: '/media/../secrets.jpg',
          issuedAtUnix: NOW_UNIX,
        },
        PRIMARY_SECRET
      )
    ).rejects.toThrow(/Invalid digest preview media path/);
  });

  it('builds a canonical signed HTTPS URL pointing to the media-preview route', async () => {
    const urlStr = await buildSignedDigestPreviewMediaUrl({
      siteOrigin: `${ORIGIN}/`,
      mediaPath: '/media/portrait.jpg',
      secret: PRIMARY_SECRET,
      issuedAtUnix: NOW_UNIX,
    });
    const parsed = new URL(urlStr);
    expect(parsed.origin).toBe(ORIGIN);
    expect(parsed.pathname).toBe(DIGEST_PREVIEW_MEDIA_ROUTE_PATH);
    const token = parsed.searchParams.get('token');
    expect(token).toBeTruthy();

    const verified = await verifyDigestPreviewMediaToken({
      token: token ?? '',
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: NOW_UNIX,
    });
    expect(verified.ok).toBe(true);
  });
});

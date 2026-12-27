import { describe, expect, it } from 'vitest';
import { signCalendarToken } from './calendarToken.js';
import {
  PODCAST_TOKEN_MAX_FUTURE_SKEW_SECONDS,
  PODCAST_TOKEN_PURPOSE,
  signPodcastToken,
  verifyPodcastToken,
} from './podcastToken.js';

const PRIMARY_SECRET = 'primary-podcast-session-secret-0123456789abcdef';
const PREVIOUS_SECRET = 'previous-podcast-session-secret-fedcba9876543210';
const ORIGIN = 'https://archive.example.org';

describe('podcastToken (AES-256-GCM capability tokens)', () => {
  it('signs and verifies a podcast token with zero plaintext email PII', async () => {
    const email = 'alex@example.com';
    const token = await signPodcastToken(
      {
        canonicalOrigin: `${ORIGIN}/`,
        email,
        nonce: 2,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );

    expect(token.startsWith('v1.')).toBe(true);
    expect(token.toLowerCase()).not.toContain('alex@example.com');
    expect(token.toLowerCase()).not.toContain('example.com');
    const rawWireBytes = Buffer.from(
      token
        .slice(token.indexOf('.') + 1)
        .replace(/-/g, '+')
        .replace(/_/g, '/'),
      'base64'
    );
    expect(rawWireBytes.toString('latin1').toLowerCase()).not.toContain('alex@example.com');

    const secondToken = await signPodcastToken(
      {
        canonicalOrigin: `${ORIGIN}/`,
        email,
        nonce: 2,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );
    expect(secondToken).not.toBe(token);

    const verified = await verifyPodcastToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_060,
    });
    expect(verified).toEqual({
      ok: true,
      claims: {
        purpose: PODCAST_TOKEN_PURPOSE,
        canonicalOrigin: ORIGIN,
        email,
        nonce: 2,
        issuedAtUnix: 1_780_000_000,
      },
    });
  });

  it('verifies tokens signed with SESSION_SECRET_PREVIOUS during secret rotation', async () => {
    const token = await signPodcastToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PREVIOUS_SECRET
    );

    const verified = await verifyPodcastToken({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      previousSecret: PREVIOUS_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(verified.ok).toBe(true);
    if (verified.ok) {
      expect(verified.claims.email).toBe('steward@example.org');
    }
  });

  it('rejects calendar tokens, wrong origin, future skew, and malformed tokens', async () => {
    const calendarToken = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );
    const crossPurpose = await verifyPodcastToken({
      token: calendarToken,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(crossPurpose.ok).toBe(false);

    const podcastToken = await signPodcastToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );

    const wrongOrigin = await verifyPodcastToken({
      token: podcastToken,
      expectedOrigin: 'https://other.example.org',
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(wrongOrigin).toEqual({ ok: false, code: 'WRONG_ORIGIN' });

    const futureSkew = await verifyPodcastToken({
      token: podcastToken,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_000 - PODCAST_TOKEN_MAX_FUTURE_SKEW_SECONDS - 10,
    });
    expect(futureSkew).toEqual({ ok: false, code: 'FUTURE_SKEW' });

    const wrongSecret = await verifyPodcastToken({
      token: podcastToken,
      expectedOrigin: ORIGIN,
      primarySecret: 'completely-different-secret-0123456789abcdef',
      nowUnixSeconds: 1_780_000_010,
    });
    expect(wrongSecret).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    expect(
      await verifyPodcastToken({
        token: 'not-a-token',
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    expect(
      await verifyPodcastToken({
        token: 'v1.!!!invalid!!!',
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
  });
});

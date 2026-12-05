import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  type DigestTokenPurpose,
  InvalidTokenRateLimiter,
  RESUB_TOKEN_TTL_SECONDS,
  signDigestToken,
  UNSUB_TOKEN_TTL_SECONDS,
  verifyDigestToken,
} from './unsubscribeToken.js';

const HEGEL_SETTINGS = {
  testCases: 60,
  database: hegel.Database.disabled,
  derandomize: true,
} as const;

const emailGen = gs
  .arrays(gs.sampledFrom([...'abcdefghijklmnopqrstuvwxyz0123456789']), { minSize: 3, maxSize: 12 })
  .map((chars) => `${chars.join('')}@example.org`);

const originGen = gs.sampledFrom([
  'https://archive.example.org',
  'https://jones.example.net',
  'https://family.example.com',
]);

const purposeGen = gs.sampledFrom<DigestTokenPurpose>(['unsub', 'resub']);

describe('weeklyDigest unsubscribeToken (60-case Hegel property suite)', () => {
  it('round-trips valid tokens, supports zero-downtime secret rotation, and rejects tampered/wrong-purpose/wrong-origin/expired tokens', async () => {
    await hegel.testAsync(async (tc) => {
      const email = tc.draw(emailGen);
      const origin = tc.draw(originGen);
      const purpose = tc.draw(purposeGen);
      const nonce = tc.draw(gs.integers({ minValue: 1, maxValue: 500 }));
      const issuedAtUnix = 1_796_000_000;
      const primarySecret = 'primary-digest-secret-key-2026-01';
      const prevSecret = 'previous-digest-secret-key-2025-12';

      const token = await signDigestToken(
        { purpose, canonicalOrigin: origin, email, subscriptionNonce: nonce, issuedAtUnix },
        primarySecret
      );

      // Valid verification
      const okRes = await verifyDigestToken({
        token,
        expectedPurpose: purpose,
        expectedOrigin: origin,
        primarySecret,
        nowUnixSeconds: issuedAtUnix + 60,
      });
      expect(okRes.ok).toBe(true);
      if (okRes.ok) {
        expect(okRes.claims.email).toBe(email);
        expect(okRes.claims.subscriptionNonce).toBe(nonce);
      }

      // Secret rotation: token signed with prevSecret verifies when primarySecret rotated
      const rotatedToken = await signDigestToken(
        { purpose, canonicalOrigin: origin, email, subscriptionNonce: nonce, issuedAtUnix },
        prevSecret
      );
      const rotRes = await verifyDigestToken({
        token: rotatedToken,
        expectedPurpose: purpose,
        expectedOrigin: origin,
        primarySecret,
        previousSecret: prevSecret,
        nowUnixSeconds: issuedAtUnix + 60,
      });
      expect(rotRes.ok).toBe(true);

      // Tampered HMAC rejected
      const lastChar = token.slice(-1);
      const tampered = token.slice(0, -1) + (lastChar === 'A' ? 'B' : 'A');
      const tamperRes = await verifyDigestToken({
        token: tampered,
        expectedPurpose: purpose,
        expectedOrigin: origin,
        primarySecret,
        nowUnixSeconds: issuedAtUnix + 60,
      });
      expect(tamperRes.ok).toBe(false);

      // Purpose confusion rejected
      const otherPurpose: DigestTokenPurpose = purpose === 'unsub' ? 'resub' : 'unsub';
      const purposeRes = await verifyDigestToken({
        token,
        expectedPurpose: otherPurpose,
        expectedOrigin: origin,
        primarySecret,
        nowUnixSeconds: issuedAtUnix + 60,
      });
      expect(purposeRes.ok).toBe(false);
      if (!purposeRes.ok) expect(purposeRes.code).toBe('WRONG_PURPOSE');

      // Origin mismatch rejected
      const originRes = await verifyDigestToken({
        token,
        expectedPurpose: purpose,
        expectedOrigin: 'https://other-host.example.org',
        primarySecret,
        nowUnixSeconds: issuedAtUnix + 60,
      });
      expect(originRes.ok).toBe(false);
      if (!originRes.ok) expect(originRes.code).toBe('WRONG_ORIGIN');

      // Expired TTL rejected (180d for unsub, 15m for resub)
      const ttl = purpose === 'unsub' ? UNSUB_TOKEN_TTL_SECONDS : RESUB_TOKEN_TTL_SECONDS;
      const expiredRes = await verifyDigestToken({
        token,
        expectedPurpose: purpose,
        expectedOrigin: origin,
        primarySecret,
        nowUnixSeconds: issuedAtUnix + ttl + 1,
      });
      expect(expiredRes.ok).toBe(false);
      if (!expiredRes.ok) expect(expiredRes.code).toBe('EXPIRED');

      // >5m future skew rejected
      const futureRes = await verifyDigestToken({
        token,
        expectedPurpose: purpose,
        expectedOrigin: origin,
        primarySecret,
        nowUnixSeconds: issuedAtUnix - 301,
      });
      expect(futureRes.ok).toBe(false);
      if (!futureRes.ok) expect(futureRes.code).toBe('FUTURE_SKEW');
    }, HEGEL_SETTINGS);
  });

  it('throttles only invalid token bursts without blocking clean clients', () => {
    const limiter = new InvalidTokenRateLimiter({ maxFailures: 3, windowMs: 10_000 });
    expect(limiter.isBlocked('1.2.3.4', 1000)).toBe(false);
    expect(limiter.recordFailure('1.2.3.4', 1000)).toBe(false);
    expect(limiter.recordFailure('1.2.3.4', 2000)).toBe(false);
    expect(limiter.recordFailure('1.2.3.4', 3000)).toBe(false);
    expect(limiter.isBlocked('1.2.3.4', 4000)).toBe(true);
    expect(limiter.isBlocked('5.6.7.8', 4000)).toBe(false);
    // Window expires cleanly
    expect(limiter.isBlocked('1.2.3.4', 14_000)).toBe(false);
  });
});

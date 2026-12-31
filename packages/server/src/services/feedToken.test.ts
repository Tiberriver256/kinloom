import { describe, expect, it, vi } from 'vitest';
import { CALENDAR_TOKEN_PURPOSE, signCalendarToken, verifyCalendarToken } from './calendarToken.js';
import {
  createFeedTokenCodec,
  FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS,
  type FeedTokenCodecConfig,
} from './feedToken.js';
import { PODCAST_TOKEN_PURPOSE, signPodcastToken, verifyPodcastToken } from './podcastToken.js';

const PRIMARY_SECRET = 'primary-feed-session-secret-0123456789abcdef';
const PREVIOUS_SECRET = 'previous-feed-session-secret-fedcba9876543210';
const ORIGIN = 'https://archive.example.org';

const CALENDAR_WIRE_CONFIG = {
  purpose: CALENDAR_TOKEN_PURPOSE,
  version: 'v2',
  aad: 'kinloom:calendar-feed:v2',
  keyDerivationPrefix: 'kinloom:calendar-feed-enc:',
} as const;

const PODCAST_WIRE_CONFIG = {
  purpose: PODCAST_TOKEN_PURPOSE,
  version: 'v1',
  aad: 'kinloom:podcast-feed:v1',
  keyDerivationPrefix: 'kinloom:podcast-feed-enc:',
} as const;

function toBase64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

async function encryptRawWireToken(
  config: FeedTokenCodecConfig<string>,
  secret: string,
  payloadBytes: Uint8Array
): Promise<string> {
  const enc = new TextEncoder();
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`${config.keyDerivationPrefix}${config.version}:${secret}`)
  );
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt']);
  const iv = new Uint8Array(12);
  const ct = new Uint8Array(
    await crypto.subtle.encrypt(
      { name: 'AES-GCM', iv, additionalData: enc.encode(config.aad) },
      key,
      new Uint8Array(payloadBytes)
    )
  );
  const combined = new Uint8Array(iv.length + ct.length);
  combined.set(iv, 0);
  combined.set(ct, iv.length);
  return `${config.version}.${toBase64Url(combined)}`;
}

async function decryptRawWireToken(
  config: FeedTokenCodecConfig<string>,
  secret: string,
  token: string
): Promise<string> {
  const enc = new TextEncoder();
  const dotIdx = token.indexOf('.');
  const b64 = token
    .slice(dotIdx + 1)
    .replace(/-/g, '+')
    .replace(/_/g, '/');
  const combined = new Uint8Array(Buffer.from(b64, 'base64'));
  const iv = combined.subarray(0, 12);
  const ct = combined.subarray(12);
  const digest = await crypto.subtle.digest(
    'SHA-256',
    enc.encode(`${config.keyDerivationPrefix}${config.version}:${secret}`)
  );
  const key = await crypto.subtle.importKey('raw', digest, { name: 'AES-GCM' }, false, ['decrypt']);
  const plain = await crypto.subtle.decrypt(
    { name: 'AES-GCM', iv: new Uint8Array(iv), additionalData: enc.encode(config.aad) },
    key,
    new Uint8Array(ct)
  );
  return new TextDecoder('utf-8', { fatal: true }).decode(plain);
}

describe('createFeedTokenCodec', () => {
  const digestConfig = {
    purpose: 'digest_feed',
    version: 'v3',
    aad: 'kinloom:digest-feed:v3',
    keyDerivationPrefix: 'kinloom:digest-feed-enc:',
  } as const;

  const codec = createFeedTokenCodec(digestConfig);

  it('rejects invalid codec configurations at construction time', () => {
    expect(() => createFeedTokenCodec({ ...digestConfig, purpose: '' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, purpose: 'bad\npurpose' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, version: '' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, version: 'v1.2' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, version: 'v1\r' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, aad: '' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, keyDerivationPrefix: '' })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, maxFutureSkewSeconds: -1 })).toThrow();
    expect(() => createFeedTokenCodec({ ...digestConfig, maxFutureSkewSeconds: Number.NaN })).toThrow();
  });

  it('signs and verifies wire-compatible AES-256-GCM tokens with normalized claims and zero plaintext PII', async () => {
    const token = await codec.sign(
      {
        canonicalOrigin: `  ${ORIGIN}/// `,
        email: '  Alex@Example.COM  ',
        nonce: 4.9,
        issuedAtUnix: 1_780_000_000.7,
      },
      PRIMARY_SECRET
    );

    expect(token.startsWith('v3.')).toBe(true);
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

    const secondToken = await codec.sign(
      {
        canonicalOrigin: `  ${ORIGIN}/// `,
        email: '  Alex@Example.COM  ',
        nonce: 4.9,
        issuedAtUnix: 1_780_000_000.7,
      },
      PRIMARY_SECRET
    );
    expect(secondToken).not.toBe(token);

    const rawPayload = await decryptRawWireToken(digestConfig, PRIMARY_SECRET, token);
    expect(rawPayload).toBe(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n4\n1780000000`);

    const verified = await codec.verify({
      token: `  ${token}  `,
      expectedOrigin: `${ORIGIN}/`,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_060,
    });
    expect(verified).toEqual({
      ok: true,
      claims: {
        purpose: 'digest_feed',
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        nonce: 4,
        issuedAtUnix: 1_780_000_000,
      },
    });
  });

  it('preserves exact wire compatibility for production calendar (v2) and podcast (v1) subscription URLs', async () => {
    const enc = new TextEncoder();

    const preExistingCalendarWire = await encryptRawWireToken(
      CALENDAR_WIRE_CONFIG,
      PRIMARY_SECRET,
      enc.encode(`v2\ncalendar_feed\n${ORIGIN}\nalex@example.com\n3\n1780000000`)
    );
    expect(
      await verifyCalendarToken({
        token: preExistingCalendarWire,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_030,
      })
    ).toEqual({
      ok: true,
      claims: {
        purpose: 'calendar_feed',
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        nonce: 3,
        issuedAtUnix: 1_780_000_000,
      },
    });

    const signedCalendar = await signCalendarToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        nonce: 3,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );
    expect(await decryptRawWireToken(CALENDAR_WIRE_CONFIG, PRIMARY_SECRET, signedCalendar)).toBe(
      `v2\ncalendar_feed\n${ORIGIN}\nalex@example.com\n3\n1780000000`
    );

    const preExistingPodcastWire = await encryptRawWireToken(
      PODCAST_WIRE_CONFIG,
      PRIMARY_SECRET,
      enc.encode(`v1\npodcast_feed\n${ORIGIN}\nsteward@example.org\n5\n1780000000`)
    );
    expect(
      await verifyPodcastToken({
        token: preExistingPodcastWire,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_030,
      })
    ).toEqual({
      ok: true,
      claims: {
        purpose: 'podcast_feed',
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 5,
        issuedAtUnix: 1_780_000_000,
      },
    });

    const signedPodcast = await signPodcastToken(
      {
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 5,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );
    expect(await decryptRawWireToken(PODCAST_WIRE_CONFIG, PRIMARY_SECRET, signedPodcast)).toBe(
      `v1\npodcast_feed\n${ORIGIN}\nsteward@example.org\n5\n1780000000`
    );
  });

  it('enforces bidirectional cryptographic domain separation between calendar and podcast tokens', async () => {
    const claims = {
      canonicalOrigin: ORIGIN,
      email: 'alex@example.com',
      nonce: 2,
      issuedAtUnix: 1_780_000_000,
    };

    const calendarToken = await signCalendarToken(claims, PRIMARY_SECRET);
    const podcastToken = await signPodcastToken(claims, PRIMARY_SECRET);

    // Direct cross-feed verification fails on version mismatch
    expect(
      await verifyPodcastToken({
        token: calendarToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    expect(
      await verifyCalendarToken({
        token: podcastToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    // Rewriting the version prefix still fails AEAD authentication (distinct key derivation + AAD)
    const calendarBody = calendarToken.slice(calendarToken.indexOf('.') + 1);
    const podcastBody = podcastToken.slice(podcastToken.indexOf('.') + 1);

    expect(
      await verifyPodcastToken({
        token: `v1.${calendarBody}`,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    expect(
      await verifyCalendarToken({
        token: `v2.${podcastBody}`,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });
  });

  it('fails closed on empty secrets and rejects invalid claims during signing', async () => {
    const validClaims = {
      canonicalOrigin: ORIGIN,
      email: 'alex@example.com',
      nonce: 1,
      issuedAtUnix: 1_780_000_000,
    };

    await expect(codec.sign(validClaims, '')).rejects.toThrow(/secret must not be empty/i);
    await expect(codec.sign({ ...validClaims, canonicalOrigin: '' }, PRIMARY_SECRET)).rejects.toThrow();
    await expect(
      codec.sign({ ...validClaims, canonicalOrigin: `${ORIGIN}\nevil` }, PRIMARY_SECRET)
    ).rejects.toThrow();
    await expect(
      codec.sign({ ...validClaims, email: 'alex\r@example.com' }, PRIMARY_SECRET)
    ).rejects.toThrow();
    await expect(codec.sign({ ...validClaims, nonce: 0 }, PRIMARY_SECRET)).rejects.toThrow();
    await expect(codec.sign({ ...validClaims, issuedAtUnix: -5 }, PRIMARY_SECRET)).rejects.toThrow();

    // Even if an attacker encrypts with the key derived from an empty secret, verify fails closed
    const forgedEmptySecretToken = await encryptRawWireToken(
      digestConfig,
      '',
      new TextEncoder().encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n1\n1780000000`)
    );
    expect(
      await codec.verify({
        token: forgedEmptySecretToken,
        expectedOrigin: ORIGIN,
        primarySecret: '',
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    // Empty primarySecret must not fall through to previousSecret
    const prevToken = await codec.sign(validClaims, PREVIOUS_SECRET);
    expect(
      await codec.verify({
        token: prevToken,
        expectedOrigin: ORIGIN,
        primarySecret: '',
        previousSecret: PREVIOUS_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });
  });

  it('supports secret rotation via previousSecret and rejects mismatched secrets', async () => {
    const token = await codec.sign(
      {
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PREVIOUS_SECRET
    );

    const rotated = await codec.verify({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      previousSecret: PREVIOUS_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(rotated.ok).toBe(true);

    const missingPrev = await codec.verify({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(missingPrev).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    const emptyPrev = await codec.verify({
      token,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      previousSecret: '',
      nowUnixSeconds: 1_780_000_010,
    });
    expect(emptyPrev).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });
  });

  it('rejects cross-purpose, cross-AAD, and cross-key-prefix tokens', async () => {
    const otherAadCodec = createFeedTokenCodec({
      ...digestConfig,
      aad: 'kinloom:other-feed:v3',
    });
    const otherKeyPrefixCodec = createFeedTokenCodec({
      ...digestConfig,
      keyDerivationPrefix: 'kinloom:other-feed-enc:',
    });
    const otherVersionCodec = createFeedTokenCodec({
      ...digestConfig,
      version: 'v9',
    });

    const claims = {
      canonicalOrigin: ORIGIN,
      email: 'alex@example.com',
      nonce: 1,
      issuedAtUnix: 1_780_000_000,
    };

    const aadToken = await otherAadCodec.sign(claims, PRIMARY_SECRET);
    expect(
      await codec.verify({
        token: aadToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    const keyPrefixToken = await otherKeyPrefixCodec.sign(claims, PRIMARY_SECRET);
    expect(
      await codec.verify({
        token: keyPrefixToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'INVALID_SIGNATURE' });

    const versionToken = await otherVersionCodec.sign(claims, PRIMARY_SECRET);
    expect(
      await codec.verify({
        token: versionToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });

    const wrongPurposeToken = await encryptRawWireToken(
      digestConfig,
      PRIMARY_SECRET,
      new TextEncoder().encode(`v3\nother_purpose\n${ORIGIN}\nalex@example.com\n1\n1780000000`)
    );
    expect(
      await codec.verify({
        token: wrongPurposeToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      })
    ).toEqual({ ok: false, code: 'WRONG_PURPOSE' });
  });

  it('enforces strict canonical base64url decoding, control-char rejection, and payload validation', async () => {
    const enc = new TextEncoder();
    const validToken = await codec.sign(
      {
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );
    const badTokens = [
      '',
      'a'.repeat(1025),
      `${validToken}\n`,
      `\t${validToken}`,
      `${validToken}\u007f`,
      'v3.abc def',
      'no-dot-token',
      '.leading-dot',
      'v3.extra.dot',
      'v2.wrong-version',
      'v3.invalid+char',
      'v3.invalid/char',
      'v3.padded==',
      'v3.bad!chars',
      // Invalid base64 length (4k + 1)
      'v3.A',
      // Non-canonical base64url (non-zero trailing bits)
      'v3.AB',
      // Decoded length <= IV (12) + TAG (16)
      `v3.${toBase64Url(new Uint8Array(28))}`,
      // Invalid UTF-8 bytes inside decrypted payload
      await encryptRawWireToken(digestConfig, PRIMARY_SECRET, new Uint8Array([0xff, 0xfe])),
      // Wrong inner version
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v2\ndigest_feed\n${ORIGIN}\nalex@example.com\n1\n1780000000`)
      ),
      // Wrong line count
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n1`)
      ),
      // Empty required field
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n\nalex@example.com\n1\n1780000000`)
      ),
      // Control character inside decrypted claims
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex\r@example.com\n1\n1780000000`)
      ),
      // Non-digit nonce / issuedAt
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\nabc\n1780000000`)
      ),
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n1\n-10`)
      ),
      // Nonce < 1 or unsafe integer
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n0\n1780000000`)
      ),
      await encryptRawWireToken(
        digestConfig,
        PRIMARY_SECRET,
        enc.encode(`v3\ndigest_feed\n${ORIGIN}\nalex@example.com\n9007199254740993\n1780000000`)
      ),
    ];

    for (const badToken of badTokens) {
      const result = await codec.verify({
        token: badToken,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_010,
      });
      expect(result).toEqual({ ok: false, code: 'MALFORMED_TOKEN' });
    }
  });

  it('validates origin and respects default and custom maxFutureSkewSeconds', async () => {
    const token = await codec.sign(
      {
        canonicalOrigin: ORIGIN,
        email: 'alex@example.com',
        nonce: 1,
        issuedAtUnix: 1_780_000_000,
      },
      PRIMARY_SECRET
    );

    expect(
      await codec.verify({
        token,
        expectedOrigin: 'https://other.example.org',
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_000,
      })
    ).toEqual({ ok: false, code: 'WRONG_ORIGIN' });

    // Boundary: exact default skew passes, +1 second fails
    expect(
      (
        await codec.verify({
          token,
          expectedOrigin: ORIGIN,
          primarySecret: PRIMARY_SECRET,
          nowUnixSeconds: 1_780_000_000 - FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS,
        })
      ).ok
    ).toBe(true);

    expect(
      await codec.verify({
        token,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_000 - FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS - 1,
      })
    ).toEqual({ ok: false, code: 'FUTURE_SKEW' });

    // Custom maxFutureSkewSeconds (including 0)
    const zeroSkewCodec = createFeedTokenCodec({
      ...digestConfig,
      maxFutureSkewSeconds: 0,
    });
    expect(
      await zeroSkewCodec.verify({
        token,
        expectedOrigin: ORIGIN,
        primarySecret: PRIMARY_SECRET,
        nowUnixSeconds: 1_780_000_000 - 1,
      })
    ).toEqual({ ok: false, code: 'FUTURE_SKEW' });
    expect(
      (
        await zeroSkewCodec.verify({
          token,
          expectedOrigin: ORIGIN,
          primarySecret: PRIMARY_SECRET,
          nowUnixSeconds: 1_780_000_000,
        })
      ).ok
    ).toBe(true);
  });

  it('caches derived AES-GCM CryptoKeys across sign and verify, evicts over 32 keys, and evicts rejected imports', async () => {
    const uniqueSecret = 'feed-key-cache-hit-secret-0123456789';
    const importSpy = vi.spyOn(crypto.subtle, 'importKey');
    try {
      const signed = await codec.sign(
        {
          canonicalOrigin: ORIGIN,
          email: 'alex@example.org',
          nonce: 1,
          issuedAtUnix: 1_780_000_000,
        },
        uniqueSecret
      );
      const verified = await codec.verify({
        token: signed,
        expectedOrigin: ORIGIN,
        primarySecret: uniqueSecret,
        nowUnixSeconds: 1_780_000_005,
      });
      expect(verified.ok).toBe(true);
      expect(importSpy).toHaveBeenCalledTimes(1);

      // Fill past 32-entry cap to trigger LRU eviction
      for (let i = 0; i < 34; i += 1) {
        await codec.sign(
          {
            canonicalOrigin: ORIGIN,
            email: 'alex@example.org',
            nonce: i + 1,
            issuedAtUnix: 1_780_000_000,
          },
          `feed-evict-secret-${i}`
        );
      }

      // Rejected importKey promise is evicted so the next sign succeeds
      importSpy.mockRejectedValueOnce(new Error('transient feed crypto error'));
      await expect(
        codec.sign(
          {
            canonicalOrigin: ORIGIN,
            email: 'alex@example.org',
            nonce: 2,
            issuedAtUnix: 1_780_000_000,
          },
          'feed-transient-fail-secret'
        )
      ).rejects.toThrow(/transient feed crypto error/);

      const recovered = await codec.sign(
        {
          canonicalOrigin: ORIGIN,
          email: 'alex@example.org',
          nonce: 2,
          issuedAtUnix: 1_780_000_000,
        },
        'feed-transient-fail-secret'
      );
      expect(recovered.startsWith('v3.')).toBe(true);
    } finally {
      importSpy.mockRestore();
    }
  });
});

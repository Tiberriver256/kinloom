import { describe, expect, it } from 'vitest';
import {
  createFeedTokenCodec,
  FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS,
  type FeedTokenCodecConfig,
} from './feedToken.js';

const PRIMARY_SECRET = 'primary-feed-session-secret-0123456789abcdef';
const PREVIOUS_SECRET = 'previous-feed-session-secret-fedcba9876543210';
const ORIGIN = 'https://archive.example.org';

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
    expect(token.toLowerCase()).not.toContain('alex');
    expect(token.toLowerCase()).not.toContain('example.com');

    // Confirm exact wire format with independent raw WebCrypto decryption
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

  it('verifies tokens encrypted with raw WebCrypto using matching key derivation and AAD', async () => {
    const rawToken = await encryptRawWireToken(
      digestConfig,
      PRIMARY_SECRET,
      new TextEncoder().encode(`v3\ndigest_feed\n${ORIGIN}/\nSteward@Example.org\n7\n1780000000`)
    );

    const verified = await codec.verify({
      token: rawToken,
      expectedOrigin: ORIGIN,
      primarySecret: PRIMARY_SECRET,
      nowUnixSeconds: 1_780_000_010,
    });
    expect(verified).toEqual({
      ok: true,
      claims: {
        purpose: 'digest_feed',
        canonicalOrigin: ORIGIN,
        email: 'steward@example.org',
        nonce: 7,
        issuedAtUnix: 1_780_000_000,
      },
    });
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

  it('enforces strict canonical base64url decoding and payload validation', async () => {
    const enc = new TextEncoder();
    const badTokens = [
      '',
      'a'.repeat(1025),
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
});

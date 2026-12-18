/**
 * Domain-bound, purpose-bound, rotation-safe WebCrypto AES-256-GCM encrypted podcast feed tokens.
 *
 * Uses authenticated encryption (AES-256-GCM) with a SHA-256 domain-separated key derived from
 * the server session secret so long-lived `?token=` query URLs never expose plaintext email PII
 * in browser history, proxies, or external podcast client logs.
 */

import {
  createFeedTokenCodec,
  FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS,
  type FeedTokenClaims,
  type VerifyFeedTokenParams,
  type VerifyFeedTokenResult,
} from './feedToken.js';

export const PODCAST_TOKEN_PURPOSE = 'podcast_feed' as const;
export const PODCAST_TOKEN_MAX_FUTURE_SKEW_SECONDS = FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS;

export type PodcastTokenClaims = FeedTokenClaims<typeof PODCAST_TOKEN_PURPOSE>;
export type VerifyPodcastTokenResult = VerifyFeedTokenResult<typeof PODCAST_TOKEN_PURPOSE>;

const podcastTokenCodec = createFeedTokenCodec({
  purpose: PODCAST_TOKEN_PURPOSE,
  version: 'v1',
  aad: 'kinloom:podcast-feed:v1',
  keyDerivationPrefix: 'kinloom:podcast-feed-enc:',
  maxFutureSkewSeconds: PODCAST_TOKEN_MAX_FUTURE_SKEW_SECONDS,
});

/**
 * Encrypts and authenticates a domain-bound, per-user nonce-bound podcast subscription token
 * using WebCrypto AES-256-GCM. Zero plaintext email PII appears in the resulting token string.
 */
export function signPodcastToken(
  claims: Omit<PodcastTokenClaims, 'purpose'>,
  secret: string
): Promise<string> {
  return podcastTokenCodec.sign(claims, secret);
}

/**
 * Pure WebCrypto verification (zero DB I/O). Decrypts and authenticates the AES-256-GCM token
 * across primary and optional previous rotation secrets before validating purpose, origin, and future skew.
 */
export function verifyPodcastToken(params: VerifyFeedTokenParams): Promise<VerifyPodcastTokenResult> {
  return podcastTokenCodec.verify(params);
}

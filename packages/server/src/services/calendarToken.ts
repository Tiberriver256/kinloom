/**
 * Domain-bound, purpose-bound, rotation-safe WebCrypto AES-256-GCM encrypted calendar feed tokens.
 *
 * Uses authenticated encryption (AES-256-GCM) with a SHA-256 domain-separated key derived from
 * the server session secret so long-lived `?token=` query URLs never expose plaintext email PII
 * in browser history, proxies, or external calendar server logs.
 */

import {
  createFeedTokenCodec,
  FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS,
  type FeedTokenClaims,
  type VerifyFeedTokenParams,
  type VerifyFeedTokenResult,
} from './feedToken.js';

export const CALENDAR_TOKEN_PURPOSE = 'calendar_feed' as const;
export const CALENDAR_TOKEN_MAX_FUTURE_SKEW_SECONDS = FEED_TOKEN_MAX_FUTURE_SKEW_SECONDS;

export type CalendarTokenClaims = FeedTokenClaims<typeof CALENDAR_TOKEN_PURPOSE>;
export type VerifyCalendarTokenResult = VerifyFeedTokenResult<typeof CALENDAR_TOKEN_PURPOSE>;

const calendarTokenCodec = createFeedTokenCodec({
  purpose: CALENDAR_TOKEN_PURPOSE,
  version: 'v2',
  aad: 'kinloom:calendar-feed:v2',
  keyDerivationPrefix: 'kinloom:calendar-feed-enc:',
  maxFutureSkewSeconds: CALENDAR_TOKEN_MAX_FUTURE_SKEW_SECONDS,
});

/**
 * Encrypts and authenticates a domain-bound, per-user nonce-bound calendar subscription token
 * using WebCrypto AES-256-GCM. Zero plaintext email PII appears in the resulting token string.
 */
export function signCalendarToken(
  claims: Omit<CalendarTokenClaims, 'purpose'>,
  secret: string
): Promise<string> {
  return calendarTokenCodec.sign(claims, secret);
}

/**
 * Pure WebCrypto verification (zero DB I/O). Decrypts and authenticates the AES-256-GCM token
 * across primary and optional previous rotation secrets before validating purpose, origin, and future skew.
 */
export function verifyCalendarToken(params: VerifyFeedTokenParams): Promise<VerifyCalendarTokenResult> {
  return calendarTokenCodec.verify(params);
}

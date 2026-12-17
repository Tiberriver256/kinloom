import { isPrivateOrReservedIpv4Octets, isPrivateOrReservedIpv6, parseIpv4Octets } from '@kinloom/core';
import { RecordRuntimeError } from './types.js';

export const DEFAULT_USER_AGENT = 'kinloom-records/1.0 (+https://github.com/Tiberriver256/kinloom)';

export const DEFAULT_RETRY_STATUSES: ReadonlySet<number> = new Set([429, 500, 502, 503, 504, 520, 522, 524]);

export type HostAllowRule = string | RegExp | ((hostname: string) => boolean);

export interface UrlSecurityPolicy {
  readonly allowedSchemes?: readonly ('https:' | 'http:')[];
  readonly allowedHosts?: readonly HostAllowRule[] | undefined;
  readonly blockPrivateIps?: boolean;
}

export class SsrfBlockedError extends RecordRuntimeError {
  readonly url: string;

  constructor(url: string, reason: string) {
    super(`Refused unsafe URL '${url}': ${reason}`, 1);
    this.name = 'SsrfBlockedError';
    this.url = url;
  }
}

export class HttpStatusError extends RecordRuntimeError {
  readonly status: number;
  readonly url: string;
  readonly bodySnippet: string;

  constructor(status: number, url: string, bodySnippet = '') {
    const suffix = bodySnippet ? `: ${bodySnippet}` : '';
    super(`HTTP ${status} fetching ${url}${suffix}`, 1);
    this.name = 'HttpStatusError';
    this.status = status;
    this.url = url;
    this.bodySnippet = bodySnippet;
  }
}

function stripTrailingDots(value: string): string {
  let end = value.length;
  while (end > 0 && value.charCodeAt(end - 1) === 46) {
    end -= 1;
  }
  return end === value.length ? value : value.slice(0, end);
}

export function isPrivateOrReservedIp(rawHost: string): boolean {
  const trimmed = rawHost.trim();
  if (!trimmed) {
    return false;
  }
  const isBracketed = trimmed.startsWith('[') && trimmed.endsWith(']');
  const host = isBracketed ? trimmed.slice(1, -1) : trimmed;
  if (isBracketed || host.includes(':')) {
    return isPrivateOrReservedIpv6(host, { blockAllIpv4Mapped: false });
  }
  const octets = parseIpv4Octets(host);
  return octets ? isPrivateOrReservedIpv4Octets(octets) : false;
}

function matchesHostRule(hostname: string, rule: HostAllowRule): boolean {
  const normalized = hostname.toLowerCase();
  if (typeof rule === 'function') {
    return rule(normalized);
  }
  if (rule instanceof RegExp) {
    return rule.test(normalized);
  }
  const target = rule.toLowerCase();
  if (target.startsWith('.')) {
    return normalized.endsWith(target) || normalized === target.slice(1);
  }
  return normalized === target;
}

export function assertSafeUrl(rawUrl: string, policy: UrlSecurityPolicy = {}): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new SsrfBlockedError(rawUrl, 'malformed URL');
  }

  const allowedSchemes = policy.allowedSchemes ?? ['https:'];
  if (!allowedSchemes.includes(parsed.protocol as 'https:' | 'http:')) {
    throw new SsrfBlockedError(
      rawUrl,
      `disallowed scheme '${parsed.protocol}' (allowed: ${allowedSchemes.join(', ')})`
    );
  }

  const hostname = parsed.hostname.toLowerCase();
  if (!hostname) {
    throw new SsrfBlockedError(rawUrl, 'missing hostname');
  }

  if (policy.blockPrivateIps !== false) {
    const bare = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    const normalizedHost = stripTrailingDots(bare);
    if (
      !normalizedHost ||
      normalizedHost === 'localhost' ||
      normalizedHost.endsWith('.localhost') ||
      normalizedHost.endsWith('.local') ||
      normalizedHost.endsWith('.internal')
    ) {
      throw new SsrfBlockedError(rawUrl, `disallowed local host '${hostname}'`);
    }
    if (isPrivateOrReservedIp(bare)) {
      throw new SsrfBlockedError(rawUrl, `disallowed private or reserved IP '${bare}'`);
    }
  }

  if (policy.allowedHosts && policy.allowedHosts.length > 0) {
    const ok = policy.allowedHosts.some((rule) => matchesHostRule(hostname, rule));
    if (!ok) {
      throw new SsrfBlockedError(rawUrl, `host '${hostname}' is not in the allowlist`);
    }
  }

  return parsed;
}

export class CookieJar {
  private readonly store = new Map<string, string>();

  captureFromHeaders(headers: Headers): void {
    const list =
      typeof headers.getSetCookie === 'function'
        ? headers.getSetCookie()
        : (() => {
            const single = headers.get('set-cookie');
            return single ? [single] : [];
          })();

    for (const raw of list) {
      const firstPart = raw.split(';', 1)[0]?.trim();
      if (!firstPart) {
        continue;
      }
      const eqIdx = firstPart.indexOf('=');
      if (eqIdx <= 0) {
        continue;
      }
      const name = firstPart.slice(0, eqIdx).trim();
      const value = firstPart.slice(eqIdx + 1).trim();
      if (name) {
        this.store.set(name, value);
      }
    }
  }

  toHeaderValue(): string | undefined {
    if (this.store.size === 0) {
      return undefined;
    }
    const pairs: string[] = [];
    for (const [name, value] of this.store.entries()) {
      pairs.push(`${name}=${value}`);
    }
    return pairs.join('; ');
  }

  get(name: string): string | undefined {
    return this.store.get(name);
  }

  set(name: string, value: string): void {
    this.store.set(name, value);
  }
}

export function parseRetryAfterMs(
  headerValue: string | null,
  nowMs: number,
  maxMs = 30_000
): number | undefined {
  if (!headerValue) {
    return undefined;
  }
  const trimmed = headerValue.trim();
  if (!trimmed) {
    return undefined;
  }
  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (Number.isFinite(seconds) && seconds >= 0) {
      return Math.min(maxMs, Math.round(seconds * 1000));
    }
  }
  const parsedDate = Date.parse(trimmed);
  if (Number.isFinite(parsedDate)) {
    return Math.min(maxMs, Math.max(0, parsedDate - nowMs));
  }
  return undefined;
}

const HTML_SIGNATURE_RE = /^\s*(?:<!doctype\s+html|<html\b|<head\b|<body\b|<title\b)/i;

export function looksLikeHtmlErrorPage(payload: Uint8Array | string): boolean {
  const sample =
    typeof payload === 'string'
      ? payload.slice(0, 512)
      : Buffer.from(payload.subarray(0, 512)).toString('utf8');
  return HTML_SIGNATURE_RE.test(sample);
}

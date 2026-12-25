import { type EntityType, EntityTypeSchema } from '@kinloom/core';
import { KinloomHttpError } from '../errors.js';
import { sanitizeNextPath } from '../services/authService.js';
import type { ResolvedAuthContext } from './authMiddleware.js';
import type { ServerRequestTelemetryTracker } from './pluginLifecycle.js';

export interface HttpRequestContext {
  readonly request: Request;
  readonly url: URL;
  readonly pathname: string;
  readonly method: string;
  readonly isSecure: boolean;
  readonly segments: readonly string[];
  readonly auth: ResolvedAuthContext;
  readonly telemetry?: ServerRequestTelemetryTracker | undefined;
  readonly waitUntil?: ((promise: Promise<unknown>) => void) | undefined;
}

export type HttpRouteHandler = (ctx: HttpRequestContext) => Promise<Response | null>;

export type AuthBrowserProvider = 'google' | 'magic_link' | 'invite';

const CANONICAL_ERROR_CODE_PATTERN = /^[A-Z][A-Z0-9_]{1,63}$/;

export function jsonResponse(data: unknown, status = 200, extraHeaders?: Record<string, string>): Response {
  const headers = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
  });
  if (extraHeaders) {
    for (const [k, v] of Object.entries(extraHeaders)) {
      headers.set(k, v);
    }
  }
  return new Response(JSON.stringify(data), { status, headers });
}

export function redirectResponse(
  location: string,
  setCookies: readonly string[] = [],
  status: 302 | 303 = 302
): Response {
  const headers = new Headers({
    location,
    'cache-control': 'no-store',
  });
  for (const cookie of setCookies) {
    headers.append('set-cookie', cookie);
  }
  return new Response(null, { status, headers });
}

export async function readJsonBody(request: Request): Promise<unknown> {
  const text = await request.text();
  if (!text.trim()) {
    return {};
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Request body must be valid JSON.');
  }
}

export function parseEntityTypeParam(raw: string | undefined): EntityType {
  const parsed = EntityTypeSchema.safeParse(raw);
  if (!parsed.success) {
    throw new KinloomHttpError(400, 'INVALID_ENTITY_TYPE', `Invalid entity type '${raw}'.`);
  }
  return parsed.data;
}

export function decodeSegment(segment: string | undefined): string {
  try {
    return decodeURIComponent(segment ?? '');
  } catch {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', 'Malformed URL path encoding.');
  }
}

export function parsePositiveInt(raw: string | undefined, fieldName: string): number {
  const text = raw ?? '';
  if (!/^\d+$/.test(text)) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid ${fieldName}: '${text}'.`);
  }
  const value = Number(text);
  if (!Number.isSafeInteger(value) || value <= 0) {
    throw new KinloomHttpError(400, 'VALIDATION_ERROR', `Invalid ${fieldName}: '${raw}'.`);
  }
  return value;
}

export function isBrowserNavigation(request: Request): boolean {
  const secFetchMode = request.headers.get('sec-fetch-mode')?.trim().toLowerCase();
  if (secFetchMode === 'navigate') {
    return true;
  }
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('text/html');
}

export function prefersJson(request: Request): boolean {
  const accept = request.headers.get('accept')?.toLowerCase() ?? '';
  return accept.includes('application/json') && !accept.includes('text/html');
}

export type ExtractRequestTokenResult =
  { readonly ok: true; readonly token: string } | { readonly ok: false; readonly status: 413 };

export async function readRequestBodyWithLimit(request: Request, maxBytes: number): Promise<string | null> {
  const rawContentLength = request.headers.get('content-length')?.trim();
  if (rawContentLength) {
    const declared = Number.parseInt(rawContentLength, 10);
    if (Number.isFinite(declared) && declared > maxBytes) {
      return null;
    }
  }
  if (!request.body) {
    const text = await request.text();
    return new TextEncoder().encode(text).byteLength <= maxBytes ? text : null;
  }
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      if (value) {
        total += value.byteLength;
        if (total > maxBytes) {
          await reader.cancel().catch(() => undefined);
          return null;
        }
        chunks.push(value);
      }
    }
  } finally {
    reader.releaseLock();
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    merged.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder('utf-8').decode(merged);
}

function parseTokenFromBodyText(isJson: boolean, text: string): string {
  if (isJson) {
    try {
      const body = JSON.parse(text) as unknown;
      if (typeof body === 'object' && body !== null && 'token' in body) {
        const token = (body as { token?: unknown }).token;
        return typeof token === 'string' ? token.trim() : '';
      }
      return '';
    } catch {
      return '';
    }
  }
  const params = new URLSearchParams(text);
  return params.get('token')?.trim() ?? '';
}

export async function extractRequestToken(request: Request, url: URL): Promise<string> {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken) {
    return queryToken;
  }
  if (request.method.toUpperCase() !== 'POST') {
    return '';
  }
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  const isJson = contentType.includes('application/json');
  const isForm = !isJson && contentType.includes('application/x-www-form-urlencoded');
  if (!isJson && !isForm) {
    return '';
  }
  try {
    return parseTokenFromBodyText(isJson, await request.text());
  } catch {
    return '';
  }
}

export async function extractRequestTokenWithLimit(
  request: Request,
  url: URL,
  maxBodyBytes: number
): Promise<ExtractRequestTokenResult> {
  const queryToken = url.searchParams.get('token')?.trim();
  if (queryToken) {
    return { ok: true, token: queryToken };
  }
  if (request.method.toUpperCase() !== 'POST') {
    return { ok: true, token: '' };
  }
  const contentType = request.headers.get('content-type')?.toLowerCase() ?? '';
  const isJson = contentType.includes('application/json');
  const isForm = !isJson && contentType.includes('application/x-www-form-urlencoded');
  if (!isJson && !isForm) {
    return { ok: true, token: '' };
  }
  try {
    const text = await readRequestBodyWithLimit(request, maxBodyBytes);
    if (text === null) {
      return { ok: false, status: 413 };
    }
    return { ok: true, token: parseTokenFromBodyText(isJson, text) };
  } catch {
    return { ok: true, token: '' };
  }
}

function readDetailString(details: unknown, key: string): string | null {
  if (typeof details !== 'object' || details === null || !(key in details)) {
    return null;
  }
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : null;
}

export function mapAuthErrorToBrowserCode(error: unknown, provider: AuthBrowserProvider): string {
  if (error instanceof KinloomHttpError) {
    if (error.code === 'INVITE_INVALID_OR_REVOKED') {
      const inviteStatus = readDetailString(error.details, 'invite_status');
      if (inviteStatus === 'expired') {
        return 'INVITE_EXPIRED';
      }
      if (inviteStatus === 'revoked') {
        return 'INVITE_REVOKED';
      }
      return 'INVITE_INVALID';
    }

    if (error.code === 'INVITE_REQUIRED') {
      const inviteStatus = readDetailString(error.details, 'invite_status');
      if (inviteStatus === 'expired') {
        return 'INVITE_EXPIRED';
      }
      if (inviteStatus === 'revoked') {
        return 'INVITE_REVOKED';
      }
      return 'INVITE_REQUIRED';
    }

    if (error.code === 'TOKEN_INVALID_OR_EXPIRED') {
      const tokenStatus = readDetailString(error.details, 'token_status');
      if (tokenStatus === 'used') {
        return 'MAGIC_LINK_USED';
      }
      if (tokenStatus === 'invalid') {
        return 'MAGIC_LINK_INVALID';
      }
      return 'MAGIC_LINK_EXPIRED';
    }

    if (CANONICAL_ERROR_CODE_PATTERN.test(error.code)) {
      return error.code;
    }
  }

  switch (provider) {
    case 'google':
      return 'GOOGLE_AUTH_FAILED';
    case 'magic_link':
      return 'MAGIC_LINK_INVALID';
    case 'invite':
      return 'INVITE_INVALID';
    default: {
      const _exhaustive: never = provider;
      return String(_exhaustive);
    }
  }
}

export function buildAuthErrorRedirectUrl(
  nextPath: string | null | undefined,
  errorCode: string,
  provider: AuthBrowserProvider
): string {
  const safePath = sanitizeNextPath(nextPath);
  const parsed = new URL(safePath, 'https://kinloom.local');
  const safeCode = CANONICAL_ERROR_CODE_PATTERN.test(errorCode) ? errorCode : 'AUTH_ERROR';
  parsed.searchParams.set('auth_error', safeCode);
  parsed.searchParams.set('auth_provider', provider);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

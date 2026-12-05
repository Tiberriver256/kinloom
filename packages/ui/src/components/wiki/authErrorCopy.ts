import { isArchiveApiError } from '@kinloom/core';
import {
  type AuthErrorCode,
  type AuthErrorTone,
  type AuthFeedback,
  type AuthProviderKind,
  type AuthUrlError,
  normalizeAuthErrorCode,
  normalizeAuthProvider,
  type ParsedInviteInput,
  resolveAuthFeedback,
} from './authError/feedbackCatalog.js';

export type { AuthErrorCode, AuthErrorTone, AuthFeedback, AuthProviderKind, AuthUrlError, ParsedInviteInput };
export { normalizeAuthErrorCode, normalizeAuthProvider, resolveAuthFeedback };

const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const RAW_INVITE_TOKEN_PATTERN = /^[A-Za-z0-9_-]{6,256}$/;
const OTP_SIX_DIGIT_PATTERN = /^[0-9]{6}$/;
const INVITE_EXPIRY_DATE_FORMATTER = new Intl.DateTimeFormat('en-US', {
  month: 'short',
  day: 'numeric',
  year: 'numeric',
  timeZone: 'UTC',
});

export function resolveClientAuthError(
  error: unknown,
  provider: AuthProviderKind,
  hasGoogleProvider: boolean
): AuthFeedback {
  if (isArchiveApiError(error)) {
    return resolveAuthFeedback({
      code: error.code,
      provider,
      hasGoogleProvider,
    });
  }

  if (typeof navigator !== 'undefined' && navigator.onLine === false) {
    return resolveAuthFeedback({
      code: 'NETWORK_ERROR',
      provider,
      hasGoogleProvider,
    });
  }

  if (error instanceof TypeError) {
    return resolveAuthFeedback({
      code: 'NETWORK_ERROR',
      provider,
      hasGoogleProvider,
    });
  }

  if (error instanceof Error && /network|failed to fetch|offline|load failed/i.test(error.message)) {
    return resolveAuthFeedback({
      code: 'NETWORK_ERROR',
      provider,
      hasGoogleProvider,
    });
  }

  return resolveAuthFeedback({
    code: 'AUTH_ERROR',
    provider,
    hasGoogleProvider,
  });
}

export function validateEmailInput(raw: string): string | null {
  const trimmed = raw.trim();
  if (!trimmed) {
    return 'Please enter your email address.';
  }
  if (!EMAIL_PATTERN.test(trimmed)) {
    return 'Enter an email address in the format relative@example.com.';
  }
  return null;
}

/**
 * Strips leading/trailing whitespace as well as internal spaces or hyphens so pasted 6-digit codes
 * like `" 482-910 "` or `"482 910"` normalize cleanly without losing trailing digits.
 */
export function normalizeOtpCodeInput(raw: string): string {
  return raw.trim().replace(/[\s-]+/g, '');
}

export function validateOtpCodeInput(raw: string): string | null {
  const normalized = normalizeOtpCodeInput(raw);
  if (!normalized) {
    return 'Enter the 6-digit verification code from your email.';
  }
  if (!OTP_SIX_DIGIT_PATTERN.test(normalized)) {
    return 'Enter all 6 digits from your verification email.';
  }
  return null;
}

export function parseInviteInput(raw: string): ParsedInviteInput {
  const trimmed = raw.trim();
  if (!trimmed) {
    return {
      ok: false,
      message: 'Paste a family invite link or invite code first.',
    };
  }

  const looksLikeUrlOrPath =
    /^https?:\/\//i.test(trimmed) || trimmed.startsWith('/') || trimmed.includes('/');

  if (looksLikeUrlOrPath) {
    let parsed: URL;
    try {
      parsed = /^https?:\/\//i.test(trimmed)
        ? new URL(trimmed)
        : trimmed.startsWith('/')
          ? new URL(trimmed, 'https://kinloom.local')
          : new URL(`https://${trimmed}`);
    } catch {
      return {
        ok: false,
        message:
          'That doesn’t look like a valid invite link. Copy the full link from your family message or email.',
      };
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    let rawSegment: string | null = null;
    if (segments.length === 2 && segments[0] === 'invite') {
      rawSegment = segments[1] ?? null;
    } else if (
      segments.length === 4 &&
      segments[0] === 'api' &&
      segments[1] === 'auth' &&
      segments[2] === 'invite'
    ) {
      rawSegment = segments[3] ?? null;
    }

    if (!rawSegment) {
      return {
        ok: false,
        message:
          'That link is not a family invite link. Look for a link that includes /invite/ followed by a code.',
      };
    }

    let decoded: string;
    try {
      decoded = decodeURIComponent(rawSegment).trim();
    } catch {
      return {
        ok: false,
        message: 'That invite link appears cut off or damaged. Ask the family archivist to resend it.',
      };
    }

    if (!RAW_INVITE_TOKEN_PATTERN.test(decoded)) {
      return {
        ok: false,
        message: 'That invite code looks incomplete. Check that you copied the full invite link.',
      };
    }

    return {
      ok: true,
      token: decoded,
      path: `/invite/${encodeURIComponent(decoded)}`,
    };
  }

  if (!RAW_INVITE_TOKEN_PATTERN.test(trimmed)) {
    return {
      ok: false,
      message:
        'That doesn’t look like a family invite link or code. Paste the full invite link from your family message or email.',
    };
  }

  return {
    ok: true,
    token: trimmed,
    path: `/invite/${encodeURIComponent(trimmed)}`,
  };
}

export function readAuthErrorFromSearch(search: string): AuthUrlError | null {
  if (!search) {
    return null;
  }
  const params = new URLSearchParams(search);
  const rawCode = params.get('auth_error')?.trim();
  if (!rawCode) {
    return null;
  }
  return {
    code: rawCode,
    provider: normalizeAuthProvider(params.get('auth_provider')),
  };
}

export function stripAuthErrorParams(pathname: string, search: string, hash = ''): string {
  const safePath = pathname.startsWith('/') ? pathname : '/';
  const params = new URLSearchParams(search);
  params.delete('auth_error');
  params.delete('auth_provider');
  const qs = params.toString();
  return `${safePath}${qs ? `?${qs}` : ''}${hash}`;
}

export function consumeAuthErrorFromWindow(): AuthUrlError | null {
  if (typeof window === 'undefined') {
    return null;
  }
  const found = readAuthErrorFromSearch(window.location.search);
  if (!found) {
    return null;
  }
  const cleaned = stripAuthErrorParams(
    window.location.pathname,
    window.location.search,
    window.location.hash
  );
  try {
    window.history.replaceState(window.history.state, '', cleaned);
  } catch {
    // Ignore history restrictions in sandboxed test environments.
  }
  return found;
}

export function getCleanNextPath(): string {
  if (typeof window === 'undefined') {
    return '/';
  }
  return stripAuthErrorParams(window.location.pathname, window.location.search);
}

const MAX_UI_NEXT_PATH_LENGTH = 256;
// biome-ignore lint/suspicious/noControlCharactersInRegex: reject ASCII control chars in post-login redirect paths
const UI_NEXT_PATH_CONTROL_CHAR_RE = /[\u0000-\u001F\u007F]/;
const UI_SAFE_RELATIVE_NEXT_PATH_RE = /^\/(?!\/)/;

export function sanitizeUiNextPath(rawNext: string | null | undefined): string {
  if (!rawNext || UI_NEXT_PATH_CONTROL_CHAR_RE.test(rawNext)) {
    return '/';
  }
  const trimmed = rawNext.trim();
  if (
    trimmed.length === 0 ||
    trimmed.length > MAX_UI_NEXT_PATH_LENGTH ||
    !UI_SAFE_RELATIVE_NEXT_PATH_RE.test(trimmed) ||
    trimmed.includes('\\')
  ) {
    return '/';
  }
  try {
    const parsed = new URL(trimmed, 'https://kinloom.local');
    if (parsed.origin !== 'https://kinloom.local') {
      return '/';
    }
    if (
      parsed.pathname === '/api' ||
      parsed.pathname.startsWith('/api/') ||
      parsed.pathname === '/invite' ||
      parsed.pathname.startsWith('/invite/')
    ) {
      return '/';
    }
    const cleaned = stripAuthErrorParams(parsed.pathname, parsed.search, parsed.hash);
    if (
      cleaned.length > MAX_UI_NEXT_PATH_LENGTH ||
      !UI_SAFE_RELATIVE_NEXT_PATH_RE.test(cleaned) ||
      UI_NEXT_PATH_CONTROL_CHAR_RE.test(cleaned) ||
      cleaned.includes('\\')
    ) {
      return '/';
    }
    return cleaned;
  } catch {
    return '/';
  }
}

export function parseInviteRoutePath(
  pathname: string,
  search = ''
): { readonly token: string; readonly nextPath: string } | null {
  const segments = pathname.split('/').filter(Boolean);
  const rawToken = segments[1];
  if (segments.length !== 2 || segments[0] !== 'invite' || !rawToken) {
    return null;
  }
  let token: string;
  try {
    token = decodeURIComponent(rawToken).trim();
  } catch {
    return null;
  }
  if (!token) {
    return null;
  }
  const params = new URLSearchParams(search);
  return {
    token,
    nextPath: sanitizeUiNextPath(params.get('next')),
  };
}

export function formatInviteExpiryDate(isoDate: string | null | undefined): string | null {
  if (!isoDate) {
    return null;
  }
  const ms = Date.parse(isoDate);
  if (Number.isNaN(ms)) {
    return null;
  }
  return INVITE_EXPIRY_DATE_FORMATTER.format(new Date(ms));
}

export function readSafeNextQueryParam(search: string): string | undefined {
  const params = new URLSearchParams(search);
  const raw = params.get('next');
  return raw !== null ? sanitizeUiNextPath(raw) : undefined;
}

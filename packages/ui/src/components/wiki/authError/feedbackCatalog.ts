export type AuthProviderKind = 'google' | 'magic_link' | 'invite';

export type AuthErrorTone = 'error' | 'warning' | 'info';

export type AuthErrorCode =
  | 'INVITE_REQUIRED'
  | 'GOOGLE_CANCELLED'
  | 'GOOGLE_AUTH_FAILED'
  | 'INVALID_OAUTH_STATE'
  | 'AUTH_PROVIDER_UNCONFIGURED'
  | 'MAGIC_LINK_EXPIRED'
  | 'MAGIC_LINK_USED'
  | 'MAGIC_LINK_INVALID'
  | 'TOKEN_INVALID_OR_EXPIRED'
  | 'INVITE_EXPIRED'
  | 'INVITE_REVOKED'
  | 'INVITE_INVALID'
  | 'INVITE_INVALID_OR_REVOKED'
  | 'RATE_LIMITED'
  | 'EMAIL_SENDER_UNCONFIGURED'
  | 'EMAIL_RECIPIENT_NOT_ALLOWED'
  | 'EMAIL_DELIVERY_FAILED'
  | 'VALIDATION_ERROR'
  | 'CSRF_ORIGIN_MISMATCH'
  | 'NETWORK_ERROR'
  | 'AUTH_ERROR';

export interface AuthUrlError {
  readonly code: string;
  readonly provider: AuthProviderKind | null;
}

export interface AuthFeedback {
  readonly code: AuthErrorCode;
  readonly provider: AuthProviderKind | null;
  readonly tone: AuthErrorTone;
  readonly title: string;
  readonly detail: string;
  readonly hint?: string;
  readonly showSwitchGoogleAccount: boolean;
  readonly showInvitePaste: boolean;
  readonly focusEmailInput: boolean;
}

export type ParsedInviteInput =
  | { readonly ok: true; readonly token: string; readonly path: string }
  | { readonly ok: false; readonly message: string };

const VALID_AUTH_ERROR_CODES: ReadonlySet<AuthErrorCode> = new Set<AuthErrorCode>([
  'INVITE_REQUIRED',
  'GOOGLE_CANCELLED',
  'GOOGLE_AUTH_FAILED',
  'INVALID_OAUTH_STATE',
  'AUTH_PROVIDER_UNCONFIGURED',
  'MAGIC_LINK_EXPIRED',
  'MAGIC_LINK_USED',
  'MAGIC_LINK_INVALID',
  'TOKEN_INVALID_OR_EXPIRED',
  'INVITE_EXPIRED',
  'INVITE_REVOKED',
  'INVITE_INVALID',
  'INVITE_INVALID_OR_REVOKED',
  'RATE_LIMITED',
  'EMAIL_SENDER_UNCONFIGURED',
  'EMAIL_RECIPIENT_NOT_ALLOWED',
  'EMAIL_DELIVERY_FAILED',
  'VALIDATION_ERROR',
  'CSRF_ORIGIN_MISMATCH',
  'NETWORK_ERROR',
  'AUTH_ERROR',
]);

export function normalizeAuthProvider(raw: string | null | undefined): AuthProviderKind | null {
  if (!raw) {
    return null;
  }
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'google' || normalized === 'magic_link' || normalized === 'invite') {
    return normalized;
  }
  return null;
}

export function normalizeAuthErrorCode(raw: string | null | undefined): AuthErrorCode {
  if (!raw) {
    return 'AUTH_ERROR';
  }
  const normalized = raw.trim().toUpperCase();
  if (VALID_AUTH_ERROR_CODES.has(normalized as AuthErrorCode)) {
    return normalized as AuthErrorCode;
  }
  return 'AUTH_ERROR';
}

export function resolveAuthFeedback(params: {
  code: string | null | undefined;
  provider?: AuthProviderKind | null;
  hasGoogleProvider?: boolean;
}): AuthFeedback {
  const code = normalizeAuthErrorCode(params.code);
  const provider = params.provider ?? null;
  const hasGoogle = params.hasGoogleProvider ?? false;

  switch (code) {
    case 'INVITE_REQUIRED':
      if (provider === 'google') {
        return {
          code,
          provider,
          tone: 'warning',
          title: 'That Google account isn’t on the family list yet',
          detail:
            'You may have a different email address already invited, or you can open a family invite link first and then sign in with Google.',
          hint: 'Open a family invite link and select Sign in with Google on that invite page to enroll your account as an editor.',
          showSwitchGoogleAccount: hasGoogle,
          showInvitePaste: true,
          focusEmailInput: false,
        };
      }
      return {
        code,
        provider,
        tone: 'warning',
        title: 'That email isn’t on the family list yet',
        detail: 'Try another family email address, or open a family invite link first before signing in.',
        hint: 'If you don’t have a family invite link yet, ask an archive administrator to share one with you.',
        showSwitchGoogleAccount: false,
        showInvitePaste: true,
        focusEmailInput: true,
      };

    case 'GOOGLE_CANCELLED':
      return {
        code,
        provider: provider ?? 'google',
        tone: 'info',
        title: 'Google sign-in was canceled',
        detail: 'You can try Google again or request a one-time sign-in link by email below.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'INVALID_OAUTH_STATE':
      return {
        code,
        provider: provider ?? 'google',
        tone: 'warning',
        title: 'Your sign-in session expired',
        detail:
          'Your sign-in check timed out or cookies were blocked. Select Continue with Google to try again, or use an email sign-in link below.',
        hint: 'Stay in the same browser window and make sure cookies are allowed while signing in.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'GOOGLE_AUTH_FAILED':
      return {
        code,
        provider: provider ?? 'google',
        tone: 'error',
        title: 'We couldn’t complete Google sign-in',
        detail:
          'Google returned a sign-in problem. Try again in a moment, or request a one-time sign-in link by email below.',
        showSwitchGoogleAccount: hasGoogle,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'AUTH_PROVIDER_UNCONFIGURED':
      return {
        code,
        provider: provider ?? 'google',
        tone: 'info',
        title: 'Google sign-in isn’t turned on for this archive',
        detail: 'Enter your invited email address below to get a one-time sign-in link instead.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: true,
      };

    case 'MAGIC_LINK_EXPIRED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'warning',
        title: 'That sign-in link has expired',
        detail: 'Sign-in links work once and last 15 minutes. Enter your email below to get a fresh link.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: true,
      };

    case 'MAGIC_LINK_USED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'warning',
        title: 'That sign-in link was already used',
        detail: 'Sign-in links work once and last 15 minutes. Enter your email below to get a fresh link.',
        hint: hasGoogle
          ? 'Each sign-in link works only once. Open the newest email in your inbox, or select Continue with Google.'
          : 'Each sign-in link works only once. Open the newest email in your inbox after requesting a fresh link.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: true,
      };

    case 'MAGIC_LINK_INVALID':
    case 'TOKEN_INVALID_OR_EXPIRED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'warning',
        title: 'That sign-in link has expired or was already used',
        detail: 'Sign-in links work once and last 15 minutes. Enter your email below to get a fresh one.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: true,
      };

    case 'INVITE_EXPIRED':
      return {
        code,
        provider: provider ?? 'invite',
        tone: 'warning',
        title: 'That family invite link has expired',
        detail:
          'Ask an archive administrator for a fresh invite link, or sign in below if your email is already enrolled.',
        showSwitchGoogleAccount: false,
        showInvitePaste: true,
        focusEmailInput: false,
      };

    case 'INVITE_REVOKED':
      return {
        code,
        provider: provider ?? 'invite',
        tone: 'warning',
        title: 'That family invite link is no longer active',
        detail:
          'An archive administrator turned off this invite link. Ask an archive administrator for a fresh invite link, or sign in below if your email is already enrolled.',
        showSwitchGoogleAccount: false,
        showInvitePaste: true,
        focusEmailInput: false,
      };

    case 'INVITE_INVALID':
    case 'INVITE_INVALID_OR_REVOKED':
      return {
        code,
        provider: provider ?? 'invite',
        tone: 'warning',
        title: 'We didn’t recognize that family invite link',
        detail:
          'The link may be incomplete or no longer active. Ask an archive administrator for a fresh invite link, or sign in below if your email is already enrolled.',
        showSwitchGoogleAccount: false,
        showInvitePaste: true,
        focusEmailInput: false,
      };

    case 'RATE_LIMITED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'warning',
        title: 'Too many sign-in links requested',
        detail:
          'You reached the hourly limit of 10 sign-in links for this email. Check your inbox or spam folder for an active link, or try again in up to an hour.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'EMAIL_SENDER_UNCONFIGURED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'error',
        title: 'Email sign-in isn’t available right now',
        detail: hasGoogle
          ? 'This archive cannot send sign-in emails yet. Use Continue with Google below, or ask an archive administrator for help.'
          : 'This archive cannot send sign-in emails yet. Ask an archive administrator for help.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'EMAIL_RECIPIENT_NOT_ALLOWED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'error',
        title: 'We couldn’t send email to that address',
        detail: hasGoogle
          ? 'This archive cannot deliver sign-in email to that address yet. Try Continue with Google below, or ask an archive administrator for help.'
          : 'This archive cannot deliver sign-in email to that address yet. Ask an archive administrator for help.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'EMAIL_DELIVERY_FAILED':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'error',
        title: 'We couldn’t send your sign-in email',
        detail: hasGoogle
          ? 'The email service had a temporary problem. Wait a moment and try again, or use Continue with Google below.'
          : 'The email service had a temporary problem. Wait a moment and try again.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'VALIDATION_ERROR':
      return {
        code,
        provider: provider ?? 'magic_link',
        tone: 'error',
        title: 'Check your email address',
        detail: 'Enter a valid email address like relative@example.com and try again.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: true,
      };

    case 'CSRF_ORIGIN_MISMATCH':
      return {
        code,
        provider,
        tone: 'warning',
        title: 'Please reload and try again',
        detail: 'Your browser blocked this request for security. Reload this page and try again.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'NETWORK_ERROR':
      return {
        code,
        provider,
        tone: 'error',
        title: 'We couldn’t reach the family archive',
        detail: 'Check your internet connection and try again.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    case 'AUTH_ERROR':
      return {
        code,
        provider,
        tone: 'error',
        title: 'We couldn’t complete sign-in',
        detail: 'Please try again, or ask an archive administrator for help.',
        showSwitchGoogleAccount: false,
        showInvitePaste: false,
        focusEmailInput: false,
      };

    default: {
      const _exhaustive: never = code;
      throw new Error(`Unhandled auth error code: ${String(_exhaustive)}`);
    }
  }
}

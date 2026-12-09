import type { ArchiveDataSource, InvitePreviewResponse } from '@kinloom/core';
import { useEffect, useState } from 'react';
import { getInviteStripDismissKey } from './AuthStatusBanner.js';
import {
  formatInviteExpiryDate,
  parseInviteRoutePath,
  readSafeNextQueryParam,
  sanitizeUiNextPath,
} from './authErrorCopy.js';

export const EXPIRED_INVITE_MESSAGE =
  'This guest invite link has expired. Sign in below if you already have an account, or ask the family member who invited you for a fresh link.';

export function defaultStartGuestPreview(url: string): void {
  window.location.assign(url);
}

export function dismissInviteBannerForGuestPreview(inviteLabel?: string | null): void {
  try {
    window.sessionStorage.setItem(getInviteStripDismissKey(inviteLabel ?? undefined), '1');
  } catch {
    // Ignore restricted sessionStorage environments.
  }
}

export function resolveInviteRouteContext(
  inviteToken?: string,
  inviteNextPath?: string
): { resolvedInviteToken: string | null; resolvedNextPath: string | undefined } {
  const windowInviteRoute =
    inviteToken === undefined && typeof window !== 'undefined'
      ? parseInviteRoutePath(window.location.pathname, window.location.search)
      : null;
  const windowQueryNext =
    inviteNextPath === undefined && !windowInviteRoute && typeof window !== 'undefined'
      ? readSafeNextQueryParam(window.location.search)
      : undefined;
  const resolvedInviteToken = inviteToken ?? windowInviteRoute?.token ?? null;
  const resolvedNextPath =
    inviteNextPath !== undefined
      ? sanitizeUiNextPath(inviteNextPath)
      : windowInviteRoute?.nextPath !== undefined
        ? windowInviteRoute.nextPath
        : windowQueryNext;
  return { resolvedInviteToken, resolvedNextPath };
}

/**
 * Zero-oracle route-class copy for unauthenticated private-archive sign-in gates.
 * Maps a sanitized `?next=` path (or current pathname) strictly to static route-class copy
 * without ever interpolating raw URL slugs or querying archive data while unauthenticated.
 */
export function resolvePrivateGateDestinationCopy(
  rawNextPath: string | null | undefined,
  siteTitle: string
): string | null {
  const safeNext = sanitizeUiNextPath(rawNextPath);
  if (safeNext === '/') {
    return null;
  }
  let pathname: string;
  try {
    pathname = new URL(safeNext, 'https://kinloom.local').pathname;
  } catch {
    return null;
  }
  const normalizedTitle = siteTitle.trim();
  if (pathname.startsWith('/person/')) {
    return normalizedTitle
      ? `Sign in to view this family member's page in ${normalizedTitle}`
      : "Sign in to view this family member's page";
  }
  if (pathname.startsWith('/stories/') || pathname.startsWith('/story/')) {
    return 'Sign in to read this family story';
  }
  if (pathname === '/stories') {
    return 'Sign in to read family stories';
  }
  if (pathname === '/changes' || pathname.startsWith('/changes/')) {
    return 'Sign in to view Recent Changes';
  }
  if (pathname.startsWith('/place/')) {
    return 'Sign in to view this family place';
  }
  if (pathname === '/places') {
    return 'Sign in to explore family places';
  }
  if (pathname === '/tree' || pathname.startsWith('/tree/')) {
    return 'Sign in to explore the family tree';
  }
  if (pathname === '/time' || pathname.startsWith('/time/')) {
    return 'Sign in to explore the family timeline';
  }
  if (pathname === '/map' || pathname.startsWith('/map/')) {
    return 'Sign in to explore the family map';
  }
  if (pathname === '/kinship' || pathname.startsWith('/kinship/')) {
    return 'Sign in to explore family relationships';
  }
  if (pathname === '/evidence' || pathname.startsWith('/evidence/')) {
    return 'Sign in to review family sources and evidence';
  }
  if (pathname === '/admin' || pathname.startsWith('/admin/')) {
    return 'Sign in to open archive administration';
  }
  return null;
}

export function resolveGateLeadCopy(
  isActiveInvite: boolean,
  canSignInWithGoogle: boolean,
  hasMagicLink: boolean
): string {
  if (isActiveInvite) {
    if (canSignInWithGoogle && hasMagicLink) {
      return 'Sign in with Google or your email below for permanent family access — no password needed.';
    }
    if (canSignInWithGoogle) {
      return 'Sign in with your Google account below for permanent family access.';
    }
    return 'Enter your email below to receive a one-click sign-in link for permanent family access.';
  }
  if (canSignInWithGoogle && hasMagicLink) {
    return 'Sign in with an invited family email link or your Google account. No password is needed.';
  }
  if (canSignInWithGoogle) {
    return 'Sign in with your invited Google account to open this family archive.';
  }
  return 'Enter your invited family email address. No password is needed, and we’ll email you a one-click sign-in link.';
}

export function formatGuestPassCaption(isActiveInvite: boolean, expiresAt?: string | null): string {
  const formattedExpiry = isActiveInvite ? formatInviteExpiryDate(expiresAt) : null;
  return formattedExpiry ? `Temporary guest pass — expires ${formattedExpiry}` : 'Temporary guest pass';
}

export interface PrivateGatePresentationInput {
  readonly resolvedInviteToken: string | null;
  readonly inviteLoading: boolean;
  readonly invitePreview: InvitePreviewResponse | null;
  readonly resolvedNextPath: string | undefined;
  readonly fallbackNextPath: string;
  readonly siteTitle: string;
  readonly canSignInWithGoogle: boolean;
  readonly hasMagicLink: boolean;
}

export interface PrivateGatePresentation {
  readonly isActiveInvite: boolean;
  readonly isExpiredInvite: boolean;
  readonly documentTitle: string;
  readonly kicker: string;
  readonly headingText: string;
  readonly headingAriaLabel: string | undefined;
  readonly leadCopy: string;
  readonly guestCaption: string;
}

export function resolvePrivateGatePresentation(input: PrivateGatePresentationInput): PrivateGatePresentation {
  const isActiveInvite = Boolean(
    input.resolvedInviteToken && !input.inviteLoading && input.invitePreview?.status === 'active'
  );
  const isExpiredInvite = Boolean(
    input.resolvedInviteToken &&
      !input.inviteLoading &&
      input.invitePreview &&
      input.invitePreview.status !== 'active'
  );
  const destinationCopy = !isActiveInvite
    ? resolvePrivateGateDestinationCopy(input.resolvedNextPath ?? input.fallbackNextPath, input.siteTitle)
    : null;
  const leadCopy =
    destinationCopy ?? resolveGateLeadCopy(isActiveInvite, input.canSignInWithGoogle, input.hasMagicLink);
  const guestCaption = formatGuestPassCaption(isActiveInvite, input.invitePreview?.expires_at);
  const invitedHeading = `You’ve been invited to ${input.siteTitle}`;

  return {
    isActiveInvite,
    isExpiredInvite,
    documentTitle: isActiveInvite ? 'Invitation' : 'Sign In',
    kicker: isActiveInvite ? 'Family Invitation' : 'Private Family Archive',
    headingText: isActiveInvite ? invitedHeading : input.siteTitle,
    headingAriaLabel: isActiveInvite ? invitedHeading : undefined,
    leadCopy,
    guestCaption,
  };
}

export function buildGuestPreviewUrl(dataSource: ArchiveDataSource, token: string, nextPath: string): string {
  return (
    dataSource.getInviteGuestPreviewUrl?.(token, nextPath) ??
    `/api/auth/invite/${encodeURIComponent(token)}${
      nextPath !== '/' ? `?next=${encodeURIComponent(nextPath)}` : ''
    }`
  );
}

export function useInvitePreview(
  resolvedInviteToken: string | null,
  dataSource: ArchiveDataSource
): { invitePreview: InvitePreviewResponse | null; inviteLoading: boolean } {
  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [inviteLoading, setInviteLoading] = useState<boolean>(Boolean(resolvedInviteToken));

  useEffect(() => {
    if (!resolvedInviteToken) {
      setInvitePreview(null);
      setInviteLoading(false);
      return undefined;
    }
    if (!dataSource.previewInvite) {
      setInvitePreview({ status: 'active', label: null, expires_at: null });
      setInviteLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setInviteLoading(true);
    dataSource
      .previewInvite(resolvedInviteToken, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setInvitePreview(res);
          setInviteLoading(false);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setInvitePreview({ status: 'not_found', label: null, expires_at: null });
          setInviteLoading(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [resolvedInviteToken, dataSource]);

  return { invitePreview, inviteLoading };
}

import type {
  ArchiveDataSource,
  InvitePreviewDestination,
  InvitePreviewDestinationKind,
  InvitePreviewResponse,
} from '@kinloom/core';
import { useCallback, useEffect, useState } from 'react';
import {
  type AuthFeedback,
  formatInviteExpiryDate,
  getCleanNextPath,
  parseInviteRoutePath,
  readSafeNextQueryParam,
  resolveAuthFeedback,
  resolveClientAuthError,
  sanitizeUiNextPath,
  stripAuthErrorParams,
} from './authErrorCopy.js';

export function defaultStartGuestPreview(url: string): void {
  window.location.assign(url);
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

export type PrivateGateDestinationMode = 'signin' | 'invite';

/**
 * Selects the primary guest entry button label from the sanitized destination route.
 */
export function resolveGuestEntryButtonLabel(rawNextPath: string | null | undefined): string {
  const safeNext = sanitizeUiNextPath(rawNextPath);
  return safeNext === '/' ? 'Browse as read-only guest' : 'View shared page as guest';
}

function matchesRoute(pathname: string, base: string): boolean {
  return pathname === base || pathname.startsWith(`${base}/`);
}

const INVITE_PREFIX_COPY: ReadonlyArray<readonly [string, string]> = [
  ['/people', 'A relative shared the family directory with you.'],
  ['/books', 'A relative shared the family book with you.'],
  ['/recipes', 'A relative shared family recipes with you.'],
  ['/podcast', 'A relative shared the family podcast with you.'],
  ['/media', 'A relative shared an archival artifact with you.'],
  ['/changes', 'A relative shared Revision History with you.'],
  ['/tree', 'A relative shared the family tree with you.'],
  ['/time', 'A relative shared a Historical Snapshot with you.'],
  ['/map', 'A relative shared the family map with you.'],
  ['/kinship', 'A relative shared family relationships with you.'],
  ['/evidence', 'A relative shared family sources and evidence with you.'],
];

const SIGNIN_PREFIX_COPY: ReadonlyArray<readonly [string, string]> = [
  ['/people', 'Sign in to explore family members'],
  ['/books', 'Sign in to open the family book'],
  ['/recipes', 'Sign in to explore family recipes'],
  ['/podcast', 'Sign in to listen to the family podcast'],
  ['/media', 'Sign in to view this archival artifact'],
  ['/changes', 'Sign in to view Revision History'],
  ['/tree', 'Sign in to explore the family tree'],
  ['/time', 'Sign in to explore the Historical Snapshot'],
  ['/map', 'Sign in to explore the family map'],
  ['/kinship', 'Sign in to explore family relationships'],
  ['/evidence', 'Sign in to review family sources and evidence'],
  ['/admin', 'Sign in to open archive administration'],
];

/**
 * Zero-oracle route-class copy for unauthenticated private-archive gates and invite landings.
 * Maps a sanitized `?next=` path (or current pathname) strictly to static route-class copy
 * without ever interpolating raw URL slugs or querying archive data while unauthenticated.
 */
export function resolvePrivateGateDestinationCopy(
  rawNextPath: string | null | undefined,
  siteTitle: string,
  mode: PrivateGateDestinationMode = 'signin'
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

  if (mode === 'invite') {
    if (pathname.startsWith('/person/')) {
      return "A relative shared a family member's page with you.";
    }
    if (pathname.startsWith('/stories/') || pathname.startsWith('/story/')) {
      return 'A relative shared a family story with you.';
    }
    if (pathname === '/stories') {
      return 'A relative shared family stories with you.';
    }
    if (pathname.startsWith('/place/')) {
      return 'A relative shared a family place with you.';
    }
    if (pathname === '/places') {
      return 'A relative shared family places with you.';
    }
    if (pathname.startsWith('/recipes/') && pathname !== '/recipes/') {
      return 'A relative shared a family recipe with you.';
    }
    for (const [prefix, copy] of INVITE_PREFIX_COPY) {
      if (matchesRoute(pathname, prefix)) {
        return copy;
      }
    }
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
  if (pathname.startsWith('/place/')) {
    return 'Sign in to view this family place';
  }
  if (pathname === '/places') {
    return 'Sign in to explore family places';
  }
  if (pathname.startsWith('/recipes/') && pathname !== '/recipes/') {
    return 'Sign in to view this family recipe';
  }
  for (const [prefix, copy] of SIGNIN_PREFIX_COPY) {
    if (matchesRoute(pathname, prefix)) {
      return copy;
    }
  }
  return null;
}

export function resolveGateLeadCopy(
  isActiveInvite: boolean,
  canSignInWithGoogle: boolean,
  hasMagicLink: boolean
): string {
  if (isActiveInvite) {
    return 'A relative shared this family archive with you.';
  }
  if (canSignInWithGoogle && hasMagicLink) {
    return 'Sign in with an invited family email link or your Google account. No password is needed.';
  }
  if (canSignInWithGoogle) {
    return 'Sign in with your invited Google account to open this family archive.';
  }
  if (hasMagicLink) {
    return 'Enter your invited family email address. No password is needed, and we’ll send you a one-time sign-in link.';
  }
  return 'This private family archive does not have email or Google sign-in configured yet.';
}

export function resolveInviteSecondarySignInCopy(
  canSignInWithGoogle: boolean,
  hasMagicLink: boolean
): string | null {
  if (canSignInWithGoogle && hasMagicLink) {
    return 'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.';
  }
  if (canSignInWithGoogle) {
    return 'New Google accounts enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.';
  }
  if (hasMagicLink) {
    return 'New emails enroll as permanent editors (keep access even after this invite expires). Existing members keep their current role.';
  }
  return null;
}

const DESTINATION_KIND_LABELS: Readonly<Record<InvitePreviewDestinationKind, string>> = {
  person: 'Family Member',
  place: 'Family Place',
  tree: 'Family Tree',
  map: 'Migration Map',
  kinship: 'Family Relationships',
  stories: 'Family Stories',
  story: 'Family Story',
  recipes: 'Family Recipes',
  recipe: 'Family Recipe',
  book: 'Family Book',
  podcast: 'Family Podcast',
  time: 'Historical Snapshot',
  evidence: 'Archival Evidence',
  places: 'Family Places',
  media: 'Archival Artifact',
};

export interface GateDestinationPreviewDisplay {
  readonly kindLabel: string;
  readonly title: string;
  readonly description?: string | undefined;
  readonly imageUrl?: string | undefined;
}

export interface GateInviteNotice {
  readonly feedback: AuthFeedback;
  readonly canRetry: boolean;
}

export interface GateDisplayState {
  readonly isActiveInvite: boolean;
  readonly inviteNotice: GateInviteNotice | null;
  readonly leadCopy: string;
  readonly secondarySignInCopy: string | null;
  readonly inviterBadgeText: string | null;
  readonly destinationPreview: GateDestinationPreviewDisplay | null;
  readonly guestButtonLabel: string;
  readonly guestCaption: string;
  readonly cardAriaLabel: string;
  readonly kickerText: string;
  readonly headingText: string;
  readonly headingAriaLabel: string | undefined;
}

function formatInviterBadgeText(isActiveInvite: boolean, label?: string | null): string | null {
  if (!isActiveInvite || typeof label !== 'string') {
    return null;
  }
  const trimmed = label.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isSafeRelativeOgImageUrl(url: string): boolean {
  if (!url.startsWith('/og/') || url.includes('\\')) {
    return false;
  }
  const pathOnly = url.split(/[?#]/, 1)[0] ?? '';
  if (pathOnly.includes('//')) {
    return false;
  }
  const segments = pathOnly.slice(1).split('/');
  return !segments.some((segment) => segment === '.' || segment === '..');
}

export function resolveFallbackNextPath(locationPath?: string): string {
  if (locationPath === undefined) {
    return getCleanNextPath();
  }
  try {
    const parsed = new URL(locationPath, 'https://kinloom.local');
    if (parsed.origin !== 'https://kinloom.local') {
      return '/';
    }
    return stripAuthErrorParams(parsed.pathname, parsed.search);
  } catch {
    return '/';
  }
}

export function extractOgPreviewRequest(
  rawPath: string | null | undefined
): { readonly path: string; readonly og: string } | null {
  if (!rawPath) {
    return null;
  }
  const trimmed = rawPath.trim();
  if (!trimmed.startsWith('/') || trimmed.startsWith('//') || trimmed.includes('\\')) {
    return null;
  }
  let parsed: URL;
  try {
    parsed = new URL(trimmed, 'https://kinloom.local');
  } catch {
    return null;
  }
  if (parsed.origin !== 'https://kinloom.local') {
    return null;
  }
  const og = parsed.searchParams.get('og')?.trim() ?? '';
  if (!og) {
    return null;
  }
  parsed.searchParams.delete('og');
  const cleanPath = sanitizeUiNextPath(`${parsed.pathname}${parsed.search}`);
  if (cleanPath === '/') {
    return null;
  }
  return { path: cleanPath, og };
}

export function resolveDestinationPreviewDisplay(
  isActiveInvite: boolean,
  invitePreview: InvitePreviewResponse | null,
  ogDestination?: InvitePreviewDestination | null
): GateDestinationPreviewDisplay | null {
  const destination = isActiveInvite ? invitePreview?.destination : ogDestination;
  if (!destination) {
    return null;
  }
  const title = destination.title.trim();
  if (!title) {
    return null;
  }
  const description = destination.description?.trim() || undefined;
  const rawImageUrl = destination.imageUrl?.trim();
  const imageUrl = rawImageUrl && isSafeRelativeOgImageUrl(rawImageUrl) ? rawImageUrl : undefined;
  return {
    kindLabel: DESTINATION_KIND_LABELS[destination.kind],
    title,
    ...(description ? { description } : {}),
    ...(imageUrl ? { imageUrl } : {}),
  };
}

function resolveInviteNotice(params: {
  readonly resolvedInviteToken: string | null;
  readonly inviteLoading: boolean;
  readonly invitePreview: InvitePreviewResponse | null;
  readonly invitePreviewError: unknown;
  readonly canSignInWithGoogle: boolean;
}): GateInviteNotice | null {
  const { resolvedInviteToken, inviteLoading, invitePreview, invitePreviewError, canSignInWithGoogle } =
    params;
  if (!resolvedInviteToken || inviteLoading) {
    return null;
  }
  if (invitePreviewError !== undefined && invitePreviewError !== null) {
    return {
      feedback: resolveClientAuthError(invitePreviewError, 'invite', canSignInWithGoogle),
      canRetry: true,
    };
  }
  if (!invitePreview || invitePreview.status === 'active') {
    return null;
  }
  const code =
    invitePreview.status === 'expired'
      ? 'INVITE_EXPIRED'
      : invitePreview.status === 'revoked'
        ? 'INVITE_REVOKED'
        : 'INVITE_INVALID';
  return {
    feedback: resolveAuthFeedback({
      code,
      provider: 'invite',
      hasGoogleProvider: canSignInWithGoogle,
    }),
    canRetry: false,
  };
}

export function deriveGateDisplayState(params: {
  readonly resolvedInviteToken: string | null;
  readonly inviteLoading: boolean;
  readonly invitePreview: InvitePreviewResponse | null;
  readonly invitePreviewError?: unknown;
  readonly ogDestination?: InvitePreviewDestination | null | undefined;
  readonly siteTitle: string;
  readonly resolvedNextPath: string | undefined;
  readonly fallbackNextPath: string | undefined;
  readonly canSignInWithGoogle: boolean;
  readonly hasMagicLink: boolean;
}): GateDisplayState {
  const {
    resolvedInviteToken,
    inviteLoading,
    invitePreview,
    invitePreviewError,
    ogDestination,
    siteTitle,
    resolvedNextPath,
    fallbackNextPath,
    canSignInWithGoogle,
    hasMagicLink,
  } = params;
  const isActiveInvite = Boolean(
    resolvedInviteToken &&
      !inviteLoading &&
      (invitePreviewError === undefined || invitePreviewError === null) &&
      invitePreview?.status === 'active'
  );
  const inviteNotice = resolveInviteNotice({
    resolvedInviteToken,
    inviteLoading,
    invitePreview,
    invitePreviewError,
    canSignInWithGoogle,
  });
  const destinationCopy = resolvePrivateGateDestinationCopy(
    resolvedNextPath ?? fallbackNextPath,
    siteTitle,
    isActiveInvite ? 'invite' : 'signin'
  );
  const leadCopy = destinationCopy ?? resolveGateLeadCopy(isActiveInvite, canSignInWithGoogle, hasMagicLink);
  const inviteHeading = `You’ve been invited to ${siteTitle}`;
  return {
    isActiveInvite,
    inviteNotice,
    leadCopy,
    secondarySignInCopy: isActiveInvite
      ? resolveInviteSecondarySignInCopy(canSignInWithGoogle, hasMagicLink)
      : null,
    inviterBadgeText: formatInviterBadgeText(isActiveInvite, invitePreview?.label),
    destinationPreview: resolveDestinationPreviewDisplay(isActiveInvite, invitePreview, ogDestination),
    guestButtonLabel: resolveGuestEntryButtonLabel(resolvedNextPath),
    guestCaption: formatGuestPassCaption(isActiveInvite, invitePreview?.expires_at),
    cardAriaLabel: isActiveInvite ? `Invitation to ${siteTitle}` : `Sign in to ${siteTitle}`,
    kickerText: isActiveInvite ? 'Family Invitation' : 'Private Family Archive',
    headingText: isActiveInvite ? inviteHeading : siteTitle,
    headingAriaLabel: isActiveInvite ? inviteHeading : undefined,
  };
}

export function formatGuestPassCaption(isActiveInvite: boolean, expiresAt?: string | null): string {
  const formattedExpiry = isActiveInvite ? formatInviteExpiryDate(expiresAt) : null;
  return formattedExpiry
    ? `Read-only guest access. This invite link expires ${formattedExpiry} (guest sessions stay signed in for up to 30 days).`
    : 'Read-only guest access. Sessions stay signed in for up to 30 days while this invite stays active.';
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
  dataSource: ArchiveDataSource,
  resolvedNextPath?: string
): {
  invitePreview: InvitePreviewResponse | null;
  invitePreviewError: unknown;
  inviteLoading: boolean;
  retryInvitePreview: () => void;
} {
  const [invitePreview, setInvitePreview] = useState<InvitePreviewResponse | null>(null);
  const [invitePreviewError, setInvitePreviewError] = useState<unknown>(null);
  const [inviteLoading, setInviteLoading] = useState<boolean>(Boolean(resolvedInviteToken));
  const [retryCount, setRetryCount] = useState<number>(0);

  const retryInvitePreview = useCallback(() => {
    setRetryCount((count) => count + 1);
  }, []);

  useEffect(() => {
    void retryCount;
    if (!resolvedInviteToken) {
      setInvitePreview(null);
      setInvitePreviewError(null);
      setInviteLoading(false);
      return undefined;
    }
    if (!dataSource.previewInvite) {
      setInvitePreview({ status: 'active', label: null, expires_at: null, destination: null });
      setInvitePreviewError(null);
      setInviteLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setInviteLoading(true);
    setInvitePreviewError(null);
    const previewOptions =
      resolvedNextPath && resolvedNextPath !== '/'
        ? { next: resolvedNextPath, signal: controller.signal }
        : { signal: controller.signal };
    dataSource
      .previewInvite(resolvedInviteToken, previewOptions)
      .then((res) => {
        if (!controller.signal.aborted) {
          setInvitePreview(res);
          setInvitePreviewError(null);
          setInviteLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setInvitePreview(null);
          setInvitePreviewError(err ?? new Error('Invite preview failed'));
          setInviteLoading(false);
        }
      });
    return () => {
      controller.abort();
    };
  }, [resolvedInviteToken, resolvedNextPath, dataSource, retryCount]);

  return { invitePreview, invitePreviewError, inviteLoading, retryInvitePreview };
}

export function useOgDestinationPreview(
  resolvedInviteToken: string | null,
  rawTargetPath: string | null | undefined,
  dataSource: ArchiveDataSource
): InvitePreviewDestination | null {
  const [ogDestination, setOgDestination] = useState<InvitePreviewDestination | null>(null);
  const ogRequest = resolvedInviteToken ? null : extractOgPreviewRequest(rawTargetPath);
  const targetPath = ogRequest?.path ?? null;
  const ogKey = ogRequest?.og ?? null;

  useEffect(() => {
    if (!targetPath || !ogKey || !dataSource.previewOgDestination) {
      setOgDestination(null);
      return undefined;
    }

    const controller = new AbortController();
    setOgDestination(null);

    dataSource
      .previewOgDestination({ path: targetPath, og: ogKey }, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setOgDestination(res.destination ?? null);
        }
      })
      .catch(() => {
        if (!controller.signal.aborted) {
          setOgDestination(null);
        }
      });

    return () => {
      controller.abort();
    };
  }, [targetPath, ogKey, dataSource]);

  return ogDestination;
}

import type { ArchiveDataSource } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyToClipboard, triggerNativeShare } from '../shareHelpers.js';
import { resolveClientAuthError } from '../wiki/authErrorCopy.js';
import type { ShareEmailNotice } from './ShareEmailComposer.js';

const SHARE_INVITE_FALLBACK_ERROR = 'We couldn’t prepare a private family link right now. Please try again.';

function formatPersonalShareInviteError(err: unknown): string {
  const feedback = resolveClientAuthError(err, 'invite', false);
  if (feedback.code === 'NETWORK_ERROR' || feedback.code === 'CSRF_ORIGIN_MISMATCH') {
    return `${feedback.title}. ${feedback.detail}`;
  }
  return SHARE_INVITE_FALLBACK_ERROR;
}

function normalizeBasePrefix(baseUrl?: string): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/') {
    return '';
  }
  const withLeadingSlash = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  let end = withLeadingSlash.length;
  while (end > 0 && withLeadingSlash.charCodeAt(end - 1) === 47) {
    end -= 1;
  }
  return withLeadingSlash.slice(0, end);
}

export function stripOgQueryParamFromPath(targetPath?: string): string | undefined {
  if (!targetPath?.includes('og=')) {
    return targetPath;
  }
  const parsed = new URL(targetPath, 'https://kinloom.local');
  parsed.searchParams.delete('og');
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

const PREVIEWABLE_STATIC_OG_PATHS = new Set([
  '/tree',
  '/map',
  '/kinship',
  '/stories',
  '/recipes',
  '/books',
  '/podcast',
  '/time',
  '/evidence',
  '/places',
]);

const PREVIEWABLE_SEGMENT_OG_PREFIXES = new Set(['person', 'place', 'stories', 'recipes', 'evidence']);

export function isOgPreviewablePath(targetPath?: string): boolean {
  if (!targetPath?.startsWith('/') || targetPath.startsWith('//') || targetPath.includes('\\')) {
    return false;
  }
  const rawPathOnly = targetPath.split(/[?#]/, 1)[0] ?? '';
  if (rawPathOnly.includes('//')) {
    return false;
  }
  const rawSegments = rawPathOnly.slice(1).split('/');
  if (rawSegments.some((segment) => segment === '.' || segment === '..')) {
    return false;
  }
  const pathname = new URL(targetPath, 'https://kinloom.local').pathname;
  let clean = pathname;
  if (clean.length > 1 && clean.endsWith('/')) {
    clean = clean.slice(0, -1);
  }
  if (PREVIEWABLE_STATIC_OG_PATHS.has(clean)) {
    return true;
  }
  const segments = clean.slice(1).split('/');
  return (
    segments.length === 2 &&
    Boolean(segments[0] && PREVIEWABLE_SEGMENT_OG_PREFIXES.has(segments[0])) &&
    Boolean(segments[1] && segments[1] !== '.' && segments[1] !== '..')
  );
}

export function appendOgPreviewKey(url: string, ogKey: string | null): string {
  if (!ogKey) {
    return url;
  }
  const isAbsolute = /^https?:\/\//i.test(url);
  const parsed = new URL(url, 'https://kinloom.local');
  parsed.searchParams.set('og', ogKey);
  return isAbsolute ? parsed.toString() : `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

export function buildPlainUrl(targetPath?: string, baseUrl?: string): string {
  const basePrefix = normalizeBasePrefix(baseUrl);
  const cleanTarget = stripOgQueryParamFromPath(targetPath);
  if (typeof window === 'undefined') {
    const fallbackPath = cleanTarget?.startsWith('/') ? cleanTarget : '/';
    return `${basePrefix}${fallbackPath}`;
  }
  const origin = window.location.origin;
  if (cleanTarget?.startsWith('/')) {
    return `${origin}${basePrefix}${cleanTarget}`;
  }
  return `${origin}${window.location.pathname}`;
}

export interface UseShareInviteStateParams {
  readonly open: boolean;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly canMintInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly dataSource: ArchiveDataSource;
}

export interface UseShareInviteStateResult {
  readonly plainLinkOnly: boolean;
  readonly inviteShareUrl: string | null;
  readonly loadingInvite: boolean;
  readonly inviteError: string | null;
  readonly ogPreviewKey: string | null;
  readonly ogKeySettled: boolean;
  readonly statusMessage: string | null;
  readonly copiedTarget: 'link' | 'message' | null;
  readonly manualCopyUrl: string | null;
  readonly isSharing: boolean;
  readonly emailComposerOpen: boolean;
  readonly emailRecipient: string;
  readonly emailPersonalNote: string;
  readonly isSendingEmail: boolean;
  readonly emailNotice: ShareEmailNotice | null;
  readonly manualInputRef: React.RefObject<HTMLInputElement | null>;
  readonly loadPersonalInvite: () => Promise<void>;
  readonly selectLinkAccess: (nextPlainOnly: boolean) => void;
  readonly toggleEmailComposer: () => void;
  readonly setEmailRecipient: (value: string) => void;
  readonly setEmailPersonalNote: (value: string) => void;
  readonly handleSendShareEmail: (params: {
    readonly includeInvite: boolean;
    readonly pageTitle?: string | undefined;
    readonly isLiving: boolean;
  }) => Promise<void>;
  readonly handleNativeShare: (params: {
    readonly linkReady: boolean;
    readonly nativeTitle: string;
    readonly messageText: string;
    readonly effectiveUrl: string;
  }) => Promise<void>;
  readonly handleCopy: (
    linkReady: boolean,
    value: string,
    label: string,
    target: 'link' | 'message'
  ) => Promise<void>;
  readonly announceStatus: (message: string | null) => void;
}

export function useShareInviteState({
  open,
  mode,
  targetPath,
  canMintInvite,
  canMintOgPreviewKey,
  dataSource,
}: UseShareInviteStateParams): UseShareInviteStateResult {
  const [plainLinkOnly, setPlainLinkOnly] = useState(false);
  const [inviteShareUrl, setInviteShareUrl] = useState<string | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [ogPreviewKey, setOgPreviewKey] = useState<string | null>(null);
  const [ogKeySettled, setOgKeySettled] = useState(!canMintOgPreviewKey);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'link' | 'message' | null>(null);
  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const [emailComposerOpen, setEmailComposerOpen] = useState(false);
  const [emailRecipient, setEmailRecipient] = useState('');
  const [emailPersonalNote, setEmailPersonalNote] = useState('');
  const [isSendingEmail, setIsSendingEmail] = useState(false);
  const [emailNotice, setEmailNotice] = useState<ShareEmailNotice | null>(null);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);
  const cleanTargetPath = stripOgQueryParamFromPath(targetPath);

  useEffect(() => {
    if (!open || typeof document === 'undefined') {
      return undefined;
    }
    const prevHtmlOverflow = document.documentElement.style.overflow;
    const prevBodyOverflow = document.body.style.overflow;
    document.documentElement.style.overflow = 'hidden';
    document.body.style.overflow = 'hidden';
    return (): void => {
      document.documentElement.style.overflow = prevHtmlOverflow;
      document.body.style.overflow = prevBodyOverflow;
    };
  }, [open]);

  const clearCopiedTimer = useCallback(() => {
    if (copyResetTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copyResetTimerRef.current);
      copyResetTimerRef.current = null;
    }
  }, []);

  const loadPersonalInvite = useCallback(async () => {
    if (!canMintInvite || !dataSource.getOrCreatePersonalShareInvite) {
      return;
    }
    setLoadingInvite(true);
    setInviteError(null);
    try {
      const res = await dataSource.getOrCreatePersonalShareInvite({
        next: mode === 'page' && cleanTargetPath ? cleanTargetPath : '/',
      });
      setInviteShareUrl(res.share_url);
    } catch (err) {
      setInviteError(formatPersonalShareInviteError(err));
    } finally {
      setLoadingInvite(false);
    }
  }, [canMintInvite, cleanTargetPath, dataSource, mode]);

  useEffect(() => {
    if (canMintInvite) {
      void loadPersonalInvite();
    }
  }, [canMintInvite, loadPersonalInvite]);

  useEffect(() => {
    if (!open || !canMintOgPreviewKey || !cleanTargetPath || !dataSource.mintOgPreviewKey) {
      setOgPreviewKey(null);
      setOgKeySettled(true);
      return undefined;
    }
    let cancelled = false;
    const controller = new AbortController();
    setOgKeySettled(false);
    setOgPreviewKey(null);
    void dataSource
      .mintOgPreviewKey({ path: cleanTargetPath }, { signal: controller.signal })
      .then((res) => {
        if (!cancelled) {
          setOgPreviewKey(res.key ?? null);
          setOgKeySettled(true);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setOgPreviewKey(null);
          setOgKeySettled(true);
        }
      });
    return (): void => {
      cancelled = true;
      controller.abort();
    };
  }, [canMintOgPreviewKey, cleanTargetPath, dataSource, open]);

  useEffect(() => {
    return () => {
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  const selectLinkAccess = useCallback((nextPlainOnly: boolean): void => {
    setPlainLinkOnly(nextPlainOnly);
    setCopiedTarget(null);
    setStatusMessage(null);
  }, []);

  const toggleEmailComposer = useCallback((): void => {
    setEmailComposerOpen((prev) => !prev);
    setEmailNotice(null);
  }, []);

  const handleSendShareEmail = useCallback(
    async ({
      includeInvite,
      pageTitle,
      isLiving,
    }: {
      readonly includeInvite: boolean;
      readonly pageTitle?: string | undefined;
      readonly isLiving: boolean;
    }) => {
      if (!dataSource.sendPersonalShareInviteEmail || isSendingEmail) {
        return;
      }
      const trimmedRecipient = emailRecipient.trim();
      if (!trimmedRecipient) {
        return;
      }
      setIsSendingEmail(true);
      setEmailNotice(null);
      try {
        const trimmedNote = emailPersonalNote.trim();
        const safePageTitle = isLiving ? undefined : pageTitle?.trim();
        const res = await dataSource.sendPersonalShareInviteEmail({
          recipient_email: trimmedRecipient,
          ...(trimmedNote ? { personal_note: trimmedNote } : {}),
          next: mode === 'page' && cleanTargetPath ? cleanTargetPath : '/',
          ...(safePageTitle ? { page_title: safePageTitle } : {}),
          include_invite: includeInvite,
        });
        if (res.email_sent) {
          setEmailRecipient('');
          setEmailPersonalNote('');
          setEmailNotice({
            tone: 'success',
            message: `Invite email sent to ${res.recipient_email}.`,
          });
        } else {
          setEmailNotice({
            tone: 'warning',
            message: 'We could not send that email right now. Use Copy Link or Open Email App instead.',
          });
        }
      } catch (err) {
        setEmailNotice({
          tone: 'warning',
          message:
            err instanceof Error && err.message.trim().length > 0
              ? `${err.message} You can still use Copy Link or Open Email App.`
              : 'We could not send that email right now. Use Copy Link or Open Email App instead.',
        });
      } finally {
        setIsSendingEmail(false);
      }
    },
    [cleanTargetPath, dataSource, emailPersonalNote, emailRecipient, isSendingEmail, mode]
  );

  const markCopied = useCallback(
    (target: 'link' | 'message'): void => {
      clearCopiedTimer();
      setCopiedTarget(target);
      if (typeof window !== 'undefined') {
        copyResetTimerRef.current = window.setTimeout(() => {
          copyResetTimerRef.current = null;
          setCopiedTarget(null);
        }, 2200);
      }
    },
    [clearCopiedTimer]
  );

  const handleNativeShare = useCallback(
    async ({
      linkReady,
      nativeTitle,
      messageText,
      effectiveUrl,
    }: {
      readonly linkReady: boolean;
      readonly nativeTitle: string;
      readonly messageText: string;
      readonly effectiveUrl: string;
    }) => {
      if (!linkReady || isSharing) {
        return;
      }
      setIsSharing(true);
      setStatusMessage(null);
      try {
        const outcome = await triggerNativeShare({
          title: nativeTitle,
          text: messageText.replace(`\n${effectiveUrl}`, ''),
          url: effectiveUrl,
        });
        if (outcome === 'shared') {
          setStatusMessage('Shared.');
        } else if (outcome === 'unsupported') {
          const copied = await copyToClipboard(effectiveUrl);
          if (copied) {
            markCopied('link');
            setStatusMessage('Link copied — ready to paste into a text or email.');
          } else {
            setManualCopyUrl(effectiveUrl);
            setStatusMessage('Tap and hold the link below to copy it.');
          }
        }
      } finally {
        setIsSharing(false);
      }
    },
    [isSharing, markCopied]
  );

  const handleCopy = useCallback(
    async (linkReady: boolean, value: string, label: string, target: 'link' | 'message') => {
      if (!linkReady) {
        return;
      }
      const ok = await copyToClipboard(value);
      if (ok) {
        setManualCopyUrl(null);
        markCopied(target);
        setStatusMessage(label);
      } else {
        setCopiedTarget(null);
        setManualCopyUrl(value);
        setStatusMessage('We couldn’t copy automatically. Select and copy the link below.');
        setTimeout(() => {
          manualInputRef.current?.focus();
          manualInputRef.current?.select();
        }, 0);
      }
    },
    [markCopied]
  );

  return {
    plainLinkOnly,
    inviteShareUrl,
    loadingInvite,
    inviteError,
    ogPreviewKey,
    ogKeySettled,
    statusMessage,
    copiedTarget,
    manualCopyUrl,
    isSharing,
    emailComposerOpen,
    emailRecipient,
    emailPersonalNote,
    isSendingEmail,
    emailNotice,
    manualInputRef,
    loadPersonalInvite,
    selectLinkAccess,
    toggleEmailComposer,
    setEmailRecipient,
    setEmailPersonalNote,
    handleSendShareEmail,
    handleNativeShare,
    handleCopy,
    announceStatus: setStatusMessage,
  };
}

import type { ArchiveDataSource } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { copyToClipboard, triggerNativeShare } from '../shareHelpers.js';
import { resolveClientAuthError } from '../wiki/authErrorCopy.js';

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

export function buildPlainUrl(targetPath?: string, baseUrl?: string): string {
  const basePrefix = normalizeBasePrefix(baseUrl);
  if (typeof window === 'undefined') {
    const fallbackPath = targetPath?.startsWith('/') ? targetPath : '/';
    return `${basePrefix}${fallbackPath}`;
  }
  const origin = window.location.origin;
  if (targetPath?.startsWith('/')) {
    return `${origin}${basePrefix}${targetPath}`;
  }
  return `${origin}${window.location.pathname}`;
}

export interface UseShareInviteStateParams {
  readonly open: boolean;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly canMintInvite: boolean;
  readonly dataSource: ArchiveDataSource;
}

export interface UseShareInviteStateResult {
  readonly plainLinkOnly: boolean;
  readonly inviteShareUrl: string | null;
  readonly loadingInvite: boolean;
  readonly inviteError: string | null;
  readonly statusMessage: string | null;
  readonly copiedTarget: 'link' | 'message' | null;
  readonly manualCopyUrl: string | null;
  readonly isSharing: boolean;
  readonly manualInputRef: React.RefObject<HTMLInputElement | null>;
  readonly loadPersonalInvite: () => Promise<void>;
  readonly selectLinkAccess: (nextPlainOnly: boolean) => void;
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
}

export function useShareInviteState({
  open,
  mode,
  targetPath,
  canMintInvite,
  dataSource,
}: UseShareInviteStateParams): UseShareInviteStateResult {
  const [plainLinkOnly, setPlainLinkOnly] = useState(false);
  const [inviteShareUrl, setInviteShareUrl] = useState<string | null>(null);
  const [loadingInvite, setLoadingInvite] = useState(false);
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [copiedTarget, setCopiedTarget] = useState<'link' | 'message' | null>(null);
  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null);
  const [isSharing, setIsSharing] = useState(false);
  const manualInputRef = useRef<HTMLInputElement | null>(null);
  const copyResetTimerRef = useRef<number | null>(null);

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
        next: mode === 'page' && targetPath ? targetPath : '/',
      });
      setInviteShareUrl(res.share_url);
    } catch (err) {
      setInviteError(formatPersonalShareInviteError(err));
    } finally {
      setLoadingInvite(false);
    }
  }, [canMintInvite, dataSource, mode, targetPath]);

  useEffect(() => {
    if (canMintInvite) {
      void loadPersonalInvite();
    }
  }, [canMintInvite, loadPersonalInvite]);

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
    statusMessage,
    copiedTarget,
    manualCopyUrl,
    isSharing,
    manualInputRef,
    loadPersonalInvite,
    selectLinkAccess,
    handleNativeShare,
    handleCopy,
  };
}

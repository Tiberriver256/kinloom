import { buildLightboxDeepLinkPath, type MediaCallout, resolveMediaCalloutKey } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import styles from '../ArchivalLightbox.module.css';
import { SharePageButton } from '../SharePageButton.js';
import { appendOgPreviewKey, buildPlainUrl, isOgPreviewablePath } from '../share/useShareInviteState.js';
import { copyToClipboard, type ShareContentKind } from '../shareHelpers.js';

export interface LightboxShareButtonProps {
  readonly itemId: string;
  readonly calloutKey?: string | null | undefined;
  readonly shareKind?: ShareContentKind | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
  readonly className?: string | undefined;
  readonly testId?: string | undefined;
}

const LightboxShareButtonInner: React.FC<LightboxShareButtonProps> = ({
  itemId,
  calloutKey,
  shareKind,
  pageTitle,
  isLiving = false,
  className,
  testId,
}) => {
  const location = useLocation();
  const targetPath = buildLightboxDeepLinkPath(location.pathname, location.search, itemId, calloutKey);
  return (
    <SharePageButton
      shareKind={shareKind}
      targetPath={targetPath}
      pageTitle={pageTitle}
      isLiving={isLiving}
      portalToBody={false}
      className={className}
      testId={testId}
    />
  );
};

/**
 * Lightbox-scoped Share trigger reusing SharePageButton + ShareInviteModal with the
 * active artifact's `?item=` (and optional `&callout=`) deep-link path.
 */
export const LightboxShareButton: React.FC<LightboxShareButtonProps> = (props) => {
  const archiveData = useOptionalArchiveData();
  const inRouter = useInRouterContext();
  if (!archiveData || !inRouter) {
    return null;
  }
  return <LightboxShareButtonInner {...props} />;
};

export interface CalloutCopyLinkButtonProps {
  readonly itemId: string;
  readonly callout: MediaCallout;
  readonly index: number;
  readonly isLiving?: boolean | undefined;
  readonly onCopied?: ((calloutLabel: string) => void) | undefined;
}

interface CalloutCopyLinkButtonInnerProps extends CalloutCopyLinkButtonProps {
  readonly pathname: string;
  readonly search: string;
}

const CalloutCopyLinkButtonInner: React.FC<CalloutCopyLinkButtonInnerProps> = ({
  itemId,
  callout,
  index,
  isLiving = false,
  pathname,
  search,
  onCopied,
}) => {
  const archiveData = useOptionalArchiveData();
  const [copied, setCopied] = useState(false);
  const [copying, setCopying] = useState(false);
  const resetTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return (): void => {
      if (resetTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(resetTimerRef.current);
      }
    };
  }, []);

  const handleCopy = async (): Promise<void> => {
    if (copying) {
      return;
    }
    setCopying(true);
    try {
      const calloutKey = resolveMediaCalloutKey(callout, index);
      const deepLinkPath = buildLightboxDeepLinkPath(pathname, search, itemId, calloutKey);
      const plainUrl = buildPlainUrl(deepLinkPath, archiveData?.baseUrl);

      let finalUrl = plainUrl;
      const isPrivate = archiveData?.bundle?.meta.build_mode === 'private';
      const isAuthenticated = Boolean(archiveData?.session?.authenticated);
      const mintOgPreviewKey = archiveData?.dataSource.mintOgPreviewKey;
      if (
        isPrivate &&
        isAuthenticated &&
        !isLiving &&
        mintOgPreviewKey &&
        isOgPreviewablePath(deepLinkPath, archiveData?.baseUrl)
      ) {
        try {
          const res = await mintOgPreviewKey({ path: deepLinkPath });
          finalUrl = appendOgPreviewKey(plainUrl, res.key ?? null);
        } catch {
          // Living-linked media or network error: fail closed to plain URL without ?og= key.
          finalUrl = plainUrl;
        }
      }

      const ok = await copyToClipboard(finalUrl);
      if (ok) {
        setCopied(true);
        onCopied?.(callout.label);
        if (typeof window !== 'undefined') {
          if (resetTimerRef.current !== null) {
            window.clearTimeout(resetTimerRef.current);
          }
          resetTimerRef.current = window.setTimeout(() => {
            resetTimerRef.current = null;
            setCopied(false);
          }, 2000);
        }
      }
    } finally {
      setCopying(false);
    }
  };

  return (
    <button
      type="button"
      className={cx(styles, 'archival-lightbox-callout-copy-btn')}
      aria-label={copied ? `Copied link to ${callout.label}` : `Copy link to ${callout.label}`}
      data-testid={`callout-copy-link-${index}`}
      disabled={copying}
      onClick={() => {
        void handleCopy();
      }}
    >
      {copied ? 'Copied' : 'Copy link'}
    </button>
  );
};

const RouterCalloutCopyLinkButton: React.FC<CalloutCopyLinkButtonProps> = (props) => {
  const location = useLocation();
  return <CalloutCopyLinkButtonInner {...props} pathname={location.pathname} search={location.search} />;
};

export const CalloutCopyLinkButton: React.FC<CalloutCopyLinkButtonProps> = (props) => {
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterCalloutCopyLinkButton {...props} />;
  }
  const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const search = typeof window !== 'undefined' ? window.location.search : '';
  return <CalloutCopyLinkButtonInner {...props} pathname={pathname} search={search} />;
};

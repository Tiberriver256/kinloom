import type React from 'react';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import styles from './ShareInviteModal.module.css';
import {
  buildMailtoUrl,
  buildShareCopy,
  buildSmsUrl,
  canUseNativeShare,
  copyToClipboard,
  isCoarsePointerMobile,
  middleTruncateUrl,
  triggerNativeShare,
} from './shareHelpers.js';

export interface ShareInviteModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
}

function buildPlainUrl(targetPath?: string): string {
  if (typeof window === 'undefined') {
    return targetPath ?? '/';
  }
  const origin = window.location.origin;
  const cleanPath = targetPath?.startsWith('/') ? targetPath : window.location.pathname;
  return `${origin}${cleanPath}`;
}

const CheckIcon: React.FC = () => (
  <svg
    width="16"
    height="16"
    viewBox="0 0 16 16"
    fill="none"
    stroke="currentColor"
    strokeWidth="2"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3.2 8.5L6.5 11.8L13 4.8" />
  </svg>
);

export const ShareInviteModal: React.FC<ShareInviteModalProps> = ({
  open,
  onClose,
  mode,
  targetPath,
  pageTitle,
  isLiving = false,
}) => {
  const { siteConfig, bundle, session, capabilities, dataSource } = useArchiveData();
  const titleId = useId();
  const isPrivate = bundle?.meta.build_mode === 'private';
  const canCreate =
    capabilities.canCreateInvites ?? Boolean(session?.authenticated && session.principal_kind === 'user');
  const canMintInvite = Boolean(isPrivate && canCreate && dataSource.getOrCreatePersonalShareInvite);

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

  const sheetRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose,
  });

  const includeInvite = canMintInvite && !plainLinkOnly;
  const plainUrl = buildPlainUrl(mode === 'archive' ? '/' : targetPath);
  const effectiveUrl = includeInvite ? (inviteShareUrl ?? plainUrl) : plainUrl;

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
      setInviteError(
        err instanceof Error && err.message
          ? err.message
          : 'Could not prepare a private family link right now. Please try again.'
      );
    } finally {
      setLoadingInvite(false);
    }
  }, [canMintInvite, dataSource, mode, targetPath]);

  useEffect(() => {
    if (!open) {
      clearCopiedTimer();
      setCopiedTarget(null);
      setStatusMessage(null);
      setManualCopyUrl(null);
      setInviteError(null);
      setPlainLinkOnly(false);
      return;
    }
    if (canMintInvite) {
      void loadPersonalInvite();
    }
  }, [open, canMintInvite, loadPersonalInvite, clearCopiedTimer]);

  useEffect(() => {
    return () => {
      clearCopiedTimer();
    };
  }, [clearCopiedTimer]);

  if (!open) {
    return null;
  }

  const copy = buildShareCopy({
    archiveTitle: siteConfig.site.title,
    mode,
    pageTitle,
    isLiving,
    isPrivate,
    includeInvite,
    url: effectiveUrl,
  });

  const nativeShareAvailable = canUseNativeShare();
  const showSmsFallback = isCoarsePointerMobile() && !nativeShareAvailable;
  const linkReady = !includeInvite || Boolean(inviteShareUrl);

  const markCopied = (target: 'link' | 'message'): void => {
    clearCopiedTimer();
    setCopiedTarget(target);
    if (typeof window !== 'undefined') {
      copyResetTimerRef.current = window.setTimeout(() => {
        copyResetTimerRef.current = null;
        setCopiedTarget(null);
      }, 2200);
    }
  };

  const handleNativeShare = async () => {
    if (!linkReady || isSharing) {
      return;
    }
    setIsSharing(true);
    setStatusMessage(null);
    try {
      const outcome = await triggerNativeShare({
        title: copy.nativeTitle,
        text: copy.messageText.replace(`\n${effectiveUrl}`, ''),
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
  };

  const handleCopy = async (value: string, label: string, target: 'link' | 'message') => {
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
      setStatusMessage('Could not copy automatically. Select and copy the link below.');
      setTimeout(() => {
        manualInputRef.current?.focus();
        manualInputRef.current?.select();
      }, 0);
    }
  };

  const isPreparing = loadingInvite && includeInvite;

  const modalContent = (
    <div className={cx(styles, 'share-backdrop')} data-testid="share-invite-backdrop">
      <button
        type="button"
        className={cx(styles, 'share-backdrop-dismiss')}
        aria-label="Close share dialog"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={sheetRef}
        className={cx(styles, 'share-sheet')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="share-invite-modal"
      >
        <div className={cx(styles, 'share-handle')} aria-hidden="true" />
        <div className={cx(styles, 'share-header')}>
          <h2 id={titleId} className={cx(styles, 'share-title')}>
            {copy.modalTitle}
          </h2>
          <button
            type="button"
            className={cx(styles, 'share-close-btn')}
            aria-label="Close share dialog"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className={cx(styles, 'share-subtitle')}>{copy.modalSubtitle}</p>

        {isPrivate && isLiving && includeInvite && (
          <p className={cx(styles, 'share-privacy-cue')}>
            Includes private details for living family — share only with trusted relatives.
          </p>
        )}

        {canMintInvite && mode === 'page' && (
          <label className={cx(styles, 'share-toggle-row')}>
            <span>
              <strong>They already have an account</strong>
              <span className={cx(styles, 'share-toggle-help')}>
                {plainLinkOnly
                  ? 'Sends a regular link — they’ll sign in as usual.'
                  : 'Includes a private family pass so they can read without signing in.'}
              </span>
            </span>
            <input
              type="checkbox"
              checked={plainLinkOnly}
              onChange={(e) => {
                setPlainLinkOnly(e.target.checked);
                setCopiedTarget(null);
                setStatusMessage(null);
              }}
            />
          </label>
        )}

        {inviteError && includeInvite && (
          <div className={cx(styles, 'share-error')} role="alert">
            {inviteError}
          </div>
        )}

        {!nativeShareAvailable && (
          <div className={cx(styles, 'share-link-strip')} aria-live="polite">
            <span
              className={cx(styles, 'share-link-text')}
              translate={isPreparing ? undefined : 'no'}
              title={isPreparing ? undefined : effectiveUrl}
            >
              {isPreparing ? 'Preparing link…' : middleTruncateUrl(effectiveUrl, 44)}
            </span>
          </div>
        )}

        {manualCopyUrl && (
          <input
            ref={manualInputRef}
            type="text"
            readOnly
            translate="no"
            spellCheck={false}
            value={manualCopyUrl}
            aria-label="Shareable link"
            className={cx(styles, 'share-manual-input')}
            onFocus={(e) => e.currentTarget.select()}
          />
        )}

        <div className={cx(styles, 'share-actions')}>
          {inviteError && includeInvite ? (
            <button
              type="button"
              className={cx(styles, 'share-btn-primary')}
              onClick={() => {
                void loadPersonalInvite();
              }}
            >
              Try Again
            </button>
          ) : nativeShareAvailable ? (
            <>
              <button
                type="button"
                className={cx(styles, 'share-btn-primary')}
                disabled={!linkReady || isSharing}
                aria-busy={loadingInvite}
                data-testid="share-native-cta"
                onClick={() => {
                  void handleNativeShare();
                }}
              >
                {isPreparing ? 'Preparing link…' : 'Send by Text or Email'}
              </button>
              <button
                type="button"
                className={cx(styles, 'share-btn-secondary')}
                disabled={!linkReady}
                data-testid="share-copy-link-btn"
                onClick={() => {
                  void handleCopy(effectiveUrl, 'Link copied — ready to paste into a text or email.', 'link');
                }}
              >
                {copiedTarget === 'link' ? (
                  <>
                    <CheckIcon />
                    <span>Link Copied</span>
                  </>
                ) : (
                  'Copy Link'
                )}
              </button>
            </>
          ) : (
            <>
              <button
                type="button"
                className={cx(styles, 'share-btn-primary')}
                disabled={!linkReady}
                aria-busy={loadingInvite}
                data-testid="share-copy-link-btn"
                onClick={() => {
                  void handleCopy(effectiveUrl, 'Link copied — ready to paste into a text or email.', 'link');
                }}
              >
                {isPreparing ? (
                  'Preparing link…'
                ) : copiedTarget === 'link' ? (
                  <>
                    <CheckIcon />
                    <span>Link Copied</span>
                  </>
                ) : (
                  'Copy Link'
                )}
              </button>
              <div className={cx(styles, 'share-btn-row')}>
                <button
                  type="button"
                  className={cx(styles, 'share-btn-secondary')}
                  disabled={!linkReady}
                  onClick={() => {
                    void handleCopy(
                      copy.messageText,
                      'Invite message copied — paste into email or text.',
                      'message'
                    );
                  }}
                >
                  {copiedTarget === 'message' ? (
                    <>
                      <CheckIcon />
                      <span>Message Copied</span>
                    </>
                  ) : (
                    'Copy Message'
                  )}
                </button>
                <a
                  href={linkReady ? buildMailtoUrl(copy.emailSubject, copy.emailBody) : '#'}
                  className={cx(styles, 'share-btn-secondary')}
                  aria-disabled={!linkReady}
                  onClick={(e) => {
                    if (!linkReady) {
                      e.preventDefault();
                    }
                  }}
                >
                  Open Email App
                </a>
                {showSmsFallback && (
                  <a
                    href={linkReady ? buildSmsUrl(copy.messageText) : '#'}
                    className={cx(styles, 'share-btn-secondary')}
                    aria-disabled={!linkReady}
                  >
                    Send by Text
                  </a>
                )}
              </div>
            </>
          )}
        </div>

        {statusMessage && (
          <p className={cx(styles, 'share-status')} role="status" aria-live="polite">
            {statusMessage}
          </p>
        )}

        {includeInvite && (
          <p className={cx(styles, 'share-meta-note')}>
            Link stays active for 30 days. Site administrators can revoke it anytime.
          </p>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};

import type React from 'react';
import { cx } from '../../lib/cx.js';
import { QrCodeDisclosure } from '../QrCodeDisclosure.js';
import styles from '../ShareInviteModal.module.css';
import { buildMailtoUrl, buildSmsUrl } from '../shareHelpers.js';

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

const CopyButtonContent: React.FC<{
  readonly isPreparing?: boolean;
  readonly isCopied: boolean;
  readonly copiedLabel: string;
  readonly idleLabel: string;
}> = ({ isPreparing = false, isCopied, copiedLabel, idleLabel }) => {
  if (isPreparing) {
    return <>Preparing link…</>;
  }
  if (isCopied) {
    return (
      <>
        <CheckIcon />
        <span>{copiedLabel}</span>
      </>
    );
  }
  return <>{idleLabel}</>;
};

export interface ShareActionsSectionProps {
  readonly hasError: boolean;
  readonly nativeShareAvailable: boolean;
  readonly showSmsFallback: boolean;
  readonly linkReady: boolean;
  readonly isPreparing: boolean;
  readonly isSharing: boolean;
  readonly copiedTarget: 'link' | 'message' | null;
  readonly effectiveUrl: string;
  readonly includeInvite: boolean;
  readonly emailSubject: string;
  readonly emailBody: string;
  readonly messageText: string;
  readonly onRetry: () => void;
  readonly onNativeShare: () => void;
  readonly onCopyLink: () => void;
  readonly onCopyMessage: () => void;
}

const NativeShareActions: React.FC<
  Pick<
    ShareActionsSectionProps,
    | 'linkReady'
    | 'isPreparing'
    | 'isSharing'
    | 'copiedTarget'
    | 'effectiveUrl'
    | 'includeInvite'
    | 'onNativeShare'
    | 'onCopyLink'
  >
> = ({
  linkReady,
  isPreparing,
  isSharing,
  copiedTarget,
  effectiveUrl,
  includeInvite,
  onNativeShare,
  onCopyLink,
}) => (
  <div className={cx(styles, 'share-actions')}>
    <button
      type="button"
      className={cx(styles, 'share-btn-primary')}
      disabled={!linkReady || isSharing}
      aria-busy={isPreparing}
      data-testid="share-native-cta"
      onClick={onNativeShare}
    >
      {isPreparing ? 'Preparing link…' : 'Send by Text or Email'}
    </button>
    <button
      type="button"
      className={cx(styles, `share-btn-secondary ${copiedTarget === 'link' ? 'is-copied' : ''}`)}
      disabled={!linkReady}
      data-testid="share-copy-link-btn"
      onClick={onCopyLink}
    >
      <CopyButtonContent isCopied={copiedTarget === 'link'} copiedLabel="Link Copied" idleLabel="Copy Link" />
    </button>
    <QrCodeDisclosure
      url={effectiveUrl}
      disabled={!linkReady || isPreparing}
      isSensitiveToken={includeInvite}
      ariaLabel={includeInvite ? 'QR code for family invite link' : 'QR code for archive link'}
      downloadFilename={includeInvite ? 'kinloom-invite-qr' : 'kinloom-share-qr'}
      scanHint="Scan with your phone camera to open this link."
    />
  </div>
);

const DesktopShareActions: React.FC<
  Pick<
    ShareActionsSectionProps,
    | 'showSmsFallback'
    | 'linkReady'
    | 'isPreparing'
    | 'copiedTarget'
    | 'effectiveUrl'
    | 'includeInvite'
    | 'emailSubject'
    | 'emailBody'
    | 'messageText'
    | 'onCopyLink'
    | 'onCopyMessage'
  >
> = ({
  showSmsFallback,
  linkReady,
  isPreparing,
  copiedTarget,
  effectiveUrl,
  includeInvite,
  emailSubject,
  emailBody,
  messageText,
  onCopyLink,
  onCopyMessage,
}) => (
  <div className={cx(styles, 'share-actions')}>
    <button
      type="button"
      className={cx(styles, `share-btn-primary ${copiedTarget === 'link' ? 'is-copied' : ''}`)}
      disabled={!linkReady}
      aria-busy={isPreparing}
      data-testid="share-copy-link-btn"
      onClick={onCopyLink}
    >
      <CopyButtonContent
        isPreparing={isPreparing}
        isCopied={copiedTarget === 'link'}
        copiedLabel="Link Copied"
        idleLabel="Copy Link"
      />
    </button>
    <div className={cx(styles, 'share-btn-row')}>
      <button
        type="button"
        className={cx(styles, `share-btn-secondary ${copiedTarget === 'message' ? 'is-copied' : ''}`)}
        disabled={!linkReady}
        onClick={onCopyMessage}
      >
        <CopyButtonContent
          isCopied={copiedTarget === 'message'}
          copiedLabel="Message Copied"
          idleLabel="Copy Message"
        />
      </button>
      <a
        href={linkReady ? buildMailtoUrl(emailSubject, emailBody) : '#'}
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
          href={linkReady ? buildSmsUrl(messageText) : '#'}
          className={cx(styles, 'share-btn-secondary')}
          aria-disabled={!linkReady}
        >
          Send by Text
        </a>
      )}
    </div>
    <QrCodeDisclosure
      url={effectiveUrl}
      disabled={!linkReady || isPreparing}
      isSensitiveToken={includeInvite}
      ariaLabel={includeInvite ? 'QR code for family invite link' : 'QR code for archive link'}
      downloadFilename={includeInvite ? 'kinloom-invite-qr' : 'kinloom-share-qr'}
      scanHint="Scan with your phone camera to open this link."
    />
  </div>
);

export const ShareActionsSection: React.FC<ShareActionsSectionProps> = (props) => {
  if (props.hasError) {
    return (
      <div className={cx(styles, 'share-actions')}>
        <button type="button" className={cx(styles, 'share-btn-primary')} onClick={props.onRetry}>
          Try Again
        </button>
      </div>
    );
  }

  if (props.nativeShareAvailable) {
    return (
      <NativeShareActions
        linkReady={props.linkReady}
        isPreparing={props.isPreparing}
        isSharing={props.isSharing}
        copiedTarget={props.copiedTarget}
        effectiveUrl={props.effectiveUrl}
        includeInvite={props.includeInvite}
        onNativeShare={props.onNativeShare}
        onCopyLink={props.onCopyLink}
      />
    );
  }

  return (
    <DesktopShareActions
      showSmsFallback={props.showSmsFallback}
      linkReady={props.linkReady}
      isPreparing={props.isPreparing}
      copiedTarget={props.copiedTarget}
      effectiveUrl={props.effectiveUrl}
      includeInvite={props.includeInvite}
      emailSubject={props.emailSubject}
      emailBody={props.emailBody}
      messageText={props.messageText}
      onCopyLink={props.onCopyLink}
      onCopyMessage={props.onCopyMessage}
    />
  );
};

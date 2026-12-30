import type React from 'react';
import { useId } from 'react';
import { cx } from '../../lib/cx.js';
import { formatDurationSeconds } from '../../lib/formatDuration.js';
import styles from '../ShareInviteModal.module.css';
import { formatInviteExpiryDate } from '../wiki/authErrorCopy.js';
import { ShareAccessToggle } from './ShareAccessToggle.js';
import { ShareActionsSection } from './ShareActionsSection.js';
import {
  type ShareCardCaptionMode,
  ShareCardPreview,
  type ShareCardPreviewProps,
} from './ShareCardPreview.js';
import type { ShareEmailComposerProps } from './ShareEmailComposer.js';

export interface ShareAudioPreview {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly durationSeconds?: number | null | undefined;
  readonly artworkUrl?: string | null | undefined;
}

export const ShareInviteLinkDetails: React.FC<{
  readonly hasInviteError: boolean;
  readonly inviteError: string | null;
  readonly nativeShareAvailable: boolean;
  readonly isPreparing: boolean;
  readonly effectiveUrl: string;
  readonly linkPreviewText: string;
  readonly manualCopyUrl: string | null;
  readonly manualInputRef: React.RefObject<HTMLInputElement | null>;
}> = ({
  hasInviteError,
  inviteError,
  nativeShareAvailable,
  isPreparing,
  effectiveUrl,
  linkPreviewText,
  manualCopyUrl,
  manualInputRef,
}) => (
  <>
    {hasInviteError && (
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
          {linkPreviewText}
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
  </>
);

export const ShareSubjectPreview: React.FC<{
  readonly isLiving: boolean;
  readonly audioPreview?: ShareAudioPreview | undefined;
  readonly modalSubject?: string | null | undefined;
}> = ({ isLiving, audioPreview, modalSubject }) => {
  if (!isLiving && audioPreview) {
    return (
      <div className={cx(styles, 'share-audio-preview')} data-testid="share-audio-preview">
        <div className={cx(styles, 'share-audio-preview-main')}>
          {audioPreview.artworkUrl && (
            <img
              src={audioPreview.artworkUrl}
              alt=""
              aria-hidden="true"
              className={cx(styles, 'share-audio-preview-art')}
            />
          )}
          <div className={cx(styles, 'share-audio-preview-text')}>
            <p className={cx(styles, 'share-audio-preview-title')}>{audioPreview.title}</p>
            {audioPreview.subtitle && (
              <p className={cx(styles, 'share-audio-preview-subtitle')}>{audioPreview.subtitle}</p>
            )}
          </div>
        </div>
        {audioPreview.durationSeconds != null && audioPreview.durationSeconds > 0 && (
          <span className={cx(styles, 'share-audio-preview-duration')}>
            {formatDurationSeconds(audioPreview.durationSeconds)}
          </span>
        )}
      </div>
    );
  }
  if (!modalSubject) {
    return null;
  }
  return (
    <p className={cx(styles, 'share-subject')} data-testid="share-modal-subject" title={modalSubject}>
      {modalSubject}
    </p>
  );
};

export const ShareTimestampToggleRow: React.FC<{
  readonly timestampSeconds: number;
  readonly includeTimestamp: boolean;
  readonly showPreviewCardHint: boolean;
  readonly onToggle: (checked: boolean) => void;
}> = ({ timestampSeconds, includeTimestamp, showPreviewCardHint, onToggle }) => {
  const timestampToggleId = useId();
  return (
    <div className={cx(styles, 'share-timestamp-row')}>
      <label htmlFor={timestampToggleId} className={cx(styles, 'share-timestamp-label')}>
        <input
          id={timestampToggleId}
          type="checkbox"
          checked={includeTimestamp}
          data-testid="share-audio-timestamp-toggle"
          className={cx(styles, 'share-timestamp-checkbox')}
          onChange={(e) => {
            onToggle(e.currentTarget.checked);
          }}
        />
        <span>Start at current time ({formatDurationSeconds(timestampSeconds) ?? '0:00'})</span>
      </label>
      {showPreviewCardHint && (
        <span className={cx(styles, 'share-preview-card-hint')}>Includes episode preview card</span>
      )}
    </div>
  );
};

export const ShareInviteAccessNotices: React.FC<{
  readonly showAccountRequiredNotice: boolean;
  readonly showPrivacyCue: boolean;
  readonly showAccessToggle: boolean;
  readonly plainLinkOnly: boolean;
  readonly objectPhrase: string;
  readonly onSelectLinkAccess: (plainOnly: boolean) => void;
}> = ({
  showAccountRequiredNotice,
  showPrivacyCue,
  showAccessToggle,
  plainLinkOnly,
  objectPhrase,
  onSelectLinkAccess,
}) => (
  <>
    {showAccountRequiredNotice && (
      <div
        className={cx(styles, 'share-account-notice')}
        role="note"
        data-testid="share-account-required-notice"
      >
        <strong className={cx(styles, 'share-account-notice-title')}>Existing members only</strong>
        Only editors and administrators can create new guest passes. Anyone who opens this link must sign in
        with an existing family account.
      </div>
    )}

    {showPrivacyCue && (
      <p className={cx(styles, 'share-privacy-cue')}>
        Grants access to the full private archive, including living family records. Share only with trusted
        relatives.
      </p>
    )}

    {showAccessToggle && (
      <ShareAccessToggle
        plainLinkOnly={plainLinkOnly}
        objectPhrase={objectPhrase}
        onSelect={onSelectLinkAccess}
      />
    )}
  </>
);

function formatInviteExpiryNote(inviteExpiresAt: string | null): string {
  const formattedExpiry = formatInviteExpiryDate(inviteExpiresAt);
  if (formattedExpiry && inviteExpiresAt) {
    const remainingMs = Date.parse(inviteExpiresAt) - Date.now();
    if (remainingMs > 0) {
      const remainingDays = Math.max(1, Math.ceil(remainingMs / 86_400_000));
      const dayLabel = remainingDays === 1 ? 'day' : 'days';
      return `Active for ${remainingDays} ${dayLabel} (until ${formattedExpiry}, reusable). An archive administrator can turn it off sooner.`;
    }
    return `Active until ${formattedExpiry} (reusable). An archive administrator can turn it off sooner.`;
  }
  return 'Stays active for 7 to 30 days and can be reused until an archive administrator revokes it.';
}

export const ShareInviteModalFooter: React.FC<{
  readonly statusMessage: string | null;
  readonly includeInvite: boolean;
  readonly inviteExpiresAt: string | null;
}> = ({ statusMessage, includeInvite, inviteExpiresAt }) => (
  <>
    {statusMessage && (
      <p className={cx(styles, 'share-status')} role="status" aria-live="polite">
        {statusMessage}
      </p>
    )}

    {includeInvite && (
      <p className={cx(styles, 'share-meta-note')}>{formatInviteExpiryNote(inviteExpiresAt)}</p>
    )}
  </>
);

export interface ShareInviteModalBodyProps {
  readonly titleId: string;
  readonly onClose: () => void;
  readonly modalTitle: string;
  readonly modalSubtitle: string;
  readonly isLiving: boolean;
  readonly audioPreview?: ShareAudioPreview | undefined;
  readonly modalSubject?: string | null | undefined;
  readonly showTimestampToggle: boolean;
  readonly timestampSeconds: number;
  readonly includeTimestamp: boolean;
  readonly showEpisodePreviewCardHint: boolean;
  readonly onToggleTimestamp: (checked: boolean) => void;
  readonly showAccountRequiredNotice: boolean;
  readonly showPrivacyCue: boolean;
  readonly showAccessToggle: boolean;
  readonly plainLinkOnly: boolean;
  readonly objectPhrase: string;
  readonly onSelectLinkAccess: (plainOnly: boolean) => void;
  readonly cardPreviewStatus: ShareCardPreviewProps['status'];
  readonly cardPreviewUrl: string | null;
  readonly cardAltText: string;
  readonly cardCaptionMode: ShareCardCaptionMode;
  readonly onCardImageError: () => void;
  readonly hasInviteError: boolean;
  readonly inviteError: string | null;
  readonly nativeShareAvailable: boolean;
  readonly showSmsFallback: boolean;
  readonly linkReady: boolean;
  readonly isPreparing: boolean;
  readonly effectiveUrl: string;
  readonly linkPreviewText: string;
  readonly manualCopyUrl: string | null;
  readonly manualInputRef: React.RefObject<HTMLInputElement | null>;
  readonly isSharing: boolean;
  readonly copiedTarget: 'link' | 'message' | null;
  readonly includeInvite: boolean;
  readonly emailSubject: string;
  readonly emailBody: string;
  readonly messageText: string;
  readonly canSaveCardImage: boolean;
  readonly canShareCardImage: boolean;
  readonly isSharingCardImage: boolean;
  readonly emailComposer?: ShareEmailComposerProps | undefined;
  readonly onRetry: () => void;
  readonly onNativeShare: () => void;
  readonly onCopyLink: () => void;
  readonly onCopyMessage: () => void;
  readonly onSaveCardImage: () => void;
  readonly onShareCardImage: () => void;
  readonly statusMessage: string | null;
  readonly inviteExpiresAt: string | null;
}

export const ShareInviteModalBody: React.FC<ShareInviteModalBodyProps> = ({
  titleId,
  onClose,
  modalTitle,
  modalSubtitle,
  isLiving,
  audioPreview,
  modalSubject,
  showTimestampToggle,
  timestampSeconds,
  includeTimestamp,
  showEpisodePreviewCardHint,
  onToggleTimestamp,
  showAccountRequiredNotice,
  showPrivacyCue,
  showAccessToggle,
  plainLinkOnly,
  objectPhrase,
  onSelectLinkAccess,
  cardPreviewStatus,
  cardPreviewUrl,
  cardAltText,
  cardCaptionMode,
  onCardImageError,
  hasInviteError,
  inviteError,
  nativeShareAvailable,
  showSmsFallback,
  linkReady,
  isPreparing,
  effectiveUrl,
  linkPreviewText,
  manualCopyUrl,
  manualInputRef,
  isSharing,
  copiedTarget,
  includeInvite,
  emailSubject,
  emailBody,
  messageText,
  canSaveCardImage,
  canShareCardImage,
  isSharingCardImage,
  emailComposer,
  onRetry,
  onNativeShare,
  onCopyLink,
  onCopyMessage,
  onSaveCardImage,
  onShareCardImage,
  statusMessage,
  inviteExpiresAt,
}) => (
  <>
    <div className={cx(styles, 'share-handle')} aria-hidden="true" />
    <div className={cx(styles, 'share-header')}>
      <h2 id={titleId} className={cx(styles, 'share-title')}>
        {modalTitle}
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

    {modalSubtitle && <p className={cx(styles, 'share-subtitle')}>{modalSubtitle}</p>}

    <ShareSubjectPreview isLiving={isLiving} audioPreview={audioPreview} modalSubject={modalSubject} />

    {showTimestampToggle && (
      <ShareTimestampToggleRow
        timestampSeconds={timestampSeconds}
        includeTimestamp={includeTimestamp}
        showPreviewCardHint={showEpisodePreviewCardHint}
        onToggle={onToggleTimestamp}
      />
    )}

    <ShareInviteAccessNotices
      showAccountRequiredNotice={showAccountRequiredNotice}
      showPrivacyCue={showPrivacyCue}
      showAccessToggle={showAccessToggle}
      plainLinkOnly={plainLinkOnly}
      objectPhrase={objectPhrase}
      onSelectLinkAccess={onSelectLinkAccess}
    />

    <ShareCardPreview
      status={cardPreviewStatus}
      previewUrl={cardPreviewUrl}
      altText={cardAltText}
      captionMode={cardCaptionMode}
      onImageError={onCardImageError}
    />

    <ShareInviteLinkDetails
      hasInviteError={hasInviteError}
      inviteError={inviteError}
      nativeShareAvailable={nativeShareAvailable}
      isPreparing={isPreparing}
      effectiveUrl={effectiveUrl}
      linkPreviewText={linkPreviewText}
      manualCopyUrl={manualCopyUrl}
      manualInputRef={manualInputRef}
    />

    <ShareActionsSection
      hasError={hasInviteError}
      nativeShareAvailable={nativeShareAvailable}
      showSmsFallback={showSmsFallback}
      linkReady={linkReady}
      isPreparing={isPreparing}
      isSharing={isSharing}
      copiedTarget={copiedTarget}
      effectiveUrl={effectiveUrl}
      includeInvite={includeInvite}
      emailSubject={emailSubject}
      emailBody={emailBody}
      messageText={messageText}
      canSaveCardImage={canSaveCardImage}
      canShareCardImage={canShareCardImage}
      isSharingCardImage={isSharingCardImage}
      emailComposer={emailComposer}
      onRetry={onRetry}
      onNativeShare={onNativeShare}
      onCopyLink={onCopyLink}
      onCopyMessage={onCopyMessage}
      onSaveCardImage={onSaveCardImage}
      onShareCardImage={onShareCardImage}
    />

    <ShareInviteModalFooter
      statusMessage={statusMessage}
      includeInvite={includeInvite}
      inviteExpiresAt={inviteExpiresAt}
    />
  </>
);

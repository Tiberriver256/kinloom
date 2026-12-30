import { isAudioEpisodeOgRoutePath } from '@kinloom/core';
import type React from 'react';
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { formatDurationSeconds } from '../lib/formatDuration.js';
import styles from './ShareInviteModal.module.css';
import {
  buildOgCardAltText,
  buildOgCardDownloadFilename,
  hasPrerenderedStaticOgSignal,
  resolveOgCardImagePath,
} from './share/ogCardHelpers.js';
import { ShareAccessToggle } from './share/ShareAccessToggle.js';
import { ShareActionsSection } from './share/ShareActionsSection.js';
import { type ShareCardCaptionMode, ShareCardPreview } from './share/ShareCardPreview.js';
import type { ShareEmailComposerProps } from './share/ShareEmailComposer.js';
import { useShareCardActions, useShareCardPreview } from './share/useShareCardPreview.js';
import {
  appendOgPreviewKey,
  buildPlainUrl,
  isOgPreviewablePath,
  useShareInviteState,
} from './share/useShareInviteState.js';
import {
  applyAudioTimestampToggle,
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  middleTruncateUrl,
  parseAudioTimestampFromPath,
  type ShareContentKind,
} from './shareHelpers.js';
import { formatInviteExpiryDate } from './wiki/authErrorCopy.js';

export interface ShareAudioPreview {
  readonly title: string;
  readonly subtitle?: string | undefined;
  readonly durationSeconds?: number | null | undefined;
  readonly artworkUrl?: string | null | undefined;
}

export interface ShareInviteModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly mode: 'archive' | 'page';
  readonly shareKind?: ShareContentKind | undefined;
  readonly targetPath?: string | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
  readonly portalToBody?: boolean | undefined;
  readonly audioPreview?: ShareAudioPreview | undefined;
}

function deriveShareModalFlags(params: {
  readonly isPrivate: boolean;
  readonly isLiving: boolean;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly canMintInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly plainLinkOnly: boolean;
  readonly inviteShareUrl: string | null;
  readonly loadingInvite: boolean;
  readonly inviteError: string | null;
  readonly ogPreviewKey: string | null;
  readonly ogKeySettled: boolean;
}) {
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const plainUrl = buildPlainUrl(params.mode === 'archive' ? '/' : params.targetPath, params.baseUrl);
  const directUrl = appendOgPreviewKey(plainUrl, params.ogPreviewKey);
  const effectiveUrl = includeInvite ? (params.inviteShareUrl ?? directUrl) : directUrl;
  const urlPreviewMaxChars = typeof window !== 'undefined' && window.innerWidth < 480 ? 32 : 44;
  const nativeShareAvailable = canUseNativeShare();
  const showSmsFallback = isCoarsePointerMobile() && !nativeShareAvailable;
  const isPreparingInvite =
    includeInvite && (params.loadingInvite || (!params.inviteShareUrl && !params.inviteError));
  const isPreparingDirect = !includeInvite && params.canMintOgPreviewKey && !params.ogKeySettled;
  const linkReady = includeInvite ? Boolean(params.inviteShareUrl) : !isPreparingDirect;
  const isPreparing = isPreparingInvite || isPreparingDirect;
  const hasInviteError = Boolean(params.inviteError && includeInvite);
  const showPrivacyCue = params.isPrivate && includeInvite;
  const showAccountRequiredNotice = params.isPrivate && !params.canMintInvite;
  const showAccessToggle = params.canMintInvite && params.mode === 'page';
  const linkPreviewText = isPreparing
    ? 'Preparing link…'
    : middleTruncateUrl(effectiveUrl, urlPreviewMaxChars);
  return {
    includeInvite,
    effectiveUrl,
    nativeShareAvailable,
    showSmsFallback,
    linkReady,
    isPreparing,
    hasInviteError,
    showPrivacyCue,
    showAccountRequiredNotice,
    showAccessToggle,
    linkPreviewText,
  };
}

const ShareInviteLinkDetails: React.FC<{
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

function deriveShareInviteCapabilities(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly isLiving: boolean;
  readonly buildMode?: string | undefined;
  readonly session?:
    | { readonly authenticated?: boolean; readonly principal_kind?: string; readonly role?: string }
    | null
    | undefined;
  readonly canCreateInvites?: boolean | undefined;
  readonly emailConfigured: boolean;
  readonly hasGetOrCreatePersonalShareInvite: boolean;
  readonly hasMintOgPreviewKey: boolean;
  readonly hasSendPersonalShareInviteEmail: boolean;
}): {
  readonly isPrivate: boolean;
  readonly effectiveTargetPath: string | undefined;
  readonly canMintInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly canSendShareEmail: boolean;
} {
  const isPrivate = params.buildMode === 'private';
  const effectiveTargetPath =
    params.mode === 'page'
      ? (params.targetPath ??
        (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : undefined))
      : undefined;
  const canCreate =
    params.canCreateInvites ??
    Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const canMintInvite = Boolean(isPrivate && canCreate && params.hasGetOrCreatePersonalShareInvite);
  const canMintOgPreviewKey = Boolean(
    isPrivate &&
      !params.isLiving &&
      params.mode === 'page' &&
      params.session?.authenticated &&
      params.hasMintOgPreviewKey &&
      isOgPreviewablePath(effectiveTargetPath, params.baseUrl)
  );
  const canSendShareEmail = Boolean(
    params.emailConfigured &&
      params.session?.authenticated &&
      params.session.principal_kind === 'user' &&
      (params.session.role === 'admin' || params.session.role === 'editor') &&
      params.hasSendPersonalShareInviteEmail
  );
  return { isPrivate, effectiveTargetPath, canMintInvite, canMintOgPreviewKey, canSendShareEmail };
}

function resolvePreviewCardMode(params: {
  readonly mode: 'archive' | 'page';
  readonly isPrivate: boolean;
  readonly canMintInvite: boolean;
  readonly plainLinkOnly: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}): 'archive' | 'page' {
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const recipientReceivesSiteCard =
    params.isPrivate &&
    !includeInvite &&
    (!params.canMintOgPreviewKey || (params.ogKeySettled && !params.ogPreviewKey));
  return recipientReceivesSiteCard ? 'archive' : params.mode;
}

function resolvePreviewCaptionMode(params: {
  readonly mode: 'archive' | 'page';
  readonly isLiving: boolean;
  readonly isPrivate: boolean;
  readonly includeInvite: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}): ShareCardCaptionMode {
  if (params.isLiving) {
    return 'living';
  }
  if (params.isPrivate && params.includeInvite) {
    return 'private-invite';
  }
  if (
    params.isPrivate &&
    !params.includeInvite &&
    params.mode === 'page' &&
    (!params.canMintOgPreviewKey || (params.ogKeySettled && !params.ogPreviewKey))
  ) {
    return 'private-generic';
  }
  return 'default';
}

function resolveAudioTimestampTarget(
  mode: 'archive' | 'page',
  targetPath: string | undefined,
  includeTimestamp: boolean
): {
  readonly showTimestampToggle: boolean;
  readonly timestampSeconds: number;
  readonly toggledTargetPath: string | undefined;
} {
  const rawTargetPath =
    mode === 'page'
      ? (targetPath ??
        (typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : undefined))
      : undefined;
  const audioTimestampInfo = parseAudioTimestampFromPath(rawTargetPath);
  const showTimestampToggle =
    mode === 'page' && audioTimestampInfo.hasAudio && audioTimestampInfo.timestampSeconds > 0;
  const toggledTargetPath = showTimestampToggle
    ? applyAudioTimestampToggle(rawTargetPath, includeTimestamp)
    : rawTargetPath;
  return {
    showTimestampToggle,
    timestampSeconds: audioTimestampInfo.timestampSeconds,
    toggledTargetPath,
  };
}

const ShareSubjectPreview: React.FC<{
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

const ShareTimestampToggleRow: React.FC<{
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

const ShareInviteAccessNotices: React.FC<{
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

const ShareInviteModalFooter: React.FC<{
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

function buildShareEmailComposerProps(params: {
  readonly canSendShareEmail: boolean;
  readonly state: ReturnType<typeof useShareInviteState>;
  readonly linkReady: boolean;
  readonly isPreparing: boolean;
  readonly includeInvite: boolean;
  readonly nativeShareAvailable: boolean;
  readonly pageTitle?: string | undefined;
  readonly isLiving: boolean;
}): ShareEmailComposerProps | undefined {
  if (!params.canSendShareEmail) {
    return undefined;
  }
  return {
    open: params.state.emailComposerOpen,
    includeInvite: params.includeInvite,
    recipientEmail: params.state.emailRecipient,
    personalNote: params.state.emailPersonalNote,
    isSending: params.state.isSendingEmail,
    disabled: !params.linkReady || params.isPreparing,
    notice: params.state.emailNotice,
    onToggle: params.state.toggleEmailComposer,
    onRecipientEmailChange: params.state.setEmailRecipient,
    onPersonalNoteChange: params.state.setEmailPersonalNote,
    onSubmit: () => {
      void params.state.handleSendShareEmail({
        includeInvite: params.includeInvite,
        nativeShareAvailable: params.nativeShareAvailable,
        pageTitle: params.pageTitle,
        isLiving: params.isLiving,
      });
    },
  };
}

function deriveShareCardMetadata(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dynamicOg?: boolean | undefined;
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving: boolean;
  readonly isPrivate: boolean;
  readonly canMintInvite: boolean;
  readonly plainLinkOnly: boolean;
  readonly canMintOgPreviewKey: boolean;
  readonly ogKeySettled: boolean;
  readonly ogPreviewKey: string | null;
}) {
  const previewCardMode = resolvePreviewCardMode({
    mode: params.mode,
    isPrivate: params.isPrivate,
    canMintInvite: params.canMintInvite,
    plainLinkOnly: params.plainLinkOnly,
    canMintOgPreviewKey: params.canMintOgPreviewKey,
    ogKeySettled: params.ogKeySettled,
    ogPreviewKey: params.ogPreviewKey,
  });
  const prerenderedStaticOg = hasPrerenderedStaticOgSignal();
  const ogImagePath = resolveOgCardImagePath({
    mode: previewCardMode,
    targetPath: params.targetPath,
    baseUrl: params.baseUrl,
    dynamicOg: params.dynamicOg,
    prerenderedStaticOg,
    isLiving: params.isLiving,
  });
  const showEpisodePreviewCardHint = Boolean(
    !params.isLiving &&
      (params.canMintOgPreviewKey ||
        (Boolean(params.dynamicOg) &&
          ogImagePath !== null &&
          isAudioEpisodeOgRoutePath(params.targetPath, params.baseUrl)))
  );
  const downloadFilename = buildOgCardDownloadFilename({
    mode: previewCardMode,
    pageTitle: params.pageTitle,
    archiveTitle: params.archiveTitle,
    isLiving: params.isLiving,
  });
  const altText = buildOgCardAltText({
    mode: previewCardMode,
    pageTitle: params.pageTitle,
    archiveTitle: params.archiveTitle,
    isLiving: params.isLiving,
  });
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const captionMode = resolvePreviewCaptionMode({
    mode: params.mode,
    isLiving: params.isLiving,
    isPrivate: params.isPrivate,
    includeInvite,
    canMintOgPreviewKey: params.canMintOgPreviewKey,
    ogKeySettled: params.ogKeySettled,
    ogPreviewKey: params.ogPreviewKey,
  });
  const copyMessageFeedback = includeInvite ? 'Invite message copied.' : 'Message copied.';
  return {
    ogImagePath,
    showEpisodePreviewCardHint,
    downloadFilename,
    altText,
    captionMode,
    copyMessageFeedback,
  };
}

const ShareInviteModalContent: React.FC<ShareInviteModalProps> = ({
  open,
  onClose,
  mode,
  shareKind,
  targetPath,
  pageTitle,
  isLiving = false,
  portalToBody = true,
  audioPreview,
}) => {
  const { siteConfig, baseUrl, bundle, session, capabilities, authProviders, dataSource } = useArchiveData();
  const titleId = useId();
  const [includeTimestamp, setIncludeTimestamp] = useState(true);
  const { showTimestampToggle, timestampSeconds, toggledTargetPath } = resolveAudioTimestampTarget(
    mode,
    targetPath,
    includeTimestamp
  );

  const { isPrivate, effectiveTargetPath, canMintInvite, canMintOgPreviewKey, canSendShareEmail } =
    deriveShareInviteCapabilities({
      mode,
      targetPath: toggledTargetPath,
      baseUrl,
      isLiving,
      buildMode: bundle?.meta.build_mode,
      session,
      canCreateInvites: capabilities.canCreateInvites,
      emailConfigured: capabilities.canSendEmail ?? authProviders.magicLink,
      hasGetOrCreatePersonalShareInvite: Boolean(dataSource.getOrCreatePersonalShareInvite),
      hasMintOgPreviewKey: Boolean(dataSource.mintOgPreviewKey),
      hasSendPersonalShareInviteEmail: Boolean(dataSource.sendPersonalShareInviteEmail),
    });

  const sheetRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });
  const state = useShareInviteState({
    open,
    mode,
    targetPath: effectiveTargetPath,
    canMintInvite,
    canMintOgPreviewKey,
    dataSource,
  });

  const cardMeta = deriveShareCardMetadata({
    mode,
    targetPath: effectiveTargetPath,
    baseUrl,
    dynamicOg: siteConfig.brand?.dynamicOg,
    pageTitle,
    archiveTitle: siteConfig.site.title,
    isLiving,
    isPrivate,
    canMintInvite,
    plainLinkOnly: state.plainLinkOnly,
    canMintOgPreviewKey,
    ogKeySettled: state.ogKeySettled,
    ogPreviewKey: state.ogPreviewKey,
  });
  const cardPreview = useShareCardPreview({ open, ogImagePath: cardMeta.ogImagePath });

  const vm = deriveShareModalFlags({
    isPrivate,
    isLiving,
    mode,
    targetPath: effectiveTargetPath,
    baseUrl,
    canMintInvite,
    canMintOgPreviewKey,
    plainLinkOnly: state.plainLinkOnly,
    inviteShareUrl: state.inviteShareUrl,
    loadingInvite: state.loadingInvite,
    inviteError: state.inviteError,
    ogPreviewKey: state.ogPreviewKey,
    ogKeySettled: state.ogKeySettled,
  });

  const copy = buildShareCopy({
    archiveTitle: siteConfig.site.title,
    mode,
    kind: shareKind,
    pageTitle,
    isLiving,
    isPrivate,
    includeInvite: vm.includeInvite,
    hasAccessDetails: vm.showAccessToggle || vm.showAccountRequiredNotice,
    url: vm.effectiveUrl,
  });

  const cardActions = useShareCardActions({
    cardPreview,
    filename: cardMeta.downloadFilename,
    nativeTitle: copy.nativeTitle,
    announceStatus: state.announceStatus,
  });

  const emailComposer = buildShareEmailComposerProps({
    canSendShareEmail,
    state,
    linkReady: vm.linkReady,
    isPreparing: vm.isPreparing,
    includeInvite: vm.includeInvite,
    nativeShareAvailable: vm.nativeShareAvailable,
    pageTitle,
    isLiving,
  });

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

        {copy.modalSubtitle && <p className={cx(styles, 'share-subtitle')}>{copy.modalSubtitle}</p>}

        <ShareSubjectPreview
          isLiving={isLiving}
          audioPreview={audioPreview}
          modalSubject={copy.modalSubject}
        />

        {showTimestampToggle && (
          <ShareTimestampToggleRow
            timestampSeconds={timestampSeconds}
            includeTimestamp={includeTimestamp}
            showPreviewCardHint={cardMeta.showEpisodePreviewCardHint}
            onToggle={setIncludeTimestamp}
          />
        )}

        <ShareInviteAccessNotices
          showAccountRequiredNotice={vm.showAccountRequiredNotice}
          showPrivacyCue={vm.showPrivacyCue}
          showAccessToggle={vm.showAccessToggle}
          plainLinkOnly={state.plainLinkOnly}
          objectPhrase={copy.objectPhrase}
          onSelectLinkAccess={state.selectLinkAccess}
        />

        <ShareCardPreview
          status={cardPreview.status}
          previewUrl={cardPreview.previewUrl}
          altText={cardMeta.altText}
          captionMode={cardMeta.captionMode}
          onImageError={cardPreview.markError}
        />

        <ShareInviteLinkDetails
          hasInviteError={vm.hasInviteError}
          inviteError={state.inviteError}
          nativeShareAvailable={vm.nativeShareAvailable}
          isPreparing={vm.isPreparing}
          effectiveUrl={vm.effectiveUrl}
          linkPreviewText={vm.linkPreviewText}
          manualCopyUrl={state.manualCopyUrl}
          manualInputRef={state.manualInputRef}
        />

        <ShareActionsSection
          hasError={vm.hasInviteError}
          nativeShareAvailable={vm.nativeShareAvailable}
          showSmsFallback={vm.showSmsFallback}
          linkReady={vm.linkReady}
          isPreparing={vm.isPreparing}
          isSharing={state.isSharing}
          copiedTarget={state.copiedTarget}
          effectiveUrl={vm.effectiveUrl}
          includeInvite={vm.includeInvite}
          emailSubject={copy.emailSubject}
          emailBody={copy.emailBody}
          messageText={copy.messageText}
          canSaveCardImage={cardActions.canSaveCardImage}
          canShareCardImage={cardActions.canShareCardImage}
          isSharingCardImage={cardActions.isSharingCardImage}
          emailComposer={emailComposer}
          onRetry={() => {
            void state.loadPersonalInvite();
          }}
          onNativeShare={() => {
            void state.handleNativeShare({
              linkReady: vm.linkReady,
              nativeTitle: copy.nativeTitle,
              messageText: copy.messageText,
              effectiveUrl: vm.effectiveUrl,
            });
          }}
          onCopyLink={() => {
            void state.handleCopy(vm.linkReady, vm.effectiveUrl, 'Link copied.', 'link');
          }}
          onCopyMessage={() => {
            void state.handleCopy(vm.linkReady, copy.messageText, cardMeta.copyMessageFeedback, 'message');
          }}
          onSaveCardImage={cardActions.handleSaveCardImage}
          onShareCardImage={cardActions.handleShareCardImage}
        />

        <ShareInviteModalFooter
          statusMessage={state.statusMessage}
          includeInvite={vm.includeInvite}
          inviteExpiresAt={state.inviteExpiresAt}
        />
      </div>
    </div>
  );

  return portalToBody && typeof document !== 'undefined'
    ? createPortal(modalContent, document.body)
    : modalContent;
};

export const ShareInviteModal: React.FC<ShareInviteModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <ShareInviteModalContent {...props} />;
};

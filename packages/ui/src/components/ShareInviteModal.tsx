import type React from 'react';
import { useId, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import styles from './ShareInviteModal.module.css';
import { hasPrerenderedStaticOgSignal } from './share/ogCardHelpers.js';
import { type ShareAudioPreview, ShareInviteModalBody } from './share/ShareInviteSections.js';
import {
  buildShareEmailComposerProps,
  deriveShareCardMetadata,
  deriveShareInviteCapabilities,
  deriveShareModalFlags,
  resolveAudioTimestampTarget,
} from './share/shareInviteViewModel.js';
import { useShareCardActions, useShareCardPreview } from './share/useShareCardPreview.js';
import { useShareInviteState } from './share/useShareInviteState.js';
import {
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  type ShareContentKind,
} from './shareHelpers.js';

export type { ShareAudioPreview };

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

  const currentLocation =
    typeof window !== 'undefined'
      ? { origin: window.location.origin, pathname: window.location.pathname }
      : null;
  const currentPathWithSearch =
    typeof window !== 'undefined' ? `${window.location.pathname}${window.location.search}` : undefined;
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : undefined;
  const nativeShareAvailable = canUseNativeShare();
  const coarsePointerMobile = isCoarsePointerMobile();
  const prerenderedStaticOg = hasPrerenderedStaticOgSignal();

  const { showTimestampToggle, timestampSeconds, toggledTargetPath } = resolveAudioTimestampTarget(
    mode,
    targetPath,
    includeTimestamp,
    currentPathWithSearch
  );

  const { isPrivate, effectiveTargetPath, canMintInvite, canMintOgPreviewKey, canSendShareEmail } =
    deriveShareInviteCapabilities({
      mode,
      targetPath: toggledTargetPath,
      currentPathWithSearch,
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
    prerenderedStaticOg,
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
    viewportWidth,
    nativeShareAvailable,
    isCoarsePointerMobile: coarsePointerMobile,
    location: currentLocation,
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
        <ShareInviteModalBody
          titleId={titleId}
          onClose={onClose}
          modalTitle={copy.modalTitle}
          modalSubtitle={copy.modalSubtitle}
          isLiving={isLiving}
          audioPreview={audioPreview}
          modalSubject={copy.modalSubject}
          showTimestampToggle={showTimestampToggle}
          timestampSeconds={timestampSeconds}
          includeTimestamp={includeTimestamp}
          showEpisodePreviewCardHint={cardMeta.showEpisodePreviewCardHint}
          onToggleTimestamp={setIncludeTimestamp}
          showAccountRequiredNotice={vm.showAccountRequiredNotice}
          showPrivacyCue={vm.showPrivacyCue}
          showAccessToggle={vm.showAccessToggle}
          plainLinkOnly={state.plainLinkOnly}
          objectPhrase={copy.objectPhrase}
          onSelectLinkAccess={state.selectLinkAccess}
          cardPreviewStatus={cardPreview.status}
          cardPreviewUrl={cardPreview.previewUrl}
          cardAltText={cardMeta.altText}
          cardCaptionMode={cardMeta.captionMode}
          onCardImageError={cardPreview.markError}
          hasInviteError={vm.hasInviteError}
          inviteError={state.inviteError}
          nativeShareAvailable={vm.nativeShareAvailable}
          showSmsFallback={vm.showSmsFallback}
          linkReady={vm.linkReady}
          isPreparing={vm.isPreparing}
          effectiveUrl={vm.effectiveUrl}
          linkPreviewText={vm.linkPreviewText}
          manualCopyUrl={state.manualCopyUrl}
          manualInputRef={state.manualInputRef}
          isSharing={state.isSharing}
          copiedTarget={state.copiedTarget}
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
          statusMessage={state.statusMessage}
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

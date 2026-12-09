import type React from 'react';
import { useId } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { resolvePersonPortraitUrl } from '../lib/personPortrait.js';
import { resolveAssetUrl } from './Atoms.js';
import styles from './ShareInviteModal.module.css';
import { ShareAccessToggle } from './share/ShareAccessToggle.js';
import { ShareActionsSection } from './share/ShareActionsSection.js';
import { ShareOgCardPreview } from './share/ShareOgCardPreview.js';
import { buildPlainUrl, useShareInviteState } from './share/useShareInviteState.js';
import {
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  middleTruncateUrl,
} from './shareHelpers.js';

export interface ShareInviteModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
}

function deriveShareModalFlags(params: {
  readonly isPrivate: boolean;
  readonly isLiving: boolean;
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly canMintInvite: boolean;
  readonly plainLinkOnly: boolean;
  readonly inviteShareUrl: string | null;
  readonly loadingInvite: boolean;
  readonly inviteError: string | null;
}) {
  const includeInvite = params.canMintInvite && !params.plainLinkOnly;
  const plainUrl = buildPlainUrl(params.mode === 'archive' ? '/' : params.targetPath, params.baseUrl);
  const effectiveUrl = includeInvite ? (params.inviteShareUrl ?? plainUrl) : plainUrl;
  const urlPreviewMaxChars = typeof window !== 'undefined' && window.innerWidth < 480 ? 32 : 44;
  const nativeShareAvailable = canUseNativeShare();
  const showSmsFallback = isCoarsePointerMobile() && !nativeShareAvailable;
  const linkReady = !includeInvite || Boolean(params.inviteShareUrl);
  const isPreparing =
    includeInvite && (params.loadingInvite || (!params.inviteShareUrl && !params.inviteError));
  const hasInviteError = Boolean(params.inviteError && includeInvite);
  const showPrivacyCue = params.isPrivate && params.isLiving && includeInvite;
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

function extractPersonSlugFromTargetPath(targetPath?: string): string | null {
  if (!targetPath) {
    return null;
  }
  const match = targetPath.match(/^\/person\/([^/?#]+)/);
  if (!match?.[1]) {
    return null;
  }
  try {
    return decodeURIComponent(match[1]);
  } catch {
    return match[1];
  }
}

function resolveTargetPersonPreview(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly isLiving: boolean;
  readonly baseUrl: string;
  readonly peopleBySlug: ReturnType<typeof useArchiveData>['peopleBySlug'];
  readonly placesById: ReturnType<typeof useArchiveData>['placesById'];
}) {
  if (params.mode !== 'page') {
    return null;
  }
  const personSlug = extractPersonSlugFromTargetPath(params.targetPath);
  if (!personSlug) {
    return null;
  }
  const person = params.peopleBySlug.get(personSlug) ?? null;
  if (!person) {
    return null;
  }
  const primaryPlaceName = person.primary_place_id
    ? (params.placesById.get(person.primary_place_id)?.name ?? null)
    : null;
  const rawPortraitUrl = !params.isLiving && !person.is_living ? resolvePersonPortraitUrl(person) : null;
  const portraitUrl = rawPortraitUrl ? resolveAssetUrl(rawPortraitUrl, params.baseUrl) || null : null;
  return { person, primaryPlaceName, portraitUrl };
}

const ShareInviteModalContent: React.FC<ShareInviteModalProps> = ({
  open,
  onClose,
  mode,
  targetPath,
  pageTitle,
  isLiving = false,
}) => {
  const { siteConfig, baseUrl, bundle, session, capabilities, dataSource, peopleBySlug, placesById } =
    useArchiveData();
  const titleId = useId();
  const isPrivate = bundle?.meta.build_mode === 'private';
  const canCreate =
    capabilities.canCreateInvites ?? Boolean(session?.authenticated && session.principal_kind === 'user');
  const canMintInvite = Boolean(isPrivate && canCreate && dataSource.getOrCreatePersonalShareInvite);

  const sheetRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });
  const state = useShareInviteState({ open, mode, targetPath, canMintInvite, dataSource });

  const personPreview = resolveTargetPersonPreview({
    mode,
    targetPath,
    isLiving,
    baseUrl,
    peopleBySlug,
    placesById,
  });

  const vm = deriveShareModalFlags({
    isPrivate,
    isLiving,
    mode,
    targetPath,
    baseUrl,
    canMintInvite,
    plainLinkOnly: state.plainLinkOnly,
    inviteShareUrl: state.inviteShareUrl,
    loadingInvite: state.loadingInvite,
    inviteError: state.inviteError,
  });

  const copy = buildShareCopy({
    archiveTitle: siteConfig.site.title,
    mode,
    pageTitle,
    isLiving,
    isPrivate,
    includeInvite: vm.includeInvite,
    url: vm.effectiveUrl,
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

        <p className={cx(styles, 'share-subtitle')}>{copy.modalSubtitle}</p>

        {vm.showPrivacyCue && (
          <p className={cx(styles, 'share-privacy-cue')}>
            Includes private details for living family — share only with trusted relatives.
          </p>
        )}

        {personPreview && (
          <ShareOgCardPreview
            siteConfig={siteConfig}
            person={personPreview.person}
            primaryPlaceName={personPreview.primaryPlaceName}
            portraitUrl={personPreview.portraitUrl}
            isLiving={isLiving}
          />
        )}

        {vm.showAccessToggle && (
          <ShareAccessToggle plainLinkOnly={state.plainLinkOnly} onSelect={state.selectLinkAccess} />
        )}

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
          emailSubject={copy.emailSubject}
          emailBody={copy.emailBody}
          messageText={copy.messageText}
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
            void state.handleCopy(
              vm.linkReady,
              vm.effectiveUrl,
              'Link copied — ready to paste into a text or email.',
              'link'
            );
          }}
          onCopyMessage={() => {
            void state.handleCopy(
              vm.linkReady,
              copy.messageText,
              'Invite message copied — paste into email or text.',
              'message'
            );
          }}
        />

        {state.statusMessage && (
          <p className={cx(styles, 'share-status')} role="status" aria-live="polite">
            {state.statusMessage}
          </p>
        )}

        {vm.includeInvite && (
          <p className={cx(styles, 'share-meta-note')}>
            Link stays active for 30 days. Site administrators can revoke it anytime.
          </p>
        )}
      </div>
    </div>
  );

  return typeof document !== 'undefined' ? createPortal(modalContent, document.body) : modalContent;
};

export const ShareInviteModal: React.FC<ShareInviteModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <ShareInviteModalContent {...props} />;
};

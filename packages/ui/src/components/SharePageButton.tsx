import type React from 'react';
import { Suspense, useState } from 'react';
import { useInRouterContext, useLocation } from 'react-router-dom';
import { useArchiveData, useOptionalArchiveData } from '../context/ArchiveDataContext.js';
import { cx } from '../lib/cx.js';
import { lazyImport } from './lazyImport.js';
import type { ShareAudioPreview } from './ShareInviteModal.js';
import styles from './SharePageButton.module.css';
import { buildPlainUrl } from './share/shareUrlHelpers.js';
import {
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  type ShareContentKind,
  triggerNativeShare,
} from './shareHelpers.js';

const LazyShareInviteModal = lazyImport(async () => {
  const m = await import('./ShareInviteModal.js');
  return { default: m.ShareInviteModal };
});

export interface SharePageButtonProps {
  readonly shareKind?: ShareContentKind | undefined;
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
  readonly targetPath?: string | undefined;
  readonly portalToBody?: boolean | undefined;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
  readonly targetPathOverride?: string | undefined;
  readonly testId?: string | undefined;
  readonly audioPreview?: ShareAudioPreview | undefined;
}

const SharePageButtonInner: React.FC<SharePageButtonProps> = ({
  shareKind,
  pageTitle,
  isLiving = false,
  targetPath: explicitTargetPath,
  portalToBody = true,
  className,
  label = 'Share',
  targetPathOverride,
  testId = 'share-page-btn',
  audioPreview,
}) => {
  const { siteConfig, baseUrl, bundle } = useArchiveData();
  const location = useLocation();
  const [modalOpen, setModalOpen] = useState(false);
  const [lockedTargetPath, setLockedTargetPath] = useState<string | null>(null);

  const isPrivate = bundle?.meta.build_mode === 'private';
  const targetPath = explicitTargetPath ?? targetPathOverride ?? `${location.pathname}${location.search}`;
  const ariaLabel =
    label === 'Share'
      ? !isLiving && pageTitle
        ? `Share ${pageTitle}`
        : 'Share this page'
      : !isLiving && pageTitle
        ? `${label}: ${pageTitle}`
        : label;

  const handleClick = () => {
    if (!isPrivate && canUseNativeShare() && isCoarsePointerMobile()) {
      const url = buildPlainUrl(targetPath, baseUrl);
      const copy = buildShareCopy({
        archiveTitle: siteConfig.site.title,
        mode: 'page',
        kind: shareKind,
        pageTitle,
        isLiving,
        isPrivate: false,
        includeInvite: false,
        url,
      });
      void triggerNativeShare({ title: copy.nativeTitle, url }).then((outcome) => {
        if (outcome === 'unsupported') {
          setLockedTargetPath(targetPath);
          setModalOpen(true);
        }
      });
      return;
    }
    setLockedTargetPath(targetPath);
    setModalOpen(true);
  };

  const buttonClassName = [className, cx(styles, 'share-trigger-btn')].filter(Boolean).join(' ');

  return (
    <>
      <button
        type="button"
        className={buttonClassName}
        aria-label={ariaLabel}
        data-testid={testId}
        onClick={handleClick}
      >
        <svg
          className={cx(styles, 'share-trigger-icon')}
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M8 2v8.5" />
          <path d="M4.75 5.25L8 2l3.25 3.25" />
          <path d="M3 9.5v3.25A1.25 1.25 0 0 0 4.25 14h7.5A1.25 1.25 0 0 0 13 12.75V9.5" />
        </svg>
        <span>{label}</span>
      </button>
      {modalOpen && (
        <Suspense fallback={null}>
          <LazyShareInviteModal
            open={modalOpen}
            onClose={() => {
              setModalOpen(false);
              setLockedTargetPath(null);
            }}
            mode="page"
            shareKind={shareKind}
            targetPath={lockedTargetPath ?? targetPath}
            pageTitle={pageTitle}
            isLiving={isLiving}
            portalToBody={portalToBody}
            audioPreview={audioPreview}
          />
        </Suspense>
      )}
    </>
  );
};

/**
 * Quiet page-level Share button.
 * On public archives on mobile, invokes navigator.share() in 1 tap;
 * on private archives or desktop, opens ShareInviteModal with a pre-ready deep-link invite.
 */
export const SharePageButton: React.FC<SharePageButtonProps> = (props) => {
  const archiveData = useOptionalArchiveData();
  const inRouter = useInRouterContext();
  if (!archiveData || !inRouter) {
    return null;
  }
  return <SharePageButtonInner {...props} />;
};

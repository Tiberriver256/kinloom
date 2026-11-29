import type React from 'react';
import { useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { ShareInviteModal } from './ShareInviteModal.js';
import {
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  triggerNativeShare,
} from './shareHelpers.js';

export interface SharePageButtonProps {
  readonly pageTitle?: string | undefined;
  readonly isLiving?: boolean | undefined;
  readonly className?: string | undefined;
  readonly label?: string | undefined;
}

/**
 * Quiet page-level Share button.
 * On public archives on mobile, invokes navigator.share() in 1 tap;
 * on private archives or desktop, opens ShareInviteModal with a pre-ready deep-link invite.
 */
export const SharePageButton: React.FC<SharePageButtonProps> = ({
  pageTitle,
  isLiving = false,
  className,
  label = 'Share',
}) => {
  const { siteConfig, bundle } = useArchiveData();
  const location = useLocation();
  const [modalOpen, setModalOpen] = useState(false);

  const isPrivate = bundle?.meta.build_mode === 'private';
  const targetPath = `${location.pathname}${location.search}`;
  const ariaLabel = !isLiving && pageTitle ? `Share ${pageTitle}` : 'Share this page';

  const handleClick = () => {
    if (!isPrivate && canUseNativeShare() && isCoarsePointerMobile()) {
      const url = typeof window !== 'undefined' ? `${window.location.origin}${targetPath}` : targetPath;
      const copy = buildShareCopy({
        archiveTitle: siteConfig.site.title,
        mode: 'page',
        pageTitle,
        isLiving,
        isPrivate: false,
        includeInvite: false,
        url,
      });
      void triggerNativeShare({ title: copy.nativeTitle, url }).then((outcome) => {
        if (outcome === 'unsupported') {
          setModalOpen(true);
        }
      });
      return;
    }
    setModalOpen(true);
  };

  return (
    <>
      <button
        type="button"
        className={className}
        aria-label={ariaLabel}
        data-testid="share-page-btn"
        onClick={handleClick}
      >
        <svg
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
        {label}
      </button>
      <ShareInviteModal
        open={modalOpen}
        onClose={() => {
          setModalOpen(false);
        }}
        mode="page"
        targetPath={targetPath}
        pageTitle={pageTitle}
        isLiving={isLiving}
      />
    </>
  );
};

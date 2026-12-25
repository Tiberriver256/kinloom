import type React from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { ShareInviteModal } from '../ShareInviteModal.js';
import { resolveSharePageContext } from './routeShareContext.js';

export { resolveSharePageContext } from './routeShareContext.js';

export interface TopBarShareModalProps {
  readonly mode: 'archive' | 'page';
  readonly pathname: string;
  readonly search: string;
  readonly onClose: () => void;
}

export const TopBarShareModal: React.FC<TopBarShareModalProps> = ({ mode, pathname, search, onClose }) => {
  const { siteConfig, bundle, peopleById, peopleBySlug, placesById, placesBySlug } = useArchiveData();
  const sharePageContext = resolveSharePageContext(
    mode,
    pathname,
    search,
    peopleBySlug,
    placesBySlug,
    peopleById,
    bundle,
    placesById,
    {
      siteConfig,
      documentTitle: typeof document !== 'undefined' ? document.title : undefined,
    }
  );

  return (
    <ShareInviteModal
      open={true}
      mode={mode}
      shareKind={sharePageContext.shareKind}
      targetPath={sharePageContext.targetPath}
      pageTitle={sharePageContext.pageTitle}
      isLiving={sharePageContext.isLiving}
      onClose={onClose}
    />
  );
};

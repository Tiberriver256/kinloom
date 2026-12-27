import type React from 'react';
import { Suspense, useMemo } from 'react';
import { lazyImport } from '../../components/lazyImport.js';
import { ShareInviteModal } from '../../components/ShareInviteModal.js';
import type { ArchiveDataContextValue } from '../../context/archiveDataContextCore.js';
import { resolvePodcastFeedSupport } from '../../lib/feedSupport.js';
import type { AudioShareModalRequest } from './useAudioShareModal.js';

const LazySubscribePodcastModal = lazyImport(async () => {
  const module = await import('../../components/SubscribePodcastModal.js');
  return { default: module.SubscribePodcastModal };
});

export function usePodcastFeedSupport(archiveData: ArchiveDataContextValue | null): boolean {
  return useMemo(
    () =>
      resolvePodcastFeedSupport(archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl)
        .supportsPodcastFeeds,
    [archiveData?.dataSource, archiveData?.siteConfig.site.canonicalUrl]
  );
}

export const NarrativeAudioModals: React.FC<{
  readonly podcastModalOpen: boolean;
  readonly onClosePodcastModal: () => void;
  readonly shareRequest: AudioShareModalRequest | null;
  readonly hasArchiveData: boolean;
  readonly onCloseShareModal: () => void;
}> = ({ podcastModalOpen, onClosePodcastModal, shareRequest, hasArchiveData, onCloseShareModal }) => (
  <>
    {podcastModalOpen && (
      <Suspense fallback={null}>
        <LazySubscribePodcastModal open={true} onClose={onClosePodcastModal} />
      </Suspense>
    )}

    {shareRequest && hasArchiveData && (
      <ShareInviteModal
        open={true}
        onClose={onCloseShareModal}
        mode="page"
        shareKind="episode"
        targetPath={shareRequest.targetPath}
        pageTitle={shareRequest.pageTitle}
        isLiving={shareRequest.isLiving}
        audioPreview={shareRequest.audioPreview}
      />
    )}
  </>
);

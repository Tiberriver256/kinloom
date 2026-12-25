import { PODCAST_EPISODE_KINDS, type PodcastEpisodeKind, type PodcastTokenResponse } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import { resolvePodcastFeedSupport } from '../lib/feedSupport.js';
import {
  CATEGORY_MIN_SELECTED_MESSAGE,
  FeedActionFooter,
  FeedCategorySection,
  FeedLinkSection,
  type FeedTokenMessages,
  useCopyFeedLink,
  useFeedToken,
} from './FeedSubscriptionParts.js';
import { StatusAnnouncer, useStatusAnnouncement } from './StatusAnnouncer.js';
import styles from './SubscribePodcastModal.module.css';
import { buildPodcastShowcaseUrl, shareOrCopyLink } from './shareHelpers.js';

export interface SubscribePodcastModalProps {
  readonly open: boolean;
  readonly onClose: () => void;
  readonly onRequestSignIn?: (() => void) | undefined;
}

const EPISODE_KIND_OPTIONS: readonly {
  readonly id: PodcastEpisodeKind;
  readonly label: string;
}[] = [
  { id: 'biography', label: 'Biographies' },
  { id: 'family_story', label: 'Family Stories' },
  { id: 'memoir', label: 'Memoirs' },
  { id: 'documentary', label: 'Documentaries' },
];

export function buildPodcastFeedUrls(params: {
  readonly baseFeedUrl: string;
  readonly kinds: readonly PodcastEpisodeKind[];
}): { readonly httpsUrl: string; readonly podcastUrl: string } {
  let url: URL;
  try {
    url = new URL(params.baseFeedUrl);
  } catch {
    const origin = typeof window !== 'undefined' ? window.location.origin : 'https://archive.example.org';
    url = new URL('/api/podcast/feed.xml', origin);
  }

  const allSelected = params.kinds.length === PODCAST_EPISODE_KINDS.length;
  if (!allSelected && params.kinds.length > 0) {
    url.searchParams.set('kinds', params.kinds.join(','));
  } else {
    url.searchParams.delete('kinds');
  }

  const httpsUrl = url.toString();
  const podcastUrl = httpsUrl.replace(/^https?:\/\//i, 'podcast://');
  return { httpsUrl, podcastUrl };
}

function computePrivacyNoticeText(effectivePrivate: boolean): string {
  if (!effectivePrivate) {
    return 'Public archive feed: living relatives are automatically excluded to protect privacy.';
  }
  return 'Private archive feed: living relatives are automatically excluded to protect privacy. Keep your personal subscription link private, and create a new link if you share it by mistake.';
}

function toggleKindSelection(
  prev: readonly PodcastEpisodeKind[],
  kind: PodcastEpisodeKind
): readonly PodcastEpisodeKind[] {
  if (prev.includes(kind)) {
    return prev.length <= 1 ? prev : prev.filter((k) => k !== kind);
  }
  return PODCAST_EPISODE_KINDS.filter((k) => k === kind || prev.includes(k));
}

const PODCAST_TOKEN_MESSAGES: FeedTokenMessages = {
  loadError: 'Unable to load your personal podcast subscription link.',
  rotateSuccess: 'New podcast link created. Your previous podcast link no longer works.',
  rotateError: 'Unable to create a new podcast link.',
};

const SubscribePodcastBody: React.FC<{
  supportsPodcastFeeds: boolean;
  showKindFilters: boolean;
  requiresSignInForPrivate: boolean;
  onRequestSignIn?: (() => void) | undefined;
  errorMessage: string | null;
  selectedKinds: readonly PodcastEpisodeKind[];
  onToggleKind: (kind: PodcastEpisodeKind) => void;
  onBlockedKindToggle: () => void;
  privacyNoticeText: string;
  inputId: string;
  canFetchPersonalToken: boolean;
  canRotate: boolean;
  loadingToken: boolean;
  rotating: boolean;
  feedReady: boolean;
  httpsUrl: string;
  podcastUrl: string;
  copied: boolean;
  onCopy: () => void;
  onRotate: () => void;
  pageShareFeedback: 'idle' | 'copied' | 'shared';
  onSharePodcastPage: () => void;
}> = ({
  supportsPodcastFeeds,
  showKindFilters,
  requiresSignInForPrivate,
  onRequestSignIn,
  errorMessage,
  selectedKinds,
  onToggleKind,
  onBlockedKindToggle,
  privacyNoticeText,
  inputId,
  canFetchPersonalToken,
  canRotate,
  loadingToken,
  rotating,
  feedReady,
  httpsUrl,
  podcastUrl,
  copied,
  onCopy,
  onRotate,
  pageShareFeedback,
  onSharePodcastPage,
}) => {
  if (!supportsPodcastFeeds) {
    return (
      <div className={cx(styles, 'podcast-privacy-box')} data-testid="podcast-static-unsupported">
        <p className={cx(styles, 'podcast-privacy-text')}>
          Live podcast subscriptions are not available for this archive. You can still listen to narrated
          stories directly in the archive.
        </p>
      </div>
    );
  }
  if (requiresSignInForPrivate) {
    return (
      <div data-testid="podcast-signin-required">
        <div className={cx(styles, 'podcast-privacy-box')}>
          <p className={cx(styles, 'podcast-privacy-text')}>
            Private archive podcast subscriptions require a signed-in family member account. Invite-only
            viewing links do not include personal podcast subscription links.
          </p>
        </div>
        {onRequestSignIn && (
          <div className={cx(styles, 'podcast-footer')}>
            <button type="button" className={cx(styles, 'podcast-primary-btn')} onClick={onRequestSignIn}>
              Sign In to Subscribe
            </button>
          </div>
        )}
      </div>
    );
  }
  return (
    <>
      {errorMessage && (
        <div className={cx(styles, 'podcast-error')} role="alert">
          {errorMessage}
        </div>
      )}

      {showKindFilters && (
        <FeedCategorySection
          label="Episode Categories"
          hint="Select at least one category."
          options={EPISODE_KIND_OPTIONS}
          selected={selectedKinds}
          onToggle={onToggleKind}
          onBlockedToggle={onBlockedKindToggle}
        />
      )}

      <div className={cx(styles, 'podcast-privacy-box')}>
        <p className={cx(styles, 'podcast-privacy-text')}>{privacyNoticeText}</p>
      </div>

      <FeedLinkSection
        styles={styles}
        classPrefix="podcast"
        inputId={inputId}
        isPersonal={canFetchPersonalToken}
        loadingToken={loadingToken}
        feedReady={feedReady}
        httpsUrl={httpsUrl}
        copied={copied}
        onCopy={onCopy}
      />

      <FeedActionFooter
        styles={styles}
        classPrefix="podcast"
        feedReady={feedReady}
        appUrl={podcastUrl}
        appButtonLabel="Open in Podcast App"
        canRotate={canRotate}
        rotating={rotating}
        loadingToken={loadingToken}
        onRotate={onRotate}
      />

      <div className={cx(styles, 'podcast-share-page-row')}>
        <button
          type="button"
          className={cx(styles, 'podcast-rotate-btn')}
          data-testid="podcast-share-page-btn"
          onClick={onSharePodcastPage}
        >
          {pageShareFeedback === 'copied'
            ? 'Podcast Page Link Copied'
            : pageShareFeedback === 'shared'
              ? 'Podcast Page Shared'
              : 'Share Podcast Page'}
        </button>
      </div>
    </>
  );
};

function derivePodcastModalAccess(params: {
  readonly dataSource: ReturnType<typeof useArchiveData>['dataSource'];
  readonly siteConfig: ReturnType<typeof useArchiveData>['siteConfig'];
  readonly session: ReturnType<typeof useArchiveData>['session'];
  readonly bundle: ReturnType<typeof useArchiveData>['bundle'];
}) {
  const podcastSupport = resolvePodcastFeedSupport(params.dataSource, params.siteConfig.site.canonicalUrl);
  const isSignedInUser = Boolean(params.session?.authenticated && params.session.principal_kind === 'user');
  const isPrivateArchive = params.bundle?.meta.build_mode === 'private';
  const requiresSignInForPrivate = isPrivateArchive && !isSignedInUser;
  const canFetchPersonalToken = Boolean(isSignedInUser && params.dataSource.getPodcastToken);
  // Suppress canonical static feed URLs on private archives even when token helpers are unavailable.
  const staticPodcastUrl = isPrivateArchive ? null : podcastSupport.staticPodcastUrl;
  const isStaticPodcastFeed = isPrivateArchive ? false : podcastSupport.isStaticPodcastFeed;
  return {
    supportsPodcastFeeds: isPrivateArchive
      ? Boolean(params.dataSource.getPodcastToken)
      : podcastSupport.supportsPodcastFeeds,
    staticPodcastUrl,
    isStaticPodcastFeed,
    isPrivateArchive,
    requiresSignInForPrivate,
    canFetchPersonalToken,
    canRotate: Boolean(canFetchPersonalToken && params.dataSource.rotatePodcastToken),
  };
}

function usePodcastPageShare(params: {
  readonly origin: string;
  readonly baseUrl: string;
  readonly siteTitle: string;
  readonly setStatusMessage: (msg: string) => void;
}) {
  const { origin, baseUrl, siteTitle, setStatusMessage } = params;
  const [pageShareFeedback, setPageShareFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const shareTimerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (shareTimerRef.current !== null) {
        window.clearTimeout(shareTimerRef.current);
        shareTimerRef.current = null;
      }
    };
  }, []);

  const handleSharePodcastPage = async (): Promise<void> => {
    const shareUrl = buildPodcastShowcaseUrl({ origin, baseUrl });
    const archiveTitle = siteTitle.trim() || 'Family Archive';
    const outcome = await shareOrCopyLink({
      title: `${archiveTitle} — Family Podcast`,
      text: `Browse and listen to the ${archiveTitle} family podcast.`,
      url: shareUrl,
    });
    if (outcome === 'failed') {
      setStatusMessage('Unable to copy the podcast page link automatically.');
      return;
    }
    if (outcome !== 'copied' && outcome !== 'shared') {
      return;
    }
    setPageShareFeedback(outcome);
    setStatusMessage(
      outcome === 'shared'
        ? 'Shared the family podcast page link (without your personal subscription token).'
        : 'Family podcast page link copied (without your personal subscription token).'
    );
    if (shareTimerRef.current !== null) {
      window.clearTimeout(shareTimerRef.current);
    }
    shareTimerRef.current = window.setTimeout(() => {
      shareTimerRef.current = null;
      setPageShareFeedback('idle');
    }, 1800);
  };

  return { pageShareFeedback, handleSharePodcastPage };
}

function resolvePodcastFallbackOrigin(): string {
  if (typeof window !== 'undefined' && window.location.origin) {
    return window.location.origin;
  }
  return 'https://archive.example.org';
}

const SubscribePodcastModalContent: React.FC<SubscribePodcastModalProps> = ({
  open,
  onClose,
  onRequestSignIn,
}) => {
  const { bundle, siteConfig, session, dataSource, baseUrl } = useArchiveData();
  const titleId = useId();
  const inputId = useId();
  const dialogRef = useDialogFocusTrap<HTMLDivElement>({ open, onClose });

  const access = derivePodcastModalAccess({ dataSource, siteConfig, session, bundle });
  const [selectedKinds, setSelectedKinds] = useState<readonly PodcastEpisodeKind[]>(PODCAST_EPISODE_KINDS);

  const { message: statusMessage, announce: announceStatus } = useStatusAnnouncement();

  const { tokenInfo, loadingToken, rotating, errorMessage, handleRotateToken } =
    useFeedToken<PodcastTokenResponse>({
      open,
      canFetchPersonalToken: access.canFetchPersonalToken,
      dataSource,
      getToken: dataSource.getPodcastToken,
      rotateToken: dataSource.rotatePodcastToken,
      messages: PODCAST_TOKEN_MESSAGES,
      onStatusMessage: announceStatus,
    });

  const fallbackOrigin = resolvePodcastFallbackOrigin();
  const { pageShareFeedback, handleSharePodcastPage } = usePodcastPageShare({
    origin: fallbackOrigin,
    baseUrl,
    siteTitle: siteConfig.site.title,
    setStatusMessage: announceStatus,
  });

  const baseFeedUrl =
    tokenInfo?.feed_url ?? access.staticPodcastUrl ?? `${fallbackOrigin}/api/podcast/feed.xml`;
  const effectivePrivate = tokenInfo ? tokenInfo.archive_mode === 'private' : access.isPrivateArchive;

  const { httpsUrl, podcastUrl } = useMemo(
    () =>
      buildPodcastFeedUrls({
        baseFeedUrl,
        kinds: access.isStaticPodcastFeed ? PODCAST_EPISODE_KINDS : selectedKinds,
      }),
    [baseFeedUrl, access.isStaticPodcastFeed, selectedKinds]
  );

  const { copied, handleCopyLink } = useCopyFeedLink(
    httpsUrl,
    'Podcast subscription link copied to clipboard.',
    announceStatus
  );

  const privacyNoticeText = computePrivacyNoticeText(effectivePrivate);
  const feedReady =
    access.supportsPodcastFeeds &&
    !access.requiresSignInForPrivate &&
    !loadingToken &&
    (!access.canFetchPersonalToken || Boolean(tokenInfo));

  const modalContent = (
    <div className={cx(styles, 'podcast-backdrop')} data-testid="subscribe-podcast-backdrop">
      <button
        type="button"
        className={cx(styles, 'podcast-backdrop-dismiss')}
        aria-label="Close podcast subscription dialog"
        tabIndex={-1}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        className={cx(styles, 'podcast-dialog')}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-testid="subscribe-podcast-modal"
      >
        <div className={cx(styles, 'podcast-header')}>
          <h2 id={titleId} className={cx(styles, 'podcast-title')}>
            Subscribe to Family Podcast
          </h2>
          <button
            type="button"
            className={cx(styles, 'podcast-close-btn')}
            aria-label="Close modal"
            onClick={onClose}
          >
            ×
          </button>
        </div>

        <p className={cx(styles, 'podcast-subtitle')}>
          Listen to narrated biographies and family stories in Apple Podcasts, Pocket Casts, or any RSS
          podcast app.
        </p>

        <SubscribePodcastBody
          supportsPodcastFeeds={access.supportsPodcastFeeds}
          showKindFilters={!access.isStaticPodcastFeed}
          requiresSignInForPrivate={access.requiresSignInForPrivate}
          onRequestSignIn={onRequestSignIn}
          errorMessage={errorMessage}
          selectedKinds={selectedKinds}
          onToggleKind={(kind) => {
            setSelectedKinds((prev) => toggleKindSelection(prev, kind));
          }}
          onBlockedKindToggle={() => {
            announceStatus(CATEGORY_MIN_SELECTED_MESSAGE);
          }}
          privacyNoticeText={privacyNoticeText}
          inputId={inputId}
          canFetchPersonalToken={access.canFetchPersonalToken}
          canRotate={access.canRotate}
          loadingToken={loadingToken}
          rotating={rotating}
          feedReady={feedReady}
          httpsUrl={httpsUrl}
          podcastUrl={podcastUrl}
          copied={copied}
          onCopy={() => {
            void handleCopyLink();
          }}
          onRotate={() => {
            void handleRotateToken();
          }}
          pageShareFeedback={pageShareFeedback}
          onSharePodcastPage={() => {
            void handleSharePodcastPage();
          }}
        />

        {statusMessage && (
          <output aria-hidden="true" className={cx(styles, 'podcast-status')}>
            {statusMessage}
          </output>
        )}
        <StatusAnnouncer message={statusMessage} />
      </div>
    </div>
  );

  return typeof document === 'undefined' ? modalContent : createPortal(modalContent, document.body);
};

export const SubscribePodcastModal: React.FC<SubscribePodcastModalProps> = (props) => {
  if (!props.open) {
    return null;
  }
  return <SubscribePodcastModalContent {...props} />;
};

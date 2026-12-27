import { useCallback, useEffect, useRef, useState } from 'react';
import type { ShareAudioPreview } from '../../components/ShareInviteModal.js';
import { buildPlainUrl } from '../../components/share/useShareInviteState.js';
import {
  buildNarrativeAudioTargetPath,
  buildShareCopy,
  canUseNativeShare,
  isCoarsePointerMobile,
  triggerNativeShare,
} from '../../components/shareHelpers.js';
import type { ArchiveDataContextValue } from '../../context/archiveDataContextCore.js';
import { formatDurationSeconds } from '../../lib/formatDuration.js';
import type { ActiveNarrativeAudioTrack } from './audioContext.js';
import { buildNarrativeAudioShareUrl, shareOrCopyLink } from './narrativeAudioShare.js';

export interface AudioShareModalRequest {
  readonly targetPath: string;
  readonly pageTitle: string | undefined;
  readonly isLiving: boolean;
  readonly audioPreview: ShareAudioPreview | undefined;
}

function stripBaseUrlPrefix(pathname: string, baseUrl: string | undefined): string {
  const trimmed = baseUrl?.trim();
  if (!trimmed || trimmed === '/') {
    return pathname || '/';
  }
  const normalized = trimmed.startsWith('/') ? trimmed : `/${trimmed}`;
  const prefix = normalized.endsWith('/') ? normalized.slice(0, -1) : normalized;
  if (prefix && (pathname === prefix || pathname.startsWith(`${prefix}/`))) {
    return pathname.slice(prefix.length) || '/';
  }
  return pathname || '/';
}

/**
 * Resolves privacy-safe share metadata for an audio track.
 * Living-person privacy state: strictly gates all person/episode titles and artwork on
 * `track.isLivingSubject === false` so living or indeterminate subjects fail closed.
 */
function buildAudioShareRequest(params: {
  readonly track: ActiveNarrativeAudioTrack;
  readonly currentSec: number;
  readonly baseUrl: string | undefined;
  readonly archiveTitle: string;
}): AudioShareModalRequest {
  const { track, currentSec, baseUrl, archiveTitle } = params;
  const isVerifiedNonLiving = track.isLivingSubject === false;
  const isLiving = !isVerifiedNonLiving;
  const rawPathname = typeof window !== 'undefined' ? window.location.pathname : '/';
  const pathname = stripBaseUrlPrefix(rawPathname, baseUrl);
  const targetPath = buildNarrativeAudioTargetPath({
    track,
    currentTimeSeconds: currentSec,
    pathname,
  });
  const safeTitle = isVerifiedNonLiving
    ? track.personName
      ? `${track.personName} — ${track.narrativeTitle}`
      : track.narrativeTitle
    : undefined;
  const audioPreview: ShareAudioPreview | undefined =
    isVerifiedNonLiving && safeTitle
      ? {
          title: safeTitle,
          subtitle: `${archiveTitle} Podcast`,
          durationSeconds: track.duration,
          artworkUrl: track.artworkUrl,
        }
      : undefined;
  return {
    targetPath,
    pageTitle: safeTitle,
    isLiving,
    audioPreview,
  };
}

export function useAudioShareModal(archiveData: ArchiveDataContextValue | null): {
  readonly shareFeedback: 'idle' | 'copied' | 'shared';
  readonly shareStatus: string;
  readonly shareRequest: AudioShareModalRequest | null;
  readonly closeShareModal: () => void;
  readonly shareTrackAt: (track: ActiveNarrativeAudioTrack, currentSec: number) => void;
} {
  const [shareFeedback, setShareFeedback] = useState<'idle' | 'copied' | 'shared'>('idle');
  const [shareStatus, setShareStatus] = useState<string>('');
  const [shareRequest, setShareRequest] = useState<AudioShareModalRequest | null>(null);
  const timerRef = useRef<number | null>(null);

  useEffect(() => {
    return () => {
      if (timerRef.current !== null) {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const scheduleFeedbackClear = useCallback((): void => {
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      setShareFeedback('idle');
    }, 1800);
  }, []);

  const closeShareModal = useCallback((): void => {
    setShareRequest(null);
  }, []);

  const shareTrackAt = useCallback(
    (track: ActiveNarrativeAudioTrack, currentSec: number): void => {
      const archiveTitle = archiveData?.siteConfig.site.title || 'Family Archive';
      const request = buildAudioShareRequest({
        track,
        currentSec,
        baseUrl: archiveData?.baseUrl,
        archiveTitle,
      });
      const isPrivate = archiveData?.bundle?.meta.build_mode === 'private';

      if (archiveData) {
        if (!isPrivate && canUseNativeShare() && isCoarsePointerMobile()) {
          const url = buildPlainUrl(request.targetPath, archiveData.baseUrl);
          const copy = buildShareCopy({
            archiveTitle,
            mode: 'page',
            kind: 'episode',
            pageTitle: request.pageTitle,
            isLiving: request.isLiving,
            isPrivate: false,
            includeInvite: false,
            url,
          });
          void triggerNativeShare({ title: copy.nativeTitle, url }).then((outcome) => {
            if (outcome === 'shared') {
              setShareFeedback('shared');
              setShareStatus('Shared audio link.');
              scheduleFeedbackClear();
            } else if (outcome === 'unsupported') {
              setShareRequest(request);
            }
          });
          return;
        }
        setShareRequest(request);
        return;
      }

      // Fallback when rendered in isolation without ArchiveDataProvider: fail-closed copy without living names.
      const origin =
        typeof window !== 'undefined' && window.location.origin
          ? window.location.origin
          : 'https://archive.example.org';
      const pathname = typeof window !== 'undefined' ? window.location.pathname : '/';
      const url = buildNarrativeAudioShareUrl({
        track,
        currentTimeSeconds: currentSec,
        origin,
        pathname,
      });
      const timeLabel = formatDurationSeconds(currentSec) ?? '0:00';
      const safeTitle = request.pageTitle ?? archiveTitle;
      void shareOrCopyLink({
        title: safeTitle,
        text: request.pageTitle
          ? `Listen to ${request.pageTitle} at ${timeLabel}`
          : `Listen to an audio recording from ${archiveTitle} at ${timeLabel}`,
        url,
      }).then((outcome) => {
        if (outcome === 'shared' || outcome === 'copied') {
          setShareFeedback(outcome);
          setShareStatus(
            outcome === 'shared' ? `Shared link at ${timeLabel}.` : `Link copied at ${timeLabel}.`
          );
          scheduleFeedbackClear();
        } else if (outcome === 'failed') {
          setShareStatus('Unable to copy link automatically.');
        }
      });
    },
    [archiveData, scheduleFeedbackClear]
  );

  return {
    shareFeedback,
    shareStatus,
    shareRequest,
    closeShareModal,
    shareTrackAt,
  };
}

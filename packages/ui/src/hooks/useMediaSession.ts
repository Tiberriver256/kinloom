import { joinPwaBasePath } from '@kinloom/core';
import { useEffect, useRef } from 'react';

export type SupportedMediaSessionAction =
  | 'play'
  | 'pause'
  | 'seekbackward'
  | 'seekforward'
  | 'seekto'
  | 'previoustrack'
  | 'nexttrack';

const ALL_MANAGED_ACTIONS: readonly SupportedMediaSessionAction[] = [
  'play',
  'pause',
  'seekbackward',
  'seekforward',
  'seekto',
  'previoustrack',
  'nexttrack',
];

export interface MediaSessionArtworkItem {
  readonly src: string;
  readonly sizes?: string | undefined;
  readonly type?: string | undefined;
}

export interface MediaSessionActionHandlers {
  readonly play?: (() => void) | undefined;
  readonly pause?: (() => void) | undefined;
  readonly seekbackward?: ((details?: MediaSessionActionDetails) => void) | undefined;
  readonly seekforward?: ((details?: MediaSessionActionDetails) => void) | undefined;
  readonly seekto?: ((details?: MediaSessionActionDetails) => void) | undefined;
  readonly previoustrack?: (() => void) | undefined;
  readonly nexttrack?: (() => void) | undefined;
}

export interface UseMediaSessionOptions {
  readonly active: boolean;
  readonly title: string;
  readonly artist?: string | undefined;
  readonly album?: string | undefined;
  readonly artwork?: readonly MediaSessionArtworkItem[] | undefined;
  readonly playbackState: MediaSessionPlaybackState;
  readonly duration?: number | undefined;
  readonly position?: number | undefined;
  readonly playbackRate?: number | undefined;
  readonly handlers?: MediaSessionActionHandlers | undefined;
}

export interface BuildSafeMediaSessionArtworkOptions {
  readonly candidateUrl?: string | null | undefined;
  /**
   * Living-person privacy gate (fail-closed):
   * candidate artwork is ONLY used when explicitly verified non-living (`isLivingSubject === false`).
   * Any `true` or `undefined` value falls back to the neutral `/icon-512.png` asset.
   */
  readonly isLivingSubject?: boolean | undefined;
  readonly baseUrl?: string | undefined;
}

/**
 * Resolves privacy-safe lock-screen artwork for Media Session metadata.
 * Fails closed to the neutral `/icon-512.png` PWA icon whenever the subject is living or unverified.
 */
export function buildSafeMediaSessionArtwork(
  options: BuildSafeMediaSessionArtworkOptions
): readonly MediaSessionArtworkItem[] {
  const neutralIconUrl = joinPwaBasePath(options.baseUrl, '/icon-512.png');
  const neutralItem: MediaSessionArtworkItem = {
    src: neutralIconUrl,
    sizes: '512x512',
    type: 'image/png',
  };
  const trimmedCandidate = options.candidateUrl?.trim();
  if (options.isLivingSubject === false && trimmedCandidate) {
    return [{ src: trimmedCandidate }, neutralItem];
  }
  return [neutralItem];
}

function getMediaSession(): MediaSession | null {
  if (typeof navigator === 'undefined' || !('mediaSession' in navigator) || !navigator.mediaSession) {
    return null;
  }
  return navigator.mediaSession;
}

function safeSetActionHandler(
  mediaSession: MediaSession,
  action: SupportedMediaSessionAction,
  handler: MediaSessionActionHandler | null
): void {
  if (typeof mediaSession.setActionHandler !== 'function') {
    return;
  }
  try {
    mediaSession.setActionHandler(action, handler);
  } catch {
    // Unsupported action in older browsers or jsdom.
  }
}

function clearMediaSessionState(mediaSession: MediaSession): void {
  try {
    mediaSession.metadata = null;
  } catch {
    // Ignore read-only or unsupported mediaSession in partial environments.
  }
  try {
    mediaSession.playbackState = 'none';
  } catch {
    // Ignore unsupported playbackState assignment.
  }
  for (const action of ALL_MANAGED_ACTIONS) {
    safeSetActionHandler(mediaSession, action, null);
  }
}

/**
 * Publishes track metadata, playback state, position state, and lock-screen action handlers
 * to `navigator.mediaSession` with full feature detection and fail-safe guards.
 * Clears metadata, resets `playbackState` to `'none'`, and unregisters handlers when inactive or unmounted.
 */
export function useMediaSession(options: UseMediaSessionOptions): void {
  const { active, title, artist, album, artwork, playbackState, duration, position, playbackRate, handlers } =
    options;

  const handlersRef = useRef<MediaSessionActionHandlers | undefined>(handlers);
  useEffect(() => {
    handlersRef.current = handlers;
  }, [handlers]);

  const artworkSignature = artwork
    ? artwork.map((item) => `${item.src}\t${item.sizes ?? ''}\t${item.type ?? ''}`).join('\n')
    : '';

  const activeHandlerKey = ALL_MANAGED_ACTIONS.filter((action) => Boolean(handlers?.[action])).join(',');

  const wasActiveRef = useRef(false);

  // Sync metadata and clear on active true -> false transition
  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession) {
      wasActiveRef.current = active;
      return;
    }
    if (!active) {
      if (wasActiveRef.current) {
        clearMediaSessionState(mediaSession);
      }
      wasActiveRef.current = false;
      return;
    }
    wasActiveRef.current = true;
    if (typeof MediaMetadata !== 'undefined') {
      try {
        const artworkItems: MediaImage[] = artworkSignature
          ? artworkSignature.split('\n').map((row) => {
              const [src = '', sizes = '', type = ''] = row.split('\t');
              return {
                src,
                ...(sizes ? { sizes } : {}),
                ...(type ? { type } : {}),
              };
            })
          : [];
        const init: MediaMetadataInit = {
          title,
          artist: artist ?? '',
          album: album ?? '',
          artwork: artworkItems,
        };
        mediaSession.metadata = new MediaMetadata(init);
      } catch {
        // Ignore MediaMetadata errors in unsupported browsers or jsdom.
      }
    }
  }, [active, title, artist, album, artworkSignature]);

  // Sync playback state
  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession || !active) {
      return;
    }
    try {
      mediaSession.playbackState = playbackState;
    } catch {
      // Ignore unsupported playbackState assignment.
    }
  }, [active, playbackState]);

  // Sync position state
  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession || !active || typeof mediaSession.setPositionState !== 'function') {
      return;
    }
    if (
      typeof duration !== 'number' ||
      !Number.isFinite(duration) ||
      duration <= 0 ||
      typeof position !== 'number' ||
      !Number.isFinite(position) ||
      position < 0
    ) {
      return;
    }
    const effectiveRate =
      typeof playbackRate === 'number' && Number.isFinite(playbackRate) && playbackRate > 0
        ? playbackRate
        : 1;
    const clampedPosition = Math.min(position, duration);
    try {
      mediaSession.setPositionState({
        duration,
        playbackRate: effectiveRate,
        position: clampedPosition,
      });
    } catch {
      // Guard against RangeError or unsupported setPositionState in older mobile browsers.
    }
  }, [active, duration, position, playbackRate]);

  // Register action handlers
  useEffect(() => {
    const mediaSession = getMediaSession();
    if (!mediaSession || !active) {
      return;
    }
    const enabledActions = new Set(activeHandlerKey ? activeHandlerKey.split(',') : []);
    for (const action of ALL_MANAGED_ACTIONS) {
      if (enabledActions.has(action)) {
        safeSetActionHandler(mediaSession, action, (details) => {
          const current = handlersRef.current?.[action];
          if (current) {
            current(details);
          }
        });
      } else {
        safeSetActionHandler(mediaSession, action, null);
      }
    }
  }, [active, activeHandlerKey]);

  // Clear state on unmount if this session was active
  useEffect(() => {
    return () => {
      if (!wasActiveRef.current) {
        return;
      }
      const mediaSession = getMediaSession();
      if (mediaSession) {
        clearMediaSessionState(mediaSession);
      }
    };
  }, []);
}

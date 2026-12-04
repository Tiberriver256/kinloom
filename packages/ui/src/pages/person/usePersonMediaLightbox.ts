import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef } from 'react';
import { resolveLightboxSwipeDirection } from '../../lib/lightboxModel.js';
import type { PersonLightboxState } from './personViewModel.js';

interface SwipeOrigin {
  readonly pointerId: number | undefined;
  readonly startX: number;
  readonly startY: number;
}

export function isZoomableImageMedia(media: MediaItem): boolean {
  if (media.kind === 'video_story' || media.kind === 'audio_oral_history') {
    return false;
  }
  return !media.file.trim().toLowerCase().endsWith('.pdf');
}

export function formatMediaDateEdtf(raw: string): string {
  return raw.trim().replace(/\//g, '–');
}

export function resolveActiveLightboxMedia(
  lightbox: PersonLightboxState,
  personMedia: readonly MediaItem[]
): MediaItem | null {
  if (lightbox.kind === 'gallery') {
    return personMedia[lightbox.index] ?? null;
  }
  if (lightbox.kind === 'single') {
    return lightbox.media;
  }
  return null;
}

function handleLightboxKeyEvent(
  e: KeyboardEvent,
  options: {
    readonly hasMedia: boolean;
    readonly activeMediaId: string | null;
    readonly canZoom: boolean;
    readonly stepGallery: (direction: 'prev' | 'next') => void;
    readonly onSetZoomedMediaId: (mediaId: string | null) => void;
  }
): void {
  const { hasMedia, activeMediaId, canZoom, stepGallery, onSetZoomedMediaId } = options;
  if (e.key === 'ArrowRight' && hasMedia) {
    stepGallery('next');
    return;
  }
  if (e.key === 'ArrowLeft' && hasMedia) {
    stepGallery('prev');
    return;
  }
  if (!activeMediaId || !canZoom) {
    return;
  }
  if (e.key === '+' || e.key === '=') {
    e.preventDefault();
    onSetZoomedMediaId(activeMediaId);
  } else if (e.key === '-' || e.key === '_' || e.key === '0') {
    e.preventDefault();
    onSetZoomedMediaId(null);
  }
}

export function useLightboxScrollLock(isOpen: boolean): void {
  useEffect(() => {
    if (!isOpen || typeof document === 'undefined') {
      return undefined;
    }
    const prevBodyOverflow = document.body.style.overflow;
    const prevDocOverscroll = document.documentElement.style.overscrollBehavior;
    document.body.style.overflow = 'hidden';
    document.documentElement.style.overscrollBehavior = 'none';
    return (): void => {
      document.body.style.overflow = prevBodyOverflow;
      document.documentElement.style.overscrollBehavior = prevDocOverscroll;
    };
  }, [isOpen]);
}

export function useLightboxKeyboardNav(options: {
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (mediaId: string | null) => void;
}): void {
  const { isOpen, hasMedia, activeMediaId, canZoom, stepGallery, onSetZoomedMediaId } = options;
  useEffect(() => {
    if (!isOpen) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      handleLightboxKeyEvent(e, {
        hasMedia,
        activeMediaId,
        canZoom,
        stepGallery,
        onSetZoomedMediaId,
      });
    };
    window.addEventListener('keydown', onKey);
    return (): void => {
      window.removeEventListener('keydown', onKey);
    };
  }, [isOpen, hasMedia, activeMediaId, canZoom, stepGallery, onSetZoomedMediaId]);
}

function isInteractiveSwipeTarget(target: EventTarget | null): boolean {
  return Boolean((target as HTMLElement | null)?.closest('button, a, video, audio'));
}

export function useLightboxSwipe(options: {
  readonly enabled: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
}): {
  readonly onPointerDown: React.PointerEventHandler<HTMLDivElement>;
  readonly onPointerUp: React.PointerEventHandler<HTMLDivElement>;
  readonly onPointerCancel: React.PointerEventHandler<HTMLDivElement>;
} {
  const { enabled, stepGallery } = options;
  const swipeOriginRef = useRef<SwipeOrigin | null>(null);

  const onPointerDown = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      if (!enabled || isInteractiveSwipeTarget(e.target)) {
        return;
      }
      swipeOriginRef.current = {
        pointerId: e.pointerId,
        startX: e.clientX,
        startY: e.clientY,
      };
    },
    [enabled]
  );

  const onPointerUp = useCallback<React.PointerEventHandler<HTMLDivElement>>(
    (e) => {
      const origin = swipeOriginRef.current;
      if (origin === null || origin.pointerId !== e.pointerId) {
        return;
      }
      swipeOriginRef.current = null;
      const direction = resolveLightboxSwipeDirection(e.clientX - origin.startX, e.clientY - origin.startY);
      if (direction) {
        stepGallery(direction);
      }
    },
    [stepGallery]
  );

  const onPointerCancel = useCallback<React.PointerEventHandler<HTMLDivElement>>((e) => {
    const origin = swipeOriginRef.current;
    if (origin !== null && origin.pointerId === e.pointerId) {
      swipeOriginRef.current = null;
    }
  }, []);

  return { onPointerDown, onPointerUp, onPointerCancel };
}

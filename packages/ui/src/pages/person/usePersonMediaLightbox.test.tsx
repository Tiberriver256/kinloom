/** @vitest-environment jsdom */

import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatMediaDateEdtf,
  isZoomableImageMedia,
  resolveActiveLightboxMedia,
  useLightboxKeyboardNav,
  useLightboxScrollLock,
  useLightboxSwipe,
} from './usePersonMediaLightbox.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med-1',
    file: '/media/harbor-scan.jpg',
    kind: 'family_photo',
    caption: 'Harbor Town photograph',
    date_edtf: '1902/1905',
    person_ids: ['sidney-jones'],
    source_id: null,
    ...overrides,
  };
}

const LightboxHooksHarness: React.FC<{
  isOpen: boolean;
  hasMedia: boolean;
  activeMediaId: string | null;
  canZoom: boolean;
  swipeEnabled: boolean;
  stepGallery: (dir: 'prev' | 'next') => void;
  onSetZoomedMediaId: (id: string | null) => void;
}> = ({ isOpen, hasMedia, activeMediaId, canZoom, swipeEnabled, stepGallery, onSetZoomedMediaId }) => {
  useLightboxScrollLock(isOpen);
  useLightboxKeyboardNav({
    isOpen,
    hasMedia,
    activeMediaId,
    canZoom,
    stepGallery,
    onSetZoomedMediaId,
  });
  const swipe = useLightboxSwipe({ enabled: swipeEnabled, stepGallery });
  return (
    <div data-testid="swipe-stage" {...swipe}>
      <button type="button" data-testid="inner-btn">
        Action
      </button>
    </div>
  );
};

describe('usePersonMediaLightbox helpers and hooks', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
    document.body.style.overflow = '';
    document.documentElement.style.overscrollBehavior = '';
    vi.restoreAllMocks();
  });

  it('classifies zoomable image media, formats EDTF date ranges, and resolves active lightbox media', () => {
    const photo = makeMedia({ id: 'med-photo', kind: 'family_photo', file: '/media/portrait.jpg' });
    const pdf = makeMedia({ id: 'med-pdf', kind: 'document_scan', file: '  /media/deed.PDF  ' });
    const video = makeMedia({ id: 'med-video', kind: 'video_story', file: '/media/clip.mp4' });
    const audio = makeMedia({ id: 'med-audio', kind: 'audio_oral_history', file: '/media/story.mp3' });

    expect(isZoomableImageMedia(photo)).toBe(true);
    expect(isZoomableImageMedia(pdf)).toBe(false);
    expect(isZoomableImageMedia(video)).toBe(false);
    expect(isZoomableImageMedia(audio)).toBe(false);

    expect(formatMediaDateEdtf('  1902/1905  ')).toBe('1902–1905');

    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 0 }, [photo, pdf])).toBe(photo);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 5 }, [photo])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: pdf }, [photo])).toBe(pdf);
    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [photo])).toBeNull();
  });

  it('locks and restores scroll, handles keyboard navigation/zoom, and processes pointer swipes', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    // Closed state does not lock scroll or bind keydown
    act(() => {
      root?.render(
        <LightboxHooksHarness
          isOpen={false}
          hasMedia={true}
          activeMediaId="med-1"
          canZoom={true}
          swipeEnabled={false}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });
    expect(document.body.style.overflow).toBe('');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Open with media and zoom enabled
    act(() => {
      root?.render(
        <LightboxHooksHarness
          isOpen={true}
          hasMedia={true}
          activeMediaId="med-1"
          canZoom={true}
          swipeEnabled={true}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overscrollBehavior).toBe('none');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '_', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x', bubbles: true }));
    });
    expect(stepGallery).toHaveBeenCalledWith('next');
    expect(stepGallery).toHaveBeenCalledWith('prev');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith('med-1');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith(null);

    // Non-zoomable / no-media guard branches
    stepGallery.mockClear();
    onSetZoomedMediaId.mockClear();
    act(() => {
      root?.render(
        <LightboxHooksHarness
          isOpen={true}
          hasMedia={false}
          activeMediaId={null}
          canZoom={false}
          swipeEnabled={true}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(stepGallery).not.toHaveBeenCalled();
    expect(onSetZoomedMediaId).not.toHaveBeenCalled();

    // Swipe gestures: interactive target ignored, valid swipe triggers stepGallery, mismatch/cancel ignored
    const stage = container.querySelector('[data-testid="swipe-stage"]') as HTMLDivElement;
    const btn = container.querySelector('[data-testid="inner-btn"]') as HTMLButtonElement;
    const makePointer = (type: string, pointerId: number, clientX: number, clientY: number): Event => {
      const evt = new MouseEvent(type, { clientX, clientY, bubbles: true });
      Object.defineProperty(evt, 'pointerId', { value: pointerId });
      return evt;
    };

    act(() => {
      btn.dispatchEvent(makePointer('pointerdown', 1, 200, 100));
      stage.dispatchEvent(makePointer('pointerup', 1, 100, 100));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Valid next swipe
    act(() => {
      stage.dispatchEvent(makePointer('pointerdown', 2, 200, 100));
      stage.dispatchEvent(makePointer('pointerup', 2, 110, 105));
    });
    expect(stepGallery).toHaveBeenCalledWith('next');

    // Pointer mismatch + short non-swipe + pointercancel
    stepGallery.mockClear();
    act(() => {
      stage.dispatchEvent(makePointer('pointerdown', 3, 200, 100));
      stage.dispatchEvent(makePointer('pointerup', 99, 100, 100));
      stage.dispatchEvent(makePointer('pointercancel', 3, 180, 100));
      stage.dispatchEvent(makePointer('pointerup', 3, 100, 100));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Short swipe below threshold
    act(() => {
      stage.dispatchEvent(makePointer('pointerdown', 4, 200, 100));
      stage.dispatchEvent(makePointer('pointerup', 4, 195, 100));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Disabled swipe ignores pointerdown
    act(() => {
      root?.render(
        <LightboxHooksHarness
          isOpen={false}
          hasMedia={false}
          activeMediaId={null}
          canZoom={false}
          swipeEnabled={false}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });
    act(() => {
      stage.dispatchEvent(makePointer('pointerdown', 5, 200, 100));
      stage.dispatchEvent(makePointer('pointerup', 5, 100, 100));
    });
    expect(stepGallery).not.toHaveBeenCalled();
    expect(document.body.style.overflow).toBe('');
  });
});

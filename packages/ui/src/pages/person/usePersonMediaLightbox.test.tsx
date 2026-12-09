import type { MediaItem } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  formatMediaDateEdtf,
  isZoomableImageMedia,
  resolveActiveLightboxMedia,
  useLightboxKeyboardNav,
  useLightboxScrollLock,
  useLightboxSwipe,
} from './usePersonMediaLightbox.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1',
    kind: 'photograph',
    file: '/media/photo.jpg',
    caption: 'Synthetic family photograph',
    person_id: 'per_1',
    person_ids: ['per_1'],
    event_id: null,
    source_id: null,
    date_edtf: '1900-05',
    provenance: 'Archive',
    privacy_redacted: false,
    ...overrides,
  } as MediaItem;
}

interface HarnessProps {
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly swipeEnabled: boolean;
  readonly stepGallery: (dir: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (id: string | null) => void;
}

function LightboxHarness(props: HarnessProps) {
  useLightboxScrollLock(props.isOpen);
  useLightboxKeyboardNav({
    isOpen: props.isOpen,
    hasMedia: props.hasMedia,
    activeMediaId: props.activeMediaId,
    canZoom: props.canZoom,
    stepGallery: props.stepGallery,
    onSetZoomedMediaId: props.onSetZoomedMediaId,
  });
  const swipe = useLightboxSwipe({
    enabled: props.swipeEnabled,
    stepGallery: props.stepGallery,
  });
  return (
    <div
      data-testid="swipe-surface"
      onPointerDown={swipe.onPointerDown}
      onPointerUp={swipe.onPointerUp}
      onPointerCancel={swipe.onPointerCancel}
    >
      <button type="button" data-testid="inner-btn">
        Action
      </button>
    </div>
  );
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; clientX?: number; clientY?: number }
): void {
  const evt = new MouseEvent(type, {
    bubbles: true,
    cancelable: true,
    clientX: init.clientX ?? 0,
    clientY: init.clientY ?? 0,
  });
  Object.defineProperty(evt, 'pointerId', { value: init.pointerId });
  target.dispatchEvent(evt);
}

let activeRoot: Root | null = null;
let activeContainer: HTMLDivElement | null = null;

afterEach(() => {
  if (activeRoot) {
    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
  }
  if (activeContainer) {
    activeContainer.remove();
    activeContainer = null;
  }
});

describe('usePersonMediaLightbox helpers and hooks', () => {
  it('classifies zoomable media, formats EDTF ranges, and resolves active lightbox media', () => {
    expect(isZoomableImageMedia(makeMedia({ kind: 'family_photo', file: 'photo.jpg' }))).toBe(true);
    expect(isZoomableImageMedia(makeMedia({ kind: 'video_story', file: 'clip.mp4' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia({ kind: 'audio_oral_history', file: 'oral.mp3' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia({ kind: 'document_scan', file: 'deed.PDF ' }))).toBe(false);

    expect(formatMediaDateEdtf(' 1890/1905 ')).toBe('1890–1905');

    const m1 = makeMedia({ id: 'med_1' });
    const m2 = makeMedia({ id: 'med_2' });
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 1 }, [m1, m2])).toBe(m2);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 9 }, [m1, m2])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: m1 }, [m2])).toBe(m1);
    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [m1])).toBeNull();
  });

  it('locks body scroll while open, handles keyboard navigation/zoom, and handles pointer swipes', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    activeContainer = document.createElement('div');
    document.body.appendChild(activeContainer);
    activeRoot = createRoot(activeContainer);

    const renderWith = (props: HarnessProps): void => {
      act(() => {
        activeRoot?.render(<LightboxHarness {...props} />);
      });
    };

    // Closed state does not lock scroll or listen to keys
    renderWith({
      isOpen: false,
      hasMedia: true,
      activeMediaId: 'med_1',
      canZoom: true,
      swipeEnabled: false,
      stepGallery,
      onSetZoomedMediaId,
    });
    expect(document.body.style.overflow).not.toBe('hidden');
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(stepGallery).not.toHaveBeenCalled();

    // Disabled swipe ignores pointer events
    const surface = activeContainer.querySelector('[data-testid="swipe-surface"]')!;
    act(() => {
      dispatchPointer(surface, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 1, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Open state locks scroll and handles ArrowRight, ArrowLeft, +, =, -, _, 0
    renderWith({
      isOpen: true,
      hasMedia: true,
      activeMediaId: 'med_1',
      canZoom: true,
      swipeEnabled: true,
      stepGallery,
      onSetZoomedMediaId,
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overscrollBehavior).toBe('none');

    for (const key of ['ArrowRight', 'ArrowLeft', '+', '=', '-', '_', '0', 'Escape']) {
      window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
    }

    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(1, 'med_1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(2, 'med_1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(3, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(4, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(5, null);

    // Swipe on interactive child button is ignored
    const btn = activeContainer.querySelector('[data-testid="inner-btn"]')!;
    act(() => {
      dispatchPointer(btn, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 2, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).toHaveBeenCalledTimes(2);

    // Horizontal swipe triggers stepGallery; mismatched pointerId is ignored
    act(() => {
      dispatchPointer(surface, 'pointerdown', { pointerId: 3, clientX: 220, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 99, clientX: 40, clientY: 100 });
    });
    expect(stepGallery).toHaveBeenCalledTimes(2);
    act(() => {
      dispatchPointer(surface, 'pointerup', { pointerId: 3, clientX: 40, clientY: 100 });
    });
    expect(stepGallery).toHaveBeenCalledTimes(3);

    // Small drag (no direction) does not step
    act(() => {
      dispatchPointer(surface, 'pointerdown', { pointerId: 4, clientX: 100, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 4, clientX: 105, clientY: 102 });
    });
    expect(stepGallery).toHaveBeenCalledTimes(3);

    // Pointer cancel clears tracked origin
    act(() => {
      dispatchPointer(surface, 'pointerdown', { pointerId: 5, clientX: 220, clientY: 100 });
      dispatchPointer(surface, 'pointercancel', { pointerId: 99 });
      dispatchPointer(surface, 'pointercancel', { pointerId: 5 });
      dispatchPointer(surface, 'pointerup', { pointerId: 5, clientX: 40, clientY: 100 });
    });
    expect(stepGallery).toHaveBeenCalledTimes(3);

    // Non-zoomable / no-media keyboard state skips zoom and arrows
    renderWith({
      isOpen: true,
      hasMedia: false,
      activeMediaId: null,
      canZoom: false,
      swipeEnabled: true,
      stepGallery,
      onSetZoomedMediaId,
    });
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    expect(stepGallery).toHaveBeenCalledTimes(3);
    expect(onSetZoomedMediaId).toHaveBeenCalledTimes(5);

    act(() => {
      activeRoot?.unmount();
    });
    activeRoot = null;
    expect(document.body.style.overflow).not.toBe('hidden');
  });
});

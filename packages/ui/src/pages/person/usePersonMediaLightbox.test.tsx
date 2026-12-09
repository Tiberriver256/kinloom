import type { MediaItem } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  formatMediaDateEdtf,
  isZoomableImageMedia,
  resolveActiveLightboxMedia,
  useLightboxKeyboardNav,
  useLightboxScrollLock,
  useLightboxSwipe,
} from './usePersonMediaLightbox.js';

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1',
    file: '/media/portrait.jpg',
    caption: 'Archival portrait',
    kind: 'portrait',
    date_edtf: '1880/1890',
    source_id: null,
    person_id: 'per_1',
    person_ids: ['per_1'],
    event_id: null,
    provenance: null,
    ...overrides,
  };
}

function LightboxHookHarness({
  isOpen,
  hasMedia,
  activeMediaId,
  canZoom,
  swipeEnabled,
  stepGallery,
  onSetZoomedMediaId,
}: {
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly swipeEnabled: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (mediaId: string | null) => void;
}) {
  useLightboxScrollLock(isOpen);
  useLightboxKeyboardNav({
    isOpen,
    hasMedia,
    activeMediaId,
    canZoom,
    stepGallery,
    onSetZoomedMediaId,
  });
  const swipeHandlers = useLightboxSwipe({
    enabled: swipeEnabled,
    stepGallery,
  });

  return (
    <div data-testid="swipe-surface" {...swipeHandlers}>
      <button type="button" data-testid="inner-button">
        Control
      </button>
      <span data-testid="inner-text">Photo</span>
    </div>
  );
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointerup' | 'pointercancel',
  init: { readonly pointerId: number; readonly clientX?: number; readonly clientY?: number }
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

describe('usePersonMediaLightbox helpers and hooks', () => {
  let container: HTMLDivElement;
  let root: Root;

  beforeEach(() => {
    (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  });

  afterEach(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
    document.body.style.overflow = '';
    document.documentElement.style.overscrollBehavior = '';
  });

  it('classifies zoomable image media and formats EDTF date ranges', () => {
    expect(isZoomableImageMedia(makeMedia({ kind: 'portrait', file: '/media/photo.jpg' }))).toBe(true);
    expect(isZoomableImageMedia(makeMedia({ kind: 'document_scan', file: '/media/scan.PDF ' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia({ kind: 'video_story', file: '/media/clip.webm' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia({ kind: 'audio_oral_history', file: '/media/audio.mp3' }))).toBe(
      false
    );

    expect(formatMediaDateEdtf(' 1880/1890 ')).toBe('1880–1890');
    expect(formatMediaDateEdtf('1865')).toBe('1865');
  });

  it('resolves active lightbox media for gallery, single, and closed states', () => {
    const first = makeMedia({ id: 'med_1' });
    const second = makeMedia({ id: 'med_2' });
    const single = makeMedia({ id: 'med_single' });

    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [first, second])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 1 }, [first, second])).toBe(second);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 5 }, [first, second])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: single }, [first, second])).toBe(single);
  });

  it('locks body scroll while open and restores previous styles on close or unmount', () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overscrollBehavior = 'contain';

    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={false}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={true}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overscrollBehavior).toBe('contain');

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={true}
          hasMedia={true}
          activeMediaId="med_1"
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
      root.render(
        <LightboxHookHarness
          isOpen={false}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={true}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overscrollBehavior).toBe('contain');
  });

  it('handles keyboard navigation and zoom shortcuts across open/closed and zoomable/non-zoomable states', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={false}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={false}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={true}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={false}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '_' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'a' }));
    });

    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(1, 'med_1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(2, 'med_1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(3, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(4, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(5, null);

    stepGallery.mockClear();
    onSetZoomedMediaId.mockClear();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={true}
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
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    });

    expect(stepGallery).not.toHaveBeenCalled();
    expect(onSetZoomedMediaId).not.toHaveBeenCalled();
  });

  it('handles pointer swipe gestures, interactive targets, pointer mismatches, and cancellations', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={true}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={false}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    const surface = container.querySelector('[data-testid="swipe-surface"]');
    const button = container.querySelector('[data-testid="inner-button"]');
    const text = container.querySelector('[data-testid="inner-text"]');
    expect(surface).not.toBeNull();
    expect(button).not.toBeNull();
    expect(text).not.toBeNull();
    if (!surface || !button || !text) return;

    // Disabled swipe ignores pointer events
    act(() => {
      dispatchPointer(text, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 1, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    act(() => {
      root.render(
        <LightboxHookHarness
          isOpen={true}
          hasMedia={true}
          activeMediaId="med_1"
          canZoom={true}
          swipeEnabled={true}
          stepGallery={stepGallery}
          onSetZoomedMediaId={onSetZoomedMediaId}
        />
      );
    });

    // Interactive child button ignores swipe start
    act(() => {
      dispatchPointer(button, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 2, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Pointer up without origin or mismatched pointerId is ignored
    act(() => {
      dispatchPointer(surface, 'pointerup', { pointerId: 99, clientX: 50, clientY: 100 });
      dispatchPointer(text, 'pointerdown', { pointerId: 3, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 4, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Pointer cancel with mismatched pointerId keeps origin; matching pointerId clears it
    act(() => {
      dispatchPointer(surface, 'pointercancel', { pointerId: 999 });
      dispatchPointer(surface, 'pointercancel', { pointerId: 3 });
      dispatchPointer(surface, 'pointerup', { pointerId: 3, clientX: 50, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Small movement does not trigger swipe
    act(() => {
      dispatchPointer(text, 'pointerdown', { pointerId: 5, clientX: 200, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 5, clientX: 190, clientY: 100 });
    });
    expect(stepGallery).not.toHaveBeenCalled();

    // Horizontal swipe left -> next, swipe right -> prev
    act(() => {
      dispatchPointer(text, 'pointerdown', { pointerId: 6, clientX: 250, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 6, clientX: 100, clientY: 102 });
      dispatchPointer(text, 'pointerdown', { pointerId: 7, clientX: 100, clientY: 100 });
      dispatchPointer(surface, 'pointerup', { pointerId: 7, clientX: 250, clientY: 102 });
    });
    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');
  });
});

import type { MediaItem } from '@kinloom/core';
import type React from 'react';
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

const roots: Root[] = [];

function mount(el: React.ReactElement): {
  container: HTMLDivElement;
  rerender: (next: React.ReactElement) => void;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(el);
  });
  return {
    container,
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
    unmount: () => {
      act(() => {
        root.unmount();
      });
    },
  };
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    act(() => {
      root?.unmount();
    });
  }
  document.body.innerHTML = '';
});

function makeMedia(id: string, overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id,
    kind: 'family_photo',
    file: `/media/${id}.jpg`,
    caption: `Caption ${id}`,
    person_ids: ['p_1'],
    ...overrides,
  };
}

function ScrollLockHarness({ isOpen }: { readonly isOpen: boolean }) {
  useLightboxScrollLock(isOpen);
  return null;
}

function KeyboardNavHarness(props: {
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (mediaId: string | null) => void;
}) {
  useLightboxKeyboardNav(props);
  return null;
}

function SwipeHarness({
  enabled,
  stepGallery,
  onHandlers,
}: {
  readonly enabled: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
  readonly onHandlers: (h: ReturnType<typeof useLightboxSwipe>) => void;
}) {
  const handlers = useLightboxSwipe({ enabled, stepGallery });
  onHandlers(handlers);
  return (
    <div data-testid="swipe-surface">
      <button type="button" data-testid="swipe-btn">
        Control
      </button>
    </div>
  );
}

describe('usePersonMediaLightbox', () => {
  it('classifies zoomable media and formats EDTF dates', () => {
    expect(isZoomableImageMedia(makeMedia('m1', { kind: 'family_photo', file: '/a.jpg' }))).toBe(true);
    expect(isZoomableImageMedia(makeMedia('m2', { kind: 'video_story', file: '/a.mp4' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia('m3', { kind: 'audio_oral_history', file: '/a.mp3' }))).toBe(false);
    expect(isZoomableImageMedia(makeMedia('m4', { kind: 'document_scan', file: '  /doc.PDF  ' }))).toBe(
      false
    );

    expect(formatMediaDateEdtf(' 1880/1885 ')).toBe('1880–1885');
    expect(formatMediaDateEdtf('1901-04-02')).toBe('1901-04-02');
  });

  it('resolves active lightbox media for gallery, single, and closed states', () => {
    const items = [makeMedia('m1'), makeMedia('m2')];
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 1 }, items)).toEqual(items[1]);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 99 }, items)).toBeNull();
    const single = makeMedia('m3');
    expect(resolveActiveLightboxMedia({ kind: 'single', media: single }, items)).toEqual(single);
    expect(resolveActiveLightboxMedia({ kind: 'closed' }, items)).toBeNull();
  });

  it('locks and restores document scroll styles when open', () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overscrollBehavior = 'contain';

    const { rerender, unmount } = mount(<ScrollLockHarness isOpen={false} />);
    expect(document.body.style.overflow).toBe('auto');

    rerender(<ScrollLockHarness isOpen={true} />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overscrollBehavior).toBe('none');

    unmount();
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overscrollBehavior).toBe('contain');
  });

  it('handles keyboard navigation and zoom shortcuts when open', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    const { rerender, unmount } = mount(
      <KeyboardNavHarness
        isOpen={false}
        hasMedia={true}
        activeMediaId="m1"
        canZoom={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    rerender(
      <KeyboardNavHarness
        isOpen={true}
        hasMedia={true}
        activeMediaId="m1"
        canZoom={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '=' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '-' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '_' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '0' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'x' }));
    });

    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith('m1');
    expect(onSetZoomedMediaId).toHaveBeenCalledWith(null);

    onSetZoomedMediaId.mockClear();
    stepGallery.mockClear();
    rerender(
      <KeyboardNavHarness
        isOpen={true}
        hasMedia={false}
        activeMediaId={null}
        canZoom={false}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    });
    expect(stepGallery).not.toHaveBeenCalled();
    expect(onSetZoomedMediaId).not.toHaveBeenCalled();

    unmount();
  });

  it('handles pointer swipe gestures, interactive target ignore, pointer mismatch, and cancel', () => {
    const stepGallery = vi.fn();
    const handlersBox: { current: ReturnType<typeof useLightboxSwipe> | null } = { current: null };
    const { container, rerender } = mount(
      <SwipeHarness
        enabled={true}
        stepGallery={stepGallery}
        onHandlers={(h) => {
          handlersBox.current = h;
        }}
      />
    );
    const surface = container.querySelector('[data-testid="swipe-surface"]') as HTMLDivElement;
    const button = container.querySelector('[data-testid="swipe-btn"]') as HTMLButtonElement;

    const ptrEvt = (target: EventTarget, pointerId: number, clientX: number, clientY: number) =>
      ({ target, pointerId, clientX, clientY }) as unknown as React.PointerEvent<HTMLDivElement>;

    // Interactive target ignored
    handlersBox.current?.onPointerDown(ptrEvt(button, 1, 200, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 1, 50, 100));
    expect(stepGallery).not.toHaveBeenCalled();

    // Pointer up without origin ignored
    handlersBox.current?.onPointerUp(ptrEvt(surface, 2, 50, 100));
    expect(stepGallery).not.toHaveBeenCalled();

    // Mismatched pointerId ignored on up and cancel
    handlersBox.current?.onPointerDown(ptrEvt(surface, 3, 200, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 4, 50, 100));
    handlersBox.current?.onPointerCancel(ptrEvt(surface, 4, 50, 100));
    expect(stepGallery).not.toHaveBeenCalled();

    // Matching pointerCancel clears origin
    handlersBox.current?.onPointerCancel(ptrEvt(surface, 3, 50, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 3, 50, 100));
    expect(stepGallery).not.toHaveBeenCalled();

    // Valid horizontal swipe left -> next, right -> prev
    handlersBox.current?.onPointerDown(ptrEvt(surface, 5, 240, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 5, 80, 105));
    expect(stepGallery).toHaveBeenCalledWith('next');

    handlersBox.current?.onPointerDown(ptrEvt(surface, 6, 80, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 6, 240, 102));
    expect(stepGallery).toHaveBeenCalledWith('prev');

    // Vertical movement does not step gallery
    stepGallery.mockClear();
    handlersBox.current?.onPointerDown(ptrEvt(surface, 7, 100, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 7, 105, 260));
    expect(stepGallery).not.toHaveBeenCalled();

    // Disabled swipe ignores pointerDown
    rerender(
      <SwipeHarness
        enabled={false}
        stepGallery={stepGallery}
        onHandlers={(h) => {
          handlersBox.current = h;
        }}
      />
    );
    handlersBox.current?.onPointerDown(ptrEvt(surface, 8, 240, 100));
    handlersBox.current?.onPointerUp(ptrEvt(surface, 8, 80, 100));
    expect(stepGallery).not.toHaveBeenCalled();
  });
});

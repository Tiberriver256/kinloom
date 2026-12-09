// @vitest-environment jsdom
import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { act, createRef } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { MapEmptyCanvasOverlay } from '../map/MapStatusShells.js';
import { PersonMediaLightboxHeader } from './PersonMediaLightboxHeader.js';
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
    id: 'm1',
    kind: 'family_photo',
    file: 'media/portrait.jpg',
    caption: 'Arthur Stout portrait',
    date_edtf: '1898/1902',
    person_ids: ['p1'],
    provenance: 'Family archive',
    ...overrides,
  };
}

const HookHarness: React.FC<{
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly swipeEnabled: boolean;
  readonly stepGallery: (dir: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (id: string | null) => void;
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
  const swipeHandlers = useLightboxSwipe({ enabled: swipeEnabled, stepGallery });
  return (
    <div data-testid="swipe-stage" {...swipeHandlers}>
      <button type="button" data-testid="inner-btn">
        Action
      </button>
    </div>
  );
};

let container: HTMLDivElement | null = null;
let root: Root | null = null;

function mount(element: React.ReactElement): HTMLDivElement {
  if (!container) {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
  }
  act(() => {
    root?.render(element);
  });
  return container;
}

function dispatchPointer(
  target: Element,
  type: 'pointerdown' | 'pointerup' | 'pointercancel',
  init: { pointerId: number; clientX: number; clientY: number }
): void {
  const ev = new Event(type, { bubbles: true, cancelable: true }) as PointerEvent;
  Object.defineProperties(ev, {
    pointerId: { value: init.pointerId },
    clientX: { value: init.clientX },
    clientY: { value: init.clientY },
  });
  act(() => {
    target.dispatchEvent(ev);
  });
}

afterEach(() => {
  if (root) {
    act(() => {
      root?.unmount();
    });
    root = null;
  }
  if (container) {
    container.remove();
    container = null;
  }
  document.body.style.overflow = '';
  document.documentElement.style.overscrollBehavior = '';
});

describe('usePersonMediaLightbox utilities and hooks', () => {
  it('covers pure helpers isZoomableImageMedia, formatMediaDateEdtf, and resolveActiveLightboxMedia', () => {
    const photo = makeMedia({ id: 'm-photo', kind: 'family_photo', file: 'media/a.jpg' });
    const pdfDoc = makeMedia({ id: 'm-pdf', kind: 'document_scan', file: 'media/deed.PDF ' });
    const video = makeMedia({ id: 'm-vid', kind: 'video_story', file: 'media/clip.mp4' });
    const audio = makeMedia({ id: 'm-aud', kind: 'audio_oral_history', file: 'media/oral.mp3' });

    expect(isZoomableImageMedia(photo)).toBe(true);
    expect(isZoomableImageMedia(pdfDoc)).toBe(false);
    expect(isZoomableImageMedia(video)).toBe(false);
    expect(isZoomableImageMedia(audio)).toBe(false);
    expect(formatMediaDateEdtf(' 1898/1902 ')).toBe('1898–1902');

    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 0 }, [photo])).toBe(photo);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 5 }, [photo])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: pdfDoc }, [photo])).toBe(pdfDoc);
    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [photo])).toBeNull();
  });

  it('locks scroll when open, handles keyboard navigation/zoom shortcuts, and processes swipe gestures', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    const host = mount(
      <HookHarness
        isOpen={false}
        hasMedia={true}
        activeMediaId="m1"
        canZoom={true}
        swipeEnabled={false}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    expect(document.body.style.overflow).toBe('');
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    });
    expect(stepGallery).not.toHaveBeenCalled();

    const stage = host.querySelector('[data-testid="swipe-stage"]')!;
    dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 50, clientY: 100 });
    expect(stepGallery).not.toHaveBeenCalled();

    // Open with canZoom=true and swipeEnabled=true
    mount(
      <HookHarness
        isOpen={true}
        hasMedia={true}
        activeMediaId="m1"
        canZoom={true}
        swipeEnabled={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overscrollBehavior).toBe('none');

    for (const key of ['ArrowRight', 'ArrowLeft', '+', '=', '-', '_', '0', 'x']) {
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key, cancelable: true }));
      });
    }
    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(1, 'm1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(2, 'm1');
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(3, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(4, null);
    expect(onSetZoomedMediaId).toHaveBeenNthCalledWith(5, null);

    // Swipe on interactive child button is ignored
    const btn = host.querySelector('[data-testid="inner-btn"]')!;
    dispatchPointer(btn, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 50, clientY: 100 });
    expect(stepGallery).toHaveBeenCalledTimes(2);

    // Mismatched pointerId on pointerUp and pointerCancel
    dispatchPointer(stage, 'pointerdown', { pointerId: 3, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 99, clientX: 50, clientY: 100 });
    dispatchPointer(stage, 'pointercancel', { pointerId: 99, clientX: 50, clientY: 100 });
    dispatchPointer(stage, 'pointercancel', { pointerId: 3, clientX: 50, clientY: 100 });

    // Valid swipe left -> next, small non-swipe -> ignored
    dispatchPointer(stage, 'pointerdown', { pointerId: 4, clientX: 240, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 4, clientX: 100, clientY: 105 });
    expect(stepGallery).toHaveBeenLastCalledWith('next');

    dispatchPointer(stage, 'pointerdown', { pointerId: 5, clientX: 100, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 5, clientX: 105, clientY: 100 });
    expect(stepGallery).toHaveBeenCalledTimes(3);

    // Open with canZoom=false ignores zoom keys
    mount(
      <HookHarness
        isOpen={true}
        hasMedia={false}
        activeMediaId={null}
        canZoom={false}
        swipeEnabled={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    });
    expect(onSetZoomedMediaId).toHaveBeenCalledTimes(5);
  });
});

describe('PersonMediaLightboxHeader and MapEmptyCanvasOverlay', () => {
  it('renders PersonMediaLightboxHeader controls in gallery and single-item zoom states', () => {
    const onToggleZoom = vi.fn();
    const onStepGallery = vi.fn();
    const onClose = vi.fn();
    const closeBtnRef = createRef<HTMLButtonElement | null>();

    const host = mount(
      <PersonMediaLightboxHeader
        activeMedia={makeMedia()}
        galleryIndex={1}
        galleryCount={3}
        canZoom={true}
        isZoomed={false}
        closeBtnRef={closeBtnRef}
        onToggleZoom={onToggleZoom}
        onStepGallery={onStepGallery}
        onClose={onClose}
      />
    );

    expect(host.textContent).toContain('2 / 3');
    act(() => {
      (host.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement).click();
      (host.querySelector('button[aria-label="Previous media item"]') as HTMLButtonElement).click();
      (host.querySelector('button[aria-label="Next media item"]') as HTMLButtonElement).click();
      closeBtnRef.current?.click();
    });
    expect(onToggleZoom).toHaveBeenCalledTimes(1);
    expect(onStepGallery).toHaveBeenNthCalledWith(1, 'prev');
    expect(onStepGallery).toHaveBeenNthCalledWith(2, 'next');
    expect(onClose).toHaveBeenCalledTimes(1);

    mount(
      <PersonMediaLightboxHeader
        activeMedia={makeMedia({ kind: 'custom_kind' as MediaItem['kind'] })}
        galleryIndex={null}
        galleryCount={1}
        canZoom={true}
        isZoomed={true}
        closeBtnRef={closeBtnRef}
        onToggleZoom={onToggleZoom}
        onStepGallery={onStepGallery}
        onClose={onClose}
      />
    );
    expect(host.querySelector('button[aria-label="Reset zoom"]')?.textContent).toBe('100%');
    expect(host.textContent).toContain('custom_kind');
    expect(host.querySelector('button[aria-label="Previous media item"]')).toBeNull();
  });

  it('renders MapEmptyCanvasOverlay in editable and read-only modes', () => {
    const openGuide = vi.fn();
    const onboarding = { openGuide } as unknown as OnboardingContextValue;

    const host = mount(
      <MemoryRouter>
        <MapEmptyCanvasOverlay canEdit={true} onboarding={onboarding} />
      </MemoryRouter>
    );
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/places');
    act(() => {
      host.querySelector('button')?.click();
    });
    expect(openGuide).toHaveBeenCalledWith('core-map-timeline');

    mount(
      <MemoryRouter>
        <MapEmptyCanvasOverlay canEdit={false} onboarding={null} />
      </MemoryRouter>
    );
    expect(host.querySelector('a')?.getAttribute('href')).toBe('/');
    expect(host.querySelector('button')).toBeNull();
  });
});

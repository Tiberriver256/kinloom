/** @vitest-environment jsdom */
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

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Array<{ root: Root; container: HTMLDivElement }> = [];

function mount(node: React.ReactElement): {
  container: HTMLDivElement;
  rerender: (next: React.ReactElement) => void;
} {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => {
    root.render(node);
  });
  return {
    container,
    rerender: (next: React.ReactElement) => {
      act(() => {
        root.render(next);
      });
    },
  };
}

afterEach(() => {
  while (roots.length > 0) {
    const entry = roots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  document.body.style.overflow = '';
  document.documentElement.style.overscrollBehavior = '';
  vi.restoreAllMocks();
});

const PHOTO_MEDIA: MediaItem = {
  id: 'media-photo',
  kind: 'portrait',
  file: '/media/portrait.jpg',
  caption: 'Portrait',
};

const PDF_MEDIA: MediaItem = {
  id: 'media-pdf',
  kind: 'document_scan',
  file: ' /media/Deed.PDF ',
  caption: 'Deed scan',
};

const VIDEO_MEDIA: MediaItem = {
  id: 'media-video',
  kind: 'video_story',
  file: '/media/story.mp4',
  caption: 'Video story',
};

const AUDIO_MEDIA: MediaItem = {
  id: 'media-audio',
  kind: 'audio_oral_history',
  file: '/media/oral.mp3',
  caption: 'Oral history',
};

describe('usePersonMediaLightbox pure helpers', () => {
  it('classifies zoomable image media and rejects video, audio, and PDFs', () => {
    expect(isZoomableImageMedia(PHOTO_MEDIA)).toBe(true);
    expect(isZoomableImageMedia(PDF_MEDIA)).toBe(false);
    expect(isZoomableImageMedia(VIDEO_MEDIA)).toBe(false);
    expect(isZoomableImageMedia(AUDIO_MEDIA)).toBe(false);
  });

  it('formats EDTF media dates by trimming and replacing slashes with en-dashes', () => {
    expect(formatMediaDateEdtf(' 1860/1865 ')).toBe('1860–1865');
    expect(formatMediaDateEdtf('1862-05-01')).toBe('1862-05-01');
  });

  it('resolves active lightbox media for gallery, single, and closed states', () => {
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 0 }, [PHOTO_MEDIA])).toEqual(PHOTO_MEDIA);
    expect(resolveActiveLightboxMedia({ kind: 'gallery', index: 5 }, [PHOTO_MEDIA])).toBeNull();
    expect(resolveActiveLightboxMedia({ kind: 'single', media: PDF_MEDIA }, [PHOTO_MEDIA])).toEqual(
      PDF_MEDIA
    );
    expect(resolveActiveLightboxMedia({ kind: 'closed' }, [PHOTO_MEDIA])).toBeNull();
  });
});

const ScrollLockHarness: React.FC<{ readonly open: boolean }> = ({ open }) => {
  useLightboxScrollLock(open);
  return null;
};

interface KeyboardNavHarnessProps {
  readonly isOpen: boolean;
  readonly hasMedia: boolean;
  readonly activeMediaId: string | null;
  readonly canZoom: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
  readonly onSetZoomedMediaId: (mediaId: string | null) => void;
}

const KeyboardNavHarness: React.FC<KeyboardNavHarnessProps> = (props) => {
  useLightboxKeyboardNav(props);
  return null;
};

interface SwipeHarnessProps {
  readonly enabled: boolean;
  readonly stepGallery: (direction: 'prev' | 'next') => void;
}

const SwipeHarness: React.FC<SwipeHarnessProps> = ({ enabled, stepGallery }) => {
  const handlers = useLightboxSwipe({ enabled, stepGallery });
  return (
    <div data-testid="stage" {...handlers}>
      <button type="button" data-testid="inner-btn">
        Action
      </button>
      <span data-testid="inner-span">Caption</span>
    </div>
  );
};

describe('useLightboxScrollLock', () => {
  it('locks scroll when open and restores previous body and html styles on close/unmount', () => {
    document.body.style.overflow = 'auto';
    document.documentElement.style.overscrollBehavior = 'contain';

    const { rerender } = mount(<ScrollLockHarness open={false} />);
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overscrollBehavior).toBe('contain');

    rerender(<ScrollLockHarness open={true} />);
    expect(document.body.style.overflow).toBe('hidden');
    expect(document.documentElement.style.overscrollBehavior).toBe('none');

    rerender(<ScrollLockHarness open={false} />);
    expect(document.body.style.overflow).toBe('auto');
    expect(document.documentElement.style.overscrollBehavior).toBe('contain');
  });
});

describe('useLightboxKeyboardNav', () => {
  it('handles arrow navigation, zoom in/out keys, and guard conditions', () => {
    const stepGallery = vi.fn();
    const onSetZoomedMediaId = vi.fn();

    // Closed: keydown events are ignored
    const { rerender } = mount(
      <KeyboardNavHarness
        isOpen={false}
        hasMedia={true}
        activeMediaId="media-photo"
        canZoom={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    expect(stepGallery).not.toHaveBeenCalled();

    // Open with media and zoom enabled
    rerender(
      <KeyboardNavHarness
        isOpen={true}
        hasMedia={true}
        activeMediaId="media-photo"
        canZoom={true}
        stepGallery={stepGallery}
        onSetZoomedMediaId={onSetZoomedMediaId}
      />
    );
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    expect(stepGallery).toHaveBeenNthCalledWith(1, 'next');
    expect(stepGallery).toHaveBeenNthCalledWith(2, 'prev');

    for (const key of ['+', '=']) {
      const ev = new KeyboardEvent('keydown', { key, cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(onSetZoomedMediaId).toHaveBeenCalledWith('media-photo');

    for (const key of ['-', '_', '0']) {
      const ev = new KeyboardEvent('keydown', { key, cancelable: true });
      window.dispatchEvent(ev);
      expect(ev.defaultPrevented).toBe(true);
    }
    expect(onSetZoomedMediaId).toHaveBeenCalledWith(null);

    // Unrelated key does nothing
    const callsBefore = onSetZoomedMediaId.mock.calls.length;
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    expect(onSetZoomedMediaId.mock.calls.length).toBe(callsBefore);

    // hasMedia=false and canZoom=false / activeMediaId=null guard branches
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
    stepGallery.mockClear();
    onSetZoomedMediaId.mockClear();
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft' }));
    window.dispatchEvent(new KeyboardEvent('keydown', { key: '+' }));
    expect(stepGallery).not.toHaveBeenCalled();
    expect(onSetZoomedMediaId).not.toHaveBeenCalled();
  });
});

describe('useLightboxSwipe', () => {
  it('detects horizontal swipes, ignores interactive targets/vertical swipes/mismatched pointers, and handles cancel', () => {
    const stepGallery = vi.fn();

    const { container, rerender } = mount(<SwipeHarness enabled={false} stepGallery={stepGallery} />);
    const stage = container.querySelector('[data-testid="stage"]') as HTMLDivElement;

    const dispatchPointer = (
      target: Element,
      type: string,
      init: { pointerId: number; clientX: number; clientY: number }
    ) => {
      const ev = new MouseEvent(type, { bubbles: true, clientX: init.clientX, clientY: init.clientY });
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
      target.dispatchEvent(ev);
    };

    // Disabled -> ignored
    dispatchPointer(stage, 'pointerdown', { pointerId: 1, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 1, clientX: 50, clientY: 100 });
    expect(stepGallery).not.toHaveBeenCalled();

    // Enabled
    rerender(<SwipeHarness enabled={true} stepGallery={stepGallery} />);

    // Interactive child target -> ignored
    const innerBtn = container.querySelector('[data-testid="inner-btn"]') as HTMLButtonElement;
    dispatchPointer(innerBtn, 'pointerdown', { pointerId: 2, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 2, clientX: 50, clientY: 100 });
    expect(stepGallery).not.toHaveBeenCalled();

    // Horizontal swipe left -> next
    const innerSpan = container.querySelector('[data-testid="inner-span"]') as HTMLSpanElement;
    dispatchPointer(innerSpan, 'pointerdown', { pointerId: 3, clientX: 240, clientY: 100 });
    // Mismatched pointerId on pointerup is ignored
    dispatchPointer(stage, 'pointerup', { pointerId: 99, clientX: 100, clientY: 100 });
    expect(stepGallery).not.toHaveBeenCalled();
    // Matching pointerId completes swipe
    dispatchPointer(stage, 'pointerup', { pointerId: 3, clientX: 100, clientY: 105 });
    expect(stepGallery).toHaveBeenCalledWith('next');

    // Horizontal swipe right -> prev
    dispatchPointer(stage, 'pointerdown', { pointerId: 4, clientX: 100, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 4, clientX: 240, clientY: 102 });
    expect(stepGallery).toHaveBeenCalledWith('prev');

    // Vertical swipe -> no stepGallery call
    stepGallery.mockClear();
    dispatchPointer(stage, 'pointerdown', { pointerId: 5, clientX: 100, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 5, clientX: 105, clientY: 250 });
    expect(stepGallery).not.toHaveBeenCalled();

    // pointercancel clears matching origin and ignores mismatched pointerId
    dispatchPointer(stage, 'pointerdown', { pointerId: 6, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointercancel', { pointerId: 99, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointercancel', { pointerId: 6, clientX: 200, clientY: 100 });
    dispatchPointer(stage, 'pointerup', { pointerId: 6, clientX: 50, clientY: 100 });
    expect(stepGallery).not.toHaveBeenCalled();
  });
});

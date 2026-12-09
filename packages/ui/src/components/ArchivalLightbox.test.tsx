/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  clampLightboxZoom,
  resolveLightboxSwipeDirection,
  stepLightboxIndex,
  validateImageUploadCandidates,
} from '../lib/lightboxModel.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from './ArchivalLightbox.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const ITEMS: readonly ArchivalLightboxItem[] = [
  {
    id: 'img-1',
    url: '/media/photo-1.jpg',
    alt: 'Photo One Alt',
    caption: 'Homestead 1890',
    meta: '1890 · Glass Plate',
  },
  { id: 'img-2', url: '/media/photo-2.jpg', alt: 'Photo Two Alt', caption: '' },
];

describe('ArchivalLightbox behavioral interactions', () => {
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
    vi.restoreAllMocks();
  });

  it('resolves horizontal 1x swipe directions, zoom clamping, index wrapping, and image upload validation', () => {
    expect(resolveLightboxSwipeDirection(-72, 10)).toBe('next');
    expect(resolveLightboxSwipeDirection(80, -12)).toBe('prev');
    expect(resolveLightboxSwipeDirection(-20, 0)).toBeNull();
    expect(resolveLightboxSwipeDirection(-60, 55)).toBeNull();
    expect(resolveLightboxSwipeDirection(Number.NaN, 0)).toBeNull();

    expect(clampLightboxZoom(Number.NaN)).toBe(1);
    expect(stepLightboxIndex(0, 0, 'next')).toBe(0);

    const validation = validateImageUploadCandidates([
      { name: 'scan.jpg', type: 'image/jpeg; charset=binary', size: 2048 },
      { name: '   ', type: 'image/png', size: 0 },
      { name: 'huge.png', type: 'image/png', size: 20 * 1024 * 1024 },
      { name: 'doc.pdf', type: 'application/pdf', size: 1024 },
      { name: 'mystery.bin', type: '', size: 512 },
    ]);
    expect(validation.accepted.map((f) => f.name)).toEqual(['scan.jpg']);
    expect(validation.errors).toEqual([
      'Selected file: file is empty.',
      'huge.png: exceeds the 10 MB limit.',
      'doc.pdf: unsupported image type (application/pdf). Use JPEG, PNG, or WebP.',
      'mystery.bin: unsupported image type (unknown). Use JPEG, PNG, or WebP.',
    ]);
  });

  it('returns null when closed and supports zoom, keyboard pan, wheel zoom, pointer drag, swipe navigation, caption deduplication, scroll lock, and light-dismiss', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onClose = vi.fn();
    const onChangeIndex = vi.fn();

    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={null} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });
    expect(container.querySelector('dialog')).toBeNull();
    expect(document.body.style.overflow).toBe('');

    // Render open at index 0 — locks background scroll, uses domain-neutral thumbnail nav label, and shows distinct alt in footer
    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={0} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(dialog.getAttribute('aria-modal')).toBe('true');
    expect(document.body.style.overflow).toBe('hidden');
    expect(dialog.querySelector('h2')?.textContent).toBe('Homestead 1890');
    expect(dialog.querySelector('footer')?.textContent).toContain('Photo One Alt');
    expect(dialog.querySelector('nav')?.getAttribute('aria-label')).toBe('Archival photo thumbnails');
    expect(container.textContent).toContain('1 / 2');
    expect(container.textContent).toContain('100%');

    // Mock bounding rect on dialog
    vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
      left: 100,
      top: 100,
      right: 500,
      bottom: 500,
      width: 400,
      height: 400,
      x: 100,
      y: 100,
      toJSON: () => ({}),
    });

    // At 1x zoom, ArrowRight / ArrowLeft navigate items, and Prev / Next / Thumbnail buttons work
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);

    const prevBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Previous photo"]');
    const nextBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Next photo"]');
    const thumbBtns = dialog.querySelectorAll<HTMLButtonElement>('nav button');
    act(() => {
      prevBtn?.click();
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);
    act(() => {
      nextBtn?.click();
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);
    act(() => {
      thumbBtns[1]?.click();
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);

    // At 1x zoom, horizontal pointer swipe left -> next, swipe right -> prev, pointermove when idle -> no-op
    const stage = dialog.querySelector('[class*="stage"]') as HTMLDivElement | null;
    expect(stage).not.toBeNull();
    if (stage) {
      onChangeIndex.mockClear();
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointermove', { clientX: 210, clientY: 200, bubbles: true }));
      });
      // Swipe left -> next (index 1)
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerdown', { clientX: 260, clientY: 200, bubbles: true }));
        stage.dispatchEvent(new MouseEvent('pointerup', { clientX: 160, clientY: 205, bubbles: true }));
      });
      expect(onChangeIndex).toHaveBeenCalledTimes(1);
      expect(onChangeIndex).toHaveBeenLastCalledWith(1);

      // Swipe right -> prev (wraps to index 1)
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerdown', { clientX: 140, clientY: 200, bubbles: true }));
        stage.dispatchEvent(new MouseEvent('pointerup', { clientX: 250, clientY: 204, bubbles: true }));
      });
      expect(onChangeIndex).toHaveBeenCalledTimes(2);

      // Cancelled pointer gesture does not navigate
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerdown', { clientX: 260, clientY: 200, bubbles: true }));
        stage.dispatchEvent(new MouseEvent('pointercancel', { clientX: 100, clientY: 200, bubbles: true }));
      });
      expect(onChangeIndex).toHaveBeenCalledTimes(2);

      // Short tap on stage does not navigate
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerdown', { clientX: 200, clientY: 200, bubbles: true }));
        stage.dispatchEvent(new MouseEvent('pointerup', { clientX: 205, clientY: 202, bubbles: true }));
      });
      expect(onChangeIndex).toHaveBeenCalledTimes(2);

      // Pointerdown on nav button inside stage ignores swipe tracking
      act(() => {
        nextBtn?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 300, clientY: 200, bubbles: true }));
        stage.dispatchEvent(new MouseEvent('pointerup', { clientX: 120, clientY: 200, bubbles: true }));
      });
      expect(onChangeIndex).toHaveBeenCalledTimes(2);
    }

    // Zoom in via '+' key, '-' key, '0' key, and buttons
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(container.textContent).not.toContain('100%');

    // Keyboard pan while zoomed in (+ unhandled key no-op)
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Tab']) {
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    }

    // Pointer drag pan on stage when zoomed
    if (stage) {
      vi.spyOn(stage, 'getBoundingClientRect').mockReturnValue({
        left: 0,
        top: 0,
        right: 600,
        bottom: 400,
        width: 600,
        height: 400,
        x: 0,
        y: 0,
        toJSON: () => ({}),
      });
      stage.setPointerCapture = vi.fn();
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerdown', { clientX: 200, clientY: 200, bubbles: true }));
      });
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointermove', { clientX: 240, clientY: 230, bubbles: true }));
      });
      act(() => {
        stage.dispatchEvent(new MouseEvent('pointerup', { clientX: 240, clientY: 230, bubbles: true }));
      });

      // Wheel zoom in & out
      act(() => {
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: -120, bubbles: true }));
      });
      act(() => {
        stage.dispatchEvent(new WheelEvent('wheel', { deltaY: 120, bubbles: true }));
      });
    }

    // Zoom out key '-' and reset key '0'
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '_', bubbles: true }));
    });
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });
    expect(container.textContent).toContain('100%');

    // Toolbar buttons: Zoom in, Zoom out, Reset
    const zoomInBtn = dialog.querySelector('button[aria-label="Zoom in"]') as HTMLButtonElement | null;
    const zoomOutBtn = dialog.querySelector('button[aria-label="Zoom out"]') as HTMLButtonElement | null;
    const resetBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Reset');
    act(() => {
      zoomInBtn?.click();
    });
    expect(container.textContent).not.toContain('100%');
    act(() => {
      zoomOutBtn?.click();
    });
    act(() => {
      zoomInBtn?.click();
    });
    act(() => {
      resetBtn?.click();
    });
    expect(container.textContent).toContain('100%');

    // Light-dismiss pointerdown outside followed by pointerup inside (cancels), inside/inside (no-op), outside/outside (closes)
    act(() => {
      dialog.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }));
      dialog.dispatchEvent(new MouseEvent('pointerup', { clientX: 250, clientY: 250, bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      dialog.dispatchEvent(new MouseEvent('pointerdown', { clientX: 250, clientY: 250, bubbles: true }));
      dialog.dispatchEvent(new MouseEvent('pointerup', { clientX: 250, clientY: 250, bubbles: true }));
    });
    expect(onClose).not.toHaveBeenCalled();

    act(() => {
      dialog.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }));
      dialog.dispatchEvent(new MouseEvent('pointerup', { clientX: 10, clientY: 10, bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(1);

    // Escape key in jsdom fallback calls onClose
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
    });
    expect(onClose).toHaveBeenCalledTimes(2);

    // Close button calls onClose
    const closeBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close');
    act(() => {
      closeBtn?.click();
    });
    expect(onClose).toHaveBeenCalledTimes(3);

    // Native 'close' event on dialog triggers onClose
    act(() => {
      dialog.dispatchEvent(new Event('close'));
    });
    expect(onClose).toHaveBeenCalledTimes(4);

    // Switch to item 2 (empty caption falls back to alt in h1 without repeating identical text in footer <p>)
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={ITEMS}
          activeIndex={1}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
          thumbnailsAriaLabel="Custom album thumbnails"
        />
      );
    });
    expect(dialog.querySelector('h2')?.textContent).toBe('Photo Two Alt');
    expect(dialog.querySelector('footer p')).toBeNull();
    expect(dialog.querySelector('nav')?.getAttribute('aria-label')).toBe('Custom album thumbnails');
    expect(container.textContent).toContain('2 / 2');

    // Single-item mode with identical caption/alt and no meta omits redundant footer completely
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={[{ id: 'solo', url: '/media/solo.jpg', alt: 'Solo Scan', caption: 'Solo Scan' }]}
          activeIndex={0}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    expect(container.querySelector('footer')).toBeNull();
    const singleStage = container.querySelector('[class*="stage"]') as HTMLDivElement | null;
    act(() => {
      singleStage?.dispatchEvent(
        new MouseEvent('pointerdown', { clientX: 260, clientY: 200, bubbles: true })
      );
      singleStage?.dispatchEvent(new MouseEvent('pointerup', { clientX: 120, clientY: 200, bubbles: true }));
    });

    // Closing restores body scroll overflow
    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={null} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });
    expect(document.body.style.overflow).toBe('');
  });

  it('uses native dialog.showModal() and dialog.close() when supported by the browser', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onClose = vi.fn();
    const onChangeIndex = vi.fn();
    const proto = HTMLDialogElement.prototype as HTMLDialogElement & {
      showModal?: () => void;
      close?: () => void;
    };
    const origShowModal = proto.showModal;
    const origClose = proto.close;

    proto.showModal = function mockShowModal(this: HTMLDialogElement) {
      this.setAttribute('open', '');
    };
    proto.close = function mockClose(this: HTMLDialogElement) {
      this.removeAttribute('open');
      this.dispatchEvent(new Event('close'));
    };

    try {
      act(() => {
        root?.render(
          <ArchivalLightbox items={ITEMS} activeIndex={0} onClose={onClose} onChangeIndex={onChangeIndex} />
        );
      });
      const dialog = container.querySelector('dialog') as HTMLDialogElement;
      expect(dialog.open).toBe(true);

      vi.spyOn(dialog, 'getBoundingClientRect').mockReturnValue({
        left: 100,
        top: 100,
        right: 500,
        bottom: 500,
        width: 400,
        height: 400,
        x: 100,
        y: 100,
        toJSON: () => ({}),
      });

      // Escape delegates to native showModal without double-calling jsdom fallback
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(onClose).not.toHaveBeenCalled();

      // Clicking Close calls native dialog.close() -> fires 'close' -> calls onClose
      const closeBtn = [...dialog.querySelectorAll('button')].find((b) => b.textContent === 'Close');
      act(() => {
        closeBtn?.click();
      });
      expect(onClose).toHaveBeenCalledTimes(1);

      // Re-open and test light-dismiss calling dialog.close()
      act(() => {
        dialog.setAttribute('open', '');
        dialog.dispatchEvent(new MouseEvent('pointerdown', { clientX: 10, clientY: 10, bubbles: true }));
        dialog.dispatchEvent(new MouseEvent('pointerup', { clientX: 10, clientY: 10, bubbles: true }));
      });
      expect(onClose).toHaveBeenCalledTimes(2);
    } finally {
      proto.showModal = origShowModal;
      proto.close = origClose;
    }
  });

  it('keeps dialog and thumbnail landmark labels distinct and restores trigger focus on close', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    const trigger = document.createElement('button');
    trigger.type = 'button';
    trigger.textContent = 'Open photo';
    document.body.appendChild(trigger);
    trigger.focus();
    expect(document.activeElement).toBe(trigger);

    root = createRoot(container);
    const onClose = vi.fn();
    const onChangeIndex = vi.fn();

    try {
      act(() => {
        root?.render(
          <ArchivalLightbox
            items={ITEMS}
            activeIndex={0}
            onClose={onClose}
            onChangeIndex={onChangeIndex}
            dialogAriaLabel="Photo and document lightbox"
            thumbnailsAriaLabel="Photo and document lightbox"
          />
        );
      });

      const dialog = container.querySelector('dialog');
      const nav = container.querySelector('nav');
      expect(dialog?.getAttribute('aria-modal')).toBe('true');
      expect(dialog?.getAttribute('aria-label')).toBe('Photo and document lightbox');
      expect(nav?.getAttribute('aria-label')).toBe('Lightbox thumbnails');

      act(() => {
        root?.render(
          <ArchivalLightbox
            items={ITEMS}
            activeIndex={null}
            onClose={onClose}
            onChangeIndex={onChangeIndex}
            dialogAriaLabel="Photo and document lightbox"
            thumbnailsAriaLabel="Photo and document lightbox"
          />
        );
      });
      expect(document.activeElement).toBe(trigger);
    } finally {
      trigger.remove();
    }
  });

  it('supports rotation, optical filters, reading ruler, loupe quadrants, drawer/quiet toggles, pinch zoom, double-tap smart zoom, and cancel reset', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onClose = vi.fn();
    const onChangeIndex = vi.fn();
    const recordItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'scan-1',
        url: '/media/census-1910.jpg',
        alt: '1910 Census Schedule',
        caption: '1910 Census Schedule',
        kind: 'record_scan',
        kindLabel: 'Record Scan',
      },
      {
        id: 'scan-2',
        url: '/media/deed-1920.jpg',
        alt: '1920 Land Deed',
        caption: '1920 Land Deed',
        kind: 'record_scan',
        kindLabel: 'Record Scan',
      },
      {
        id: 'video-1',
        url: '/media/interview.mp4',
        alt: 'Oral history clip',
        caption: 'Oral history clip',
        zoomable: false,
      },
    ];

    const makePointerEvent = (
      type: string,
      init: { pointerId: number; clientX: number; clientY: number }
    ) => {
      const ev = new MouseEvent(type, { clientX: init.clientX, clientY: init.clientY, bubbles: true });
      Object.defineProperty(ev, 'pointerId', { value: init.pointerId });
      return ev;
    };

    act(() => {
      root?.render(
        <ArchivalLightbox
          items={recordItems}
          activeIndex={0}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    const stage = dialog.querySelector('[class*="stage"]') as HTMLDivElement;
    expect(dialog).not.toBeNull();
    expect(stage).not.toBeNull();

    // Toggle drawer closed and back open via keyboard 'i'
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
    });
    expect(container.textContent).toContain('Archival details closed');
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
    });
    expect(container.textContent).toContain('Archival details opened');

    // Toggle quiet mode on and off via Quiet button
    const findBtn = (pattern: RegExp) =>
      [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
        pattern.test(b.textContent ?? '')
      );
    act(() => {
      findBtn(/^Quiet$/i)?.click();
    });
    expect(container.textContent).toContain('Lights out mode enabled');
    act(() => {
      findBtn(/^Chrome$/i)?.click();
    });
    expect(container.textContent).toContain('Chrome restored');

    // Rotate, toggle optical filters, toggle reading ruler, and drag ruler
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
    });
    expect(container.textContent).toContain('Rotated 90 degrees');

    const filterBtns = [...dialog.querySelectorAll<HTMLButtonElement>('button')].filter((b) =>
      /Invert|Faded|Original/i.test(b.textContent ?? '')
    );
    for (const btn of filterBtns) {
      act(() => {
        btn.click();
      });
    }

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    });
    expect(container.textContent).toContain('Reading ruler shown');

    const rulerEl = dialog.querySelector<HTMLElement>('[role="slider"]');
    if (rulerEl) {
      act(() => {
        rulerEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
        rulerEl.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      });
    }
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    });
    expect(container.textContent).toContain('Reading ruler hidden');

    // Zoom in and select loupe quadrants via keyboard '1' and '5'
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(container.textContent).not.toContain('100%');
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '1', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '5', bubbles: true }));
    });
    expect(container.textContent).toContain('Loupe centered on');

    // Native dialog cancel event while zoomed > 1x resets zoom instead of closing
    const cancelZoomed = new Event('cancel', { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelZoomed);
    });
    expect(cancelZoomed.defaultPrevented).toBe(true);
    expect(container.textContent).toContain('100%');

    // Native dialog cancel event while at 1x does not preventDefault
    const cancelAt1x = new Event('cancel', { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelAt1x);
    });
    expect(cancelAt1x.defaultPrevented).toBe(false);

    // Double-tap smart zoom in and back out
    act(() => {
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 200, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 200, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 204, clientY: 202 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 204, clientY: 202 }));
    });
    expect(container.textContent).not.toContain('100%');
    act(() => {
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 200, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 200, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 1, clientX: 202, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 1, clientX: 202, clientY: 200 }));
    });
    expect(container.textContent).toContain('100%');

    // Two-finger pinch zoom in (and too-close pinch no-op)
    act(() => {
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 10, clientX: 100, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 11, clientX: 102, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 11, clientX: 102, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 10, clientX: 100, clientY: 100 }));
    });
    act(() => {
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 20, clientX: 100, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 21, clientX: 200, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointermove', { pointerId: 21, clientX: 300, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointermove', { pointerId: 21, clientX: 102, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 21, clientX: 102, clientY: 100 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 20, clientX: 100, clientY: 100 }));
    });

    // Switch active item so transform state branches where prev.itemId !== activeItemId are exercised
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={recordItems}
          activeIndex={1}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'r', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    });
    const filterBtn2 = [...dialog.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      /Invert/i.test(b.textContent ?? '')
    );
    act(() => {
      filterBtn2?.click();
    });
    const quadBtn2 = dialog.querySelector<HTMLButtonElement>('button[aria-label*="Top"]');
    act(() => {
      quadBtn2?.click();
    });

    // Non-zoomable item skips zoom/pinch and allows swipe
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={recordItems}
          activeIndex={2}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    act(() => {
      stage.dispatchEvent(makePointerEvent('pointerdown', { pointerId: 30, clientX: 260, clientY: 200 }));
      stage.dispatchEvent(makePointerEvent('pointerup', { pointerId: 30, clientX: 140, clientY: 200 }));
    });
  });
});

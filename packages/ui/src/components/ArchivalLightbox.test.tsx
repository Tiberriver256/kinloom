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
import {
  dispatchLightboxKeyDown,
  formatTombstoneCaption,
  sanitizeArchivalAltText,
} from './lightbox/LightboxParts.js';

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

  it('exercises folio drawer tools, optical filters, quadrants, quiet mode, pinch/double-tap zoom, onCancel reset, and swipe pointercancel', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onClose = vi.fn();
    const onChangeIndex = vi.fn();
    const docItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'scan-1',
        url: '/media/deed-1.jpg',
        alt: 'Land deed scan',
        caption: 'Harbor Town Land Deed 1894',
        kind: 'record_scan',
        dateLabel: '1894',
        provenance: 'County Recorder',
      },
      {
        id: 'scan-2',
        url: '/media/deed-2.jpg',
        alt: 'Reverse page',
        caption: 'Reverse Page 1894',
      },
    ];

    act(() => {
      root?.render(
        <ArchivalLightbox items={docItems} activeIndex={0} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).not.toBeNull();

    // Open details drawer if not already open, then toggle optical filters, rotation, ruler, and quadrants
    const findBtn = (label: string): HTMLButtonElement | undefined =>
      [...dialog.querySelectorAll('button')].find((b) => b.textContent?.includes(label));

    if (!findBtn('Invert Scan')) {
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
      });
    }

    // Invert Scan on -> off, Faded Ink + on -> off, Reading Ruler on -> off, Rotate
    act(() => {
      findBtn('Invert Scan')?.click();
    });
    expect(findBtn('Invert Scan')?.getAttribute('aria-pressed')).toBe('true');
    act(() => {
      findBtn('Invert Scan')?.click();
    });
    expect(findBtn('Invert Scan')?.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      findBtn('Faded Ink +')?.click();
    });
    expect(findBtn('Faded Ink +')?.getAttribute('aria-pressed')).toBe('true');
    act(() => {
      findBtn('Faded Ink +')?.click();
    });
    expect(findBtn('Faded Ink +')?.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      findBtn('Reading Ruler')?.click();
    });
    expect(findBtn('Reading Ruler')?.getAttribute('aria-pressed')).toBe('true');
    act(() => {
      findBtn('Reading Ruler')?.click();
    });
    expect(findBtn('Reading Ruler')?.getAttribute('aria-pressed')).toBe('false');

    act(() => {
      findBtn('Rotate')?.click();
    });
    expect(findBtn('Rotate')?.textContent).toContain('90°');

    // Zoom in so 3x3 Loupe Quadrant buttons appear, click a quadrant, then Reset View
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    const quadBtn = dialog.querySelector('button[aria-label*="top-left"]') as HTMLButtonElement | null;
    expect(quadBtn).not.toBeNull();
    act(() => {
      quadBtn?.click();
    });
    expect(container.textContent).toContain('Loupe centered on');

    // onCancel while zoomed prevents default and resets zoom to 100%
    const cancelEvent = new Event('cancel', { cancelable: true });
    act(() => {
      dialog.dispatchEvent(cancelEvent);
    });
    expect(cancelEvent.defaultPrevented).toBe(true);
    expect(container.textContent).toContain('100%');

    // Quiet mode toggle on and off via 'l'
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    });
    expect(container.textContent).toContain('Lights out mode enabled');
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    });
    expect(container.textContent).toContain('Chrome restored');

    // Double-tap smart zoom & 2-finger pinch zoom & pointercancel on stage
    const stage = dialog.querySelector('img')?.closest('div') as HTMLDivElement | null;
    expect(stage).not.toBeNull();
    const makePointer = (type: string, pointerId: number, clientX: number, clientY: number): Event => {
      const evt = new MouseEvent(type, { clientX, clientY, bubbles: true });
      Object.defineProperty(evt, 'pointerId', { value: pointerId });
      return evt;
    };

    // Double-tap toggles 1x -> 2.25x
    act(() => {
      stage?.dispatchEvent(makePointer('pointerdown', 10, 200, 200));
      stage?.dispatchEvent(makePointer('pointerup', 10, 200, 200));
      stage?.dispatchEvent(makePointer('pointerdown', 11, 202, 202));
      stage?.dispatchEvent(makePointer('pointerup', 11, 202, 202));
    });
    expect(container.textContent).toContain('225%');

    // 2-finger pinch zoom
    act(() => {
      stage?.dispatchEvent(makePointer('pointerdown', 20, 100, 100));
      stage?.dispatchEvent(makePointer('pointerdown', 21, 200, 100));
      stage?.dispatchEvent(makePointer('pointermove', 21, 250, 100));
      stage?.dispatchEvent(makePointer('pointerup', 20, 100, 100));
      stage?.dispatchEvent(makePointer('pointerup', 21, 250, 100));
    });
    expect(container.textContent).toContain('338%');

    // Reset View button in drawer restores 100%
    act(() => {
      findBtn('Reset View')?.click();
    });
    expect(container.textContent).toContain('100%');

    // Swipe pointercancel does not navigate
    onChangeIndex.mockClear();
    act(() => {
      stage?.dispatchEvent(makePointer('pointerdown', 30, 250, 150));
      stage?.dispatchEvent(makePointer('pointercancel', 30, 120, 150));
    });
    expect(onChangeIndex).not.toHaveBeenCalled();

    // Drawer toggle via 'i' closes then re-opens
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
    });
    expect(container.textContent).toContain('Archival details closed');
  });

  it('covers LightboxParts caption/alt helpers, keyboard guards, reading ruler, custom stage, and footerAction', () => {
    // formatTombstoneCaption: trailing period, preserved abbreviation, multi-sentence
    expect(formatTombstoneCaption('Harbor Deed 8x10.')).toBe('Harbor Deed 8 × 10');
    expect(formatTombstoneCaption('Harbor Deed ca.')).toBe('Harbor Deed ca.');
    expect(formatTombstoneCaption('First sentence. Second sentence.')).toBe(
      'First sentence. Second sentence.'
    );

    // sanitizeArchivalAltText: empty, banned lead-in only, ALL CAPS > 6 chars, duplicate caption
    expect(sanitizeArchivalAltText('   ', 'Caption')).toBe('');
    expect(sanitizeArchivalAltText('Photo of Harbor', 'Caption')).toBe('Harbor');
    expect(sanitizeArchivalAltText('HARBOR DEED SCAN', 'Caption')).toBe('Harbor deed scan');
    expect(sanitizeArchivalAltText('Caption.', 'Caption')).toBe('');

    // dispatchLightboxKeyDown guards and shortcuts
    const makeSpyParams = (
      key: string,
      opts: {
        ctrlKey?: boolean;
        metaKey?: boolean;
        altKey?: boolean;
        targetTag?: string;
        zoom?: number;
        isZoomable?: boolean;
      } = {}
    ) => {
      const target = opts.targetTag ? document.createElement(opts.targetTag) : document.createElement('div');
      const preventDefault = vi.fn();
      const event = {
        key,
        ctrlKey: Boolean(opts.ctrlKey),
        metaKey: Boolean(opts.metaKey),
        altKey: Boolean(opts.altKey),
        target,
        preventDefault,
      } as unknown as React.KeyboardEvent<HTMLDialogElement>;
      const fns = {
        onClose: vi.fn(),
        applyZoom: vi.fn(),
        applyPan: vi.fn(),
        onResetAll: vi.fn(),
        onRotate: vi.fn(),
        onToggleDrawer: vi.fn(),
        onToggleQuiet: vi.fn(),
        onToggleRuler: vi.fn(),
        onSelectQuadrant: vi.fn(),
        handlePrev: vi.fn(),
        handleNext: vi.fn(),
      };
      dispatchLightboxKeyDown({
        event,
        dialog: null,
        zoom: opts.zoom ?? 1,
        isZoomable: opts.isZoomable ?? true,
        ...fns,
      });
      return { preventDefault, ...fns };
    };

    expect(makeSpyParams('[', { ctrlKey: true }).handlePrev).not.toHaveBeenCalled();
    expect(makeSpyParams(']', { targetTag: 'INPUT' }).handleNext).not.toHaveBeenCalled();
    expect(makeSpyParams('[').handlePrev).toHaveBeenCalledOnce();
    expect(makeSpyParams(']').handleNext).toHaveBeenCalledOnce();
    expect(makeSpyParams('r').onRotate).toHaveBeenCalledOnce();
    expect(makeSpyParams('g').onToggleRuler).toHaveBeenCalledOnce();
    expect(makeSpyParams('1', { zoom: 2 }).onSelectQuadrant).toHaveBeenCalledOnce();
    expect(makeSpyParams('ArrowRight', { isZoomable: false }).handleNext).toHaveBeenCalledOnce();
    expect(makeSpyParams('ArrowLeft', { isZoomable: false }).handlePrev).toHaveBeenCalledOnce();

    // Render ArchivalLightbox with reading ruler interactions, custom stage, and footerAction
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const onClose = vi.fn();
    const onChangeIndex = vi.fn();
    const customItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'scan-ruler',
        url: '/media/census.jpg',
        alt: 'Census sheet',
        caption: 'Harbor Census 1880',
        kind: 'record_scan',
        footerAction: <button type="button">Open Source</button>,
      },
      {
        id: 'custom-audio',
        url: '/media/oral.mp3',
        alt: 'Oral recording',
        caption: 'Oral History',
        zoomable: false,
        renderStage: () => <div data-testid="custom-stage">Custom Stage</div>,
      },
    ];

    act(() => {
      root?.render(
        <ArchivalLightbox
          items={customItems}
          activeIndex={0}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog.textContent).toContain('Open Source');

    // Toggle reading ruler via 'g' and exercise keyboard + pointer drag branches
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    });
    const ruler = dialog.querySelector('[role="slider"]') as HTMLDivElement | null;
    expect(ruler).not.toBeNull();
    act(() => {
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true }));
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true }));
      ruler?.dispatchEvent(new KeyboardEvent('keydown', { key: 'Home', bubbles: true }));
    });

    // Pointer move without capture -> ignored, then with capture + stage height > 0 -> updates pct
    const makePtr = (type: string, clientY: number) => {
      const evt = new MouseEvent(type, { clientY, bubbles: true });
      Object.defineProperty(evt, 'pointerId', { value: 7 });
      return evt;
    };
    if (ruler) {
      let captured = false;
      ruler.setPointerCapture = () => {
        captured = true;
      };
      ruler.hasPointerCapture = () => captured;
      ruler.releasePointerCapture = () => {
        captured = false;
      };
      act(() => {
        ruler.dispatchEvent(makePtr('pointermove', 50));
        ruler.dispatchEvent(makePtr('pointerdown', 50));
        ruler.dispatchEvent(makePtr('pointermove', 60)); // zero-height stage in jsdom
      });
      const stageEl = ruler.closest('[class*="archival-lightbox-stage"]');
      if (stageEl) {
        vi.spyOn(stageEl, 'getBoundingClientRect').mockReturnValue({
          top: 0,
          left: 0,
          bottom: 200,
          right: 400,
          width: 400,
          height: 200,
          x: 0,
          y: 0,
          toJSON: () => ({}),
        });
      }
      act(() => {
        ruler.dispatchEvent(makePtr('pointermove', 100));
        ruler.dispatchEvent(makePtr('pointerup', 100));
        ruler.dispatchEvent(makePtr('pointercancel', 100));
      });
      expect(ruler.getAttribute('aria-valuenow')).toBe('50');
    }

    // Switch to non-zoomable custom stage item and dispatch wheel event
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={customItems}
          activeIndex={1}
          onClose={onClose}
          onChangeIndex={onChangeIndex}
        />
      );
    });
    expect(container.querySelector('[data-testid="custom-stage"]')).not.toBeNull();
    const customStageParent = container.querySelector('[data-testid="custom-stage"]')?.parentElement
      ?.parentElement;
    act(() => {
      customStageParent?.dispatchEvent(new WheelEvent('wheel', { deltaY: -100, bubbles: true }));
    });
  });

  it('nudges the Census Reading Ruler via sibling single-pointer buttons without nesting buttons inside role="slider"', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const scanItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'census-scan',
        url: '/media/census-1880.jpg',
        alt: '1880 Census sheet',
        caption: 'Harbor Census 1880',
        kind: 'record_scan',
      },
    ];

    act(() => {
      root?.render(
        <ArchivalLightbox items={scanItems} activeIndex={0} onClose={vi.fn()} onChangeIndex={vi.fn()} />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'g', bubbles: true }));
    });

    const ruler = dialog.querySelector<HTMLDivElement>('[role="slider"]');
    expect(ruler).not.toBeNull();
    expect(ruler?.textContent).toBe('Reading Ruler');
    expect(ruler?.getAttribute('aria-valuenow')).toBe('48');
    // Valid ARIA structure: zero interactive buttons nested inside role="slider"
    expect(ruler?.querySelector('button')).toBeNull();

    const upBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler up"]');
    const downBtn = dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler down"]');
    expect(upBtn).not.toBeNull();
    expect(downBtn).not.toBeNull();
    expect(upBtn?.disabled).toBe(false);
    expect(downBtn?.disabled).toBe(false);

    act(() => {
      upBtn?.click();
    });
    expect(ruler?.getAttribute('aria-valuenow')).toBe('45');
    expect(dialog.querySelector('[aria-live="polite"]')?.textContent).toBe('Reading ruler at 45%');

    act(() => {
      downBtn?.click();
    });
    expect(ruler?.getAttribute('aria-valuenow')).toBe('48');
    expect(dialog.querySelector('[aria-live="polite"]')?.textContent).toBe('Reading ruler at 48%');

    const stageEl = ruler?.closest('[class*="archival-lightbox-stage"]') as HTMLDivElement | null;
    const rulerCaptureSpy = vi.fn();
    const stageCaptureSpy = vi.fn();
    if (ruler) {
      ruler.setPointerCapture = rulerCaptureSpy;
    }
    if (stageEl) {
      stageEl.setPointerCapture = stageCaptureSpy;
    }

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    act(() => {
      const ptrDown = new MouseEvent('pointerdown', { bubbles: true, clientX: 100, clientY: 100 });
      Object.defineProperty(ptrDown, 'pointerId', { value: 9 });
      upBtn?.dispatchEvent(ptrDown);
    });
    expect(rulerCaptureSpy).not.toHaveBeenCalled();
    expect(stageCaptureSpy).not.toHaveBeenCalled();

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'i', bubbles: true }));
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'l', bubbles: true }));
    });
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler up"]')).not.toBeNull();
    act(() => {
      dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler down"]')?.click();
    });
    expect(ruler?.getAttribute('aria-valuenow')).toBe('51');

    for (let i = 0; i < 20; i += 1) {
      act(() => {
        dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler down"]')?.click();
      });
    }
    expect(ruler?.getAttribute('aria-valuenow')).toBe('92');
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler down"]')?.disabled).toBe(
      true
    );
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler up"]')?.disabled).toBe(
      false
    );

    for (let i = 0; i < 35; i += 1) {
      act(() => {
        dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler up"]')?.click();
      });
    }
    expect(ruler?.getAttribute('aria-valuenow')).toBe('8');
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler up"]')?.disabled).toBe(
      true
    );
    expect(dialog.querySelector<HTMLButtonElement>('button[aria-label="Move ruler down"]')?.disabled).toBe(
      false
    );
  });

  it('supports renderHeaderExtra, drawerOpenSignal, and filmstrip active-sync scroll with stale focus blur', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const manyItems: readonly ArchivalLightboxItem[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `item-${idx + 1}`,
      url: `/media/item-${idx + 1}.jpg`,
      thumbUrl: `/media/thumbs/item-${idx + 1}.jpg`,
      alt: `Archive photo ${idx + 1}`,
      caption: `Archive photo ${idx + 1}`,
      kind: 'portrait',
    }));

    const onAnnotate = vi.fn();
    act(() => {
      root?.render(
        <ArchivalLightbox
          items={manyItems}
          activeIndex={0}
          onClose={vi.fn()}
          onChangeIndex={vi.fn()}
          drawerOpenSignal={{ id: 1, open: true }}
          renderHeaderExtra={(item) => (
            <button type="button" data-testid="extra-header-btn" onClick={() => onAnnotate(item.id)}>
              Annotate
            </button>
          )}
        />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    const extraBtn = dialog.querySelector<HTMLButtonElement>('[data-testid="extra-header-btn"]')!;
    expect(extraBtn).not.toBeNull();
    act(() => {
      extraBtn.click();
    });
    expect(onAnnotate).toHaveBeenCalledWith('item-1');

    // Filmstrip scroll sync & stale focus blur when activeIndex jumps from 0 to 7
    const nav = dialog.querySelector<HTMLElement>('nav')!;
    const thumbs = [...nav.querySelectorAll<HTMLButtonElement>('button')];
    Object.defineProperty(nav, 'scrollWidth', { configurable: true, value: 600 });
    Object.defineProperty(nav, 'clientWidth', { configurable: true, value: 240 });
    Object.defineProperty(thumbs[7]!, 'offsetLeft', { configurable: true, value: 480 });
    Object.defineProperty(thumbs[7]!, 'offsetWidth', { configurable: true, value: 54 });
    thumbs[0]!.focus();
    expect(document.activeElement).toBe(thumbs[0]);

    act(() => {
      root?.render(
        <ArchivalLightbox
          items={manyItems}
          activeIndex={7}
          onClose={vi.fn()}
          onChangeIndex={vi.fn()}
          drawerOpenSignal={{ id: 2, open: false }}
          renderHeaderExtra={(item) => (
            <button type="button" data-testid="extra-header-btn" onClick={() => onAnnotate(item.id)}>
              Annotate
            </button>
          )}
        />
      );
    });

    expect(document.activeElement).not.toBe(thumbs[0]);
    expect(nav.scrollLeft).toBeGreaterThan(200);
    expect(thumbs[7]!.getAttribute('aria-current')).toBe('true');
  });

  it('consumes cancelable stage touchmove on zoomable items without blocking interactive controls or non-zoomable media', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={0} onClose={vi.fn()} onChangeIndex={vi.fn()} />
      );
    });

    const stage = container.querySelector<HTMLElement>('[class*="archival-lightbox-stage"]')!;
    const navBtn = stage.querySelector<HTMLButtonElement>('button[aria-label="Next photo"]')!;

    const stageMove = new Event('touchmove', { bubbles: true, cancelable: true });
    stage.dispatchEvent(stageMove);
    expect(stageMove.defaultPrevented).toBe(true);

    const nonCancelableMove = new Event('touchmove', { bubbles: true, cancelable: false });
    stage.dispatchEvent(nonCancelableMove);
    expect(nonCancelableMove.defaultPrevented).toBe(false);

    const buttonMove = new Event('touchmove', { bubbles: true, cancelable: true });
    navBtn.dispatchEvent(buttonMove);
    expect(buttonMove.defaultPrevented).toBe(false);

    act(() => {
      root?.render(
        <ArchivalLightbox
          items={[
            {
              id: 'vid-1',
              url: '/media/clip.mp4',
              alt: 'Oral history clip',
              caption: 'Oral history clip',
              zoomable: false,
            },
          ]}
          activeIndex={0}
          onClose={vi.fn()}
          onChangeIndex={vi.fn()}
        />
      );
    });

    const mediaStage = container.querySelector<HTMLElement>('[class*="archival-lightbox-stage"]')!;
    const mediaStageMove = new Event('touchmove', { bubbles: true, cancelable: true });
    mediaStage.dispatchEvent(mediaStageMove);
    expect(mediaStageMove.defaultPrevented).toBe(false);
  });
});

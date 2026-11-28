/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, describe, expect, it, vi } from 'vitest';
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

  it('returns null when closed and supports zoom, keyboard pan, wheel zoom, pointer drag, navigation, and light-dismiss', () => {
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

    // Render open at index 0
    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={0} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });

    const dialog = container.querySelector('dialog') as HTMLDialogElement;
    expect(dialog).not.toBeNull();
    expect(container.textContent).toContain('Homestead 1890');
    expect(container.textContent).toContain('1 / 2');
    expect(container.textContent).toContain('100%');

    // Mock bounding rect on dialog and stage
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

    // At 1x zoom, ArrowRight / ArrowLeft navigate items
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);

    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(onChangeIndex).toHaveBeenLastCalledWith(1);

    // Zoom in via '+' key, '-' key, '0' key, and buttons
    act(() => {
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(container.textContent).not.toContain('100%');

    // Keyboard pan while zoomed in
    for (const key of ['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown']) {
      act(() => {
        dialog.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true }));
      });
    }

    // Pointer drag pan on stage when zoomed
    const stage = dialog.querySelector('[class*="stage"]') as HTMLDivElement | null;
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
      dialog.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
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

    // Light-dismiss pointerdown/pointerup inside dialog (does NOT close) vs outside dialog (closes)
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

    // Switch to item 2 (empty caption falls back to alt)
    act(() => {
      root?.render(
        <ArchivalLightbox items={ITEMS} activeIndex={1} onClose={onClose} onChangeIndex={onChangeIndex} />
      );
    });
    expect(container.textContent).toContain('Photo Two Alt');
    expect(container.textContent).toContain('2 / 2');
  });
});

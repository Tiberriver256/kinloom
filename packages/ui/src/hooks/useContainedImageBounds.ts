import type React from 'react';
import { useEffect, useState } from 'react';
import { measureContainedImageBounds, type OverlayBoundsPx } from '../lib/lightboxModel.js';

/**
 * Tracks the painted bitmap bounds of an `object-fit: contain` `<img>` inside the
 * overlay element's parent wrapper using `load`, `resize`, and `ResizeObserver`.
 * Suppresses sub-0.5px jitter and resets to `null` when disabled or when no image is present.
 */
export function useContainedImageBounds(
  overlayRef: React.RefObject<HTMLElement | null>,
  mediaId: string,
  enabled = true
): OverlayBoundsPx | null {
  const [imageBounds, setImageBounds] = useState<OverlayBoundsPx | null>(null);

  useEffect(() => {
    void mediaId;
    if (!enabled) {
      setImageBounds(null);
      return undefined;
    }
    const overlay = overlayRef.current;
    const wrapper = overlay?.parentElement ?? null;
    if (!wrapper) {
      return undefined;
    }

    const syncBounds = (): void => {
      const img = wrapper.querySelector<HTMLImageElement>('img');
      if (!img) {
        setImageBounds(null);
        return;
      }
      const next = measureContainedImageBounds(wrapper, img);
      setImageBounds((prev) => {
        if (
          prev &&
          next &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    };

    syncBounds();
    const img = wrapper.querySelector<HTMLImageElement>('img');
    img?.addEventListener('load', syncBounds);
    window.addEventListener('resize', syncBounds);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncBounds);
      observer.observe(wrapper);
      if (img) {
        observer.observe(img);
      }
    }

    return () => {
      img?.removeEventListener('load', syncBounds);
      window.removeEventListener('resize', syncBounds);
      observer?.disconnect();
    };
  }, [enabled, mediaId, overlayRef]);

  return imageBounds;
}

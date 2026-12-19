import { useSyncExternalStore } from 'react';

export const MOBILE_VIEWPORT_MAX_WIDTH = 768;

function readIsMobileViewport(maxWidth: number): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= maxWidth;
}

function subscribeViewportResize(onStoreChange: () => void): () => void {
  if (typeof window === 'undefined') {
    return () => {};
  }
  window.addEventListener('resize', onStoreChange, { passive: true });
  return () => {
    window.removeEventListener('resize', onStoreChange);
  };
}

/**
 * Tracks whether the viewport width is at or below the mobile compaction
 * breakpoint (768px by default), staying synced across window resize events.
 */
export function useIsMobileViewport(maxWidth = MOBILE_VIEWPORT_MAX_WIDTH): boolean {
  return useSyncExternalStore(
    subscribeViewportResize,
    () => readIsMobileViewport(maxWidth),
    () => false
  );
}

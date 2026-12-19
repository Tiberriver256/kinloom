import { useEffect, useState } from 'react';

export const MOBILE_VIEWPORT_MAX_WIDTH = 768;

function readIsMobileViewport(maxWidth: number): boolean {
  return typeof window !== 'undefined' && window.innerWidth <= maxWidth;
}

/**
 * Tracks whether the viewport width is at or below the mobile compaction
 * breakpoint (768px by default), staying synced across window resize events.
 */
export function useIsMobileViewport(maxWidth = MOBILE_VIEWPORT_MAX_WIDTH): boolean {
  const [isMobile, setIsMobile] = useState<boolean>(() => readIsMobileViewport(maxWidth));

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    const sync = (): void => {
      setIsMobile(window.innerWidth <= maxWidth);
    };
    sync();
    window.addEventListener('resize', sync, { passive: true });
    return (): void => {
      window.removeEventListener('resize', sync);
    };
  }, [maxWidth]);

  return isMobile;
}

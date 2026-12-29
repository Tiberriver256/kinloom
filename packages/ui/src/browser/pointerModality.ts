export const RECENT_TOUCH_WINDOW_MS = 750;
export const RECENT_POINTER_DOWN_WINDOW_MS = 500;

interface FinePointerMediaQueries {
  readonly hoverNone: MediaQueryList | null;
  readonly pointerCoarse: MediaQueryList | null;
}

const mediaQueriesByMatchMedia = new WeakMap<typeof window.matchMedia, FinePointerMediaQueries>();

/**
 * Returns true when the environment supports fine-pointer hover previews.
 * Touch-first devices reporting `(hover: none)` or `(pointer: coarse)` return false
 * so synthetic compatibility mouse events never mutate the DOM before `click`.
 */
export function supportsFinePointerHover(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  const matchMediaFn = window.matchMedia;
  let cached = mediaQueriesByMatchMedia.get(matchMediaFn);
  if (!cached) {
    cached = {
      hoverNone: matchMediaFn.call(window, '(hover: none)') ?? null,
      pointerCoarse: matchMediaFn.call(window, '(pointer: coarse)') ?? null,
    };
    mediaQueriesByMatchMedia.set(matchMediaFn, cached);
  }
  if (cached.hoverNone?.matches || cached.pointerCoarse?.matches) {
    return false;
  }
  return true;
}

export function isNonMousePointerType(pointerType: string | undefined): boolean {
  return Boolean(pointerType && pointerType !== 'mouse');
}

export function isWithinPointerWindow(
  timestampMs: number,
  windowMs: number,
  nowMs: number = Date.now()
): boolean {
  return timestampMs > 0 && nowMs - timestampMs < windowMs;
}

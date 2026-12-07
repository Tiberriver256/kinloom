export const RECENT_TOUCH_WINDOW_MS = 750;
export const RECENT_POINTER_DOWN_WINDOW_MS = 500;

/**
 * Returns true when the environment supports fine-pointer hover previews.
 * Touch-first devices reporting `(hover: none)` or `(pointer: coarse)` return false
 * so synthetic compatibility mouse events never mutate the DOM before `click`.
 */
export function supportsFinePointerHover(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') {
    return true;
  }
  if (window.matchMedia('(hover: none)').matches || window.matchMedia('(pointer: coarse)').matches) {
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

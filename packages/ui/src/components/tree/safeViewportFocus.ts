export const FOCUS_RING_CLEARANCE_PX = 8;
export const SAFE_VIEWPORT_MOBILE_BREAKPOINT_PX = 768;
export const SAFE_VIEWPORT_DRAWER_SHEET_BREAKPOINT_PX = 640;
export const MOBILE_ZOOM_CONTROLS_COLUMN_PX = 58;

export interface SafeViewportInsets {
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
  readonly left: number;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
}

export interface ViewportRect {
  readonly left: number;
  readonly top: number;
  readonly right: number;
  readonly bottom: number;
}

export interface FocusCameraDelta {
  readonly dx: number;
  readonly dy: number;
}

export interface MeasureSafeViewportInsetsParams {
  readonly container: HTMLElement | null;
  readonly viewportWidth: number;
  readonly viewportHeight: number;
  readonly toolbarEl?: HTMLElement | null;
  readonly controlsEl?: HTMLElement | null;
  readonly minimapEl?: HTMLElement | null;
  readonly drawerEl?: HTMLElement | null;
  readonly includeDrawer?: boolean;
  readonly defaultTop?: number;
  readonly defaultRight?: number;
  readonly defaultBottom?: number;
  readonly defaultLeft?: number;
  readonly edgePadding?: number;
}

function queryFirst(root: ParentNode | null | undefined, selector: string): HTMLElement | null {
  if (!root || typeof root.querySelector !== 'function') {
    return null;
  }
  return root.querySelector<HTMLElement>(selector);
}

function getDocRoot(): Document | null {
  return typeof document !== 'undefined' ? document : null;
}

function rectsOverlap(a: DOMRect, b: DOMRect): boolean {
  return (
    a.width > 0 &&
    a.height > 0 &&
    b.width > 0 &&
    b.height > 0 &&
    a.left < b.right &&
    a.right > b.left &&
    a.top < b.bottom &&
    a.bottom > b.top
  );
}

export function prefersReducedMotion(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  );
}

/**
 * Returns true only when `target` is an Element matching `:focus-visible` (keyboard focus),
 * preventing pointer or touch taps on interactive SVG nodes from triggering focus-camera pans.
 */
export function isKeyboardFocusVisible(target: EventTarget | null): boolean {
  if (!(target instanceof Element) || typeof target.matches !== 'function') {
    return false;
  }
  try {
    return target.matches(':focus-visible');
  } catch {
    return false;
  }
}

export function measureSafeViewportInsets(params: MeasureSafeViewportInsetsParams): SafeViewportInsets {
  const {
    container,
    viewportWidth: vw,
    viewportHeight: vh,
    includeDrawer = false,
    edgePadding = 12,
  } = params;
  const isNarrow = vw < SAFE_VIEWPORT_MOBILE_BREAKPOINT_PX;
  const doc = getDocRoot();
  const cRect =
    container && typeof container.getBoundingClientRect === 'function'
      ? container.getBoundingClientRect()
      : null;
  const hasContainerRect = Boolean(cRect && cRect.width > 0 && cRect.height > 0);

  let top = params.defaultTop ?? (isNarrow ? 116 : 68);
  const toolbarEl =
    params.toolbarEl ??
    queryFirst(container, '.tree-toolbar-shell') ??
    queryFirst(doc, '.tree-toolbar-shell');
  if (toolbarEl && container && cRect) {
    const tbRect = toolbarEl.getBoundingClientRect();
    const bottomInContainer =
      tbRect.height > 0 ? tbRect.bottom - cRect.top : toolbarEl.offsetTop + toolbarEl.offsetHeight;
    if (bottomInContainer > 0 && (!hasContainerRect || tbRect.top < cRect.bottom)) {
      top = Math.max(top, Math.ceil(bottomInContainer + edgePadding));
    }
  }

  const topbarEl = queryFirst(doc, '.topbar');
  if (topbarEl && cRect && hasContainerRect) {
    const topbarRect = topbarEl.getBoundingClientRect();
    if (rectsOverlap(topbarRect, cRect)) {
      const bottomInContainer = topbarRect.bottom - cRect.top;
      if (bottomInContainer > 0) {
        top = Math.max(top, Math.ceil(bottomInContainer + edgePadding));
      }
    }
  }

  let right = params.defaultRight ?? (isNarrow ? MOBILE_ZOOM_CONTROLS_COLUMN_PX : 138);
  const ctrlEl =
    params.controlsEl ??
    queryFirst(container, '.tree-controls, .kinship-loom-zoom-controls') ??
    queryFirst(container?.parentElement, '.kinship-loom-zoom-controls');
  if (ctrlEl) {
    const ctrlRect = ctrlEl.getBoundingClientRect();
    const measuredCtrlW = ctrlRect.width > 0 ? ctrlRect.width : ctrlEl.offsetWidth;
    if (measuredCtrlW > 0) {
      if (cRect && hasContainerRect && ctrlRect.width > 0) {
        const rightFromEdge = cRect.right - ctrlRect.left;
        if (rightFromEdge > 0 && rightFromEdge < vw * 0.6) {
          right = Math.max(right, Math.ceil(rightFromEdge + edgePadding));
        }
      } else {
        right = Math.max(right, Math.ceil(measuredCtrlW + (isNarrow ? 20 : 36)));
      }
    }
  }

  const left = params.defaultLeft ?? (isNarrow ? 12 : 20);
  let bottom = params.defaultBottom ?? (isNarrow ? 24 : 28);
  const minimapEl = params.minimapEl ?? queryFirst(container, '.tree-minimap');
  if (minimapEl) {
    const minimapRect = minimapEl.getBoundingClientRect();
    const measuredMinimapH = minimapRect.height > 0 ? minimapRect.height : minimapEl.offsetHeight;
    const isCollapsed = minimapEl.classList.contains('is-collapsed');
    const fallbackMinimapH = isCollapsed ? 34 : isNarrow ? 116 : 148;
    const effectiveMinimapH = measuredMinimapH > 0 ? measuredMinimapH : fallbackMinimapH;
    const maxBottomReserve = Math.floor(vh * 0.34);
    bottom = Math.max(
      bottom,
      Math.min(maxBottomReserve, Math.ceil(effectiveMinimapH + (isNarrow ? 26 : 34)))
    );
  }

  if (includeDrawer) {
    const drawerEl =
      params.drawerEl ??
      queryFirst(container, 'aside.tree-focus-drawer') ??
      queryFirst(doc, 'aside.tree-focus-drawer');
    if (drawerEl && cRect && hasContainerRect) {
      const dRect = drawerEl.getBoundingClientRect();
      if (rectsOverlap(dRect, cRect)) {
        const isBottomSheet =
          vw < SAFE_VIEWPORT_DRAWER_SHEET_BREAKPOINT_PX || dRect.width >= cRect.width * 0.65;
        if (isBottomSheet) {
          const bottomFromDrawer = cRect.bottom - dRect.top + edgePadding;
          if (bottomFromDrawer > 0) {
            bottom = Math.max(bottom, Math.ceil(bottomFromDrawer));
          }
        } else {
          const rightFromDrawer = cRect.right - dRect.left + edgePadding;
          if (rightFromDrawer > 0) {
            right = Math.max(right, Math.ceil(rightFromDrawer));
          }
        }
      }
    }
  }

  return { top, right, bottom, left, viewportWidth: vw, viewportHeight: vh };
}

export function computeMinimalSafeViewportDelta(
  targetRect: ViewportRect,
  insets: SafeViewportInsets
): FocusCameraDelta {
  const safeLeft = insets.left;
  const safeRight = insets.viewportWidth - insets.right;
  const safeTop = insets.top;
  const safeBottom = insets.viewportHeight - insets.bottom;

  const targetWidth = targetRect.right - targetRect.left;
  const targetHeight = targetRect.bottom - targetRect.top;
  const safeWidth = safeRight - safeLeft;
  const safeHeight = safeBottom - safeTop;

  let dx = 0;
  if (safeWidth <= 0) {
    dx = insets.viewportWidth / 2 - (targetRect.left + targetWidth / 2);
  } else if (targetWidth > safeWidth) {
    dx = safeLeft + safeWidth / 2 - (targetRect.left + targetWidth / 2);
  } else if (targetRect.left < safeLeft) {
    dx = safeLeft - targetRect.left;
  } else if (targetRect.right > safeRight) {
    dx = safeRight - targetRect.right;
  }

  let dy = 0;
  if (safeHeight <= 0) {
    dy = insets.viewportHeight / 2 - (targetRect.top + targetHeight / 2);
  } else if (targetHeight > safeHeight) {
    dy = safeTop + safeHeight / 2 - (targetRect.top + targetHeight / 2);
  } else if (targetRect.top < safeTop) {
    dy = safeTop - targetRect.top;
  } else if (targetRect.bottom > safeBottom) {
    dy = safeBottom - targetRect.bottom;
  }

  return {
    dx: Math.abs(dx) < 0.5 ? 0 : dx,
    dy: Math.abs(dy) < 0.5 ? 0 : dy,
  };
}

import type { MediaCalloutBbox } from '@kinloom/core';
import { buildAccessibleName } from './accessibleName.js';

export const LIGHTBOX_MIN_ZOOM = 1;
export const LIGHTBOX_MAX_ZOOM = 4;
export const LIGHTBOX_ZOOM_STEP = 0.5;
export const LIGHTBOX_SMART_ZOOM = 2.25;
export const LIGHTBOX_PAN_KEY_STEP_PX = 48;
export const LIGHTBOX_SWIPE_THRESHOLD_PX = 48;
export const LIGHTBOX_SWIPE_DOMINANCE_RATIO = 1.25;

export type LightboxOpticalFilter = 'original' | 'invert' | 'pencil';
export type LightboxRotationDeg = 0 | 90 | 180 | 270;

export interface LightboxPanOffset {
  readonly x: number;
  readonly y: number;
}

export interface LightboxQuadrantSpec {
  readonly key: string;
  readonly label: string;
  readonly ariaLabel: string;
  readonly nx: number;
  readonly ny: number;
}

export const LIGHTBOX_QUADRANTS: readonly LightboxQuadrantSpec[] = [
  { key: '1', label: 'TL', ariaLabel: buildAccessibleName('TL', 'Pan to top-left quadrant'), nx: 1, ny: 1 },
  {
    key: '2',
    label: 'Top',
    ariaLabel: buildAccessibleName('Top', 'Pan to top-center quadrant'),
    nx: 0,
    ny: 1,
  },
  {
    key: '3',
    label: 'TR',
    ariaLabel: buildAccessibleName('TR', 'Pan to top-right quadrant'),
    nx: -1,
    ny: 1,
  },
  {
    key: '4',
    label: 'Left',
    ariaLabel: buildAccessibleName('Left', 'Pan to middle-left quadrant'),
    nx: 1,
    ny: 0,
  },
  { key: '5', label: 'Mid', ariaLabel: buildAccessibleName('Mid', 'Center image'), nx: 0, ny: 0 },
  {
    key: '6',
    label: 'Right',
    ariaLabel: buildAccessibleName('Right', 'Pan to middle-right quadrant'),
    nx: -1,
    ny: 0,
  },
  {
    key: '7',
    label: 'BL',
    ariaLabel: buildAccessibleName('BL', 'Pan to bottom-left quadrant'),
    nx: 1,
    ny: -1,
  },
  {
    key: '8',
    label: 'Bot',
    ariaLabel: buildAccessibleName('Bot', 'Pan to bottom-center quadrant'),
    nx: 0,
    ny: -1,
  },
  {
    key: '9',
    label: 'BR',
    ariaLabel: buildAccessibleName('BR', 'Pan to bottom-right quadrant'),
    nx: -1,
    ny: -1,
  },
];

export function clampLightboxZoom(zoom: number): number {
  if (!Number.isFinite(zoom)) {
    return LIGHTBOX_MIN_ZOOM;
  }
  const rounded = Math.round(zoom * 100) / 100;
  return Math.max(LIGHTBOX_MIN_ZOOM, Math.min(LIGHTBOX_MAX_ZOOM, rounded));
}

export function stepLightboxZoom(currentZoom: number, direction: 'in' | 'out'): number {
  const delta = direction === 'in' ? LIGHTBOX_ZOOM_STEP : -LIGHTBOX_ZOOM_STEP;
  return clampLightboxZoom(currentZoom + delta);
}

export function rotateLightboxAngle(
  current: LightboxRotationDeg,
  direction: 'cw' | 'ccw' = 'cw'
): LightboxRotationDeg {
  const next = direction === 'cw' ? (current + 90) % 360 : (current + 270) % 360;
  return next as LightboxRotationDeg;
}

/**
 * Clamps pan offsets proportionally to the active zoom scale so an archival card
 * cannot be dragged completely off-screen.
 */
export function clampLightboxPan(
  pan: LightboxPanOffset,
  zoom: number,
  viewportSpanPx = 420
): LightboxPanOffset {
  const safeZoom = clampLightboxZoom(zoom);
  if (safeZoom <= LIGHTBOX_MIN_ZOOM) {
    return { x: 0, y: 0 };
  }
  const maxOffset = Math.round(((safeZoom - 1) * Math.max(120, viewportSpanPx)) / 2);
  return {
    x: Math.max(-maxOffset, Math.min(maxOffset, Math.round(pan.x))),
    y: Math.max(-maxOffset, Math.min(maxOffset, Math.round(pan.y))),
  };
}

/**
 * Per-axis rotation-aware pan clamp so wide census sheets and tall portraits
 * pan cleanly to their true margins without over-panning.
 */
export function clampLightboxPan2D(
  pan: LightboxPanOffset,
  zoom: number,
  stageWidthPx: number,
  stageHeightPx: number,
  rotation: LightboxRotationDeg = 0
): LightboxPanOffset {
  const safeZoom = clampLightboxZoom(zoom);
  if (safeZoom <= LIGHTBOX_MIN_ZOOM) {
    return { x: 0, y: 0 };
  }
  const rotated = rotation === 90 || rotation === 270;
  const effW = Math.max(120, rotated ? stageHeightPx : stageWidthPx);
  const effH = Math.max(120, rotated ? stageWidthPx : stageHeightPx);
  const maxX = Math.round(((safeZoom - 1) * effW) / 2);
  const maxY = Math.round(((safeZoom - 1) * effH) / 2);
  return {
    x: Math.max(-maxX, Math.min(maxX, Math.round(pan.x))),
    y: Math.max(-maxY, Math.min(maxY, Math.round(pan.y))),
  };
}

export function resolveQuadrantPanOffset(
  quadrant: LightboxQuadrantSpec,
  zoom: number,
  stageWidthPx: number,
  stageHeightPx: number
): LightboxPanOffset {
  const safeZoom = clampLightboxZoom(zoom);
  const maxX = Math.round(((safeZoom - 1) * Math.max(120, stageWidthPx)) / 2.6);
  const maxY = Math.round(((safeZoom - 1) * Math.max(120, stageHeightPx)) / 2.6);
  return { x: Math.round(quadrant.nx * maxX), y: Math.round(quadrant.ny * maxY) };
}

export interface OverlayBoundsPx {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Computes the painted bitmap rect of an `object-fit: contain` `<img>` inside its
 * positioned wrapper using untransformed layout metrics (`offsetLeft`/`offsetTop`/`clientWidth`/`clientHeight`)
 * so overlays never drift under letterboxing, mobile resizes, or CSS zoom/pan transforms.
 */
export function measureContainedImageBounds(
  wrapper: HTMLElement,
  img: HTMLImageElement
): OverlayBoundsPx | null {
  const boxW = img.clientWidth;
  const boxH = img.clientHeight;
  if (boxW <= 0 || boxH <= 0) {
    return null;
  }

  let relLeft = 0;
  let relTop = 0;
  let node: HTMLElement | null = img;
  while (node && node !== wrapper) {
    relLeft += node.offsetLeft;
    relTop += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }

  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (natW > 0 && natH > 0) {
    const natRatio = natW / natH;
    const boxRatio = boxW / boxH;
    if (natRatio > boxRatio) {
      const paintedH = boxW / natRatio;
      return {
        left: relLeft,
        top: relTop + (boxH - paintedH) / 2,
        width: boxW,
        height: paintedH,
      };
    }
    const paintedW = boxH * natRatio;
    return {
      left: relLeft + (boxW - paintedW) / 2,
      top: relTop,
      width: paintedW,
      height: boxH,
    };
  }

  return { left: relLeft, top: relTop, width: boxW, height: boxH };
}

export interface LightboxCalloutViewport {
  readonly zoom: number;
  readonly pan: LightboxPanOffset;
}

/**
 * Resolves a calm zoom scale and clamped pan offset that frames a normalized `[x, y, width, height]`
 * document callout comfortably inside the lightbox stage.
 */
export function resolveCalloutViewportTransform(
  bbox: MediaCalloutBbox,
  stageWidthPx: number,
  stageHeightPx: number,
  imageWidthPx?: number,
  imageHeightPx?: number
): LightboxCalloutViewport {
  const [x, y, width, height] = bbox;
  const safeStageW = Math.max(120, stageWidthPx);
  const safeStageH = Math.max(120, stageHeightPx);
  const imgW = imageWidthPx && imageWidthPx > 0 ? imageWidthPx : safeStageW;
  const imgH = imageHeightPx && imageHeightPx > 0 ? imageHeightPx : safeStageH;

  const boxW = Math.max(1, width * imgW);
  const boxH = Math.max(1, height * imgH);
  const fitZoom = Math.min((safeStageW * 0.72) / boxW, (safeStageH * 0.72) / boxH);
  const zoom = clampLightboxZoom(Math.max(1.6, Math.min(LIGHTBOX_MAX_ZOOM, fitZoom)));

  const centerX = x + width / 2;
  const centerY = y + height / 2;
  const rawPan: LightboxPanOffset = {
    x: (0.5 - centerX) * imgW * zoom,
    y: (0.5 - centerY) * imgH * zoom,
  };
  const pan = clampLightboxPan2D(rawPan, zoom, Math.max(safeStageW, imgW), Math.max(safeStageH, imgH), 0);
  return { zoom, pan };
}

export function stepLightboxIndex(
  currentIndex: number,
  totalItems: number,
  direction: 'prev' | 'next'
): number {
  if (totalItems <= 0) {
    return 0;
  }
  const normalized = ((Math.trunc(currentIndex) % totalItems) + totalItems) % totalItems;
  if (direction === 'next') {
    return (normalized + 1) % totalItems;
  }
  return (normalized - 1 + totalItems) % totalItems;
}

/**
 * Resolves a 1x-zoom horizontal touch/pointer swipe into 'next' (swipe left) or 'prev' (swipe right),
 * rejecting short taps and predominantly vertical gestures.
 */
export function resolveLightboxSwipeDirection(dx: number, dy: number): 'prev' | 'next' | null {
  if (!Number.isFinite(dx) || !Number.isFinite(dy)) {
    return null;
  }
  const absX = Math.abs(dx);
  const absY = Math.abs(dy);
  if (absX < LIGHTBOX_SWIPE_THRESHOLD_PX || absX <= absY * LIGHTBOX_SWIPE_DOMINANCE_RATIO) {
    return null;
  }
  return dx < 0 ? 'next' : 'prev';
}

export function formatLightboxZoomPercent(zoom: number): string {
  return `${Math.round(clampLightboxZoom(zoom) * 100)}%`;
}

export interface FileSelectionCandidate {
  readonly name: string;
  readonly type: string;
  readonly size: number;
}

export interface FileValidationOutcome<TFile extends FileSelectionCandidate> {
  readonly accepted: readonly TFile[];
  readonly errors: readonly string[];
}

export const DEFAULT_IMAGE_UPLOAD_MIMES = ['image/jpeg', 'image/png', 'image/webp'] as const;
export const DEFAULT_IMAGE_UPLOAD_MAX_BYTES = 10 * 1024 * 1024;

export function validateImageUploadCandidates<TFile extends FileSelectionCandidate>(
  files: readonly TFile[],
  options: {
    readonly allowedMimes?: readonly string[];
    readonly maxBytes?: number;
  } = {}
): FileValidationOutcome<TFile> {
  const allowedSet = new Set(
    (options.allowedMimes ?? DEFAULT_IMAGE_UPLOAD_MIMES).map((mime) => mime.trim().toLowerCase())
  );
  const maxBytes = options.maxBytes ?? DEFAULT_IMAGE_UPLOAD_MAX_BYTES;
  const maxMbLabel = Math.max(1, Math.round((maxBytes / (1024 * 1024)) * 10) / 10);

  const accepted: TFile[] = [];
  const errors: string[] = [];

  for (const file of files) {
    const label = file.name.trim() || 'Selected file';
    const normalizedType = file.type.split(';')[0]?.trim().toLowerCase() ?? '';
    if (file.size <= 0) {
      errors.push(`${label}: file is empty.`);
      continue;
    }
    if (file.size > maxBytes) {
      errors.push(`${label}: exceeds the ${maxMbLabel} MB limit.`);
      continue;
    }
    if (!allowedSet.has(normalizedType)) {
      errors.push(
        `${label}: unsupported image type (${normalizedType || 'unknown'}). Use JPEG, PNG, or WebP.`
      );
      continue;
    }
    accepted.push(file);
  }

  return { accepted, errors };
}

import sharp from 'sharp';
import type {
  AnnotatedCalloutTarget,
  BoundingBox,
  CalloutQuadrant,
  PlannedCalloutGeometry,
  WelcomeGuideViewport,
} from './types.js';

export const DEFAULT_ANNOTATION_ACCENT = '#C93B2B';
const HIGHLIGHT_PAD_CSS = 6;
const BADGE_RADIUS_CSS = 18;
const VIEWPORT_MARGIN_CSS = 10;

interface Point2D {
  readonly x: number;
  readonly y: number;
}

function escapeXml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

function distance(a: Point2D, b: Point2D): number {
  return Math.hypot(b.x - a.x, b.y - a.y);
}

function expandBox(box: BoundingBox, pad: number): BoundingBox {
  return {
    x: box.x - pad,
    y: box.y - pad,
    width: box.width + pad * 2,
    height: box.height + pad * 2,
  };
}

function circleOverlapsRect(center: Point2D, radius: number, rect: BoundingBox): boolean {
  const nearestX = clamp(center.x, rect.x, rect.x + rect.width);
  const nearestY = clamp(center.y, rect.y, rect.y + rect.height);
  return Math.hypot(center.x - nearestX, center.y - nearestY) < radius;
}

function segmentIntersectsRect(a: Point2D, b: Point2D, rect: BoundingBox): boolean {
  const steps = 12;
  for (let i = 1; i < steps; i += 1) {
    const t = i / steps;
    const x = a.x + (b.x - a.x) * t;
    const y = a.y + (b.y - a.y) * t;
    if (x >= rect.x && x <= rect.x + rect.width && y >= rect.y && y <= rect.y + rect.height) {
      return true;
    }
  }
  return false;
}

function nearestPointOnRectBorder(from: Point2D, rect: BoundingBox): Point2D {
  const rx = rect.x;
  const ry = rect.y;
  const rx2 = rect.x + rect.width;
  const ry2 = rect.y + rect.height;
  const clampedX = clamp(from.x, rx, rx2);
  const clampedY = clamp(from.y, ry, ry2);
  const isInside = from.x > rx && from.x < rx2 && from.y > ry && from.y < ry2;
  if (!isInside) {
    return { x: clampedX, y: clampedY };
  }
  const distLeft = from.x - rx;
  const distRight = rx2 - from.x;
  const distTop = from.y - ry;
  const distBottom = ry2 - from.y;
  const minDist = Math.min(distLeft, distRight, distTop, distBottom);
  if (minDist === distLeft) {
    return { x: rx, y: from.y };
  }
  if (minDist === distRight) {
    return { x: rx2, y: from.y };
  }
  if (minDist === distTop) {
    return { x: from.x, y: ry };
  }
  return { x: from.x, y: ry2 };
}

/**
 * Validates every target bounding box before drawing annotations.
 * Fails closed on empty, non-finite, or off-viewport targets so UI drift never silently passes.
 */
export function validateCalloutBoxes(
  targets: readonly AnnotatedCalloutTarget[],
  viewport: Pick<WelcomeGuideViewport, 'width' | 'height'>
): void {
  if (targets.length === 0) {
    throw new Error('At least one callout target is required to annotate a welcome guide screenshot.');
  }
  for (const target of targets) {
    const { x, y, width, height } = target.box;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(width) || !Number.isFinite(height)) {
      throw new Error(
        `Callout ${target.number} ("${target.label}") has non-finite bounding box coordinates.`
      );
    }
    if (width <= 0 || height <= 0) {
      throw new Error(
        `Callout ${target.number} ("${target.label}") has empty bounding box (${width}x${height}).`
      );
    }
    if (x + width <= 0 || y + height <= 0 || x >= viewport.width || y >= viewport.height) {
      throw new Error(
        `Callout ${target.number} ("${target.label}") is outside the ${viewport.width}x${viewport.height} viewport (box: ${Math.round(x)},${Math.round(y)} ${Math.round(width)}x${Math.round(height)}).`
      );
    }
    const visibleX1 = Math.max(0, x);
    const visibleY1 = Math.max(0, y);
    const visibleX2 = Math.min(viewport.width, x + width);
    const visibleY2 = Math.min(viewport.height, y + height);
    const visibleRatio = ((visibleX2 - visibleX1) * (visibleY2 - visibleY1)) / (width * height);
    if (visibleRatio < 0.5) {
      throw new Error(
        `Callout ${target.number} ("${target.label}") is mostly clipped outside the ${viewport.width}x${viewport.height} viewport.`
      );
    }
  }
}

interface CandidatePlacement {
  readonly quadrant: CalloutQuadrant;
  readonly center: Point2D;
}

function buildCandidatesForBox(
  highlight: BoundingBox
): readonly [CandidatePlacement, ...CandidatePlacement[]] {
  const cx = highlight.x + highlight.width / 2;
  const cy = highlight.y + highlight.height / 2;
  const left = highlight.x;
  const right = highlight.x + highlight.width;
  const top = highlight.y;
  const bottom = highlight.y + highlight.height;
  const first: CandidatePlacement = { quadrant: 'right', center: { x: right + 56, y: cy } };
  const rest: CandidatePlacement[] = [];

  for (const gap of [56, 86]) {
    const diag = Math.round(gap * 0.78);
    if (gap !== 56) {
      rest.push({ quadrant: 'right', center: { x: right + gap, y: cy } });
    }
    rest.push(
      { quadrant: 'left', center: { x: left - gap, y: cy } },
      { quadrant: 'bottom', center: { x: cx, y: bottom + gap } },
      { quadrant: 'top', center: { x: cx, y: top - gap } },
      { quadrant: 'top-right', center: { x: right + diag, y: top - diag } },
      { quadrant: 'top-left', center: { x: left - diag, y: top - diag } },
      { quadrant: 'bottom-right', center: { x: right + diag, y: bottom + diag } },
      { quadrant: 'bottom-left', center: { x: left - diag, y: bottom + diag } }
    );
  }
  return [first, ...rest];
}

function scoreCandidate(params: {
  readonly candidate: CandidatePlacement;
  readonly targetIndex: number;
  readonly ownBox: BoundingBox;
  readonly preferredQuadrant?: CalloutQuadrant | undefined;
  readonly allHighlightBoxes: readonly BoundingBox[];
  readonly placedBadges: readonly Point2D[];
  readonly viewport: Pick<WelcomeGuideViewport, 'width' | 'height'>;
}): number {
  const { candidate, targetIndex, ownBox, preferredQuadrant, allHighlightBoxes, placedBadges, viewport } =
    params;
  const { center, quadrant } = candidate;
  const minEdge = BADGE_RADIUS_CSS + VIEWPORT_MARGIN_CSS;
  let score = 0;

  if (
    center.x < minEdge ||
    center.x > viewport.width - minEdge ||
    center.y < minEdge ||
    center.y > viewport.height - minEdge
  ) {
    score += 20_000;
  }

  const anchor = nearestPointOnRectBorder(center, ownBox);
  const arrowDist = distance(center, anchor);

  for (const [i, box] of allHighlightBoxes.entries()) {
    const padded = expandBox(box, 8);
    if (circleOverlapsRect(center, BADGE_RADIUS_CSS + 6, padded)) {
      score += 6_000;
    }
    if (i !== targetIndex && segmentIntersectsRect(center, anchor, padded)) {
      score += 900;
    }
  }

  for (const existing of placedBadges) {
    const gap = distance(center, existing);
    const minAllowed = BADGE_RADIUS_CSS * 2 + 16;
    if (gap < minAllowed) {
      score += 6_000 + (minAllowed - gap) * 40;
    }
  }

  if (preferredQuadrant && quadrant === preferredQuadrant) {
    score -= 140;
  }

  score += arrowDist * 0.6;
  return score;
}

function buildCurvedArrowGeometry(
  badgeCenter: Point2D,
  highlightBox: BoundingBox,
  quadrant: CalloutQuadrant
): Pick<
  PlannedCalloutGeometry,
  'arrowStart' | 'arrowControl1' | 'arrowControl2' | 'arrowTip' | 'arrowheadPoints'
> {
  const borderPoint = nearestPointOnRectBorder(badgeCenter, highlightBox);
  const dx = borderPoint.x - badgeCenter.x;
  const dy = borderPoint.y - badgeCenter.y;
  const totalDist = Math.max(1, Math.hypot(dx, dy));
  const ux = dx / totalDist;
  const uy = dy / totalDist;

  const startOffset = Math.min(BADGE_RADIUS_CSS + 2, totalDist * 0.45);
  const tipRetract = Math.min(3, totalDist * 0.12);
  const arrowStart: Point2D = {
    x: badgeCenter.x + ux * startOffset,
    y: badgeCenter.y + uy * startOffset,
  };
  const arrowTip: Point2D = {
    x: borderPoint.x - ux * tipRetract,
    y: borderPoint.y - uy * tipRetract,
  };

  const spanX = arrowTip.x - arrowStart.x;
  const spanY = arrowTip.y - arrowStart.y;
  const span = Math.max(1, Math.hypot(spanX, spanY));
  const perpX = -spanY / span;
  const perpY = spanX / span;
  const curveSign = quadrant === 'left' || quadrant === 'top-left' || quadrant === 'bottom' ? -1 : 1;
  const bend = Math.min(18, span * 0.22) * curveSign;

  const arrowControl1: Point2D = {
    x: arrowStart.x + spanX * 0.35 + perpX * bend,
    y: arrowStart.y + spanY * 0.35 + perpY * bend,
  };
  const arrowControl2: Point2D = {
    x: arrowStart.x + spanX * 0.72 + perpX * (bend * 0.65),
    y: arrowStart.y + spanY * 0.72 + perpY * (bend * 0.65),
  };

  const tanX = arrowTip.x - arrowControl2.x;
  const tanY = arrowTip.y - arrowControl2.y;
  const tanLen = Math.max(1, Math.hypot(tanX, tanY));
  const tx = tanX / tanLen;
  const ty = tanY / tanLen;
  const nx = -ty;
  const ny = tx;
  const headLength = 11;
  const headHalfWidth = 5.5;

  const arrowheadPoints: readonly Point2D[] = [
    arrowTip,
    {
      x: arrowTip.x - tx * headLength + nx * headHalfWidth,
      y: arrowTip.y - ty * headLength + ny * headHalfWidth,
    },
    {
      x: arrowTip.x - tx * headLength - nx * headHalfWidth,
      y: arrowTip.y - ty * headLength - ny * headHalfWidth,
    },
  ];

  return { arrowStart, arrowControl1, arrowControl2, arrowTip, arrowheadPoints };
}

/**
 * Computes deterministic, collision-avoiding badge and curved arrow geometry in CSS pixels.
 */
export function planCalloutPlacements(
  targets: readonly AnnotatedCalloutTarget[],
  viewport: Pick<WelcomeGuideViewport, 'width' | 'height'>
): readonly PlannedCalloutGeometry[] {
  validateCalloutBoxes(targets, viewport);

  const highlightBoxes = targets.map((target) => {
    const expanded = expandBox(target.box, HIGHLIGHT_PAD_CSS);
    const x1 = clamp(expanded.x, 3, viewport.width - 3);
    const y1 = clamp(expanded.y, 3, viewport.height - 3);
    const x2 = clamp(expanded.x + expanded.width, x1 + 4, viewport.width - 3);
    const y2 = clamp(expanded.y + expanded.height, y1 + 4, viewport.height - 3);
    return { x: x1, y: y1, width: x2 - x1, height: y2 - y1 };
  });

  const placedBadges: Point2D[] = [];
  const placements: PlannedCalloutGeometry[] = [];

  for (const [idx, target] of targets.entries()) {
    const highlightBox = highlightBoxes[idx];
    if (!highlightBox) {
      continue;
    }
    const candidates = buildCandidatesForBox(highlightBox);

    let bestCandidate: CandidatePlacement = candidates[0];
    let bestScore = Number.POSITIVE_INFINITY;

    for (const candidate of candidates) {
      const score = scoreCandidate({
        candidate,
        targetIndex: idx,
        ownBox: highlightBox,
        preferredQuadrant: target.preferredQuadrant,
        allHighlightBoxes: highlightBoxes,
        placedBadges,
        viewport,
      });
      if (score < bestScore) {
        bestScore = score;
        bestCandidate = candidate;
      }
    }

    const clampedCenter: Point2D = {
      x: clamp(
        bestCandidate.center.x,
        BADGE_RADIUS_CSS + VIEWPORT_MARGIN_CSS,
        viewport.width - BADGE_RADIUS_CSS - VIEWPORT_MARGIN_CSS
      ),
      y: clamp(
        bestCandidate.center.y,
        BADGE_RADIUS_CSS + VIEWPORT_MARGIN_CSS,
        viewport.height - BADGE_RADIUS_CSS - VIEWPORT_MARGIN_CSS
      ),
    };
    placedBadges.push(clampedCenter);

    const arrow = buildCurvedArrowGeometry(clampedCenter, highlightBox, bestCandidate.quadrant);
    placements.push({
      target,
      highlightBox,
      badgeCenter: clampedCenter,
      badgeRadius: BADGE_RADIUS_CSS,
      ...arrow,
    });
  }

  return placements;
}

function fmt(n: number): string {
  return n.toFixed(1);
}

/**
 * Builds a deterministic retina-scaled SVG overlay containing highlight rings,
 * white contrast halos, smooth cubic Bezier arrows, and numbered editorial badges.
 */
export function buildAnnotationSvg(
  placements: readonly PlannedCalloutGeometry[],
  viewport: WelcomeGuideViewport,
  accentColor: string = DEFAULT_ANNOTATION_ACCENT
): string {
  const dpr = Math.max(1, viewport.deviceScaleFactor);
  const pixelWidth = Math.round(viewport.width * dpr);
  const pixelHeight = Math.round(viewport.height * dpr);
  const safeAccent = /^#[0-9a-fA-F]{6}$/.test(accentColor) ? accentColor : DEFAULT_ANNOTATION_ACCENT;

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" width="${pixelWidth}" height="${pixelHeight}" viewBox="0 0 ${pixelWidth} ${pixelHeight}">`,
  ];

  // Draw highlight rings first so arrows and badges sit cleanly above them.
  for (const item of placements) {
    const hx = item.highlightBox.x * dpr;
    const hy = item.highlightBox.y * dpr;
    const hw = item.highlightBox.width * dpr;
    const hh = item.highlightBox.height * dpr;
    const rx = 10 * dpr;
    parts.push(
      `<rect x="${fmt(hx)}" y="${fmt(hy)}" width="${fmt(hw)}" height="${fmt(hh)}" rx="${fmt(rx)}" fill="${safeAccent}" fill-opacity="0.07" stroke="#FFFFFF" stroke-width="${fmt(6 * dpr)}" stroke-opacity="0.92" />`,
      `<rect x="${fmt(hx)}" y="${fmt(hy)}" width="${fmt(hw)}" height="${fmt(hh)}" rx="${fmt(rx)}" fill="none" stroke="${safeAccent}" stroke-width="${fmt(3 * dpr)}" />`
    );
  }

  // Draw curved arrows with white contrast halos and solid arrowheads.
  for (const item of placements) {
    const sx = item.arrowStart.x * dpr;
    const sy = item.arrowStart.y * dpr;
    const c1x = item.arrowControl1.x * dpr;
    const c1y = item.arrowControl1.y * dpr;
    const c2x = item.arrowControl2.x * dpr;
    const c2y = item.arrowControl2.y * dpr;
    const tx = item.arrowTip.x * dpr;
    const ty = item.arrowTip.y * dpr;
    const dPath = `M ${fmt(sx)} ${fmt(sy)} C ${fmt(c1x)} ${fmt(c1y)}, ${fmt(c2x)} ${fmt(c2y)}, ${fmt(tx)} ${fmt(ty)}`;
    const headPts = item.arrowheadPoints.map((pt) => `${fmt(pt.x * dpr)},${fmt(pt.y * dpr)}`).join(' ');

    parts.push(
      `<path d="${dPath}" fill="none" stroke="#FFFFFF" stroke-width="${fmt(7 * dpr)}" stroke-linecap="round" stroke-opacity="0.95" />`,
      `<path d="${dPath}" fill="none" stroke="${safeAccent}" stroke-width="${fmt(3.2 * dpr)}" stroke-linecap="round" />`,
      `<polygon points="${headPts}" fill="${safeAccent}" stroke="#FFFFFF" stroke-width="${fmt(2.2 * dpr)}" stroke-linejoin="round" />`,
      `<polygon points="${headPts}" fill="${safeAccent}" />`
    );
  }

  // Draw numbered callout badges last so numerals are always unobstructed.
  for (const item of placements) {
    const cx = item.badgeCenter.x * dpr;
    const cy = item.badgeCenter.y * dpr;
    const r = item.badgeRadius * dpr;
    const fontSize = 19 * dpr;
    const labelText = escapeXml(String(item.target.number));

    parts.push(
      `<ellipse cx="${fmt(cx)}" cy="${fmt(cy + 2.5 * dpr)}" rx="${fmt(r + 1.5 * dpr)}" ry="${fmt(r + 1.5 * dpr)}" fill="#000000" fill-opacity="0.18" />`,
      `<circle cx="${fmt(cx)}" cy="${fmt(cy)}" r="${fmt(r)}" fill="${safeAccent}" stroke="#FFFFFF" stroke-width="${fmt(3.2 * dpr)}" />`,
      `<text x="${fmt(cx)}" y="${fmt(cy + fontSize * 0.35)}" text-anchor="middle" font-family="DejaVu Sans, Arial, Helvetica, sans-serif" font-size="${fmt(fontSize)}" font-weight="700" fill="#FFFFFF">${labelText}</text>`
    );
  }

  parts.push('</svg>');
  return parts.join('');
}

export interface AnnotateScreenshotOptions {
  readonly viewport: WelcomeGuideViewport;
  readonly accentColor?: string | undefined;
}

export interface AnnotateScreenshotResult {
  readonly pngBuffer: Buffer;
  readonly svg: string;
  readonly placements: readonly PlannedCalloutGeometry[];
  readonly width: number;
  readonly height: number;
}

/**
 * Validates callout targets, generates vector SVG arrows and numbered badges,
 * and composites the overlay onto the raw screenshot PNG via sharp.
 */
export async function annotateScreenshotBuffer(
  rawPngBuffer: Buffer,
  targets: readonly AnnotatedCalloutTarget[],
  options: AnnotateScreenshotOptions
): Promise<AnnotateScreenshotResult> {
  const placements = planCalloutPlacements(targets, options.viewport);
  const svg = buildAnnotationSvg(placements, options.viewport, options.accentColor);
  const width = Math.round(options.viewport.width * Math.max(1, options.viewport.deviceScaleFactor));
  const height = Math.round(options.viewport.height * Math.max(1, options.viewport.deviceScaleFactor));

  const pngBuffer = await sharp(rawPngBuffer)
    .composite([{ input: Buffer.from(svg, 'utf8'), top: 0, left: 0 }])
    .png({ compressionLevel: 9 })
    .toBuffer();

  return { pngBuffer, svg, placements, width, height };
}

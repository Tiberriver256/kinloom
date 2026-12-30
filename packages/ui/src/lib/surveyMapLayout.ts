import type { GeoBounds, NearbyPlaceMarker, Place } from '@kinloom/core';
import { haversineMiles, projectLatLng } from '@kinloom/core';

export type SurveyCardinal = 'N' | 'NE' | 'E' | 'SE' | 'S' | 'SW' | 'W' | 'NW';

export interface SurveyBox {
  readonly x1: number;
  readonly x2: number;
  readonly y1: number;
  readonly y2: number;
}

export interface SurveyEdgeIndicator {
  readonly place: Place;
  readonly distanceMiles: number;
  readonly bearingDeg: number;
  readonly edgeX: number;
  readonly edgeY: number;
  readonly cardinal: SurveyCardinal;
  readonly arrow: string;
}

export interface SurveyProjectionResult {
  readonly effectiveMaxRadiusMiles: number;
  readonly didAutoScale: boolean;
  readonly inBoundsMarkers: readonly NearbyPlaceMarker[];
  readonly edgeIndicators: readonly SurveyEdgeIndicator[];
}

export interface SurveyCenterPlacement {
  readonly x: number;
  readonly titleY: number;
  readonly anchor: 'start' | 'end' | 'middle';
  readonly box: SurveyBox;
}

export interface SurveyPlacedLabel {
  readonly placeId: string;
  readonly text: string;
  readonly lx: number;
  readonly ly: number;
  readonly anchor: 'start' | 'end';
  readonly extraCount: number;
  readonly box: SurveyBox;
  readonly leader?: {
    readonly x1: number;
    readonly y1: number;
    readonly x2: number;
    readonly y2: number;
  };
}

export interface SurveyEdgeBadgeLayout {
  readonly indicator: SurveyEdgeIndicator;
  readonly text: string;
  readonly rectX: number;
  readonly rectY: number;
  readonly rectW: number;
  readonly rectH: number;
  readonly textX: number;
  readonly textY: number;
  readonly box: SurveyBox;
}

const CARDINAL_DIRS: readonly { readonly cardinal: SurveyCardinal; readonly arrow: string }[] = [
  { cardinal: 'N', arrow: '↑' },
  { cardinal: 'NE', arrow: '↗' },
  { cardinal: 'E', arrow: '→' },
  { cardinal: 'SE', arrow: '↘' },
  { cardinal: 'S', arrow: '↓' },
  { cardinal: 'SW', arrow: '↙' },
  { cardinal: 'W', arrow: '←' },
  { cardinal: 'NW', arrow: '↖' },
];

const MAX_AUTO_SCALE_MILES = 250;
const NBSP = '\u00A0';
const PIN_MARKER_RADIUS = 4.5;
const PIN_CLEARANCE_HALO = 6;
const PIN_HALO_EXTENT = PIN_MARKER_RADIUS + PIN_CLEARANCE_HALO;

export function abbreviateSurveyLabel(text: string): string {
  return text
    .replace(/\bCounty\b/g, 'Co.')
    .replace(/\bTownship\b/g, 'Twp.')
    .replace(/^Mount\s+/u, 'Mt. ')
    .replace(/^Fort\s+/u, 'Ft. ')
    .replace(/^Saint\s+/u, 'St. ');
}

export function estimateMonoTextWidth(text: string, fontSize: number): number {
  return Math.ceil(text.length * fontSize * 0.62) + 12;
}

export function estimateUiTextWidth(text: string, fontSize: number): number {
  return Math.ceil(text.length * fontSize * 0.52) + 14;
}

export function boxesOverlap(a: SurveyBox, b: SurveyBox): boolean {
  return !(a.x2 < b.x1 || a.x1 > b.x2 || a.y2 < b.y1 || a.y1 > b.y2);
}

export function boxIntersectsCircleStroke(
  box: SurveyBox,
  cx: number,
  cy: number,
  radius: number,
  band: number
): boolean {
  if (radius <= 0) {
    return false;
  }
  const closestX = Math.max(box.x1, Math.min(cx, box.x2));
  const closestY = Math.max(box.y1, Math.min(cy, box.y2));
  const minDist = Math.hypot(closestX - cx, closestY - cy);

  const farX = Math.max(Math.abs(box.x1 - cx), Math.abs(box.x2 - cx));
  const farY = Math.max(Math.abs(box.y1 - cy), Math.abs(box.y2 - cy));
  const maxDist = Math.hypot(farX, farY);

  return minDist <= radius + band && maxDist >= Math.max(0, radius - band);
}

export function boxIntersectsRectStroke(
  box: SurveyBox,
  rx1: number,
  ry1: number,
  rx2: number,
  ry2: number,
  band: number
): boolean {
  if (rx2 <= rx1 || ry2 <= ry1) {
    return false;
  }
  const edges: readonly SurveyBox[] = [
    { x1: rx1 - band, x2: rx2 + band, y1: ry1 - band, y2: ry1 + band },
    { x1: rx1 - band, x2: rx2 + band, y1: ry2 - band, y2: ry2 + band },
    { x1: rx1 - band, x2: rx1 + band, y1: ry1 - band, y2: ry2 + band },
    { x1: rx2 - band, x2: rx2 + band, y1: ry1 - band, y2: ry2 + band },
  ];
  return edges.some((edge) => boxesOverlap(box, edge));
}

export function boxIntersectsSegment(
  box: SurveyBox,
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  const dx = x2 - x1;
  const dy = y2 - y1;
  let t0 = 0;
  let t1 = 1;

  const edges: readonly [number, number][] = [
    [-dx, x1 - box.x1],
    [dx, box.x2 - x1],
    [-dy, y1 - box.y1],
    [dy, box.y2 - y1],
  ];

  for (const [p, q] of edges) {
    if (p === 0) {
      if (q < 0) {
        return false;
      }
      continue;
    }
    const r = q / p;
    if (p < 0) {
      if (r > t1) {
        return false;
      }
      if (r > t0) {
        t0 = r;
      }
    } else {
      if (r < t0) {
        return false;
      }
      if (r < t1) {
        t1 = r;
      }
    }
  }
  return t0 <= t1;
}

export function computeBearingDegrees(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const toRad = Math.PI / 180;
  const phi1 = lat1 * toRad;
  const phi2 = lat2 * toRad;
  const dLambda = (lng2 - lng1) * toRad;
  const y = Math.sin(dLambda) * Math.cos(phi2);
  const x = Math.cos(phi1) * Math.sin(phi2) - Math.sin(phi1) * Math.cos(phi2) * Math.cos(dLambda);
  const deg = (Math.atan2(y, x) * 180) / Math.PI;
  return ((deg % 360) + 360) % 360;
}

export function bearingToCardinal(bearingDeg: number): {
  readonly cardinal: SurveyCardinal;
  readonly arrow: string;
} {
  const idx = Math.round((((bearingDeg % 360) + 360) % 360) / 45) % 8;
  return CARDINAL_DIRS[idx] ?? { cardinal: 'N', arrow: '↑' };
}

function intersectRayWithFrame(
  cx: number,
  cy: number,
  tx: number,
  ty: number,
  minX: number,
  maxX: number,
  minY: number,
  maxY: number
): { readonly x: number; readonly y: number } {
  const dx = tx - cx;
  const dy = ty - cy;
  let bestT = Infinity;

  if (dx > 1e-6) {
    const t = (maxX - cx) / dx;
    const y = cy + t * dy;
    if (t > 0 && y >= minY - 0.5 && y <= maxY + 0.5 && t < bestT) {
      bestT = t;
    }
  } else if (dx < -1e-6) {
    const t = (minX - cx) / dx;
    const y = cy + t * dy;
    if (t > 0 && y >= minY - 0.5 && y <= maxY + 0.5 && t < bestT) {
      bestT = t;
    }
  }

  if (dy > 1e-6) {
    const t = (maxY - cy) / dy;
    const x = cx + t * dx;
    if (t > 0 && x >= minX - 0.5 && x <= maxX + 0.5 && t < bestT) {
      bestT = t;
    }
  } else if (dy < -1e-6) {
    const t = (minY - cy) / dy;
    const x = cx + t * dx;
    if (t > 0 && x >= minX - 0.5 && x <= maxX + 0.5 && t < bestT) {
      bestT = t;
    }
  }

  if (!Number.isFinite(bestT)) {
    return {
      x: Math.max(minX, Math.min(maxX, tx)),
      y: Math.max(minY, Math.min(maxY, ty)),
    };
  }

  return {
    x: Math.max(minX, Math.min(maxX, cx + bestT * dx)),
    y: Math.max(minY, Math.min(maxY, cy + bestT * dy)),
  };
}

function buildSurveyBounds(center: Place, radiusMiles: number, width: number, height: number): GeoBounds {
  const degLat = radiusMiles / 69;
  const cosLat = Math.max(0.25, Math.cos((center.lat * Math.PI) / 180));
  const degLng = radiusMiles / (69 * cosLat);
  const aspect = width / Math.max(1, height);
  return {
    minLat: center.lat - degLat,
    maxLat: center.lat + degLat,
    minLng: center.lng - degLng * aspect,
    maxLng: center.lng + degLng * aspect,
  };
}

const projectionMemo = new WeakMap<readonly Place[], Map<string, SurveyProjectionResult>>();

export function projectAdaptiveSurveyPlaces(params: {
  readonly center: Place;
  readonly allPlaces: readonly Place[];
  readonly width: number;
  readonly height: number;
  readonly maxRadiusMiles: number;
  readonly highlightRadiusMiles?: number;
  readonly limit?: number;
  readonly maxEdgeIndicators?: number;
  readonly excludeIds?: ReadonlySet<string> | undefined;
}): SurveyProjectionResult {
  const {
    center,
    allPlaces,
    width,
    height,
    maxRadiusMiles,
    highlightRadiusMiles = 15,
    limit = 12,
    maxEdgeIndicators = 4,
    excludeIds,
  } = params;

  const excludeKey = excludeIds && excludeIds.size > 0 ? [...excludeIds].sort().join(',') : '';
  const memoKey = `${center.id}:${center.lat}:${center.lng}:${width}x${height}:${maxRadiusMiles}:${highlightRadiusMiles}:${limit}:${maxEdgeIndicators}:${excludeKey}`;
  const byPlaces = projectionMemo.get(allPlaces);
  const cached = byPlaces?.get(memoKey);
  if (cached) {
    return cached;
  }

  const seenNames = new Set<string>([center.name.toLowerCase()]);
  const candidates: { readonly place: Place; readonly distanceMiles: number }[] = [];

  for (const other of allPlaces) {
    if (other.id === center.id) {
      continue;
    }
    if (excludeIds?.has(other.id)) {
      continue;
    }
    if (other.place_type === 'country' || other.place_type === 'state') {
      continue;
    }
    const d = haversineMiles(center.lat, center.lng, other.lat, other.lng);
    if (d < 0.8) {
      continue;
    }
    const key = other.name.toLowerCase();
    if (seenNames.has(key)) {
      continue;
    }
    seenNames.add(key);
    candidates.push({ place: other, distanceMiles: Number(d.toFixed(1)) });
  }

  candidates.sort((a, b) => a.distanceMiles - b.distanceMiles);

  const margin = 14;
  const projectAll = (radiusMiles: number) => {
    const bounds = buildSurveyBounds(center, radiusMiles, width, height);
    return candidates.map(({ place, distanceMiles }) => {
      const pt = projectLatLng(place.lat, place.lng, bounds, width, height, 10);
      const inBounds = pt.x >= margin && pt.x <= width - margin && pt.y >= margin && pt.y <= height - margin;
      return { place, distanceMiles, x: pt.x, y: pt.y, inBounds };
    });
  };

  let effectiveMaxRadiusMiles = maxRadiusMiles;
  let didAutoScale = false;
  let projected = projectAll(effectiveMaxRadiusMiles);

  const hasAnyInBounds = projected.some((p) => p.inBounds);
  const nearestDistance = candidates[0]?.distanceMiles;
  if (!hasAnyInBounds && nearestDistance !== undefined && nearestDistance <= MAX_AUTO_SCALE_MILES) {
    effectiveMaxRadiusMiles = Math.min(
      MAX_AUTO_SCALE_MILES,
      Math.max(maxRadiusMiles, Math.ceil(nearestDistance * 1.35))
    );
    didAutoScale = effectiveMaxRadiusMiles > maxRadiusMiles;
    projected = projectAll(effectiveMaxRadiusMiles);
  }

  const inBoundsMarkers: NearbyPlaceMarker[] = [];
  const outOfBounds: typeof projected = [];

  for (const item of projected) {
    if (item.inBounds) {
      if (inBoundsMarkers.length < limit) {
        inBoundsMarkers.push({
          place: item.place,
          distanceMiles: item.distanceMiles,
          x: item.x,
          y: item.y,
          inRadius: item.distanceMiles <= highlightRadiusMiles,
        });
      }
    } else {
      outOfBounds.push(item);
    }
  }

  const cx = width / 2;
  const cy = height / 2;
  const maxEdgeDistance = effectiveMaxRadiusMiles * (width / Math.max(1, height)) * 1.15;
  const eligibleOutOfBounds =
    inBoundsMarkers.length === 0
      ? outOfBounds
      : outOfBounds.filter((item) => item.distanceMiles <= maxEdgeDistance);

  const edgeIndicators: SurveyEdgeIndicator[] = eligibleOutOfBounds
    .slice(0, maxEdgeIndicators)
    .map((item) => {
      const bearingDeg = computeBearingDegrees(center.lat, center.lng, item.place.lat, item.place.lng);
      const { cardinal, arrow } = bearingToCardinal(bearingDeg);
      const edgePt = intersectRayWithFrame(cx, cy, item.x, item.y, 22, width - 22, 18, height - 18);
      return {
        place: item.place,
        distanceMiles: item.distanceMiles,
        bearingDeg: Math.round(bearingDeg),
        edgeX: Number(edgePt.x.toFixed(1)),
        edgeY: Number(edgePt.y.toFixed(1)),
        cardinal,
        arrow,
      };
    });

  const result: SurveyProjectionResult = {
    effectiveMaxRadiusMiles,
    didAutoScale,
    inBoundsMarkers,
    edgeIndicators,
  };
  if (byPlaces) {
    byPlaces.set(memoKey, result);
  } else {
    projectionMemo.set(allPlaces, new Map([[memoKey, result]]));
  }
  return result;
}

function createSurveyBoxGrid(cellW: number, cellH: number) {
  const grid = new Map<number, Map<number, SurveyBox[]>>();
  const largeBoxes: SurveyBox[] = [];
  const maxCellsPerBox = 64;

  const insert = (box: SurveyBox): void => {
    const minGX = Math.floor(box.x1 / cellW);
    const maxGX = Math.floor(box.x2 / cellW);
    const minGY = Math.floor(box.y1 / cellH);
    const maxGY = Math.floor(box.y2 / cellH);
    const cellCount = (maxGX - minGX + 1) * (maxGY - minGY + 1);
    if (!(cellCount > 0 && cellCount <= maxCellsPerBox)) {
      largeBoxes.push(box);
      return;
    }
    for (let gy = minGY; gy <= maxGY; gy += 1) {
      let row = grid.get(gy);
      if (!row) {
        row = new Map<number, SurveyBox[]>();
        grid.set(gy, row);
      }
      for (let gx = minGX; gx <= maxGX; gx += 1) {
        const bucket = row.get(gx);
        if (bucket) {
          bucket.push(box);
        } else {
          row.set(gx, [box]);
        }
      }
    }
  };

  const overlaps = (box: SurveyBox): boolean => {
    for (const existing of largeBoxes) {
      if (boxesOverlap(box, existing)) {
        return true;
      }
    }
    const minGX = Math.floor(box.x1 / cellW);
    const maxGX = Math.floor(box.x2 / cellW);
    const minGY = Math.floor(box.y1 / cellH);
    const maxGY = Math.floor(box.y2 / cellH);
    for (let gy = minGY; gy <= maxGY; gy += 1) {
      const row = grid.get(gy);
      if (!row) {
        continue;
      }
      for (let gx = minGX; gx <= maxGX; gx += 1) {
        const bucket = row.get(gx);
        if (!bucket) {
          continue;
        }
        for (const existing of bucket) {
          if (boxesOverlap(box, existing)) {
            return true;
          }
        }
      }
    }
    return false;
  };

  return { insert, overlaps };
}

export function computeEdgeBadgeLayouts(params: {
  readonly edgeIndicators: readonly SurveyEdgeIndicator[];
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly compassBox: SurveyBox;
  readonly exclusionBoxes?: readonly SurveyBox[];
}): readonly SurveyEdgeBadgeLayout[] {
  const { edgeIndicators, width, height, fontSize, compassBox, exclusionBoxes = [] } = params;
  const layouts: SurveyEdgeBadgeLayout[] = [];
  const badgeH = Math.max(24, Math.ceil(fontSize + 10));
  const framePad = width <= 400 ? 10 : 6;
  const boxGap = 4; // >= 8px spacing between adjacent 24px+ edge badges
  const placedGrid = createSurveyBoxGrid(Math.max(64, badgeH * 3), Math.max(32, badgeH + boxGap * 2));
  placedGrid.insert(compassBox);
  for (const excl of exclusionBoxes) {
    placedGrid.insert(excl);
  }

  for (const ind of edgeIndicators) {
    const abbreviated = abbreviateSurveyLabel(ind.place.name);
    const maxNameLen = width <= 400 ? 13 : 16;
    const shortName =
      abbreviated.length > maxNameLen ? `${abbreviated.slice(0, maxNameLen - 1).trimEnd()}…` : abbreviated;
    const text = `${ind.arrow} ${shortName} · ${Math.round(ind.distanceMiles)}${NBSP}mi`;
    const rectW = Math.max(24, Math.min(width - framePad * 2, estimateUiTextWidth(text, fontSize)));

    const idealX = Math.max(framePad, Math.min(width - framePad - rectW, ind.edgeX - rectW / 2));
    const idealY = Math.max(framePad, Math.min(height - framePad - badgeH, ind.edgeY - badgeH / 2));

    const offsets: readonly [number, number][] = [
      [0, 0],
      [-(rectW + 8), 0],
      [rectW + 8, 0],
      [-(rectW * 0.55), 0],
      [rectW * 0.55, 0],
      [0, badgeH + 8],
      [0, -(badgeH + 8)],
      [-(rectW + 8), -(badgeH + 8)],
      [rectW + 8, -(badgeH + 8)],
      [0, (badgeH + 8) * 2],
      [0, -(badgeH + 8) * 2],
    ];

    let chosen: { readonly x: number; readonly y: number } | null = null;
    for (const [ox, oy] of offsets) {
      const rx = Math.max(framePad, Math.min(width - framePad - rectW, idealX + ox));
      const ry = Math.max(framePad, Math.min(height - framePad - badgeH, idealY + oy));
      const box: SurveyBox = {
        x1: rx - boxGap,
        x2: rx + rectW + boxGap,
        y1: ry - boxGap,
        y2: ry + badgeH + boxGap,
      };
      if (!placedGrid.overlaps(box)) {
        placedGrid.insert(box);
        chosen = { x: rx, y: ry };
        break;
      }
    }

    if (chosen) {
      layouts.push({
        indicator: ind,
        text,
        rectX: chosen.x,
        rectY: chosen.y,
        rectW,
        rectH: badgeH,
        textX: Number((chosen.x + rectW / 2).toFixed(1)),
        textY: chosen.y + Math.round(badgeH / 2 + fontSize * 0.34),
        box: {
          x1: chosen.x - boxGap,
          x2: chosen.x + rectW + boxGap,
          y1: chosen.y - boxGap,
          y2: chosen.y + badgeH + boxGap,
        },
      });
    }
  }

  return layouts;
}

export function computeCenterLabelPlacement(params: {
  readonly centerName: string;
  readonly markers: readonly NearbyPlaceMarker[];
  readonly edgeBadgeBoxes: readonly SurveyBox[];
  readonly compassBox: SurveyBox;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  readonly compact: boolean;
  readonly isNarrow: boolean;
  readonly scopeMode: 'exact' | 'radius15' | 'county';
  readonly radiusPx: number;
  readonly fontSize?: number;
}): SurveyCenterPlacement {
  const {
    centerName,
    markers,
    edgeBadgeBoxes,
    compassBox,
    cx,
    cy,
    width,
    height,
    compact,
    isNarrow,
    scopeMode,
    radiusPx,
  } = params;

  const displayCenterName = abbreviateSurveyLabel(centerName);
  const fontSize = params.fontSize ?? (compact ? 11.5 : isNarrow ? 12 : 13);
  const textW = estimateMonoTextWidth(displayCenterName, fontSize);
  const halfW = textW / 2;
  const framePad = isNarrow ? 12 : 6;
  const clampedMidX = Math.max(framePad + halfW, Math.min(width - framePad - halfW, cx));
  const pad = compact ? 8 : 11;
  const ascent = Math.ceil(fontSize * 0.95);
  const descent = Math.ceil(fontSize * 0.35);
  const topOffset = compact ? 14 : Math.max(18, Math.round(radiusPx) + descent + 9);
  const bottomOffset = compact ? 18 : Math.max(24, Math.round(radiusPx) + ascent + 9);

  const makeMiddle = (titleY: number, x = clampedMidX): SurveyCenterPlacement => ({
    x,
    titleY,
    anchor: 'middle',
    box: {
      x1: x - halfW,
      x2: x + halfW,
      y1: titleY - ascent,
      y2: titleY + descent,
    },
  });

  const makeSide = (x: number, titleY: number, anchor: 'start' | 'end'): SurveyCenterPlacement => ({
    x,
    titleY,
    anchor,
    box: {
      x1: anchor === 'start' ? x - 2 : x - textW - 2,
      x2: anchor === 'start' ? x + textW + 2 : x + 2,
      y1: titleY - ascent,
      y2: titleY + descent,
    },
  });

  const outerSideOffset = Math.round(radiusPx) + 10;
  const countySideOffset = Math.round(radiusPx * 1.45) + 10;

  const candidates: readonly SurveyCenterPlacement[] = [
    ...(isNarrow && scopeMode === 'county'
      ? [
          makeSide(cx - pad, cy + 4, 'end'),
          makeSide(cx + pad, cy + 4, 'start'),
          makeMiddle(cy + Math.max(18, ascent + 9)),
          makeMiddle(cy - Math.max(14, descent + 9)),
          makeSide(cx + pad, cy - 12, 'start'),
          makeSide(cx - pad, cy - 12, 'end'),
          makeSide(cx + pad, cy + 16, 'start'),
          makeSide(cx - pad, cy + 16, 'end'),
          makeMiddle(cy - topOffset),
          makeMiddle(cy + bottomOffset),
          makeSide(cx + countySideOffset, cy - 8, 'start'),
          makeSide(cx - countySideOffset, cy - 8, 'end'),
        ]
      : isNarrow && scopeMode === 'radius15'
        ? [
            makeMiddle(cy - topOffset),
            makeMiddle(cy + bottomOffset),
            makeSide(cx + pad, cy - 12, 'start'),
            makeSide(cx - pad, cy - 12, 'end'),
            makeSide(cx + pad, cy + 16, 'start'),
            makeSide(cx - pad, cy + 16, 'end'),
            makeMiddle(cy - 14),
            makeMiddle(cy + 20),
            makeSide(cx + outerSideOffset, cy - 8, 'start'),
            makeSide(cx - outerSideOffset, cy - 8, 'end'),
          ]
        : scopeMode === 'exact'
          ? [
              makeSide(cx + pad, cy + 4, 'start'),
              makeSide(cx - pad, cy + 4, 'end'),
              makeMiddle(cy - 14),
              makeMiddle(cy + 20),
              makeSide(cx + pad, cy - 12, 'start'),
              makeSide(cx - pad, cy - 12, 'end'),
              makeSide(cx + pad, cy + 16, 'start'),
              makeSide(cx - pad, cy + 16, 'end'),
            ]
          : [
              makeSide(cx + pad, cy + 4, 'start'),
              makeSide(cx - pad, cy + 4, 'end'),
              makeMiddle(cy - topOffset),
              makeMiddle(cy + bottomOffset),
              makeSide(cx + pad, cy - 12, 'start'),
              makeSide(cx - pad, cy - 12, 'end'),
              makeSide(cx + pad, cy + 16, 'start'),
              makeSide(cx - pad, cy + 16, 'end'),
              makeMiddle(cy - 14),
              makeMiddle(cy + 20),
            ]),
  ];

  const isInBounds = (box: SurveyBox): boolean =>
    box.x1 >= framePad && box.x2 <= width - framePad && box.y1 >= framePad && box.y2 <= height - framePad;

  const countyRx1 = cx - radiusPx * 1.45;
  const countyRx2 = cx + radiusPx * 1.45;
  const countyRy1 = cy - radiusPx;
  const countyRy2 = cy + radiusPx;
  const centerDotBox: SurveyBox = { x1: cx - 8, x2: cx + 8, y1: cy - 8, y2: cy + 8 };

  let best: { readonly score: number; readonly candidate: SurveyCenterPlacement } | null = null;

  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!c || !isInBounds(c.box)) {
      continue;
    }

    let score = i * 2;
    if (boxesOverlap(c.box, centerDotBox)) {
      score += 240;
    }
    if (boxesOverlap(c.box, compassBox) || edgeBadgeBoxes.some((b) => boxesOverlap(c.box, b))) {
      score += 220;
    }
    if (!compact && scopeMode === 'radius15' && boxIntersectsCircleStroke(c.box, cx, cy, radiusPx, 5)) {
      score += 140;
    }
    if (
      !compact &&
      scopeMode === 'county' &&
      boxIntersectsRectStroke(c.box, countyRx1, countyRy1, countyRx2, countyRy2, 5)
    ) {
      score += 140;
    }
    for (const m of markers) {
      const pinHalo: SurveyBox = {
        x1: m.x - PIN_HALO_EXTENT,
        x2: m.x + PIN_HALO_EXTENT,
        y1: m.y - PIN_HALO_EXTENT,
        y2: m.y + PIN_HALO_EXTENT,
      };
      if (boxesOverlap(c.box, pinHalo)) {
        score += 110;
      } else if (boxIntersectsSegment(c.box, cx, cy, m.x, m.y)) {
        score += 20;
      }
    }

    if (best === null || score < best.score) {
      best = { score, candidate: c };
    }
  }

  return best?.candidate ?? makeMiddle(Math.max(framePad + ascent, cy - 14));
}

function makeLabelBox(
  lx: number,
  ly: number,
  anchor: 'start' | 'end',
  textW: number,
  fontSize: number
): SurveyBox {
  const ascent = Math.ceil(fontSize * 0.95);
  const descent = Math.ceil(fontSize * 0.3);
  return {
    x1: anchor === 'start' ? lx - 2 : lx - textW - 2,
    x2: anchor === 'start' ? lx + textW + 2 : lx + 2,
    y1: ly - ascent,
    y2: ly + descent,
  };
}

export function computeLeaderEndpoint(
  mx: number,
  my: number,
  box: SurveyBox,
  offset = 3
): { readonly x2: number; readonly y2: number } {
  const clampedX = Math.max(box.x1, Math.min(box.x2, mx));
  const clampedY = Math.max(box.y1, Math.min(box.y2, my));
  const vx = mx - clampedX;
  const vy = my - clampedY;
  const dist = Math.hypot(vx, vy);
  if (dist > 1e-6) {
    const step = Math.min(offset, Math.max(0, dist - 1));
    return {
      x2: Number((clampedX + (vx / dist) * step).toFixed(1)),
      y2: Number((clampedY + (vy / dist) * step).toFixed(1)),
    };
  }
  const dLeft = Math.abs(mx - box.x1);
  const dRight = Math.abs(box.x2 - mx);
  const dTop = Math.abs(my - box.y1);
  const dBottom = Math.abs(box.y2 - my);
  const minD = Math.min(dLeft, dRight, dTop, dBottom);
  if (minD === dLeft) return { x2: box.x1 - offset, y2: my };
  if (minD === dRight) return { x2: box.x2 + offset, y2: my };
  if (minD === dTop) return { x2: mx, y2: box.y1 - offset };
  return { x2: mx, y2: box.y2 + offset };
}

export function computeSurveyLabelLayout(params: {
  readonly markers: readonly NearbyPlaceMarker[];
  readonly centerPlacement: SurveyCenterPlacement;
  readonly edgeBadgeBoxes: readonly SurveyBox[];
  readonly compassBox: SurveyBox;
  readonly scaleBarBox?: SurveyBox | undefined;
  readonly cx: number;
  readonly cy: number;
  readonly width: number;
  readonly height: number;
  readonly compact: boolean;
  readonly isNarrow: boolean;
  readonly scopeMode: 'exact' | 'radius15' | 'county';
  readonly radiusPx: number;
  readonly fontSize?: number;
}): ReadonlyMap<string, SurveyPlacedLabel> {
  const {
    markers,
    centerPlacement,
    edgeBadgeBoxes,
    compassBox,
    scaleBarBox,
    cx,
    cy,
    width,
    height,
    compact,
    isNarrow,
    scopeMode,
    radiusPx,
  } = params;

  const result = new Map<string, SurveyPlacedLabel>();
  if (compact || markers.length === 0) {
    return result;
  }

  const obstacles: SurveyBox[] = [
    {
      x1: centerPlacement.box.x1 - 6,
      x2: centerPlacement.box.x2 + 6,
      y1: centerPlacement.box.y1 - 4,
      y2: centerPlacement.box.y2 + 4,
    },
    compassBox,
    ...(scaleBarBox ? [scaleBarBox] : []),
    { x1: cx - 10, x2: cx + 10, y1: cy - 10, y2: cy + 10 },
    ...edgeBadgeBoxes,
  ];

  for (const m of markers) {
    obstacles.push({ x1: m.x - 7, x2: m.x + 7, y1: m.y - 7, y2: m.y + 7 });
  }

  const clusterCounts = new Map<string, number>();
  const skippedIds = new Set<string>();
  for (let i = 0; i < markers.length; i += 1) {
    const mi = markers[i];
    if (!mi || skippedIds.has(mi.place.id)) {
      continue;
    }
    let extras = 0;
    for (let j = i + 1; j < markers.length; j += 1) {
      const mj = markers[j];
      if (mj && Math.hypot(mi.x - mj.x, mi.y - mj.y) < 7) {
        skippedIds.add(mj.place.id);
        extras += 1;
      }
    }
    clusterCounts.set(mi.place.id, extras);
  }

  const prioritized = [...markers]
    .filter((m) => !skippedIds.has(m.place.id))
    .sort((a, b) => {
      if (a.inRadius !== b.inRadius) {
        return a.inRadius ? -1 : 1;
      }
      return a.distanceMiles - b.distanceMiles;
    });

  const fontSize = params.fontSize ?? (isNarrow ? 10.5 : 11.5);
  const ascent = Math.ceil(fontSize * 0.95);
  const descent = Math.ceil(fontSize * 0.3);
  const framePadX = isNarrow ? 12 : 8;
  const framePadY = isNarrow ? 10 : 8;
  const countyRx1 = cx - radiusPx * 1.45;
  const countyRx2 = cx + radiusPx * 1.45;
  const countyRy1 = cy - radiusPx;
  const countyRy2 = cy + radiusPx;

  const immediateDirs: readonly {
    readonly dx: number;
    readonly dy: number;
    readonly anchor: 'start' | 'end';
  }[] = [
    { dx: 10, dy: 4, anchor: 'start' },
    { dx: -10, dy: 4, anchor: 'end' },
    { dx: 8, dy: -8, anchor: 'start' },
    { dx: -8, dy: -8, anchor: 'end' },
    { dx: 8, dy: 14, anchor: 'start' },
    { dx: -8, dy: 14, anchor: 'end' },
    { dx: 0, dy: -12, anchor: 'start' },
    { dx: 0, dy: 18, anchor: 'start' },
  ];

  const leaderDirs: readonly {
    readonly dx: number;
    readonly dy: number;
    readonly anchor: 'start' | 'end';
  }[] = [
    { dx: 26, dy: 4, anchor: 'start' },
    { dx: -26, dy: 4, anchor: 'end' },
    { dx: 20, dy: -18, anchor: 'start' },
    { dx: -20, dy: -18, anchor: 'end' },
    { dx: 20, dy: 22, anchor: 'start' },
    { dx: -20, dy: 22, anchor: 'end' },
    { dx: 6, dy: -26, anchor: 'start' },
    { dx: -6, dy: 28, anchor: 'end' },
  ];

  for (const m of prioritized) {
    const extras = clusterCounts.get(m.place.id) ?? 0;
    const abbreviated = abbreviateSurveyLabel(m.place.name);
    const displayName =
      isNarrow && abbreviated.length > 14 ? `${abbreviated.slice(0, 13).trimEnd()}…` : abbreviated;
    const text = `${displayName} (${m.distanceMiles}${NBSP}mi${extras > 0 ? ` +${extras}` : ''})`;
    const textW = estimateMonoTextWidth(text, fontSize);
    const preferRight = m.x >= cx;
    const preferBottom = m.y >= cy;

    const orderedImmediate = [...immediateDirs].sort((a, b) => {
      const aRightMatch = (a.anchor === 'start') === preferRight ? 0 : 1;
      const bRightMatch = (b.anchor === 'start') === preferRight ? 0 : 1;
      if (aRightMatch !== bRightMatch) {
        return aRightMatch - bRightMatch;
      }
      const aVertMatch = a.dy >= 0 === preferBottom ? 0 : 1;
      const bVertMatch = b.dy >= 0 === preferBottom ? 0 : 1;
      return aVertMatch - bVertMatch;
    });

    const orderedLeader = [...leaderDirs].sort((a, b) => {
      const aRightMatch = (a.anchor === 'start') === preferRight ? 0 : 1;
      const bRightMatch = (b.anchor === 'start') === preferRight ? 0 : 1;
      if (aRightMatch !== bRightMatch) {
        return aRightMatch - bRightMatch;
      }
      const aVertMatch = a.dy >= 0 === preferBottom ? 0 : 1;
      const bVertMatch = b.dy >= 0 === preferBottom ? 0 : 1;
      return aVertMatch - bVertMatch;
    });

    const radialOutwardCandidates: {
      readonly lx: number;
      readonly ly: number;
      readonly anchor: 'start' | 'end';
      readonly usesLeader: boolean;
    }[] = [];

    const angle = Math.atan2(m.y - cy, m.x - cx);
    const radialAnchor: 'start' | 'end' = Math.cos(angle) >= 0 ? 'start' : 'end';
    const topBandY = Math.round(cy - radiusPx - descent - 7);
    const bottomBandY = Math.round(cy + radiusPx + ascent + 7);
    const leftEdgeX = framePadX + 2;
    const rightEdgeX = width - framePadX - 2;
    const preferredBandYs = preferBottom ? [bottomBandY, topBandY] : [topBandY, bottomBandY];

    if (scopeMode === 'radius15' && radiusPx > 0) {
      for (const offset of [12, 20]) {
        const outerR = radiusPx + offset;
        const rx = cx + Math.cos(angle) * outerR;
        const ry = cy + Math.sin(angle) * outerR;
        radialOutwardCandidates.push(
          { lx: rx, ly: ry + 4, anchor: radialAnchor, usesLeader: true },
          { lx: rx, ly: ry - 10, anchor: radialAnchor, usesLeader: true },
          { lx: rx, ly: ry + 16, anchor: radialAnchor, usesLeader: true }
        );
      }
      for (const bandY of preferredBandYs) {
        radialOutwardCandidates.push(
          {
            lx: preferRight ? rightEdgeX : leftEdgeX,
            ly: bandY,
            anchor: preferRight ? 'end' : 'start',
            usesLeader: true,
          },
          {
            lx: preferRight ? leftEdgeX : rightEdgeX,
            ly: bandY,
            anchor: preferRight ? 'start' : 'end',
            usesLeader: true,
          }
        );
      }
    } else if (scopeMode === 'county' && radiusPx > 0) {
      const outX = preferRight ? countyRx2 + 8 : countyRx1 - 8;
      const outAnchor: 'start' | 'end' = preferRight ? 'start' : 'end';
      radialOutwardCandidates.push(
        { lx: outX, ly: m.y + 4, anchor: outAnchor, usesLeader: true },
        { lx: outX, ly: m.y - 10, anchor: outAnchor, usesLeader: true },
        { lx: outX, ly: m.y + 16, anchor: outAnchor, usesLeader: true }
      );
      for (const bandY of preferredBandYs) {
        radialOutwardCandidates.push(
          {
            lx: preferRight ? rightEdgeX : leftEdgeX,
            ly: bandY,
            anchor: preferRight ? 'end' : 'start',
            usesLeader: true,
          },
          { lx: m.x, ly: bandY, anchor: preferRight ? 'end' : 'start', usesLeader: true },
          {
            lx: preferRight ? leftEdgeX : rightEdgeX,
            ly: bandY,
            anchor: preferRight ? 'start' : 'end',
            usesLeader: true,
          }
        );
      }
    }

    const allCandidates: {
      readonly lx: number;
      readonly ly: number;
      readonly anchor: 'start' | 'end';
      readonly usesLeader: boolean;
    }[] = [
      ...orderedImmediate.map((d) => ({
        lx: m.x + d.dx,
        ly: m.y + d.dy,
        anchor: d.anchor,
        usesLeader: false,
      })),
      ...orderedLeader.map((d) => ({
        lx: m.x + d.dx,
        ly: m.y + d.dy,
        anchor: d.anchor,
        usesLeader: true,
      })),
      ...radialOutwardCandidates,
    ];

    const markerDistFromCenter = Math.hypot(m.x - cx, m.y - cy);
    let bestCandidate: {
      readonly score: number;
      readonly placement: SurveyPlacedLabel;
    } | null = null;

    for (const c of allCandidates) {
      const box = makeLabelBox(c.lx, c.ly, c.anchor, textW, fontSize);
      if (
        box.x1 < framePadX ||
        box.x2 > width - framePadX ||
        box.y1 < framePadY ||
        box.y2 > height - framePadY
      ) {
        continue;
      }
      if (obstacles.some((obs) => boxesOverlap(box, obs))) {
        continue;
      }
      if (scopeMode === 'radius15' && boxIntersectsCircleStroke(box, cx, cy, radiusPx, 3.5)) {
        continue;
      }
      if (
        scopeMode === 'county' &&
        boxIntersectsRectStroke(box, countyRx1, countyRy1, countyRx2, countyRy2, 4)
      ) {
        continue;
      }

      let score = c.usesLeader ? 12 : 0;

      // Prefer open outer quadrants away from the center pin
      const boxCenterX = (box.x1 + box.x2) / 2;
      const boxCenterY = (box.y1 + box.y2) / 2;
      if (Math.hypot(boxCenterX - cx, boxCenterY - cy) < markerDistFromCenter) {
        score += 8;
      }

      if (scopeMode === 'radius15' && boxIntersectsCircleStroke(box, cx, cy, radiusPx, 6)) {
        score += 80;
      }
      if (
        scopeMode === 'county' &&
        boxIntersectsRectStroke(box, countyRx1, countyRy1, countyRx2, countyRy2, 6)
      ) {
        score += 80;
      }

      for (const other of markers) {
        if (other.place.id === m.place.id) {
          continue;
        }
        const pinHalo: SurveyBox = {
          x1: other.x - PIN_HALO_EXTENT,
          x2: other.x + PIN_HALO_EXTENT,
          y1: other.y - PIN_HALO_EXTENT,
          y2: other.y + PIN_HALO_EXTENT,
        };
        if (boxesOverlap(box, pinHalo)) {
          score += 90;
        }
        if (boxIntersectsSegment(box, cx, cy, other.x, other.y)) {
          score += 35;
        }
      }

      if (bestCandidate === null || score < bestCandidate.score) {
        const leader = c.usesLeader
          ? {
              x1: m.x,
              y1: m.y,
              ...computeLeaderEndpoint(m.x, m.y, box, 3),
            }
          : undefined;
        bestCandidate = {
          score,
          placement: {
            placeId: m.place.id,
            text,
            lx: c.lx,
            ly: c.ly,
            anchor: c.anchor,
            extraCount: extras,
            box,
            ...(leader ? { leader } : {}),
          },
        };
        if (score === 0) {
          break;
        }
      }
    }

    if (bestCandidate) {
      obstacles.push(bestCandidate.placement.box);
      result.set(m.place.id, bestCandidate.placement);
    }
  }

  return result;
}

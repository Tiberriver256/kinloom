import {
  type ArchiveBundle,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  escapeXml,
  type KinloomSiteConfig,
  type MigrationSegment,
  type MigrationStop,
  type Person,
  type Place,
} from '@kinloom/core';
import { restoreNordicPlaceDiacritics } from './bookArchivalText.js';
import { typographize } from './bookTypography.js';
import type { RedactedBookArchive } from './privacyGate.js';
import type { BookTrimPresetId } from './types.js';

const SERIF_FONT = "'Caladea', serif";
const MONO_FONT = "'DejaVu Sans Mono', monospace";

const INK_NAVY = '#1B2A4A';
const INK_DARK = '#162133';
const INK_MUTED = '#5A5349';
const INK_TERRACOTTA = '#8C4A32';
const INK_SAGE = '#3E5C4E';
const INK_OCHRE = '#7D5D26';
const GOLD = '#B08D57';
const PAPER = '#FCF9F2';
const PARCHMENT = '#F2ECE0';
const SEA = '#E7EEF3';
const RULE = '#D5CCB9';

/**
 * Formats a lineage branch label for SVG plate legends by stripping parenthetical
 * year spans cleanly (e.g. "Lincoln Line (1622–1985)" -> "Lincoln Line") and
 * truncating only on whole-word boundaries if still exceeding `maxChars`.
 */
export function formatBranchLegendLabel(rawLabel: string, maxChars = 24): string {
  const stripped = typographize(rawLabel)
    .replace(/\s*\([^)]*\)\s*$/, '')
    .replace(/\s*\([^)]*$/, '')
    .trim();
  const base = stripped || typographize(rawLabel).trim();
  if (base.length <= maxChars) {
    return base;
  }
  const cut = base.slice(0, Math.max(1, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.5) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s]+$/, '')}…`;
}

export {
  type PedigreeLayoutOptions,
  renderAhnentafelPedigreeChartSvg,
  renderAhnentafelPedigreePlateSvg,
} from './bookPedigreeLayout.js';
export {
  type BookTimelineProfile,
  type BookTimelineSvgOptions,
  renderBookTimelineSvg,
  resolveOverviewMilestoneCount,
} from './bookTimelineSvg.js';

export interface MigrationAtlasPlateResult {
  readonly svg: string;
  readonly stopCount: number;
  readonly geolocatedPlaceCount: number;
  readonly segmentCount: number;
  readonly stopNumberByPlaceId: ReadonlyMap<string, number>;
  readonly stopColorByPlaceId: ReadonlyMap<string, string>;
}

export type MigrationAtlasLayoutProfile = 'quarto' | 'trade' | 'compact-landscape' | 'landscape';

export function resolveMigrationAtlasLayoutProfile(
  trimPreset?: BookTrimPresetId
): MigrationAtlasLayoutProfile {
  if (trimPreset === 'quarto-8.5x11') return 'quarto';
  if (trimPreset === 'trade-6x9') return 'trade';
  if (trimPreset === 'small-9x7-landscape') return 'compact-landscape';
  return 'landscape';
}

interface AtlasBounds {
  minLat: number;
  maxLat: number;
  minLng: number;
  maxLng: number;
}

interface AtlasBox {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
}

interface PanelProjector {
  readonly minLng: number;
  readonly maxLat: number;
  readonly cos: number;
  readonly scale: number;
  readonly ox: number;
  readonly oy: number;
}

interface AvoidObstacle {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  readonly pushDir?: 'up' | 'down';
}

interface LabelBox {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

interface LayeredStopMarkup {
  readonly leaderMarkup: string;
  readonly labelMarkup: string;
  readonly pinMarkup: string;
}

interface PlacedLeaderSeg {
  readonly x1: number;
  readonly y1: number;
  readonly x2: number;
  readonly y2: number;
}

interface RelaxPointItem {
  pos: { x: number; y: number };
  anchor: { x: number; y: number };
  r: number;
}

export interface PreparedMigrationAtlasData {
  readonly stops: readonly MigrationStop[];
  readonly segments: readonly MigrationSegment[];
  readonly stopCountsByPlace: ReadonlyMap<string, number>;
  readonly earliestYearByPlace: ReadonlyMap<string, number>;
  readonly useDualViewport: boolean;
  readonly selectedInset: readonly MigrationStop[];
  readonly selectedPrimary: readonly MigrationStop[];
  readonly useMichiganInset: boolean;
  readonly michiganHubs: readonly MigrationStop[];
  readonly michiganHubIds: ReadonlySet<string>;
  readonly continentalHubs: readonly MigrationStop[];
  readonly continentalAdjLngs: readonly number[];
  readonly stopNumberByPlaceId: ReadonlyMap<string, number>;
  readonly stopColorByPlaceId: ReadonlyMap<string, string>;
  readonly miBounds: AtlasBounds;
  readonly insetBounds: AtlasBounds;
  readonly isBritishIslesOnly: boolean;
  readonly totalPlotted: number;
  readonly hubKeyLabel: string;
}

const MACRO_PLACE_TYPES: ReadonlySet<string> = new Set(['state', 'country']);
const SUB_MUNICIPAL_PLACE_TYPES: ReadonlySet<string> = new Set([
  'address',
  'building',
  'school',
  'cemetery',
  'church',
  'hospital',
  'farm',
]);
const NON_MICHIGAN_NEIGHBOR_RE = /,\s*(?:Indiana|Ohio|Illinois|Wisconsin|Ontario)\b/i;

const SPIRAL_ANGLES = 32;
const SPIRAL_COS = new Float64Array(SPIRAL_ANGLES);
const SPIRAL_SIN = new Float64Array(SPIRAL_ANGLES);
for (let a = 0; a < SPIRAL_ANGLES; a += 1) {
  const theta = (a * Math.PI * 2) / SPIRAL_ANGLES;
  SPIRAL_COS[a] = Math.cos(theta);
  SPIRAL_SIN[a] = Math.sin(theta);
}
const ANCHORS_START_FIRST: readonly ['start', 'end'] = ['start', 'end'];
const ANCHORS_END_FIRST: readonly ['end', 'start'] = ['end', 'start'];
const SPIRAL_RADII_COMPACT: readonly number[] = [14, 19, 25, 32, 40, 49, 58, 68];
const SPIRAL_RADII_WIDE: readonly number[] = [16, 22, 28, 36, 45, 56, 68, 82, 98, 114];
const SPIRAL_RADII_FALLBACK: readonly number[] = [20, 28, 38, 50, 64, 80, 98, 116];

const LABEL_ASCII_EM_WIDTH = (() => {
  const table = new Float64Array(128);
  for (let code = 0; code < 128; code += 1) {
    const ch = String.fromCharCode(code);
    if (ch === 'm' || ch === 'w') {
      table[code] = 0.77;
    } else if ('WMQODGNHU@#%&'.includes(ch)) {
      table[code] = 0.67;
    } else if ("ijlI1.,';:!| ".includes(ch)) {
      table[code] = 0.33;
    } else if ('023456789ABCDEFKPRSTVXYZ'.includes(ch)) {
      table[code] = 0.58;
    } else {
      table[code] = 0.53;
    }
  }
  return table;
})();

function eraColorForYear(yr: number): string {
  if (yr < 1760) return INK_NAVY;
  if (yr < 1815) return INK_TERRACOTTA;
  if (yr < 1860) return INK_SAGE;
  return INK_OCHRE;
}

function isLowerMichiganStop(s: MigrationStop): boolean {
  return (
    s.place.lat >= 41.68 &&
    s.place.lat <= 45.78 &&
    s.place.lng >= -87.05 &&
    s.place.lng <= -82.3 &&
    !(s.place.lat >= 45.05 && s.place.lng < -86.05) &&
    !NON_MICHIGAN_NEIGHBOR_RE.test(s.place.full_name ?? s.place.name)
  );
}

function clampWindow(
  rawMin: number,
  rawMax: number,
  minSpan: number,
  boundMin: number,
  boundMax: number
): { min: number; max: number } {
  let lo = rawMin;
  let hi = rawMax;
  if (hi - lo < minSpan) {
    const mid = (lo + hi) / 2;
    lo = mid - minSpan / 2;
    hi = mid + minSpan / 2;
  }
  if (lo < boundMin) {
    hi = Math.min(boundMax, hi + (boundMin - lo));
    lo = boundMin;
  }
  if (hi > boundMax) {
    lo = Math.max(boundMin, lo - (hi - boundMax));
    hi = boundMax;
  }
  return { min: lo, max: hi };
}

function computePanelBounds(
  panelStops: readonly MigrationStop[],
  fallback: AtlasBounds,
  hasOverlayInsets = false
): AtlasBounds {
  if (panelStops.length === 0) return { ...fallback };
  let minLatVal = Infinity;
  let maxLatVal = -Infinity;
  let minLngVal = Infinity;
  let maxLngVal = -Infinity;
  for (let i = 0; i < panelStops.length; i += 1) {
    const pl = panelStops[i]?.place;
    if (!pl) continue;
    if (pl.lat < minLatVal) minLatVal = pl.lat;
    if (pl.lat > maxLatVal) maxLatVal = pl.lat;
    if (pl.lng < minLngVal) minLngVal = pl.lng;
    if (pl.lng > maxLngVal) maxLngVal = pl.lng;
  }
  const latSpan = Math.max(4.0, maxLatVal - minLatVal);
  const lngSpan = Math.max(6.0, maxLngVal - minLngVal);
  let minLat = minLatVal - latSpan * (hasOverlayInsets ? 0.42 : 0.24);
  let maxLat = maxLatVal + latSpan * 0.24;
  let minLng = minLngVal - lngSpan * 0.1;
  let maxLng = maxLngVal + lngSpan * 0.14;
  if (maxLat - minLat < 4.5) {
    const mid = (minLat + maxLat) / 2;
    minLat = mid - 2.25;
    maxLat = mid + 2.25;
  }
  if (maxLng - minLng < 7.0) {
    const mid = (minLng + maxLng) / 2;
    minLng = mid - 3.5;
    maxLng = mid + 3.5;
  }
  return { minLat, maxLat, minLng, maxLng };
}

function createPanelProjector(bounds: AtlasBounds, box: AtlasBox): PanelProjector {
  const cos = Math.cos((((bounds.minLat + bounds.maxLat) / 2) * Math.PI) / 180);
  const rawW = (bounds.maxLng - bounds.minLng) * cos;
  const rawH = bounds.maxLat - bounds.minLat;
  const scale = Math.min(box.w / Math.max(0.1, rawW), box.h / Math.max(0.1, rawH));
  const usedW = rawW * scale;
  const usedH = rawH * scale;
  const ox = box.x + (box.w - usedW) / 2;
  const oy = box.y + (bounds.maxLat - bounds.minLat > 0 ? (box.h - usedH) / 2 : 0);
  return { minLng: bounds.minLng, maxLat: bounds.maxLat, cos, scale, ox, oy };
}

function projectWith(proj: PanelProjector, lat: number, lng: number): { x: number; y: number } {
  return {
    x: proj.ox + (lng - proj.minLng) * proj.cos * proj.scale,
    y: proj.oy + (proj.maxLat - lat) * proj.scale,
  };
}

// Smooth, museum-grade Natural-Earth-style coastlines (North America + Great Lakes + Western/Central/Nordic Europe + UK)
const DETAILED_LANDMASSES: ReadonlyArray<{ readonly coords: ReadonlyArray<readonly [number, number]> }> = [
  // North America (smooth continental outline from BC/WA/CA/Mexico/Gulf/FL/Atlantic/St. Lawrence/Hudson Bay)
  {
    coords: [
      [54.5, -130.5],
      [52.0, -128.2],
      [50.2, -125.6],
      [49.0, -123.2],
      [48.4, -124.7],
      [47.0, -124.2],
      [46.2, -124.0],
      [44.6, -124.1],
      [42.8, -124.5],
      [41.8, -124.2],
      [40.4, -124.4],
      [38.9, -123.7],
      [37.8, -122.5],
      [36.6, -121.9],
      [35.2, -120.8],
      [34.4, -120.5],
      [34.0, -118.5],
      [32.5, -117.1],
      [30.5, -116.0],
      [28.0, -114.2],
      [24.5, -111.5],
      [23.0, -109.9],
      [25.5, -110.8],
      [28.5, -112.5],
      [31.5, -114.5],
      [30.0, -112.8],
      [27.0, -110.0],
      [23.2, -106.4],
      [20.5, -105.5],
      [18.5, -103.5],
      [16.0, -96.0],
      [18.5, -94.0],
      [21.0, -97.3],
      [24.0, -97.7],
      [26.0, -97.2],
      [27.8, -97.1],
      [28.8, -95.4],
      [29.7, -93.8],
      [29.1, -89.2],
      [30.2, -88.0],
      [30.3, -86.5],
      [29.8, -84.5],
      [28.0, -82.8],
      [25.2, -81.1],
      [25.8, -80.1],
      [27.5, -80.3],
      [29.5, -81.1],
      [31.0, -81.4],
      [32.8, -79.9],
      [34.0, -77.9],
      [35.2, -75.5],
      [36.9, -76.0],
      [37.3, -76.35],
      [38.05, -76.32],
      [38.52, -77.02],
      [38.88, -77.03],
      [38.35, -76.42],
      [39.45, -76.05],
      [38.5, -76.12],
      [37.2, -75.95],
      [37.9, -75.4],
      [38.78, -75.08],
      [39.45, -75.52],
      [39.15, -74.95],
      [38.95, -74.88],
      [39.8, -74.1],
      [40.48, -74.02],
      [40.75, -73.96],
      [41.25, -72.1],
      [41.55, -70.6],
      [41.7, -69.95],
      [42.05, -70.16],
      [41.95, -70.62],
      [42.19, -70.71],
      [42.36, -71.04],
      [42.85, -70.82],
      [43.6, -70.2],
      [44.8, -67.0],
      [45.2, -66.0],
      [44.5, -63.6],
      [46.0, -60.0],
      [47.0, -64.8],
      [48.8, -64.2],
      [49.5, -67.2],
      [51.5, -57.0],
      [54.0, -57.0],
      [58.0, -62.0],
      [60.0, -78.0],
      [55.0, -79.0],
      [51.5, -79.5],
      [53.0, -82.5],
      [56.5, -88.0],
      [59.0, -94.0],
      [62.0, -94.0],
      [62.0, -132.0],
      [54.5, -130.5],
    ],
  },
  // Continental Western & Central Europe (France Channel coast -> Belgium -> Zeeland/Rhine-Meuse delta
  // -> Noord-Holland/Texel -> Zuiderzee/IJsselmeer -> Friesland/Groningen -> German Bight
  // -> Jutland neck ~54.9°N -> Baltic coast past Gdańsk ~19.7°E -> inland southern closure)
  {
    coords: [
      [43.4, -1.8],
      [45.6, -1.2],
      [47.2, -2.3],
      [48.4, -4.8],
      [48.7, -3.9],
      [48.6, -1.6],
      [49.7, -1.9],
      [49.6, -1.3],
      [49.3, -0.2],
      [49.5, 0.1],
      [50.0, 1.3],
      [50.2, 1.6],
      [50.9, 1.6],
      [51.0, 1.9],
      [51.05, 2.38],
      [51.23, 2.92],
      [51.34, 3.2],
      [51.39, 3.38],
      [51.52, 3.43],
      [51.6, 3.58],
      [51.73, 3.67],
      [51.83, 3.87],
      [51.91, 4.06],
      [51.99, 4.1],
      [52.12, 4.27],
      [52.46, 4.55],
      [52.78, 4.66],
      [52.96, 4.74],
      [53.12, 4.82],
      [53.05, 4.94],
      [52.9, 5.04],
      [52.7, 5.31],
      [52.44, 5.12],
      [52.32, 5.24],
      [52.38, 5.56],
      [52.6, 5.72],
      [52.83, 5.62],
      [52.87, 5.35],
      [53.18, 5.39],
      [53.36, 5.62],
      [53.43, 6.18],
      [53.45, 6.76],
      [53.33, 7.02],
      [53.65, 7.18],
      [53.7, 7.9],
      [53.48, 8.18],
      [53.58, 8.54],
      [53.88, 8.7],
      [53.89, 9.12],
      [54.32, 8.6],
      [54.65, 8.72],
      [54.9, 8.6],
      [54.85, 9.55],
      [54.42, 10.2],
      [54.44, 11.12],
      [54.0, 10.88],
      [54.18, 12.08],
      [54.45, 12.68],
      [54.62, 13.45],
      [53.95, 14.18],
      [54.18, 15.58],
      [54.76, 17.55],
      [54.62, 18.52],
      [54.36, 18.95],
      [54.45, 19.65],
      [55.2, 20.8],
      [56.5, 21.05],
      [56.5, 24.0],
      [54.0, 26.0],
      [48.0, 26.0],
      [44.0, 22.0],
      [43.5, 13.5],
      [44.3, 8.8],
      [43.3, 5.4],
      [42.5, 3.1],
      [43.4, -1.8],
    ],
  },
  // Great Britain (41-vertex outline with Thames Estuary, Suffolk/Norfolk East Anglia curve, The Wash, Humber, Forth & Wales)
  {
    coords: [
      [50.07, -5.68],
      [50.25, -4.8],
      [50.35, -4.15],
      [50.52, -3.5],
      [50.62, -2.45],
      [50.76, -1.3],
      [50.75, 0.25],
      [51.12, 1.38],
      [51.38, 1.44],
      [51.47, 0.72],
      [51.78, 1.15],
      [52.12, 1.62],
      [52.48, 1.76],
      [52.79, 1.64],
      [52.97, 0.96],
      [52.94, 0.49],
      [52.8, 0.05],
      [53.15, 0.34],
      [53.58, 0.11],
      [54.12, -0.14],
      [54.62, -0.92],
      [55.02, -1.42],
      [55.78, -2.02],
      [56.0, -2.55],
      [55.98, -3.25],
      [56.28, -2.62],
      [57.15, -2.06],
      [57.69, -2.0],
      [57.62, -3.85],
      [58.64, -3.05],
      [58.58, -5.05],
      [57.3, -5.85],
      [55.85, -5.6],
      [54.95, -5.1],
      [54.78, -3.55],
      [53.95, -3.02],
      [53.35, -3.12],
      [53.32, -4.58],
      [52.8, -4.75],
      [52.15, -4.65],
      [51.85, -5.28],
      [51.58, -3.95],
      [51.42, -3.05],
      [51.18, -4.2],
      [50.55, -5.02],
      [50.07, -5.68],
    ],
  },
  // Ireland (smooth 16-vertex outline)
  {
    coords: [
      [51.48, -9.85],
      [52.12, -10.42],
      [52.72, -9.65],
      [53.42, -10.15],
      [54.25, -10.02],
      [54.68, -8.75],
      [55.28, -7.35],
      [55.2, -6.12],
      [54.45, -5.48],
      [53.95, -6.18],
      [53.32, -6.08],
      [52.72, -6.12],
      [52.22, -6.38],
      [52.05, -7.58],
      [51.78, -8.35],
      [51.48, -9.85],
    ],
  },
  // Scandinavia: Norway & Sweden (smooth 38-vertex outline)
  {
    coords: [
      [55.4, 12.8],
      [56.1, 12.6],
      [56.9, 12.5],
      [57.7, 11.9],
      [58.7, 11.2],
      [59.1, 11.1],
      [59.8, 10.6],
      [59.0, 9.8],
      [58.2, 8.2],
      [58.0, 7.1],
      [58.9, 5.6],
      [60.4, 5.2],
      [61.8, 5.0],
      [62.6, 6.2],
      [63.5, 8.8],
      [64.5, 10.5],
      [66.0, 12.5],
      [67.3, 14.4],
      [68.8, 16.5],
      [69.9, 19.2],
      [70.8, 25.5],
      [70.2, 29.8],
      [69.1, 28.5],
      [68.4, 24.5],
      [66.8, 23.9],
      [65.8, 24.1],
      [65.3, 21.6],
      [64.4, 21.4],
      [63.7, 20.3],
      [62.9, 18.4],
      [62.2, 17.5],
      [61.1, 17.2],
      [60.6, 17.6],
      [60.0, 18.8],
      [59.3, 18.3],
      [58.5, 16.9],
      [57.6, 16.7],
      [56.7, 16.4],
      [56.1, 15.8],
      [55.9, 14.4],
      [55.4, 14.2],
      [55.4, 12.8],
    ],
  },
  // Finland (smooth Bothnian coast including Vaasa/Ostrobothnia cape + southern archipelago + eastern border)
  {
    coords: [
      [60.1, 24.9],
      [59.9, 23.0],
      [60.4, 21.5],
      [61.3, 21.35],
      [62.3, 21.15],
      [63.18, 21.05],
      [63.55, 22.05],
      [63.95, 22.85],
      [64.4, 23.9],
      [64.95, 25.0],
      [65.7, 24.3],
      [66.8, 24.1],
      [68.6, 26.8],
      [67.8, 29.5],
      [66.2, 29.8],
      [64.6, 30.2],
      [63.0, 31.2],
      [61.5, 30.0],
      [60.5, 27.9],
      [60.1, 24.9],
    ],
  },
  // Denmark (Jutland + Zealand)
  {
    coords: [
      [54.9, 8.6],
      [55.6, 8.1],
      [56.5, 8.1],
      [57.1, 8.6],
      [57.7, 10.6],
      [57.0, 10.3],
      [56.2, 10.7],
      [55.6, 9.8],
      [55.0, 9.5],
      [54.9, 8.6],
    ],
  },
  {
    coords: [
      [55.0, 11.8],
      [55.4, 11.2],
      [55.9, 11.6],
      [56.0, 12.5],
      [55.6, 12.6],
      [55.2, 12.3],
      [55.0, 11.8],
    ],
  },
  // Long Island, New York
  {
    coords: [
      [40.6, -74.02],
      [40.82, -73.55],
      [41.12, -72.25],
      [41.06, -71.88],
      [40.85, -72.45],
      [40.62, -73.55],
      [40.6, -74.02],
    ],
  },
  // Estonia / Baltic south shore (visual grounding at bottom of Nordic inset)
  {
    coords: [
      [59.4, 24.7],
      [59.5, 27.8],
      [57.6, 27.5],
      [56.5, 24.0],
      [57.8, 24.4],
      [58.9, 23.5],
      [59.4, 24.7],
    ],
  },
];

// Detailed Great Lakes polygons (unmistakable Michigan mitten, Traverse Bay, Saginaw Bay, Green Bay!)
const GREAT_LAKES: ReadonlyArray<{ readonly coords: ReadonlyArray<readonly [number, number]> }> = [
  // Lake Superior
  {
    coords: [
      [46.8, -92.1],
      [47.3, -91.2],
      [47.9, -89.8],
      [48.5, -88.7],
      [48.8, -87.4],
      [48.6, -86.3],
      [48.0, -85.0],
      [47.4, -84.7],
      [46.5, -84.4],
      [46.8, -85.0],
      [46.6, -86.2],
      [46.5, -87.4],
      [46.9, -88.0],
      [47.4, -87.8],
      [47.1, -88.6],
      [46.6, -90.6],
      [46.8, -92.1],
    ],
  },
  // Lake Michigan (with Green Bay + Grand Traverse Bay + smooth Lower Peninsula west coast!)
  {
    coords: [
      [45.8, -84.8],
      [46.0, -85.5],
      [45.9, -86.4],
      [45.6, -87.1],
      [44.6, -88.0],
      [45.2, -87.0],
      [44.6, -87.4],
      [43.8, -87.7],
      [43.0, -87.9],
      [42.1, -87.8],
      [41.6, -87.4],
      [41.7, -86.8],
      [42.1, -86.5],
      [42.7, -86.2],
      [43.2, -86.3],
      [43.8, -86.5],
      [44.4, -86.3],
      [44.8, -86.1],
      [45.2, -85.6],
      [44.8, -85.6],
      [45.3, -85.2],
      [45.8, -84.8],
    ],
  },
  // Lake Huron (with Saginaw Bay + Michigan Thumb + Georgian Bay!)
  {
    coords: [
      [45.8, -84.7],
      [46.1, -83.4],
      [46.1, -82.0],
      [45.8, -80.8],
      [45.2, -80.0],
      [44.6, -80.2],
      [44.9, -81.1],
      [45.2, -81.5],
      [44.4, -81.6],
      [43.6, -81.7],
      [43.0, -82.4],
      [43.6, -82.6],
      [44.0, -82.9],
      [43.8, -83.4],
      [43.6, -83.9],
      [44.1, -83.6],
      [44.5, -83.3],
      [45.1, -83.4],
      [45.6, -84.1],
      [45.8, -84.7],
    ],
  },
  // Lake Erie
  {
    coords: [
      [41.7, -83.4],
      [42.0, -83.1],
      [42.0, -82.5],
      [42.5, -81.2],
      [42.9, -78.9],
      [42.5, -79.4],
      [42.1, -80.2],
      [41.7, -81.2],
      [41.5, -82.0],
      [41.5, -83.0],
      [41.7, -83.4],
    ],
  },
  // Lake Ontario
  {
    coords: [
      [43.3, -79.8],
      [43.7, -79.2],
      [44.0, -77.6],
      [44.2, -76.5],
      [43.6, -76.2],
      [43.3, -77.5],
      [43.2, -79.1],
      [43.3, -79.8],
    ],
  },
];

// Subtle historical reference borders (49th parallel US/Canada + key state lines for visual grounding)
const BORDER_LINES: ReadonlyArray<ReadonlyArray<readonly [number, number]>> = [
  // US / Canada 49th parallel
  [
    [49.0, -123.2],
    [49.0, -95.1],
  ],
  // Michigan southern border (IN/OH)
  [
    [41.76, -86.8],
    [41.76, -84.8],
    [41.7, -83.4],
  ],
  // Minnesota / Dakotas & Iowa borders (connected cleanly to WI/IL/IA tri-point)
  [
    [49.0, -97.2],
    [45.9, -96.6],
    [43.5, -96.45],
    [43.5, -91.22],
    [42.5, -90.64],
  ],
  // Wisconsin / Illinois border
  [
    [42.5, -90.64],
    [42.5, -87.8],
  ],
  // Ohio River / Kentucky northern border + PA/WV/OH Upper Ohio corridor (joined at Wabash mouth 37.80, -88.02)
  [
    [37.0, -89.13],
    [37.8, -88.02],
    [37.9, -87.5],
    [38.2, -85.8],
    [39.1, -84.82],
    [38.4, -82.6],
    [39.1, -81.58],
    [39.72, -80.52],
    [41.98, -80.52],
  ],
  // Indiana / Ohio meridian
  [
    [41.76, -84.8],
    [39.1, -84.82],
  ],
  // Mason-Dixon / Pennsylvania southern border & PA Erie Triangle + New York southern line
  [
    [39.72, -80.52],
    [39.72, -75.78],
  ],
  [
    [42.26, -79.76],
    [42.0, -79.76],
    [42.0, -73.5],
  ],
  // Hudson / New England (VT/Quebec 45th parallel, NY/VT, VT/MA/NH, MA/CT/RI) state borders
  [
    [45.0, -71.5],
    [45.0, -73.35],
    [42.75, -73.26],
    [42.02, -73.5],
    [41.0, -73.65],
  ],
  [
    [42.75, -73.26],
    [42.73, -72.55],
    [42.86, -70.82],
  ],
  [
    [42.02, -73.5],
    [42.02, -71.8],
    [42.05, -70.68],
  ],
  // Indiana / Illinois meridian & Wabash River corridor to Ohio confluence
  [
    [41.76, -87.52],
    [39.4, -87.53],
    [37.8, -88.02],
  ],
  // Iowa / Illinois / Missouri Mississippi River corridor through Cairo to KY/TN western tip
  [
    [42.5, -90.64],
    [41.5, -90.55],
    [40.4, -91.38],
    [38.9, -90.15],
    [38.62, -90.18],
    [37.98, -89.95],
    [37.0, -89.13],
    [36.6, -89.5],
  ],
  // Virginia / Kentucky Cumberland Gap border
  [
    [38.4, -82.6],
    [37.2, -82.0],
    [36.6, -83.68],
    [36.6, -89.5],
  ],
];

const NORTH_AMERICA_COAST: ReadonlyArray<readonly [number, number]> = DETAILED_LANDMASSES[0]?.coords ?? [];
const BRITISH_ISLES_LANDMASSES = DETAILED_LANDMASSES.filter((_, idx) => idx <= 3 || idx === 8);

function pointInPolygonLatLng(
  lat: number,
  lng: number,
  poly: ReadonlyArray<readonly [number, number]>
): boolean {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i, i += 1) {
    const pi = poly[i];
    const pj = poly[j];
    if (!pi || !pj) continue;
    const yi = pi[0];
    const xi = pi[1];
    const yj = pj[0];
    const xj = pj[1];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

function renderLandmassesInBox(
  proj: PanelProjector,
  includeBorders = true,
  britishIslesOnly = false
): string {
  const { minLng, maxLat, cos, scale, ox, oy } = proj;
  const activeLandmasses = britishIslesOnly ? BRITISH_ISLES_LANDMASSES : DETAILED_LANDMASSES;
  const parts: string[] = [];

  for (let m = 0; m < activeLandmasses.length; m += 1) {
    const poly = activeLandmasses[m];
    if (!poly) continue;
    const coords = poly.coords;
    const pts = new Array<string>(coords.length);
    for (let i = 0; i < coords.length; i += 1) {
      const c = coords[i];
      if (!c) continue;
      const x = ox + (c[1] - minLng) * cos * scale;
      const y = oy + (maxLat - c[0]) * scale;
      pts[i] = `${x.toFixed(1)},${y.toFixed(1)}`;
    }
    parts.push(
      `<polygon points="${pts.join(' ')}" fill="${PARCHMENT}" stroke="#627786" stroke-width="0.72" stroke-linejoin="round" />`
    );
  }

  if (includeBorders) {
    for (let b = 0; b < BORDER_LINES.length; b += 1) {
      const line = BORDER_LINES[b];
      if (!line) continue;
      const segs = new Array<string>(line.length);
      for (let i = 0; i < line.length; i += 1) {
        const c = line[i];
        if (!c) continue;
        const x = ox + (c[1] - minLng) * cos * scale;
        const y = oy + (maxLat - c[0]) * scale;
        segs[i] = `${i === 0 ? 'M' : 'L'} ${x.toFixed(1)} ${y.toFixed(1)}`;
      }
      parts.push(
        `<path d="${segs.join(' ')}" fill="none" stroke="#BDB29F" stroke-width="0.55" stroke-dasharray="2.5 2.2" />`
      );
    }
  }

  for (let l = 0; l < GREAT_LAKES.length; l += 1) {
    const poly = GREAT_LAKES[l];
    if (!poly) continue;
    const coords = poly.coords;
    const pts = new Array<string>(coords.length);
    for (let i = 0; i < coords.length; i += 1) {
      const c = coords[i];
      if (!c) continue;
      const x = ox + (c[1] - minLng) * cos * scale;
      const y = oy + (maxLat - c[0]) * scale;
      pts[i] = `${x.toFixed(1)},${y.toFixed(1)}`;
    }
    parts.push(
      `<polygon points="${pts.join(' ')}" fill="${SEA}" stroke="#627786" stroke-width="0.65" stroke-linejoin="round" />`
    );
  }

  return parts.join('\n');
}

function relaxPoints(
  items: readonly RelaxPointItem[],
  box: AtlasBox,
  padLeft: number,
  padRight: number,
  padTop: number,
  padBot: number,
  extraGap: number,
  avoidBoxes: ReadonlyArray<AvoidObstacle> = []
): void {
  const n = items.length;
  if (n === 0) return;
  const minX = box.x + padLeft;
  const maxX = box.x + box.w - padRight;
  const minY = box.y + padTop;
  const maxY = box.y + box.h - padBot;
  const avoidLen = avoidBoxes.length;
  const totalIters = 55;

  for (let iter = 0; iter < totalIters; iter += 1) {
    let moved = false;
    // Gentle geographic tether during early separation passes, tapering to 0 so exact minimum clearance holds
    const tether = iter < 38 ? 0.028 * (1 - iter / 38) : 0;
    if (tether > 0) {
      for (let i = 0; i < n; i += 1) {
        const item = items[i];
        if (!item) continue;
        item.pos.x += (item.anchor.x - item.pos.x) * tether;
        item.pos.y += (item.anchor.y - item.pos.y) * tether;
      }
    }
    for (let i = 0; i < n; i += 1) {
      const a = items[i];
      if (!a) continue;
      let ax = a.pos.x;
      let ay = a.pos.y;
      const arGap = a.r + extraGap;
      for (let j = i + 1; j < n; j += 1) {
        const b = items[j];
        if (!b) continue;
        const minDist = arGap + b.r;
        let dx = b.pos.x - ax;
        if (dx >= minDist || dx <= -minDist) continue;
        let dy = b.pos.y - ay;
        if (dy >= minDist || dy <= -minDist) continue;
        let dist = Math.hypot(dx, dy);
        if (dist < minDist) {
          if (dist < 0.01) {
            const angle = ((i * 7 + j * 13) % 16) * ((Math.PI * 2) / 16);
            dx = Math.cos(angle);
            dy = Math.sin(angle);
            dist = 1;
          }
          const push = (minDist - dist) * 0.54;
          const ux = dx / dist;
          const uy = dy / dist;
          ax -= ux * push;
          ay -= uy * push;
          b.pos.x += ux * push;
          b.pos.y += uy * push;
          moved = true;
        }
      }
      a.pos.x = ax;
      a.pos.y = ay;
    }
    for (let i = 0; i < n; i += 1) {
      const item = items[i];
      if (!item) continue;
      const prevX = item.pos.x;
      const prevY = item.pos.y;
      const px = Math.max(minX, Math.min(maxX, prevX));
      let py = Math.max(minY, Math.min(maxY, prevY));
      const rPad = item.r + 3.5;
      for (let k = 0; k < avoidLen; k += 1) {
        const avoid = avoidBoxes[k];
        if (!avoid) continue;
        if (
          px + rPad > avoid.x &&
          px - rPad < avoid.x + avoid.w &&
          py + rPad > avoid.y &&
          py - rPad < avoid.y + avoid.h
        ) {
          if (avoid.pushDir === 'down') {
            py = Math.min(maxY, Math.max(py, avoid.y + avoid.h + item.r + 4));
          } else {
            py = Math.max(minY, Math.min(py, avoid.y - item.r - 5));
          }
        }
      }
      if (px !== prevX || py !== prevY) {
        item.pos.x = px;
        item.pos.y = py;
        moved = true;
      }
    }
    if (iter >= 38 && !moved) {
      break;
    }
  }
}

function estimateLabelPillWidth(text: string, fontSize: number): number {
  let emSum = 0;
  for (let i = 0; i < text.length; i += 1) {
    const code = text.charCodeAt(i);
    if (code < 128) {
      emSum += LABEL_ASCII_EM_WIDTH[code] ?? 0.53;
    } else if (code === 0x2019 || code === 0x00b7) {
      emSum += 0.33;
    } else {
      emSum += 0.53;
    }
  }
  return emSum * fontSize + 6.4;
}

function formatMapHubName(rawInput: string, maxChars: number): string {
  const cleaned = typographize(restoreNordicPlaceDiacritics(rawInput)).trim();
  if (cleaned.length <= maxChars) {
    return cleaned;
  }
  // Strip parenthetical qualifier cleanly instead of slicing mid-parenthesis ("Hingham (Norfo…")
  const strippedParen = cleaned.replace(/\s*\([^)]*\)\s*$/, '').trim();
  const base = strippedParen.length >= 3 ? strippedParen : cleaned;
  if (base.length <= maxChars) {
    return base;
  }
  const cut = base.slice(0, Math.max(3, maxChars - 1));
  const lastSpace = cut.lastIndexOf(' ');
  const wordSafe = lastSpace >= Math.floor(maxChars * 0.55) ? cut.slice(0, lastSpace) : cut;
  return `${wordSafe.replace(/[,;:\s]+$/, '')}…`;
}

function segsIntersect(
  ax: number,
  ay: number,
  bx: number,
  by: number,
  cx: number,
  cy: number,
  dx: number,
  dy: number
): boolean {
  const ccw1 = (dy - ay) * (cx - ax) > (cy - ay) * (dx - ax);
  const ccw2 = (dy - by) * (cx - bx) > (cy - by) * (dx - bx);
  if (ccw1 === ccw2) return false;
  const ccw3 = (cy - ay) * (bx - ax) > (by - ay) * (cx - ax);
  const ccw4 = (dy - ay) * (bx - ax) > (by - ay) * (dx - ax);
  return ccw3 !== ccw4;
}

function segHitsCircle(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  cx: number,
  cy: number,
  cr: number
): boolean {
  const minX = x1 < x2 ? x1 : x2;
  const maxX = x1 > x2 ? x1 : x2;
  if (cx + cr < minX || cx - cr > maxX) return false;
  const minY = y1 < y2 ? y1 : y2;
  const maxY = y1 > y2 ? y1 : y2;
  if (cy + cr < minY || cy - cr > maxY) return false;

  const dx = x2 - x1;
  const dy = y2 - y1;
  const lenSq = dx * dx + dy * dy;
  if (lenSq < 0.01) return false;
  const t = Math.max(0, Math.min(1, ((cx - x1) * dx + (cy - y1) * dy) / lenSq));
  const px = x1 + t * dx;
  const py = y1 + t * dy;
  const dcx = cx - px;
  if (dcx >= cr || dcx <= -cr) return false;
  const dcy = cy - py;
  if (dcy >= cr || dcy <= -cr) return false;
  return Math.hypot(dcx, dcy) < cr;
}

function segHitsRectCoords(
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number
): boolean {
  const maxX = x1 > x2 ? x1 : x2;
  if (maxX < rx0) return false;
  const minX = x1 < x2 ? x1 : x2;
  if (minX > rx1) return false;
  const maxY = y1 > y2 ? y1 : y2;
  if (maxY < ry0) return false;
  const minY = y1 < y2 ? y1 : y2;
  if (minY > ry1) return false;

  if (x1 >= rx0 && x1 <= rx1 && y1 >= ry0 && y1 <= ry1) return true;
  return (
    segsIntersect(x1, y1, x2, y2, rx0, ry0, rx1, ry0) ||
    segsIntersect(x1, y1, x2, y2, rx1, ry0, rx1, ry1) ||
    segsIntersect(x1, y1, x2, y2, rx1, ry1, rx0, ry1) ||
    segsIntersect(x1, y1, x2, y2, rx0, ry1, rx0, ry0)
  );
}

function anyBoxOverlaps(
  occupied: readonly LabelBox[],
  x0: number,
  y0: number,
  x1: number,
  y1: number
): boolean {
  for (let i = 0; i < occupied.length; i += 1) {
    const o = occupied[i];
    if (o && !(o.x1 < x0 || o.x0 > x1 || o.y1 < y0 || o.y0 > y1)) {
      return true;
    }
  }
  return false;
}

function anyLeaderHitsRect(
  leaders: readonly PlacedLeaderSeg[],
  rx0: number,
  ry0: number,
  rx1: number,
  ry1: number
): boolean {
  for (let i = 0; i < leaders.length; i += 1) {
    const pl = leaders[i];
    if (pl && segHitsRectCoords(pl.x1, pl.y1, pl.x2, pl.y2, rx0, ry0, rx1, ry1)) {
      return true;
    }
  }
  return false;
}

function anyLeaderIntersects(
  leaders: readonly PlacedLeaderSeg[],
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  for (let i = 0; i < leaders.length; i += 1) {
    const pl = leaders[i];
    if (pl && segsIntersect(x1, y1, x2, y2, pl.x1, pl.y1, pl.x2, pl.y2)) {
      return true;
    }
  }
  return false;
}

function anyPillHitBySeg(
  pills: readonly LabelBox[],
  x1: number,
  y1: number,
  x2: number,
  y2: number
): boolean {
  for (let i = 0; i < pills.length; i += 1) {
    const pb = pills[i];
    if (pb && segHitsRectCoords(x1, y1, x2, y2, pb.x0, pb.y0, pb.x1, pb.y1)) {
      return true;
    }
  }
  return false;
}

function anyPinHitBySeg(
  allPins: ReadonlyArray<{
    readonly num: number;
    readonly pos: { x: number; y: number };
    readonly r: number;
  }>,
  stopNum: number,
  x1: number,
  y1: number,
  x2: number,
  y2: number,
  rMargin: number
): boolean {
  for (let i = 0; i < allPins.length; i += 1) {
    const p = allPins[i];
    if (p && p.num !== stopNum && segHitsCircle(x1, y1, x2, y2, p.pos.x, p.pos.y, p.r + rMargin)) {
      return true;
    }
  }
  return false;
}

function assembleStopLayers(layers: ReadonlyArray<LayeredStopMarkup>): string {
  const out: string[] = [];
  for (let i = 0; i < layers.length; i += 1) {
    const l = layers[i]?.leaderMarkup;
    if (l) out.push(l);
  }
  for (let i = 0; i < layers.length; i += 1) {
    const l = layers[i]?.labelMarkup;
    if (l) out.push(l);
  }
  for (let i = 0; i < layers.length; i += 1) {
    const p = layers[i]?.pinMarkup;
    if (p) out.push(p);
  }
  return out.join('\n');
}

/**
 * Prepares preset-invariant migration stops, segments, hub selection, Michigan/Trans-Atlantic
 * inset partitioning, stop numbering, colors, and inset bounds once per archive scope so
 * multi-trim Book IR compilation does not repeat stop/segment extraction across all 6 trim presets.
 */
export function prepareBookMigrationAtlasData(
  archive: RedactedBookArchive,
  scopedPeople: readonly Person[],
  siteConfig: KinloomSiteConfig
): PreparedMigrationAtlasData {
  const personById = new Map<string, Person>();
  for (let i = 0; i < scopedPeople.length; i += 1) {
    const p = scopedPeople[i];
    if (p) personById.set(p.id, p);
  }
  const placeById = new Map<string, Place>();
  for (let i = 0; i < archive.places.length; i += 1) {
    const pl = archive.places[i];
    if (pl) placeById.set(pl.id, pl);
  }
  const pseudoBundle: ArchiveBundle = {
    meta: {
      build_mode: archive.edition ?? 'public',
      generated_at: '',
      counts: {
        people: scopedPeople.length,
        living_redacted: archive.excludedLivingPeopleCount ?? 0,
        events: archive.events.length,
        residence_spans: 0,
        places: archive.places.length,
        sources: 0,
      },
    },
    people: [...scopedPeople],
    events: [...archive.events],
    residence_spans: [],
    places: [...archive.places],
    place_ancestors: {},
    kinship: [],
    sources: [],
  };
  const rawStops = buildMigrationStops(
    pseudoBundle,
    placeById,
    personById,
    siteConfig.migrationEras ? { migrationEras: siteConfig.migrationEras } : undefined
  );
  const segments = buildPerPersonMigrationSegments(rawStops);

  const stopCountsByPlace = new Map<string, number>();
  const earliestYearByPlace = new Map<string, number>();
  const stops: MigrationStop[] = [];
  for (let i = 0; i < rawStops.length; i += 1) {
    const st = rawStops[i];
    if (!st) continue;
    const prev = stopCountsByPlace.get(st.place.id) ?? 0;
    stopCountsByPlace.set(st.place.id, prev + 1);
    const prevYr = earliestYearByPlace.get(st.place.id);
    if (prevYr === undefined || st.year < prevYr) {
      earliestYearByPlace.set(st.place.id, st.year);
    }
    if (prev === 0) {
      stops.push(st);
    }
  }

  // Exclude macro state/country centroids AND sub-municipal street/site markers from numbered hubs
  const nonMacroStops = stops.filter((s) => !MACRO_PLACE_TYPES.has((s.place.place_type ?? '').toLowerCase()));
  const concreteStops = nonMacroStops.filter((s) => {
    if (SUB_MUNICIPAL_PLACE_TYPES.has((s.place.place_type ?? '').toLowerCase())) {
      return false;
    }
    if (s.place.extensions) {
      for (const [extKey, extVal] of Object.entries(s.place.extensions)) {
        if (
          (extKey === 'place_type' || extKey === 'site_kind') &&
          typeof extVal === 'string' &&
          SUB_MUNICIPAL_PLACE_TYPES.has(extVal.toLowerCase())
        ) {
          return false;
        }
      }
    }
    return true;
  });
  const hubPool =
    concreteStops.length >= 2 ? concreteStops : nonMacroStops.length > 0 ? nonMacroStops : stops;

  const hasEurope = hubPool.some((s) => s.place.lng > -20);
  const hasAmericas = hubPool.some((s) => s.place.lng <= -20);
  const useDualViewport = hasEurope && hasAmericas;

  const rawPrimaryStops = useDualViewport ? hubPool.filter((s) => s.place.lng <= -20) : hubPool;
  const rawInsetStops = useDualViewport ? hubPool.filter((s) => s.place.lng > -20) : [];

  const rankByFreq = (list: readonly MigrationStop[]) =>
    [...list].toSorted(
      (a, b) =>
        (stopCountsByPlace.get(b.place.id) ?? 1) - (stopCountsByPlace.get(a.place.id) ?? 1) ||
        a.place.name.localeCompare(b.place.name)
    );
  const sortChrono = (list: readonly MigrationStop[]) =>
    [...list].toSorted(
      (a, b) =>
        (earliestYearByPlace.get(a.place.id) ?? a.year) - (earliestYearByPlace.get(b.place.id) ?? b.year) ||
        a.place.name.localeCompare(b.place.name)
    );

  const selectedInset = sortChrono(
    rawInsetStops.length > 6 ? rankByFreq(rawInsetStops).slice(0, 6) : rawInsetStops
  );
  const selectedPrimary = sortChrono(
    rawPrimaryStops.length > 24 ? rankByFreq(rawPrimaryStops).slice(0, 24) : rawPrimaryStops
  );

  // Detect dense Lower Peninsula Michigan cluster (excluding Upper Peninsula across northern Lake Michigan);
  // only split out an inset when >= 5 Lower Michigan hubs coexist with >= 2 other North American hubs
  const candidateMichiganHubs = hasAmericas ? selectedPrimary.filter(isLowerMichiganStop) : [];
  const candidateMichiganIds = new Set(candidateMichiganHubs.map((s) => s.place.id));
  const candidateContinentalHubs = selectedPrimary.filter((s) => !candidateMichiganIds.has(s.place.id));
  const useMichiganInset = candidateMichiganHubs.length >= 5 && candidateContinentalHubs.length >= 2;
  const michiganHubs = useMichiganInset ? candidateMichiganHubs : [];
  const michiganHubIds = useMichiganInset ? candidateMichiganIds : new Set<string>();
  const continentalHubs = useMichiganInset ? candidateContinentalHubs : selectedPrimary;

  // Number ONLY plotted hubs 1..N (1..insetCount = Trans-Atlantic Origins, rest = North America chronologically)
  const stopNumberByPlaceId = new Map<string, number>();
  const stopColorByPlaceId = new Map<string, string>();
  let stopIdx = 0;
  for (let i = 0; i < selectedInset.length; i += 1) {
    const s = selectedInset[i];
    if (!s) continue;
    stopIdx += 1;
    stopNumberByPlaceId.set(s.place.id, stopIdx);
    stopColorByPlaceId.set(s.place.id, eraColorForYear(earliestYearByPlace.get(s.place.id) ?? s.year));
  }
  for (let i = 0; i < selectedPrimary.length; i += 1) {
    const s = selectedPrimary[i];
    if (!s) continue;
    stopIdx += 1;
    stopNumberByPlaceId.set(s.place.id, stopIdx);
    stopColorByPlaceId.set(s.place.id, eraColorForYear(earliestYearByPlace.get(s.place.id) ?? s.year));
  }

  // Clamp Atlantic coastal settlements onshore of simplified polygon once across all trims
  const continentalAdjLngs = continentalHubs.map((stop) => {
    let adjLng = stop.place.lng;
    const isAtlanticSeaboard =
      stop.place.lat >= 40.0 && stop.place.lat <= 44.5 && stop.place.lng >= -72.2 && stop.place.lng <= -69.8;
    if (isAtlanticSeaboard && NORTH_AMERICA_COAST.length > 0) {
      for (let step = 0; step < 8; step += 1) {
        if (pointInPolygonLatLng(stop.place.lat, adjLng, NORTH_AMERICA_COAST)) break;
        adjLng -= 0.045;
      }
    }
    return adjLng;
  });

  // Dynamic Lower Michigan bounds fitted to active Michigan hubs (0.35° lat / 0.45° lng pad, clamped)
  const miBounds: AtlasBounds = (() => {
    if (!useMichiganInset || michiganHubs.length === 0) {
      return { minLat: 42.0, maxLat: 45.05, minLng: -87.4, maxLng: -82.6 };
    }
    let minMiLat = Infinity;
    let maxMiLat = -Infinity;
    let minMiLng = Infinity;
    let maxMiLng = -Infinity;
    for (let i = 0; i < michiganHubs.length; i += 1) {
      const pl = michiganHubs[i]?.place;
      if (!pl) continue;
      if (pl.lat < minMiLat) minMiLat = pl.lat;
      if (pl.lat > maxMiLat) maxMiLat = pl.lat;
      if (pl.lng < minMiLng) minMiLng = pl.lng;
      if (pl.lng > maxMiLng) maxMiLng = pl.lng;
    }
    const latWin = clampWindow(minMiLat - 0.35, maxMiLat + 0.35, 1.2, 41.65, 46.05);
    const lngWin = clampWindow(minMiLng - 0.45, maxMiLng + 0.45, 1.6, -87.4, -82.3);
    return {
      minLat: latWin.min,
      maxLat: latWin.max,
      minLng: lngWin.min,
      maxLng: lngWin.max,
    };
  })();

  const rawInsetBounds = computePanelBounds(selectedInset, {
    minLat: 50,
    maxLat: 56,
    minLng: -10,
    maxLng: 3,
  });
  const insetHasNordic = selectedInset.some((s) => s.place.lat >= 57);
  const isBritishIslesOnly =
    !insetHasNordic &&
    selectedInset.length > 0 &&
    selectedInset.every((s) => s.place.lng < 2.2 && s.place.lat >= 49.8 && s.place.lat < 56.5);
  const insetBounds: AtlasBounds = isBritishIslesOnly
    ? { minLat: 49.55, maxLat: 59.45, minLng: -11.4, maxLng: 3.1 }
    : {
        minLat: rawInsetBounds.minLat - 1.2,
        maxLat: insetHasNordic ? Math.max(66.4, rawInsetBounds.maxLat + 2.4) : rawInsetBounds.maxLat + 2.2,
        minLng: rawInsetBounds.minLng - 2.6,
        maxLng: rawInsetBounds.maxLng + 3.4,
      };

  const totalPlotted = selectedPrimary.length + selectedInset.length;
  const hubKeyLabel =
    totalPlotted > 0
      ? `HUBS 1–${totalPlotted} MATCH GAZETTEER · ${segments.length} JOURNEYS`
      : `${stops.length} MAPPED LOCALITIES · ${segments.length} JOURNEYS`;

  return {
    stops,
    segments,
    stopCountsByPlace,
    earliestYearByPlace,
    useDualViewport,
    selectedInset,
    selectedPrimary,
    useMichiganInset,
    michiganHubs,
    michiganHubIds,
    continentalHubs,
    continentalAdjLngs,
    stopNumberByPlaceId,
    stopColorByPlaceId,
    miBounds,
    insetBounds,
    isBritishIslesOnly,
    totalPlotted,
    hubKeyLabel,
  };
}

/**
 * Renders a prepared archival migration atlas dataset for a specific trim preset.
 */
export function renderPreparedBookMigrationAtlasSvg(
  prepared: PreparedMigrationAtlasData,
  options?: { readonly trimPreset?: BookTrimPresetId | undefined }
): MigrationAtlasPlateResult {
  const trimPreset: BookTrimPresetId = options?.trimPreset ?? 'us-letter-landscape';
  const isQuarto = trimPreset === 'quarto-8.5x11';
  const isTrade = trimPreset === 'trade-6x9';
  const isPortrait = isQuarto || isTrade;
  const isCompactLandscape = trimPreset === 'small-9x7-landscape';

  const {
    stops,
    segments,
    stopCountsByPlace,
    useDualViewport,
    selectedInset,
    selectedPrimary,
    useMichiganInset,
    michiganHubs,
    michiganHubIds,
    continentalHubs,
    continentalAdjLngs,
    stopNumberByPlaceId,
    stopColorByPlaceId,
    miBounds,
    insetBounds,
    isBritishIslesOnly,
    totalPlotted,
    hubKeyLabel,
  } = prepared;

  // Exact 1:1 print-point dimensions per trim orientation (including native 532x334 for 9x7 Landscape)
  const width = isQuarto ? 496 : isTrade ? 328 : isCompactLandscape ? 532 : 668;
  const height = isQuarto ? 576 : isTrade ? 464 : isCompactLandscape ? 334 : 418;
  const hasDetailDeck = isPortrait && (useDualViewport || useMichiganInset);

  const mainBox: AtlasBox = isPortrait
    ? hasDetailDeck
      ? isQuarto
        ? { x: 0.5, y: 0.5, w: 495, h: 338 }
        : { x: 0.5, y: 0.5, w: 327, h: 258 }
      : { x: 0.5, y: 0.5, w: width - 1, h: height - 42 }
    : { x: 0.5, y: 0.5, w: width - 1, h: height - 42 };

  const deckY = isQuarto ? 356 : 274;
  const deckH = isQuarto ? 190 : 154;
  const deckGap = isTrade ? 6 : 8;
  const portraitMiSplitW = isQuarto ? 250 : 164;
  const portraitInsetSplitW = mainBox.w - portraitMiSplitW - deckGap;

  const landInsetW = isCompactLandscape ? 170 : 200;
  const landInsetH = isCompactLandscape ? 114 : 138;
  const landMiW = isCompactLandscape ? 206 : 248;

  const miInsetBox: AtlasBox = isPortrait
    ? useMichiganInset && useDualViewport
      ? { x: mainBox.x, y: deckY, w: portraitMiSplitW, h: deckH }
      : { x: mainBox.x, y: deckY, w: mainBox.w, h: deckH }
    : useDualViewport
      ? {
          x: mainBox.x + mainBox.w - landInsetW - landMiW - 16,
          y: mainBox.y + mainBox.h - landInsetH - 8,
          w: landMiW,
          h: landInsetH,
        }
      : {
          x: mainBox.x + mainBox.w - landMiW - 8,
          y: mainBox.y + mainBox.h - landInsetH - 8,
          w: landMiW,
          h: landInsetH,
        };

  const insetBox: AtlasBox = isPortrait
    ? useMichiganInset && useDualViewport
      ? { x: mainBox.x + portraitMiSplitW + deckGap, y: deckY, w: portraitInsetSplitW, h: deckH }
      : { x: mainBox.x, y: deckY, w: mainBox.w, h: deckH }
    : {
        x: mainBox.x + mainBox.w - landInsetW - 8,
        y: mainBox.y + mainBox.h - landInsetH - 8,
        w: landInsetW,
        h: landInsetH,
      };

  const hasLandscapeOverlayInsets = !isPortrait && (useDualViewport || useMichiganInset);
  const rawPrimaryBounds = computePanelBounds(
    selectedPrimary,
    {
      minLat: 34,
      maxLat: 45,
      minLng: -93,
      maxLng: -68,
    },
    hasLandscapeOverlayInsets
  );
  // Shift eastern ocean boundary slightly east on Landscape overlay maps so the Atlantic inset sits over water without Cape Hatteras peeking below
  if (hasLandscapeOverlayInsets && rawPrimaryBounds.maxLng < -66.5) {
    rawPrimaryBounds.maxLng += 1.9;
  }
  // Aspect-aware Great Lakes framing guard: either frame 100% of Lake Superior (visibleTopLat = 49.18°N when visibleSpanLat >= 15°)
  // or pass cleanly through the 46.10°–46.50°N land corridor between Lakes Huron/Michigan and Lake Superior (visibleTopLat = 46.30°N)
  for (let pass = 0; pass < 2; pass += 1) {
    const mid0 = (rawPrimaryBounds.minLat + rawPrimaryBounds.maxLat) / 2;
    const c0 = Math.cos((mid0 * Math.PI) / 180);
    const rw = (rawPrimaryBounds.maxLng - rawPrimaryBounds.minLng) * c0;
    const rh = rawPrimaryBounds.maxLat - rawPrimaryBounds.minLat;
    const sc = Math.min(mainBox.w / Math.max(0.1, rw), mainBox.h / Math.max(0.1, rh));
    const visibleSpanLat = mainBox.h / sc;
    const visibleTopLat = mid0 + visibleSpanLat / 2;
    if (visibleTopLat > 44.2 && visibleTopLat < 49.1) {
      const targetTopLat = visibleSpanLat >= 15.0 ? 49.18 : 46.3;
      const delta = targetTopLat - visibleTopLat;
      rawPrimaryBounds.minLat += delta;
      rawPrimaryBounds.maxLat += delta;
    }
  }
  const pBounds = rawPrimaryBounds;
  const midLat = (pBounds.minLat + pBounds.maxLat) / 2;
  const cosLat = Math.cos((midLat * Math.PI) / 180);
  const mainProj = createPanelProjector(pBounds, mainBox);

  // Graticules: crisp lines inside map frame, unslashed Caladea serif ticks, and exact tick boxes (zero full-height dead zone)
  const graticuleFontSize = isTrade ? '6.1' : '6.4';
  const latTickPillW = 20;
  const latStep = pBounds.maxLat - pBounds.minLat < 7 ? 2 : 5;
  const lngStep =
    pBounds.maxLng - pBounds.minLng < 9 ? 2 : isTrade && pBounds.maxLng - pBounds.minLng > 24 ? 10 : 5;
  // Compute actual visible lat/lng span inside aspect-expanded mainBox so 45°N / 35°N parallels render whenever visible!
  const gratMidLat = (pBounds.minLat + pBounds.maxLat) / 2;
  const gratMidLng = (pBounds.minLng + pBounds.maxLng) / 2;
  const gratCos = Math.cos((gratMidLat * Math.PI) / 180);
  const gratRawW = Math.max(0.1, (pBounds.maxLng - pBounds.minLng) * gratCos);
  const gratRawH = Math.max(0.1, pBounds.maxLat - pBounds.minLat);
  const gratScale = Math.min(mainBox.w / gratRawW, mainBox.h / gratRawH);
  const visHalfLat = mainBox.h / (2 * gratScale);
  const visHalfLng = mainBox.w / (2 * gratScale * Math.max(0.2, gratCos));
  const gratMinLat = gratMidLat - visHalfLat;
  const gratMaxLat = gratMidLat + visHalfLat;
  const gratMinLng = gratMidLng - visHalfLng;
  const gratMaxLng = gratMidLng + visHalfLng;

  const graticuleLines: string[] = [];
  const graticuleLabels: string[] = [];
  const latTickBoxes: Array<{ x0: number; y0: number; x1: number; y1: number }> = [];
  for (let lat = Math.ceil(gratMinLat / latStep) * latStep; lat <= gratMaxLat; lat += latStep) {
    const p1 = projectWith(mainProj, lat, pBounds.minLng);
    const p2 = projectWith(mainProj, lat, pBounds.maxLng);
    if (p1.y >= mainBox.y + 14 && p1.y <= mainBox.y + mainBox.h - 32) {
      graticuleLines.push(
        `<line x1="${mainBox.x}" y1="${p1.y.toFixed(1)}" x2="${mainBox.x + mainBox.w}" y2="${p2.y.toFixed(1)}" stroke="#B8C7D4" stroke-width="0.55" opacity="0.76" />`
      );
      latTickBoxes.push({
        x0: mainBox.x + 2,
        y0: p1.y - 5.8,
        x1: mainBox.x + 5 + latTickPillW,
        y1: p1.y + 5.2,
      });
      graticuleLabels.push(
        `<rect x="${(mainBox.x + 3.5).toFixed(1)}" y="${(p1.y - 4.9).toFixed(1)}" width="${latTickPillW}" height="9.2" rx="1.2" fill="${PAPER}" fill-opacity="0.92" />`,
        `<text x="${(mainBox.x + 5.2).toFixed(1)}" y="${(p1.y + 2.0).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${graticuleFontSize}" font-weight="600" fill="${INK_MUTED}">${Math.abs(lat)}°${lat >= 0 ? 'N' : 'S'}</text>`
      );
    }
  }
  const lngTickBaselineOffset = isTrade ? 9.5 : 10.6;
  const lngTickPillW = 21;
  for (let lng = Math.ceil(gratMinLng / lngStep) * lngStep; lng <= gratMaxLng; lng += lngStep) {
    const p1 = projectWith(mainProj, pBounds.maxLat, lng);
    const p2 = projectWith(mainProj, pBounds.minLat, lng);
    if (p1.x >= mainBox.x + 24 && p1.x <= mainBox.x + mainBox.w - 18) {
      const ly = mainBox.y + mainBox.h + lngTickBaselineOffset;
      graticuleLines.push(
        `<line x1="${p1.x.toFixed(1)}" y1="${mainBox.y}" x2="${p2.x.toFixed(1)}" y2="${mainBox.y + mainBox.h}" stroke="#B8C7D4" stroke-width="0.55" opacity="0.76" />`
      );
      graticuleLabels.push(
        `<rect x="${(p1.x - lngTickPillW / 2).toFixed(1)}" y="${(ly - 6.8).toFixed(1)}" width="${lngTickPillW}" height="8.6" rx="1.2" fill="${PAPER}" fill-opacity="0.94" />`,
        `<text x="${p1.x.toFixed(1)}" y="${ly.toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="${graticuleFontSize}" font-weight="600" fill="${INK_MUTED}">${Math.abs(lng)}°${lng >= 0 ? 'E' : 'W'}</text>`
      );
    }
  }

  const scaleMiles = isTrade ? 200 : isCompactLandscape ? 250 : 300;
  const degPer100Mi = 100 / (69.17 * Math.max(0.4, cosLat));
  const pScale0 = projectWith(mainProj, midLat, pBounds.minLng);
  const pScale1 = projectWith(mainProj, midLat, pBounds.minLng + degPer100Mi * (scaleMiles / 100));
  const scalePx = Math.abs(pScale1.x - pScale0.x);
  const scaleBarObstacle: AvoidObstacle = {
    x: mainBox.x + 6,
    y: mainBox.y + mainBox.h - 28,
    w: scalePx + 48,
    h: 22,
    pushDir: 'up',
  };

  // Project continental (non-Michigan-inset) hubs using pre-clamped onshore longitudes
  const baseR = isTrade ? 5.1 : isCompactLandscape ? 5.7 : 5.4;
  const maxR = isTrade ? 5.9 : isCompactLandscape ? 6.6 : 6.3;
  const continentalProjected = continentalHubs.map((stop, idx) => {
    const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
    const adjLng = continentalAdjLngs[idx] ?? stop.place.lng;
    const rawPos = projectWith(mainProj, stop.place.lat, adjLng);
    const evCount = stopCountsByPlace.get(stop.place.id) ?? 1;
    const r = Math.min(maxR, baseR + Math.min(0.9, evCount * 0.05));
    return {
      stop,
      num,
      pos: { x: rawPos.x, y: rawPos.y },
      anchor: { x: rawPos.x, y: rawPos.y },
      r,
    };
  });
  const avoidInsets: AvoidObstacle[] = isPortrait
    ? []
    : [
        ...(useDualViewport ? [{ ...insetBox, pushDir: 'up' as const }] : []),
        ...(useMichiganInset ? [{ ...miInsetBox, pushDir: 'up' as const }] : []),
      ];
  const latTickAvoid: AvoidObstacle[] = latTickBoxes.map((b) => ({
    x: b.x0,
    y: b.y0,
    w: b.x1 - b.x0,
    h: b.y1 - b.y0,
    pushDir: 'up' as const,
  }));
  relaxPoints(
    continentalProjected,
    mainBox,
    isTrade ? 13 : 16,
    isTrade ? 11 : 14,
    13,
    13,
    isTrade ? 4.4 : 4.8,
    [...avoidInsets, scaleBarObstacle, ...latTickAvoid]
  );
  // Keep New England coastal pins from drifting eastward into Massachusetts Bay during cluster relaxation
  for (let i = 0; i < continentalProjected.length; i += 1) {
    const item = continentalProjected[i];
    if (item && item.stop.place.lat >= 41.5 && item.stop.place.lng >= -71.5 && item.pos.x > item.anchor.x) {
      item.pos.x = item.anchor.x;
    }
  }

  // Compute Michigan hub anchors on main map so continental arcs connect seamlessly into the Michigan zoom box
  const allPrimaryWithMainPos = useMichiganInset
    ? [
        ...continentalProjected,
        ...michiganHubs.map((stop) => {
          const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
          const rawPos = projectWith(mainProj, stop.place.lat, stop.place.lng);
          return {
            stop,
            num,
            pos: { x: rawPos.x, y: rawPos.y },
            anchor: { x: rawPos.x, y: rawPos.y },
            r: 2.5,
          };
        }),
      ]
    : continentalProjected;

  type ProjectedHubItem = (typeof allPrimaryWithMainPos)[number];
  const primaryById = new Map<string, ProjectedHubItem>();
  for (let i = 0; i < allPrimaryWithMainPos.length; i += 1) {
    const p = allPrimaryWithMainPos[i];
    if (p) primaryById.set(p.stop.place.id, p);
  }
  const nearestPrimaryCache = new Map<string, ProjectedHubItem | null>();
  const resolvePrimaryHub = (place: Place): ProjectedHubItem | null => {
    const direct = primaryById.get(place.id);
    if (direct !== undefined) return direct;
    const cached = nearestPrimaryCache.get(place.id);
    if (cached !== undefined) return cached;
    let best: ProjectedHubItem | null = null;
    let bestD2 = Infinity;
    for (let i = 0; i < allPrimaryWithMainPos.length; i += 1) {
      const item = allPrimaryWithMainPos[i];
      if (!item) continue;
      const dLat = item.stop.place.lat - place.lat;
      const dLng = (item.stop.place.lng - place.lng) * cosLat;
      const d2 = dLat * dLat + dLng * dLng;
      if (d2 < bestD2) {
        bestD2 = d2;
        best = item;
      }
    }
    nearestPrimaryCache.set(place.id, best);
    return best;
  };

  const arcCounts = new Map<
    string,
    { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
  >();
  const transatlanticCandidates = new Map<
    string,
    {
      entry: { x: number; y: number };
      to: { x: number; y: number };
      lng: number;
      count: number;
      year: number;
      color: string;
      isMidAtlanticPort: boolean;
    }
  >();
  const maxOpenEastY = !isPortrait && useDualViewport ? insetBox.y - 6 : mainBox.y + mainBox.h - 24;

  for (let i = 0; i < segments.length; i += 1) {
    const seg = segments[i];
    if (!seg) continue;
    const fromEur = seg.from.place.lng > -20;
    const toEur = seg.to.place.lng > -20;
    if (useDualViewport && fromEur && toEur) {
      // Rendered inside insetBox below
      continue;
    }
    if (useDualViewport && fromEur !== toEur) {
      // Consolidate true east-to-west immigration arrivals (skip reverse artifacts)
      if (!fromEur || toEur) continue;
      const americasStop = seg.to;
      const europeStop = seg.from;
      const americasHub = resolvePrimaryHub(americasStop.place);
      if (!americasHub) continue;
      const isMidAtlanticPort = americasHub.stop.place.lat < 41.2;
      const approachLat = isMidAtlanticPort
        ? Math.max(pBounds.minLat + 0.8, americasHub.stop.place.lat - 0.85)
        : Math.min(
            pBounds.maxLat - 0.4,
            americasHub.stop.place.lat +
              Math.max(0.8, Math.min(3.0, (europeStop.place.lat - americasHub.stop.place.lat) * 0.24))
          );
      const rawEntry = projectWith(mainProj, approachLat, pBounds.maxLng);
      const entryY = Math.max(mainBox.y + 18, Math.min(maxOpenEastY, rawEntry.y));
      const entryX = mainBox.x + mainBox.w - 2;
      const key = americasHub.stop.place.id;
      const existingCrossing = transatlanticCandidates.get(key);
      if (existingCrossing) {
        existingCrossing.count += 1;
        if (seg.from.year < existingCrossing.year) {
          existingCrossing.year = seg.from.year;
          existingCrossing.color = eraColorForYear(seg.from.year);
        }
      } else {
        transatlanticCandidates.set(key, {
          entry: { x: entryX, y: entryY },
          to: americasHub.pos,
          lng: americasHub.stop.place.lng,
          count: 1,
          year: seg.from.year,
          color: eraColorForYear(seg.from.year),
          isMidAtlanticPort,
        });
      }
      continue;
    }

    const fromHub = resolvePrimaryHub(seg.from.place);
    const toHub = resolvePrimaryHub(seg.to.place);
    if (!fromHub || !toHub) continue;
    const fromId = fromHub.stop.place.id;
    const toId = toHub.stop.place.id;
    if (fromId === toId) continue;
    // Skip tiny internal Michigan-to-Michigan arcs on the continental scale ONLY when Michigan has its own active inset
    if (useMichiganInset && michiganHubIds.has(fromId) && michiganHubIds.has(toId)) {
      continue;
    }

    const pairKey = fromId <= toId ? `${fromId}<->${toId}` : `${toId}<->${fromId}`;
    const existing = arcCounts.get(pairKey);
    if (existing) {
      existing.count += 1;
    } else {
      arcCounts.set(pairKey, {
        from: fromHub.pos,
        to: toHub.pos,
        count: 1,
        color: eraColorForYear(seg.from.year),
      });
    }
  }

  // Cap transatlantic arrival arcs to the top 2 primary entry gateways (preferring Atlantic seaboard ports lng >= -80
  // when present, else direct Great Lakes / regional arrival hubs as in regional archive volumes) so mainBox stays clean & uncluttered!
  const allCrossings = [...transatlanticCandidates.values()];
  const seaboardCrossings = allCrossings.filter((c) => c.lng >= -80);
  const crossingPool = seaboardCrossings.length > 0 ? seaboardCrossings : allCrossings;
  const primaryTransatlanticArcs = crossingPool
    .toSorted((a, b) => b.count - a.count || a.year - b.year)
    .slice(0, 2);

  const routeParts: string[] = [];
  for (let i = 0; i < primaryTransatlanticArcs.length; i += 1) {
    const arc = primaryTransatlanticArcs[i];
    if (!arc) continue;
    const dx = arc.to.x - arc.entry.x;
    const dy = arc.to.y - arc.entry.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 8) {
      routeParts.push('');
      continue;
    }
    const lift = Math.min(24, dist * 0.13);
    const cx = (arc.entry.x + arc.to.x) / 2;
    const bowsSeawardSouth = arc.isMidAtlanticPort || arc.entry.y > arc.to.y + 3;
    const maxControlY = !isPortrait && useDualViewport ? insetBox.y - 4 : maxOpenEastY;
    const cy = bowsSeawardSouth
      ? Math.min(maxControlY, Math.max(arc.entry.y, arc.to.y) + lift * 0.52)
      : Math.max(mainBox.y + 10, (arc.entry.y + arc.to.y) / 2 - lift);
    const strokeW = Math.min(1.65, Math.max(0.8, 0.76 + Math.log2(arc.count + 1) * 0.24));
    routeParts.push(
      `<path d="M ${arc.entry.x.toFixed(1)} ${arc.entry.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" stroke-dasharray="4.2 2.4" opacity="0.56" />`
    );
  }
  for (const arc of arcCounts.values()) {
    const dx = arc.to.x - arc.from.x;
    const dy = arc.to.y - arc.from.y;
    const dist = Math.hypot(dx, dy);
    if (dist < 6) {
      routeParts.push('');
      continue;
    }
    const lift = Math.min(20, dist * 0.11);
    // Bow predominantly east-west arcs gently northward (cy < midY) so Great Lakes -> New England routes never dip south through Virginia
    let cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
    let cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
    if (Math.abs(dx) > Math.abs(dy) * 1.4 && cy > (arc.from.y + arc.to.y) / 2) {
      cx = (arc.from.x + arc.to.x) / 2 + (dy / dist) * lift;
      cy = Math.max(mainBox.y + 8, (arc.from.y + arc.to.y) / 2 - (dx / dist) * lift);
    }
    const strokeW = Math.min(2.0, Math.max(0.75, 0.72 + Math.log2(arc.count + 1) * 0.3));
    routeParts.push(
      `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.66" />`
    );
  }

  // Subtle dashed zoom-extent box over Lower Michigan on the continental map + unclipped leader to Michigan inset
  let miZoomOverlay = '';
  let miZoomLeaderMarkup = '';
  let miCalloutOccupied: LabelBox | null = null;
  if (useMichiganInset) {
    const nw = projectWith(mainProj, miBounds.maxLat, miBounds.minLng);
    const se = projectWith(mainProj, miBounds.minLat, miBounds.maxLng);
    const zx = nw.x;
    const zy = nw.y;
    const zw = Math.max(15, se.x - nw.x);
    const zh = Math.max(16, se.y - nw.y);
    const calloutW = isTrade ? 59 : isCompactLandscape ? 68 : 63;
    const placeCalloutLeft = zx + zw + calloutW + 6 > mainBox.x + mainBox.w;
    const calloutX = placeCalloutLeft ? Math.max(mainBox.x + 28, zx - calloutW - 3) : zx + zw + 3.5;
    const calloutY = zy + 2;
    miCalloutOccupied = {
      x0: Math.min(zx - 3, calloutX - 2),
      y0: zy - 3,
      x1: Math.max(zx + zw + 3, calloutX + calloutW + 2),
      y1: zy + zh + 4,
    };
    const miDots = michiganHubs
      .map((s) => {
        const p = projectWith(mainProj, s.place.lat, s.place.lng);
        const col = stopColorByPlaceId.get(s.place.id) ?? INK_OCHRE;
        return `<circle cx="${p.x.toFixed(1)}" cy="${p.y.toFixed(1)}" r="2.1" fill="${col}" stroke="${PAPER}" stroke-width="0.55" />`;
      })
      .join('\n');
    const calloutFont = isTrade ? '6.0' : isCompactLandscape ? '6.8' : '6.3';
    miZoomOverlay = `<g>
      ${miDots}
      <rect x="${zx.toFixed(1)}" y="${zy.toFixed(1)}" width="${zw.toFixed(1)}" height="${zh.toFixed(1)}" fill="none" stroke="${INK_NAVY}" stroke-width="0.75" stroke-dasharray="2.5 2" />
      <rect x="${calloutX.toFixed(1)}" y="${calloutY.toFixed(1)}" width="${calloutW}" height="10.4" rx="1.5" fill="${PAPER}" fill-opacity="0.96" stroke="#C5BCAA" stroke-width="0.55" />
      <text x="${(calloutX + 3.0).toFixed(1)}" y="${(calloutY + 7.5).toFixed(1)}" font-family="${SERIF_FONT}" font-size="${calloutFont}" font-style="italic" fill="${INK_NAVY}">See Michigan inset</text>
    </g>`;
    const leaderStartX = isPortrait ? zx + zw * 0.5 : zx + zw * 0.25;
    const leaderTargetX = isPortrait
      ? Math.max(miInsetBox.x + 20, Math.min(miInsetBox.x + miInsetBox.w - 20, leaderStartX))
      : miInsetBox.x + miInsetBox.w - 28;
    miZoomLeaderMarkup = `<line x1="${leaderStartX.toFixed(1)}" y1="${(zy + zh).toFixed(1)}" x2="${leaderTargetX.toFixed(1)}" y2="${miInsetBox.y.toFixed(1)}" stroke="${GOLD}" stroke-width="0.65" stroke-dasharray="2.5 2" />`;
  }

  const occupied: LabelBox[] = [];
  for (let i = 0; i < avoidInsets.length; i += 1) {
    const avoid = avoidInsets[i];
    if (!avoid) continue;
    occupied.push({
      x0: avoid.x - 5,
      y0: avoid.y - 5,
      x1: avoid.x + avoid.w + 5,
      y1: avoid.y + avoid.h + 5,
    });
  }
  // Protect ONLY exact latitude tick boxes & lower-left scale bar (opening up western margin for clean left-side labels)
  for (let i = 0; i < latTickBoxes.length; i += 1) {
    const tb = latTickBoxes[i];
    if (tb) occupied.push(tb);
  }
  occupied.push({
    x0: scaleBarObstacle.x - 2,
    y0: scaleBarObstacle.y - 4,
    x1: scaleBarObstacle.x + scaleBarObstacle.w + 2,
    y1: mainBox.y + mainBox.h - 2,
  });
  if (miCalloutOccupied) {
    occupied.push(miCalloutOccupied);
  }
  for (let i = 0; i < continentalProjected.length; i += 1) {
    const item = continentalProjected[i];
    if (!item) continue;
    occupied.push({
      x0: item.pos.x - item.r - 0.7,
      y0: item.pos.y - item.r - 0.7,
      x1: item.pos.x + item.r + 0.7,
      y1: item.pos.y + item.r + 0.7,
    });
  }

  const placedLeaders: PlacedLeaderSeg[] = [];
  const placedLabelPills: LabelBox[] = [];
  const pinNumFontSize = isTrade ? '6.1' : '6.4';

  const placeStopAndLabel = (
    stop: MigrationStop,
    stopNum: number,
    pos: { x: number; y: number },
    r: number,
    clipBox: AtlasBox,
    boxOccupied: LabelBox[],
    labelFontSize = 6.7,
    forceLeaderThreshold = 6,
    allPins: ReadonlyArray<{
      readonly num: number;
      readonly pos: { x: number; y: number };
      readonly r: number;
    }> = []
  ): LayeredStopMarkup => {
    const pinColor = stopColorByPlaceId.get(stop.place.id) ?? eraColorForYear(stop.year);
    const maxChars = clipBox.w < 185 ? 19 : clipBox.w < 380 ? 21 : 22;
    let rawPlaceName = stop.place.name;
    if (/\(Norfolk\)/i.test(rawPlaceName)) {
      rawPlaceName = rawPlaceName.replace(/\s*\(Norfolk\)\s*$/i, ', Norfolk');
    } else if (clipBox.w < 260) {
      rawPlaceName = rawPlaceName.replace(/\s*\([^)]*\)\s*$/, '');
    }
    if (isTrade || rawPlaceName.length * labelFontSize * 0.56 > clipBox.w * 0.62) {
      rawPlaceName = rawPlaceName.replace(/\bCounty\b/g, 'Co.').replace(/\bCreek\b/g, 'Cr.');
    }
    const cleanBase = formatMapHubName(rawPlaceName, Math.max(13, maxChars - 3));
    const directText = `${stopNum} · ${cleanBase}`;
    const leaderText = directText;
    const lwDirect = estimateLabelPillWidth(directText, labelFontSize);
    const lwLeader = lwDirect;
    const clampMinLx = clipBox.x + 5.5;
    const clampMaxLx = clipBox.x + clipBox.w - lwDirect - 1.5;
    const clampCenteredLx = (rawLx: number): number => Math.max(clampMinLx, Math.min(clampMaxLx, rawLx));

    const clipXMin = clipBox.x + 3.2;
    const clipXMax = clipBox.x + clipBox.w - 3.2;
    const clipYMin = clipBox.y + 3.2;
    const clipYMax = clipBox.y + clipBox.h - 3.2;

    const candidates: Array<{ lx: number; ly: number; anchor: 'start' | 'end' }> = [
      { lx: pos.x + r + 3.8, ly: pos.y + 2.2, anchor: 'start' },
      { lx: pos.x - r - 3.8, ly: pos.y + 2.2, anchor: 'end' },
      { lx: clampCenteredLx(pos.x - lwDirect / 2 + 2), ly: pos.y + r + 8.4, anchor: 'start' },
      { lx: clampCenteredLx(pos.x - lwDirect / 2 + 2), ly: pos.y - r - 2.8, anchor: 'start' },
      { lx: pos.x + r + 2.0, ly: pos.y - r - 3.0, anchor: 'start' },
      { lx: pos.x - r - 2.0, ly: pos.y - r - 3.0, anchor: 'end' },
      { lx: pos.x + r + 2.0, ly: pos.y + r + 8.6, anchor: 'start' },
      { lx: pos.x - r - 2.0, ly: pos.y + r + 8.6, anchor: 'end' },
      { lx: clampCenteredLx(pos.x - lwDirect - 3), ly: pos.y + r + 7.5, anchor: 'start' },
      { lx: clampCenteredLx(pos.x - lwDirect - 3), ly: pos.y - r - 3.5, anchor: 'start' },
      { lx: pos.x + r + 12, ly: pos.y - 10.5, anchor: 'start' },
      { lx: pos.x - r - 12, ly: pos.y + 13.5, anchor: 'end' },
      { lx: pos.x + r + 15, ly: pos.y + 13.5, anchor: 'start' },
      { lx: pos.x - r - 15, ly: pos.y - 11.5, anchor: 'end' },
      { lx: pos.x + r + 22, ly: pos.y - 17, anchor: 'start' },
      { lx: pos.x - r - 22, ly: pos.y + 19, anchor: 'end' },
      { lx: pos.x + r + 22, ly: pos.y + 21, anchor: 'start' },
      { lx: pos.x - r - 22, ly: pos.y - 19, anchor: 'end' },
      { lx: pos.x + r + 30, ly: pos.y + 2.5, anchor: 'start' },
      { lx: pos.x - r - 30, ly: pos.y + 2.5, anchor: 'end' },
      { lx: pos.x + r + 32, ly: pos.y - 23, anchor: 'start' },
      { lx: pos.x - r - 32, ly: pos.y - 23, anchor: 'end' },
      { lx: pos.x + r + 32, ly: pos.y + 25, anchor: 'start' },
      { lx: pos.x - r - 32, ly: pos.y + 25, anchor: 'end' },
      { lx: pos.x + r + 42, ly: pos.y - 11, anchor: 'start' },
      { lx: pos.x - r - 42, ly: pos.y + 11, anchor: 'end' },
      { lx: pos.x + r + 14, ly: pos.y + 31, anchor: 'start' },
      { lx: pos.x - r - 14, ly: pos.y - 29, anchor: 'end' },
    ];

    const pillTopOff = 6.7;
    const pillBotOff = 1.9;
    const px = pos.x;
    const py = pos.y;

    let chosen: {
      lx: number;
      ly: number;
      anchor: 'start' | 'end';
      leader: boolean;
      text: string;
      lw: number;
    } | null = null;

    for (let i = 0; i < candidates.length; i += 1) {
      const c = candidates[i];
      if (!c) continue;
      const isLeader = i >= forceLeaderThreshold;
      const lw = isLeader ? lwLeader : lwDirect;
      const bx0 = c.anchor === 'start' ? c.lx - 2 : c.lx - lw + 2;
      const bx1 = c.anchor === 'start' ? c.lx + lw - 2 : c.lx + 2;
      const by0 = c.ly - pillTopOff;
      const by1 = c.ly + pillBotOff;
      if (bx0 < clipXMin || bx1 > clipXMax || by0 < clipYMin || by1 > clipYMax) continue;
      if (anyBoxOverlaps(boxOccupied, bx0, by0, bx1, by1)) continue;
      if (anyLeaderHitsRect(placedLeaders, bx0, by0, bx1, by1)) continue;

      let attachX = 0;
      let attachY = 0;
      if (isLeader) {
        attachX = Math.max(bx0 + 2.5, Math.min(bx1 - 2.5, px));
        attachY = Math.max(by0 + 1.2, Math.min(by1 - 1.2, py));
        if (anyLeaderIntersects(placedLeaders, px, py, attachX, attachY)) continue;
        if (anyPillHitBySeg(placedLabelPills, px, py, attachX, attachY)) continue;
        const midX = (bx0 + bx1) / 2;
        const midY = (by0 + by1) / 2;
        if (anyPinHitBySeg(allPins, stopNum, px, py, midX, midY, 3.2)) continue;
      }

      const box: LabelBox = { x0: bx0, y0: by0, x1: bx1, y1: by1 };
      boxOccupied.push(box);
      placedLabelPills.push(box);
      if (isLeader) {
        placedLeaders.push({ x1: px, y1: py, x2: attachX, y2: attachY });
      }
      chosen = { ...c, leader: isLeader, text: isLeader ? leaderText : directText, lw };
      break;
    }

    // Extended multi-ring radial spiral fallback (capped radius on compact trade-6x9 so no long spaghetti lines cross states)
    const maxRadii = clipBox.w < 380 ? SPIRAL_RADII_COMPACT : SPIRAL_RADII_WIDE;
    if (!chosen) {
      for (let ri = 0; ri < maxRadii.length && !chosen; ri += 1) {
        const rad = maxRadii[ri] ?? 0;
        for (let a = 0; a < SPIRAL_ANGLES && !chosen; a += 1) {
          const cosA = SPIRAL_COS[a] ?? 0;
          const sinA = SPIRAL_SIN[a] ?? 0;
          const lx = px + cosA * rad;
          const ly = py + sinA * rad;
          const by0 = ly - pillTopOff;
          const by1 = ly + pillBotOff;
          if (by0 < clipYMin || by1 > clipYMax) continue;
          const tryAnchors = cosA >= 0 ? ANCHORS_START_FIRST : ANCHORS_END_FIRST;
          for (let ai = 0; ai < 2; ai += 1) {
            const anchor = tryAnchors[ai] ?? 'start';
            const bx0 = anchor === 'start' ? lx - 2 : lx - lwLeader + 2;
            const bx1 = anchor === 'start' ? lx + lwLeader - 2 : lx + 2;
            if (bx0 < clipXMin || bx1 > clipXMax) continue;
            if (anyBoxOverlaps(boxOccupied, bx0, by0, bx1, by1)) continue;
            if (anyLeaderHitsRect(placedLeaders, bx0, by0, bx1, by1)) continue;
            const attachX = Math.max(bx0 + 2.5, Math.min(bx1 - 2.5, px));
            const attachY = Math.max(by0 + 1.2, Math.min(by1 - 1.2, py));
            if (anyLeaderIntersects(placedLeaders, px, py, attachX, attachY)) continue;
            if (anyPillHitBySeg(placedLabelPills, px, py, attachX, attachY)) continue;
            if (anyPinHitBySeg(allPins, stopNum, px, py, attachX, attachY, 2.6)) continue;

            const box: LabelBox = { x0: bx0, y0: by0, x1: bx1, y1: by1 };
            boxOccupied.push(box);
            placedLabelPills.push(box);
            placedLeaders.push({ x1: px, y1: py, x2: attachX, y2: attachY });
            chosen = { lx, ly, anchor, leader: true, text: leaderText, lw: lwLeader };
            break;
          }
        }
      }
    }

    if (!chosen) {
      for (let ri = 0; ri < SPIRAL_RADII_FALLBACK.length && !chosen; ri += 1) {
        const rad = SPIRAL_RADII_FALLBACK[ri] ?? 0;
        for (let a = 0; a < SPIRAL_ANGLES && !chosen; a += 1) {
          const cosA = SPIRAL_COS[a] ?? 0;
          const sinA = SPIRAL_SIN[a] ?? 0;
          const lx = px + cosA * rad;
          const ly = py + sinA * rad;
          const by0 = ly - pillTopOff;
          const by1 = ly + pillBotOff;
          if (by0 < clipYMin || by1 > clipYMax) continue;
          const anchor: 'start' | 'end' = cosA >= 0 ? 'start' : 'end';
          const bx0 = anchor === 'start' ? lx - 2 : lx - lwLeader + 2;
          const bx1 = anchor === 'start' ? lx + lwLeader - 2 : lx + 2;
          if (bx0 < clipXMin || bx1 > clipXMax) continue;
          if (anyBoxOverlaps(boxOccupied, bx0, by0, bx1, by1)) continue;
          if (anyLeaderHitsRect(placedLeaders, bx0, by0, bx1, by1)) continue;

          const attachX = Math.max(bx0 + 2.5, Math.min(bx1 - 2.5, px));
          const attachY = Math.max(by0 + 1.2, Math.min(by1 - 1.2, py));
          const box: LabelBox = { x0: bx0, y0: by0, x1: bx1, y1: by1 };
          boxOccupied.push(box);
          placedLabelPills.push(box);
          placedLeaders.push({ x1: px, y1: py, x2: attachX, y2: attachY });
          chosen = { lx, ly, anchor, leader: true, text: leaderText, lw: lwLeader };
          break;
        }
      }
    }

    const pinMarkup = `<g>
      <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${r.toFixed(1)}" fill="${pinColor}" stroke="${PAPER}" stroke-width="1.05" />
      <text x="${px.toFixed(1)}" y="${(py + 2.1).toFixed(1)}" text-anchor="middle" font-family="${SERIF_FONT}" font-size="${pinNumFontSize}" font-weight="700" fill="${PAPER}">${stopNum}</text>
    </g>`;

    if (!chosen) {
      return { leaderMarkup: '', labelMarkup: '', pinMarkup };
    }

    const pillW = Math.max(16, chosen.lw - 0.4);
    const bridgePad = 0;
    const pillX = chosen.anchor === 'start' ? chosen.lx - 2.4 - bridgePad : chosen.lx - pillW + 2.4;
    const pillY = chosen.ly - 6.6;
    const leaderTargetX = Math.max(pillX + 2.5, Math.min(pillX + pillW + bridgePad - 2.5, px));
    const leaderTargetY = Math.max(pillY + 1.2, Math.min(pillY + 7.4, py));
    const leaderMarkup = chosen.leader
      ? `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${leaderTargetX.toFixed(1)}" y2="${leaderTargetY.toFixed(1)}" stroke="#7A8896" stroke-width="0.55" opacity="0.82" />`
      : '';
    const labelMarkup = `<g>
      <rect x="${pillX.toFixed(1)}" y="${pillY.toFixed(1)}" width="${(pillW + bridgePad).toFixed(1)}" height="8.6" rx="1.6" fill="${PAPER}" fill-opacity="0.95" />
      <text x="${chosen.lx.toFixed(1)}" y="${chosen.ly.toFixed(1)}" text-anchor="${chosen.anchor}" font-family="${SERIF_FONT}" font-size="${labelFontSize.toFixed(1)}" font-weight="600" fill="${INK_DARK}">${escapeXml(chosen.text)}</text>
    </g>`;

    return { leaderMarkup, labelMarkup, pinMarkup };
  };

  const mainLabelFontSize = isTrade ? 6.2 : 6.6;
  // Place densest-cluster hubs first so tight clusters fan outward without crossing leaders
  const densityScored = continentalProjected
    .map((item, origIdx) => {
      let neighborScore = 0;
      const ix = item.pos.x;
      const iy = item.pos.y;
      for (let j = 0; j < continentalProjected.length; j += 1) {
        const other = continentalProjected[j];
        if (!other || other.num === item.num) continue;
        const dx = other.pos.x - ix;
        if (dx >= 42 || dx <= -42) continue;
        const dy = other.pos.y - iy;
        if (dy >= 42 || dy <= -42) continue;
        const d = Math.hypot(dx, dy);
        if (d < 42) neighborScore += 42 - d;
      }
      return { item, origIdx, neighborScore };
    })
    .toSorted((a, b) => b.neighborScore - a.neighborScore || a.origIdx - b.origIdx);
  const placedPrimaryByIdx = new Array<LayeredStopMarkup>(continentalProjected.length);
  for (let i = 0; i < densityScored.length; i += 1) {
    const entry = densityScored[i];
    if (!entry) continue;
    const { stop, num, pos, r } = entry.item;
    placedPrimaryByIdx[entry.origIdx] = placeStopAndLabel(
      stop,
      num,
      pos,
      r,
      mainBox,
      occupied,
      mainLabelFontSize,
      isTrade ? 6 : 8,
      continentalProjected
    );
  }
  const primaryStopsMarkup = assembleStopLayers(placedPrimaryByIdx);

  // Dedicated LOWER MICHIGAN DETAIL INSET (dynamic cluster zoom, intra-Michigan arcs, 3-layer crisp stops!)
  let miInsetMarkup = '';
  if (useMichiganInset) {
    const miProj = createPanelProjector(miBounds, miInsetBox);
    const denseMichigan = michiganHubs.length >= 10;
    const miPinR = isTrade
      ? denseMichigan
        ? 4.6
        : 5.0
      : isCompactLandscape
        ? denseMichigan
          ? 5.2
          : 5.6
        : denseMichigan
          ? 4.9
          : 5.3;
    const miTitleW = isTrade ? 108 : isCompactLandscape ? 128 : 116;
    const miBannerObstacle: AvoidObstacle = {
      x: miInsetBox.x + 3,
      y: miInsetBox.y + 3,
      w: miTitleW + 4,
      h: 15.5,
      pushDir: 'down',
    };
    const miProjected = michiganHubs.map((stop) => {
      const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
      const rawPos = projectWith(miProj, stop.place.lat, stop.place.lng);
      return {
        stop,
        num,
        pos: { x: rawPos.x, y: rawPos.y },
        anchor: { x: rawPos.x, y: rawPos.y },
        r: miPinR,
      };
    });
    relaxPoints(
      miProjected,
      miInsetBox,
      isTrade ? 10 : 13,
      isTrade ? 10 : 13,
      12,
      11,
      isTrade ? (denseMichigan ? 2.5 : 3.1) : denseMichigan ? 3.0 : 3.6,
      [miBannerObstacle]
    );

    type MiProjectedItem = (typeof miProjected)[number];
    const miById = new Map<string, MiProjectedItem>();
    for (let i = 0; i < miProjected.length; i += 1) {
      const p = miProjected[i];
      if (p) miById.set(p.stop.place.id, p);
    }
    const miCosLat = Math.cos((((miBounds.minLat + miBounds.maxLat) / 2) * Math.PI) / 180);
    const nearestMiCache = new Map<string, MiProjectedItem | null>();
    const resolveMiHub = (place: Place): MiProjectedItem | null => {
      const direct = miById.get(place.id);
      if (direct !== undefined) return direct;
      const cached = nearestMiCache.get(place.id);
      if (cached !== undefined) return cached;
      let best: MiProjectedItem | null = null;
      let bestD2 = Infinity;
      for (let i = 0; i < miProjected.length; i += 1) {
        const item = miProjected[i];
        if (!item) continue;
        const dLat = item.stop.place.lat - place.lat;
        const dLng = (item.stop.place.lng - place.lng) * miCosLat;
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = item;
        }
      }
      nearestMiCache.set(place.id, best);
      return best;
    };

    const miArcCounts = new Map<
      string,
      { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
    >();
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (!seg || !isLowerMichiganStop(seg.from) || !isLowerMichiganStop(seg.to)) continue;
      const fromHub = resolveMiHub(seg.from.place);
      const toHub = resolveMiHub(seg.to.place);
      if (!fromHub || !toHub) continue;
      const fromId = fromHub.stop.place.id;
      const toId = toHub.stop.place.id;
      if (fromId === toId) continue;
      const pairKey = fromId <= toId ? `${fromId}<->${toId}` : `${toId}<->${fromId}`;
      const existing = miArcCounts.get(pairKey);
      if (existing) {
        existing.count += 1;
      } else {
        miArcCounts.set(pairKey, {
          from: fromHub.pos,
          to: toHub.pos,
          count: 1,
          color: eraColorForYear(seg.from.year),
        });
      }
    }
    const miRouteParts: string[] = [];
    for (const arc of miArcCounts.values()) {
      const dx = arc.to.x - arc.from.x;
      const dy = arc.to.y - arc.from.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) {
        miRouteParts.push('');
        continue;
      }
      const lift = Math.min(15, dist * 0.14);
      const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
      const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
      const strokeW = Math.min(1.65, Math.max(0.7, 0.68 + Math.log2(arc.count + 1) * 0.25));
      miRouteParts.push(
        `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.64" />`
      );
    }

    const miOccupied: LabelBox[] = [
      {
        x0: miInsetBox.x + 3,
        y0: miInsetBox.y + 3,
        x1: miInsetBox.x + miTitleW + 6,
        y1: miInsetBox.y + 18.5,
      },
    ];
    for (let i = 0; i < miProjected.length; i += 1) {
      const item = miProjected[i];
      if (!item) continue;
      miOccupied.push({
        x0: item.pos.x - item.r - 1.1,
        y0: item.pos.y - item.r - 1.1,
        x1: item.pos.x + item.r + 1.1,
        y1: item.pos.y + item.r + 1.1,
      });
    }
    const miLabelFont = isTrade ? 6.0 : 6.3;
    const miHeaderFont = isTrade ? '6.0' : '6.2';
    const miStopsMarkup = assembleStopLayers(
      miProjected.map(({ stop, num, pos, r }) =>
        placeStopAndLabel(stop, num, pos, r, miInsetBox, miOccupied, miLabelFont, 2)
      )
    );
    miInsetMarkup = `<g>
      <rect x="${miInsetBox.x}" y="${miInsetBox.y}" width="${miInsetBox.w}" height="${miInsetBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="0.95" />
      <rect x="${miInsetBox.x + 2.5}" y="${miInsetBox.y + 2.5}" width="${miInsetBox.w - 5}" height="${miInsetBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
      <g clip-path="url(#book-atlas-mi-clip)">
        ${renderLandmassesInBox(miProj, true)}
        ${miRouteParts.join('\n')}
        ${miStopsMarkup}
      </g>
      <rect x="${miInsetBox.x + 4}" y="${miInsetBox.y + 4}" width="${miTitleW}" height="13" fill="${PAPER}" opacity="0.96" stroke="#D5CCB9" stroke-width="0.55" />
      <text x="${miInsetBox.x + 7.5}" y="${miInsetBox.y + 12.6}" font-family="${MONO_FONT}" font-size="${miHeaderFont}" font-weight="600" fill="${INK_NAVY}">LOWER MICHIGAN DETAIL</text>
    </g>`;
  }

  // Inset panel (TRANS-ATLANTIC ORIGINS) with Continental Western/Central Europe coastlines & intra-European arcs!
  let insetMarkup = '';
  if (useDualViewport) {
    const insetProj = createPanelProjector(insetBounds, insetBox);
    const insetHeaderFontNum = isTrade ? 6.0 : 6.2;
    const insetTitleW = Math.round('TRANS-ATLANTIC ORIGINS'.length * insetHeaderFontNum * 0.61 + 9);
    const insetBannerObstacle: AvoidObstacle = {
      x: insetBox.x + 3,
      y: insetBox.y + 3,
      w: insetTitleW + 4,
      h: 16,
      pushDir: 'down',
    };
    const insetPinR = isTrade ? 5.1 : isCompactLandscape ? 5.8 : 5.5;
    const insetProjected = selectedInset.map((stop) => {
      const num = stopNumberByPlaceId.get(stop.place.id) ?? 1;
      const rawPos = projectWith(insetProj, stop.place.lat, stop.place.lng);
      return {
        stop,
        num,
        pos: { x: rawPos.x, y: rawPos.y },
        anchor: { x: rawPos.x, y: rawPos.y },
        r: insetPinR,
      };
    });
    relaxPoints(insetProjected, insetBox, isTrade ? 11 : 14, isTrade ? 11 : 14, 13, 11, isTrade ? 4.0 : 5.2, [
      insetBannerObstacle,
    ]);

    type InsetProjectedItem = (typeof insetProjected)[number];
    const insetById = new Map<string, InsetProjectedItem>();
    for (let i = 0; i < insetProjected.length; i += 1) {
      const p = insetProjected[i];
      if (p) insetById.set(p.stop.place.id, p);
    }
    const insetCosLat = Math.cos((((insetBounds.minLat + insetBounds.maxLat) / 2) * Math.PI) / 180);
    const nearestInsetCache = new Map<string, InsetProjectedItem | null>();
    const resolveInsetHub = (place: Place): InsetProjectedItem | null => {
      const direct = insetById.get(place.id);
      if (direct !== undefined) return direct;
      const cached = nearestInsetCache.get(place.id);
      if (cached !== undefined) return cached;
      let best: InsetProjectedItem | null = null;
      let bestD2 = Infinity;
      for (let i = 0; i < insetProjected.length; i += 1) {
        const item = insetProjected[i];
        if (!item) continue;
        const dLat = item.stop.place.lat - place.lat;
        const dLng = (item.stop.place.lng - place.lng) * insetCosLat;
        const d2 = dLat * dLat + dLng * dLng;
        if (d2 < bestD2) {
          bestD2 = d2;
          best = item;
        }
      }
      nearestInsetCache.set(place.id, best);
      return best;
    };

    const insetArcCounts = new Map<
      string,
      { from: { x: number; y: number }; to: { x: number; y: number }; count: number; color: string }
    >();
    for (let i = 0; i < segments.length; i += 1) {
      const seg = segments[i];
      if (!seg || seg.from.place.lng <= -20 || seg.to.place.lng <= -20) continue;
      const fromHub = resolveInsetHub(seg.from.place);
      const toHub = resolveInsetHub(seg.to.place);
      if (!fromHub || !toHub) continue;
      const fromId = fromHub.stop.place.id;
      const toId = toHub.stop.place.id;
      if (fromId === toId) continue;
      const pairKey = fromId <= toId ? `${fromId}<->${toId}` : `${toId}<->${fromId}`;
      const existing = insetArcCounts.get(pairKey);
      if (existing) {
        existing.count += 1;
      } else {
        insetArcCounts.set(pairKey, {
          from: fromHub.pos,
          to: toHub.pos,
          count: 1,
          color: eraColorForYear(seg.from.year),
        });
      }
    }
    const insetRouteParts: string[] = [];
    for (const arc of insetArcCounts.values()) {
      const dx = arc.to.x - arc.from.x;
      const dy = arc.to.y - arc.from.y;
      const dist = Math.hypot(dx, dy);
      if (dist < 6) {
        insetRouteParts.push('');
        continue;
      }
      const lift = Math.min(16, dist * 0.14);
      const cx = (arc.from.x + arc.to.x) / 2 - (dy / dist) * lift;
      const cy = (arc.from.y + arc.to.y) / 2 + (dx / dist) * lift;
      const strokeW = Math.min(1.75, Math.max(0.72, 0.7 + Math.log2(arc.count + 1) * 0.26));
      insetRouteParts.push(
        `<path d="M ${arc.from.x.toFixed(1)} ${arc.from.y.toFixed(1)} Q ${cx.toFixed(1)} ${cy.toFixed(1)} ${arc.to.x.toFixed(1)} ${arc.to.y.toFixed(1)}" fill="none" stroke="${arc.color}" stroke-width="${strokeW.toFixed(2)}" opacity="0.68" />`
      );
    }

    const insetOccupied: LabelBox[] = [
      {
        x0: insetBox.x + 3,
        y0: insetBox.y + 3,
        x1: insetBox.x + insetTitleW + 6,
        y1: insetBox.y + 19,
      },
    ];
    for (let i = 0; i < insetProjected.length; i += 1) {
      const item = insetProjected[i];
      if (!item) continue;
      insetOccupied.push({
        x0: item.pos.x - item.r - 1.4,
        y0: item.pos.y - item.r - 1.4,
        x1: item.pos.x + item.r + 1.4,
        y1: item.pos.y + item.r + 1.4,
      });
    }
    const insetLabelFont = isTrade ? 6.0 : 6.4;
    const insetHeaderFont = insetHeaderFontNum.toFixed(1);
    const insetStopsMarkup = assembleStopLayers(
      insetProjected.map(({ stop, num, pos, r }) =>
        placeStopAndLabel(stop, num, pos, r, insetBox, insetOccupied, insetLabelFont, 4)
      )
    );
    insetMarkup = `<g>
      <rect x="${insetBox.x}" y="${insetBox.y}" width="${insetBox.w}" height="${insetBox.h}" fill="${SEA}" stroke="${INK_NAVY}" stroke-width="0.95" />
      <rect x="${insetBox.x + 2.5}" y="${insetBox.y + 2.5}" width="${insetBox.w - 5}" height="${insetBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
      <g clip-path="url(#book-atlas-inset-clip)">
        ${renderLandmassesInBox(insetProj, false, isBritishIslesOnly)}
        ${insetRouteParts.join('\n')}
        ${insetStopsMarkup}
      </g>
      <rect x="${insetBox.x + 4}" y="${insetBox.y + 4}" width="${insetTitleW}" height="13" fill="${PAPER}" opacity="0.96" stroke="#D5CCB9" stroke-width="0.55" />
      <text x="${insetBox.x + 7.5}" y="${insetBox.y + 12.6}" font-family="${MONO_FONT}" font-size="${insetHeaderFont}" font-weight="600" fill="${INK_NAVY}">TRANS-ATLANTIC ORIGINS</text>
    </g>`;
  }

  const legendEraFont = '6.5';
  const legendKeyFont = '6.2';
  const s1X = 56;
  const s2X = 116;
  const s3X = 176;

  const footerLegendMarkup = isTrade
    ? `<g transform="translate(0, ${height - 17})">
      <circle cx="3.5" cy="-2.3" r="2.6" fill="${INK_NAVY}" />
      <text x="9" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">Pre-1760</text>
      <circle cx="52" cy="-2.3" r="2.6" fill="${INK_TERRACOTTA}" />
      <text x="57.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1760–1815</text>
      <circle cx="108" cy="-2.3" r="2.6" fill="${INK_SAGE}" />
      <text x="113.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1815–1860</text>
      <circle cx="164" cy="-2.3" r="2.6" fill="${INK_OCHRE}" />
      <text x="169.5" y="0" font-family="${SERIF_FONT}" font-size="6.2" fill="${INK_MUTED}">1860 onward</text>
      <text x="0.5" y="12" font-family="${MONO_FONT}" font-size="6.0" fill="${INK_NAVY}">${escapeXml(hubKeyLabel)}</text>
    </g>`
    : `<g transform="translate(0, ${height - 7})">
      <circle cx="3.5" cy="-2.5" r="2.8" fill="${INK_NAVY}" />
      <text x="9.8" y="0" font-family="${SERIF_FONT}" font-size="${legendEraFont}" fill="${INK_MUTED}">Pre-1760</text>
      <circle cx="${s1X}" cy="-2.5" r="2.8" fill="${INK_TERRACOTTA}" />
      <text x="${s1X + 6.3}" y="0" font-family="${SERIF_FONT}" font-size="${legendEraFont}" fill="${INK_MUTED}">1760–1815</text>
      <circle cx="${s2X}" cy="-2.5" r="2.8" fill="${INK_SAGE}" />
      <text x="${s2X + 6.3}" y="0" font-family="${SERIF_FONT}" font-size="${legendEraFont}" fill="${INK_MUTED}">1815–1860</text>
      <circle cx="${s3X}" cy="-2.5" r="2.8" fill="${INK_OCHRE}" />
      <text x="${s3X + 6.3}" y="0" font-family="${SERIF_FONT}" font-size="${legendEraFont}" fill="${INK_MUTED}">1860 onward</text>
      <text x="${width}" y="0" text-anchor="end" font-family="${MONO_FONT}" font-size="${legendKeyFont}" fill="${INK_NAVY}">${escapeXml(hubKeyLabel)}</text>
    </g>`;

  const insetClipDef = useDualViewport
    ? `<clipPath id="book-atlas-inset-clip">
        <rect x="${insetBox.x + 3}" y="${insetBox.y + 3}" width="${insetBox.w - 6}" height="${insetBox.h - 6}" />
      </clipPath>`
    : '';
  const miClipDef = useMichiganInset
    ? `<clipPath id="book-atlas-mi-clip">
        <rect x="${miInsetBox.x + 3}" y="${miInsetBox.y + 3}" width="${miInsetBox.w - 6}" height="${miInsetBox.h - 6}" />
      </clipPath>`
    : '';

  const scaleFontSize = isTrade ? '6.1' : '6.4';
  const scaleBoxExtraW = 38;

  const svg = `<svg class="book-map-svg" viewBox="0 0 ${width} ${height}" xmlns="http://www.w3.org/2000/svg" role="img" aria-label="Archival family migration atlas">
    <defs>
      <clipPath id="book-atlas-main-clip">
        <rect x="${mainBox.x + 3}" y="${mainBox.y + 3}" width="${mainBox.w - 6}" height="${mainBox.h - 6}" />
      </clipPath>
      ${insetClipDef}
      ${miClipDef}
    </defs>
    <rect x="0" y="0" width="${width}" height="${height}" fill="${PAPER}" />
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="${SEA}" />
    <g clip-path="url(#book-atlas-main-clip)">
      ${renderLandmassesInBox(mainProj, true)}
      ${graticuleLines.join('\n')}
      ${routeParts.join('\n')}
      ${miZoomOverlay}
      ${primaryStopsMarkup}
    </g>
    ${graticuleLabels.join('\n')}
    <rect x="${mainBox.x}" y="${mainBox.y}" width="${mainBox.w}" height="${mainBox.h}" fill="none" stroke="${INK_NAVY}" stroke-width="0.95" />
    <rect x="${mainBox.x + 2.5}" y="${mainBox.y + 2.5}" width="${mainBox.w - 5}" height="${mainBox.h - 5}" fill="none" stroke="${GOLD}" stroke-width="0.55" />
    ${miInsetMarkup}
    ${insetMarkup}
    ${miZoomLeaderMarkup}
    <g transform="translate(${mainBox.x + 12}, ${mainBox.y + mainBox.h - 16})">
      <rect x="-4" y="-10" width="${(scalePx + scaleBoxExtraW).toFixed(0)}" height="18" fill="${PAPER}" opacity="0.96" stroke="${RULE}" stroke-width="0.55" />
      <line x1="2" y1="0" x2="${(2 + scalePx).toFixed(1)}" y2="0" stroke="${INK_NAVY}" stroke-width="1.4" />
      <line x1="2" y1="-3" x2="2" y2="3" stroke="${INK_NAVY}" stroke-width="0.95" />
      <line x1="${(2 + scalePx).toFixed(1)}" y1="-3" x2="${(2 + scalePx).toFixed(1)}" y2="3" stroke="${INK_NAVY}" stroke-width="0.95" />
      <text x="${(7 + scalePx).toFixed(1)}" y="2.2" font-family="${SERIF_FONT}" font-size="${scaleFontSize}" font-weight="600" fill="${INK_DARK}">${scaleMiles} mi</text>
    </g>
    <!-- Neutral chronological era legend & hub key (1:1 print scale, >= 6.0 pt) -->
    ${footerLegendMarkup}
  </svg>`;

  return {
    svg,
    stopCount: totalPlotted,
    geolocatedPlaceCount: stops.length,
    segmentCount: segments.length,
    stopNumberByPlaceId,
    stopColorByPlaceId,
  };
}

/**
 * Renders a museum-grade Tri-Viewport Offline Archival Migration Atlas SVG
 * authored in exact 1:1 print-point scale across both Landscape and Portrait trims:
 * - Landscape (`668x418`), Portrait Quarto (`496x536`), and Portrait Trade 6x9 (`328x420`).
 * - Smooth archival-grade coastlines for North America, Great Lakes (Michigan mitten,
 *   Saginaw Bay, Traverse Bay, Straits of Mackinac), Continental Western & Central Europe
 *   (Channel coast, Belgium, Zeeland/Rhine-Meuse delta, Holland/Texel, IJsselmeer,
 *   Friesland/Groningen, German Bight, Jutland neck, Baltic coast), and Nordic/British Isles.
 * - Excludes generic state/country centroids and sub-municipal street/site pins so every
 *   hub 1..N represents a concrete historical settlement, parish, township, or county.
 * - Smart Lower Michigan Detail Inset gated on >= 5 Lower Peninsula hubs AND >= 2 non-Lower-Michigan
 *   North American hubs (keeping Upper Peninsula hubs grouped on `mainBox`), with dynamic cluster-fitted
 *   bounds, 3-layer collision-free stop rendering (`leaders -> pills/labels -> medallions`), and
 *   consolidated transatlantic arrival gateways.
 * - Stacked Upper North America + Lower Detail Deck on Portrait trims (`avoidInsets = []`),
 *   optical glyph compensation on compact 9x7 Landscape, and 2-row collision-free footer legend
 *   on Trade 6x9 (every stroke >= 0.55 pt, glyph >= 6.0 pt).
 */
export function renderBookMigrationAtlasSvg(
  archive: RedactedBookArchive,
  scopedPeople: readonly Person[],
  siteConfig: KinloomSiteConfig,
  options?: { readonly trimPreset?: BookTrimPresetId | undefined }
): MigrationAtlasPlateResult {
  const prepared = prepareBookMigrationAtlasData(archive, scopedPeople, siteConfig);
  return renderPreparedBookMigrationAtlasSvg(prepared, options);
}

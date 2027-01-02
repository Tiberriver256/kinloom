import type { Place } from '../schemas/entities.js';
import { buildThemeBranchMap, getArchivalWallPrintPaletteTheme, type PrintPaletteTheme } from './palettes.js';
import {
  computeCenturySpans,
  esc,
  formatYearSpan,
  PRINT_MONO_FONT,
  PRINT_SERIF_FONT,
  type RectBox,
  rectsOverlap,
  renderBuiltWithKinloomBadge,
  renderEmptyArchivePlate,
  shortName,
  shortTitle,
  TNUM_ATTR,
} from './svgHelpers.js';
import type { PreparedPrintArchive, PrintPerson, PrintPlaceBand } from './types.js';

interface BandSegmentItem {
  readonly personId: string;
  readonly person: PrintPerson;
  readonly segIndex: number;
  readonly isSig: boolean;
  readonly isHero: boolean;
  readonly hasPortrait: boolean;
  readonly dispName: string;
  readonly startYear: number;
  readonly endYear: number;
  readonly x1: number;
  readonly x2: number;
  readonly occLeft: number;
  readonly occRight: number;
  lane: number;
  y: number;
}

interface BandFrame extends PrintPlaceBand {
  readonly items: readonly BandSegmentItem[];
  readonly laneCount: number;
  readonly peopleCount: number;
  readonly yTop: number;
  readonly yBottom: number;
}

type LatLng = readonly [number, number];

const LANDMASS_POLYGONS: readonly (readonly LatLng[])[] = [
  [
    [49.0, -125.0],
    [49.0, -95.0],
    [48.5, -89.0],
    [46.5, -84.5],
    [45.5, -82.5],
    [43.0, -82.4],
    [42.2, -80.5],
    [43.3, -79.0],
    [44.2, -76.2],
    [45.2, -74.8],
    [45.4, -71.0],
    [47.3, -68.2],
    [44.8, -66.9],
    [43.0, -70.6],
    [42.3, -70.9],
    [41.7, -70.0],
    [41.3, -71.5],
    [40.6, -73.9],
    [40.4, -74.0],
    [39.0, -74.9],
    [38.5, -75.0],
    [37.0, -76.0],
    [35.2, -75.5],
    [33.8, -78.0],
    [32.0, -80.8],
    [30.5, -81.4],
    [25.2, -80.2],
    [25.5, -81.4],
    [29.8, -84.0],
    [30.2, -88.0],
    [29.2, -89.2],
    [29.7, -94.8],
    [26.0, -97.2],
    [29.0, -103.0],
    [31.7, -106.5],
    [32.5, -117.1],
    [37.8, -122.5],
    [42.0, -124.4],
    [48.4, -124.7],
  ],
  [
    [58.6, -5.0],
    [57.7, -1.8],
    [55.9, -2.1],
    [54.5, -0.6],
    [53.0, 0.4],
    [52.7, 1.7],
    [51.3, 1.4],
    [50.1, -5.5],
    [51.5, -5.0],
    [53.4, -3.2],
    [55.0, -5.1],
    [57.5, -5.8],
  ],
  [
    [55.3, -7.3],
    [54.6, -5.5],
    [53.3, -6.1],
    [52.2, -6.4],
    [51.5, -9.8],
    [53.2, -9.8],
    [54.3, -8.5],
  ],
  [
    [54.0, 8.5],
    [54.5, 13.5],
    [54.0, 20.0],
    [49.0, 22.0],
    [45.0, 19.0],
    [44.5, 13.5],
    [40.0, 18.0],
    [38.0, 15.6],
    [44.4, 8.9],
    [43.3, 5.4],
    [42.4, 3.1],
    [36.5, -5.3],
    [37.0, -8.9],
    [43.4, -9.2],
    [43.4, -1.8],
    [48.4, -4.6],
    [51.0, 2.0],
    [53.2, 5.0],
  ],
];

const WATER_POLYGONS: readonly (readonly LatLng[])[] = [
  [
    [45.8, -86.9],
    [44.8, -86.2],
    [43.5, -86.5],
    [41.8, -86.7],
    [41.7, -87.5],
    [43.0, -87.8],
    [44.6, -87.4],
    [45.8, -86.9],
  ],
  [
    [46.0, -83.8],
    [45.5, -81.5],
    [44.0, -81.7],
    [43.0, -82.4],
    [44.2, -83.5],
    [45.7, -84.6],
  ],
  [
    [41.7, -83.4],
    [42.2, -82.0],
    [42.8, -79.0],
    [42.4, -79.4],
    [41.5, -81.7],
    [41.5, -82.9],
  ],
  [
    [43.3, -79.2],
    [43.9, -77.6],
    [44.1, -76.3],
    [43.5, -76.2],
  ],
];

const RIVER_POLYLINES: readonly (readonly LatLng[])[] = [
  [
    [47.2, -94.6],
    [44.9, -93.1],
    [43.5, -91.2],
    [41.5, -90.6],
    [40.0, -91.4],
    [38.6, -90.2],
    [37.0, -89.2],
    [35.1, -90.1],
    [32.3, -90.9],
    [29.9, -90.1],
  ],
  [
    [40.4, -80.0],
    [39.1, -82.0],
    [39.1, -84.5],
    [38.3, -85.8],
    [37.9, -87.5],
    [37.0, -89.1],
  ],
];

const STATE_BORDER_LINES: readonly (readonly LatLng[])[] = [
  [
    [43.5, -96.5],
    [43.5, -91.2],
  ],
  [
    [40.6, -95.8],
    [40.6, -91.4],
  ],
  [
    [42.5, -90.6],
    [42.5, -87.8],
  ],
  [
    [41.8, -87.5],
    [38.0, -87.5],
  ],
  [
    [41.7, -84.8],
    [39.1, -84.8],
  ],
  [
    [42.0, -80.5],
    [39.7, -80.5],
  ],
  [
    [42.0, -80.5],
    [42.0, -75.0],
  ],
  [
    [39.7, -80.5],
    [39.7, -75.6],
  ],
  [
    [39.4, -77.7],
    [38.9, -77.0],
    [38.0, -76.3],
  ],
  [
    [36.6, -89.2],
    [36.6, -83.7],
    [36.5, -75.8],
  ],
  [
    [42.7, -73.3],
    [42.7, -71.0],
  ],
  [
    [42.0, -73.5],
    [42.0, -71.8],
  ],
  [
    [45.0, -73.3],
    [42.7, -73.3],
  ],
  [
    [45.0, -71.5],
    [42.7, -72.5],
  ],
];

function formatCoordinateGraticule(deg: number, isLat: boolean): string {
  const abs = Math.abs(deg);
  const whole = Math.floor(abs);
  const mins = Math.round((abs - whole) * 60);
  const hemi = isLat ? (deg >= 0 ? 'N' : 'S') : deg >= 0 ? 'E' : 'W';
  return `${whole}°${String(mins).padStart(2, '0')}'${hemi}`;
}

function formatFocalKeyLabel(person: PrintPerson, maxTotal = 31): string {
  const budget = Math.max(10, maxTotal - person.lifespanLabel.length - 3);
  return `${shortName(person.fullName, budget)} (${person.lifespanLabel})`;
}

function buildDynamicCorridorMapSvg(
  archive: PreparedPrintArchive,
  mapBox: { readonly x: number; readonly y: number; readonly w: number; readonly h: number },
  bandFrames: readonly BandFrame[],
  theme: PrintPaletteTheme
): { readonly mapSvg: string; readonly leadersSvg: string } {
  const { x: mx, y: my, w: mw, h: mh } = mapBox;
  const geoPlaces: Place[] = [...archive.placesById.values()].filter(
    (pl) => Number.isFinite(pl.lat) && Number.isFinite(pl.lng) && (pl.lat !== 0 || pl.lng !== 0)
  );

  if (geoPlaces.length === 0) {
    return {
      mapSvg: `
        <g>
          <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="${theme.panelBg}" stroke="${theme.ruleMuted}" stroke-width="1.4" />
          <text x="${(mx + mw / 2).toFixed(1)}" y="${(my + mh / 2 - 8).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18" font-weight="600" fill="${theme.ink}">Geographic Corridor Atlas</text>
          <text x="${(mx + mw / 2).toFixed(1)}" y="${(my + mh / 2 + 18).toFixed(1)}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${theme.inkMuted}">Add coordinates to places to plot migration arcs</text>
        </g>
      `,
      leadersSvg: '',
    };
  }

  const sortedLngs = geoPlaces.map((p) => p.lng).sort((a, b) => a - b);
  const medLng = sortedLngs[Math.floor(sortedLngs.length / 2)] as number;
  const primaryPlaces = geoPlaces.filter((p) => Math.abs(p.lng - medLng) <= 28);
  const distantPlaces = geoPlaces.filter((p) => Math.abs(p.lng - medLng) > 28);
  const mainPlaces = primaryPlaces;

  const lats = mainPlaces.map((p) => p.lat);
  const lngs = mainPlaces.map((p) => p.lng);
  const rawLatMin = Math.min(...lats);
  const rawLatMax = Math.max(...lats);
  const rawLngMin = Math.min(...lngs);
  const rawLngMax = Math.max(...lngs);

  const padLat = Math.max(2.0, (rawLatMax - rawLatMin) * 0.28);
  const padLng = Math.max(2.6, (rawLngMax - rawLngMin) * 0.16);
  const latMin = rawLatMin - padLat * (distantPlaces.length > 0 ? 1.35 : 1.0);
  const latMax = rawLatMax + padLat * 0.9;
  const lngMin = rawLngMin - padLng;
  const lngMax = rawLngMax + padLng;
  const spanLat = Math.max(4, latMax - latMin);
  const spanLng = Math.max(6, lngMax - lngMin);

  const proj = (lat: number, lng: number): readonly [number, number] => [
    mx + ((lng - lngMin) / spanLng) * mw,
    my + ((latMax - lat) / spanLat) * mh,
  ];

  const toPath = (pts: readonly LatLng[], close = false, projFn = proj): string => {
    let out = '';
    for (let i = 0; i < pts.length; i += 1) {
      const pt = pts[i] as LatLng;
      const [px, py] = projFn(pt[0], pt[1]);
      out += `${i === 0 ? 'M' : ' L'}${px.toFixed(1)},${py.toFixed(1)}`;
    }
    return close ? `${out} Z` : out;
  };

  const graticule: string[] = [];
  const graticuleLabels: string[] = [];
  const insetW = 136;
  const insetH = 96;
  const insetX = mx + mw - insetW - 7;
  const insetY = my + mh - insetH - 7;
  const mapOccupied: RectBox[] = [{ left: mx + 4, right: mx + 52, top: my + 4, bottom: my + 54 }];
  if (distantPlaces.length > 0) {
    mapOccupied.push({
      left: insetX - 4,
      right: insetX + insetW + 4,
      top: insetY - 4,
      bottom: insetY + insetH + 4,
    });
  }

  const latStep = spanLat > 16 ? 4 : 2;
  const lngStep = spanLng > 20 ? 4 : 2;
  let latLabeled = 0;
  for (let lat = Math.ceil(latMin / latStep) * latStep; lat <= latMax; lat += latStep) {
    const [, py] = proj(lat, lngMin);
    graticule.push(
      `<line x1="${mx}" y1="${py.toFixed(1)}" x2="${mx + mw}" y2="${py.toFixed(1)}" stroke="${theme.ruleMuted}" stroke-width="0.6" stroke-dasharray="2,4" opacity="0.55" />`
    );
    if (latLabeled < 2 && py > my + 66 && py < my + mh - 20) {
      const coordLbl = formatCoordinateGraticule(lat, true);
      const box: RectBox = { left: mx + 4, right: mx + 48, top: py - 10, bottom: py + 2 };
      if (!mapOccupied.some((r) => rectsOverlap(box, r, 3))) {
        mapOccupied.push(box);
        latLabeled += 1;
        graticuleLabels.push(
          `<text x="${mx + 6}" y="${(py - 2.5).toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="7.4" fill="${theme.inkMuted}" opacity="0.88" paint-order="stroke fill" stroke="${theme.mapWaterBg}" stroke-width="2.2" ${TNUM_ATTR}>${esc(coordLbl)}</text>`
        );
      }
    }
  }
  let lngLabeled = 0;
  for (let lng = Math.ceil(lngMin / lngStep) * lngStep; lng <= lngMax; lng += lngStep) {
    const [px] = proj(latMin, lng);
    graticule.push(
      `<line x1="${px.toFixed(1)}" y1="${my}" x2="${px.toFixed(1)}" y2="${my + mh}" stroke="${theme.ruleMuted}" stroke-width="0.6" stroke-dasharray="2,4" opacity="0.55" />`
    );
    if (lngLabeled < 2 && px > mx + 68 && px < mx + mw - 38) {
      const coordLbl = formatCoordinateGraticule(lng, false);
      const box: RectBox = { left: px - 22, right: px + 22, top: my + 4, bottom: my + 16 };
      if (!mapOccupied.some((r) => rectsOverlap(box, r, 3))) {
        mapOccupied.push(box);
        lngLabeled += 1;
        graticuleLabels.push(
          `<text x="${px.toFixed(1)}" y="${my + 12}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="7.4" fill="${theme.inkMuted}" opacity="0.88" paint-order="stroke fill" stroke="${theme.mapWaterBg}" stroke-width="2.2" ${TNUM_ATTR}>${esc(coordLbl)}</text>`
        );
      }
    }
  }

  const landSvg = LANDMASS_POLYGONS.map(
    (poly) =>
      `<path d="${toPath(poly, true)}" fill="${theme.mapLandFill}" stroke="${theme.mapLandStroke}" stroke-width="1.15" />`
  ).join('\n');
  const lakesSvg = WATER_POLYGONS.map(
    (poly) =>
      `<path d="${toPath(poly, true)}" fill="${theme.mapLakeFill}" stroke="${theme.mapLakeStroke}" stroke-width="0.85" />`
  ).join('\n');
  const riversSvg = RIVER_POLYLINES.map(
    (line) =>
      `<path d="${toPath(line, false)}" fill="none" stroke="${theme.mapRiverStroke}" stroke-width="1.25" opacity="0.78" />`
  ).join('\n');
  const bordersSvg = STATE_BORDER_LINES.map(
    (line) =>
      `<path d="${toPath(line, false)}" fill="none" stroke="${theme.mapBorderStroke}" stroke-width="0.75" opacity="0.82" />`
  ).join('\n');

  const bandById = new Map(bandFrames.map((bf) => [bf.id, bf]));
  const hopMap = new Map<
    string,
    { readonly b1: BandFrame; readonly b2: BandFrame; hero: boolean; count: number }
  >();
  for (const tr of archive.trajectories.values()) {
    const isHero = tr.person.isFocal || tr.person.isFocalSpouse;
    for (let i = 1; i < tr.segments.length; i += 1) {
      const prevSeg = tr.segments[i - 1] as (typeof tr.segments)[number];
      const curSeg = tr.segments[i] as (typeof tr.segments)[number];
      const b1 = bandById.get(prevSeg.bandId);
      const b2 = bandById.get(curSeg.bandId);
      if (!b1?.centroid || !b2?.centroid) continue;
      const key = `${prevSeg.bandId}->${curSeg.bandId}`;
      const existing = hopMap.get(key);
      if (existing) {
        existing.count += 1;
        if (isHero) existing.hero = true;
      } else {
        hopMap.set(key, { b1, b2, hero: isHero, count: 1 });
      }
    }
  }

  const hopsSvg: string[] = [];
  for (const hop of hopMap.values()) {
    const c1 = hop.b1.centroid as { readonly lat: number; readonly lng: number };
    const c2 = hop.b2.centroid as { readonly lat: number; readonly lng: number };
    const [x1, y1] = proj(c1.lat, c1.lng);
    const [x2, y2] = proj(c2.lat, c2.lng);
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dist = Math.hypot(dx, dy);
    if (dist < 4) continue;
    const lift = Math.min(28, Math.max(10, dist * 0.22));
    const cx = (x1 + x2) / 2 - (dy / dist) * lift * 0.35;
    const cy = (y1 + y2) / 2 - lift;
    const color = hop.hero ? theme.rubric : theme.gold;
    const sw = hop.hero ? 2.4 : Math.min(2.0, 1.25 + hop.count * 0.12);
    const dash = hop.hero ? '' : 'stroke-dasharray="3.5,2.5"';
    hopsSvg.push(
      `<path d="M${x1.toFixed(1)},${y1.toFixed(1)} Q${cx.toFixed(1)},${cy.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}" fill="none" stroke="${color}" stroke-width="${sw.toFixed(1)}" ${dash} opacity="${hop.hero ? 0.92 : 0.76}" />`
    );
  }

  const specificMainPlaces = mainPlaces.filter(
    (pl) => pl.place_type !== 'country' && pl.place_type !== 'state'
  );
  const pinsSvg = specificMainPlaces.slice(0, 60).map((pl) => {
    const [px, py] = proj(pl.lat, pl.lng);
    return `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="2.4" fill="${theme.inkMuted}" stroke="${theme.plotBg}" stroke-width="0.8" opacity="0.85" />`;
  });

  let insetSvg = '';
  if (distantPlaces.length > 0) {
    const dLats = distantPlaces.map((p) => p.lat);
    const dLngs = distantPlaces.map((p) => p.lng);
    const dLatMin = Math.min(...dLats) - 2.2;
    const dLatMax = Math.max(...dLats) + 2.6;
    const dLngMin = Math.min(...dLngs) - 3.6;
    const dLngMax = Math.max(...dLngs) + 3.6;
    const insetProj = (lat: number, lng: number): readonly [number, number] => [
      insetX + 8 + ((lng - dLngMin) / Math.max(0.5, dLngMax - dLngMin)) * (insetW - 16),
      insetY + 20 + ((dLatMax - lat) / Math.max(0.5, dLatMax - dLatMin)) * (insetH - 36),
    ];

    const insetLand = LANDMASS_POLYGONS.map(
      (poly) =>
        `<path d="${toPath(poly, true, insetProj)}" fill="${theme.mapInsetLandFill}" stroke="${theme.mapLandStroke}" stroke-width="0.85" />`
    ).join('\n');

    const nonCountryDistant = distantPlaces.filter((pl) => pl.place_type !== 'country');
    const displayDistant: Place[] = [];
    for (const pl of nonCountryDistant) {
      if (displayDistant.length >= 2) break;
      if (displayDistant.every((prev) => Math.hypot(prev.lat - pl.lat, prev.lng - pl.lng) > 2.0)) {
        displayDistant.push(pl);
      }
    }

    const insetDots = displayDistant.map((pl, idx) => {
      const [px, py] = insetProj(pl.lat, pl.lng);
      const labelY = Math.min(insetY + insetH - 7, Math.max(insetY + 28, py + 13));
      const cleanName = pl.name.replace(/\s*\([^)]*\)/g, '').replace(/^County\s+/i, '');
      return `
        <circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="3.1" fill="${idx === 0 ? theme.ink : theme.gold}" stroke="${theme.plotBg}" stroke-width="1" />
        <text x="${Math.max(insetX + 26, Math.min(insetX + insetW - 26, px)).toFixed(1)}" y="${labelY.toFixed(1)}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="7.8" font-weight="600" fill="${theme.ink}" stroke="${theme.mapWaterBg}" stroke-width="2" paint-order="stroke fill">${esc(shortTitle(cleanName, 12))}</text>
      `;
    });

    insetSvg = `
      <g>
        <clipPath id="p5InsetClip"><rect x="${insetX}" y="${insetY}" width="${insetW}" height="${insetH}" rx="3" /></clipPath>
        <rect x="${insetX}" y="${insetY}" width="${insetW}" height="${insetH}" rx="3" fill="${theme.mapWaterBg}" stroke="${theme.mapLandStroke}" stroke-width="1" />
        <g clip-path="url(#p5InsetClip)">
          ${insetLand}
          ${insetDots.join('\n')}
        </g>
        <rect x="${insetX}" y="${insetY}" width="${insetW}" height="16" rx="2" fill="${theme.panelBg}" fill-opacity="0.94" />
        <text x="${insetX + 7}" y="${insetY + 11.5}" font-family="${PRINT_MONO_FONT}" font-size="8.2" font-weight="600" fill="${theme.inkSecondary}" letter-spacing="0.8">ORIGIN INSET</text>
        <rect x="${insetX}" y="${insetY}" width="${insetW}" height="${insetH}" rx="3" fill="none" stroke="${theme.ruleMuted}" stroke-width="1" />
      </g>
    `;
  }

  // Non-overlapping band centroid dots & crisp map labels (with extended leader-line callouts for tight clusters)
  const labelsSvgParts: string[] = [];
  const mapDotBoxes: Array<RectBox & { readonly bandId: string }> = [];
  for (const bf of bandFrames) {
    if (!bf.centroid) continue;
    const [px, py] = proj(bf.centroid.lat, bf.centroid.lng);
    if (px < mx + 4 || px > mx + mw - 4 || py < my + 4 || py > my + mh - 4) continue;
    const isRubricAccent = bf.accent === theme.rubric || bf.accent === '#7F231B';
    mapDotBoxes.push({ bandId: bf.id, left: px - 5, right: px + 5, top: py - 5, bottom: py + 5 });
    labelsSvgParts.push(
      `<circle cx="${px.toFixed(1)}" cy="${py.toFixed(1)}" r="${isRubricAccent ? 4.8 : 4.0}" fill="${bf.accent}" stroke="${theme.plotBg}" stroke-width="1.35" />`
    );
  }

  for (const bf of bandFrames) {
    if (!bf.centroid) continue;
    const [px, py] = proj(bf.centroid.lat, bf.centroid.lng);
    if (px < mx + 4 || px > mx + mw - 4 || py < my + 4 || py > my + mh - 4) continue;
    const isRubricAccent = bf.accent === theme.rubric || bf.accent === '#7F231B';

    const primaryWord = (bf.title.split('&')[0] as string)
      .trim()
      .replace(/^Washington,?\s*D\.C\.$/i, 'WASH. D.C.');
    const shortLbl = shortTitle(primaryWord, 12);
    const labelText = `${bf.roman}·${shortLbl}`;
    const lw = labelText.length * 5.8 + 8;
    const lh = 12.5;

    const closeOffsets: Array<readonly [number, number, 'start' | 'end' | 'middle', boolean]> = [
      [8.5, 3.5, 'start', false],
      [-8.5, 3.5, 'end', false],
      [0, -10.5, 'middle', false],
      [0, 16.5, 'middle', false],
      [8.5, -9.5, 'start', false],
      [-8.5, -9.5, 'end', false],
      [8.5, 15.5, 'start', false],
      [-8.5, 15.5, 'end', false],
    ];

    const extendedOffsets: Array<readonly [number, number, 'start' | 'end' | 'middle', boolean]> = [];
    for (const rad of [24, 34, 46, 58, 72]) {
      extendedOffsets.push(
        [rad, 3.5, 'start', true],
        [-rad, 3.5, 'end', true],
        [0, -rad, 'middle', true],
        [0, rad + 6, 'middle', true],
        [rad * 0.78, -rad * 0.72, 'start', true],
        [-rad * 0.78, -rad * 0.72, 'end', true],
        [rad * 0.78, rad * 0.78, 'start', true],
        [-rad * 0.78, rad * 0.78, 'end', true]
      );
    }

    const labelHaloFill = theme.dark ? theme.mapLandFill : '#F8F3E8';
    const labelFill = isRubricAccent ? theme.rubric : theme.ink;

    for (const [dx, dy, anchor, needsLeader] of [...closeOffsets, ...extendedOffsets]) {
      const tx = px + dx;
      const ty = py + dy;
      const left = anchor === 'start' ? tx : anchor === 'end' ? tx - lw : tx - lw / 2;
      const right = left + lw;
      const top = ty - lh + 2;
      const bottom = ty + 2;
      if (left < mx + 6 || right > mx + mw - 6 || top < my + 6 || bottom > my + mh - 6) continue;
      const box: RectBox = { left, right, top, bottom };
      const padReq = needsLeader ? 3.0 : 4.2;
      const hitsLabel = mapOccupied.some((r) => rectsOverlap(box, r, padReq));
      const hitsOtherDot = mapDotBoxes.some((d) => d.bandId !== bf.id && rectsOverlap(box, d, 2));
      if (!hitsLabel && !hitsOtherDot) {
        mapOccupied.push(box);
        if (needsLeader) {
          const nearX = Math.max(left, Math.min(right, px));
          const nearY = Math.max(top, Math.min(bottom, py));
          labelsSvgParts.push(
            `<line x1="${px.toFixed(1)}" y1="${py.toFixed(1)}" x2="${nearX.toFixed(1)}" y2="${nearY.toFixed(1)}" stroke="${bf.accent}" stroke-width="0.9" stroke-dasharray="2,2" opacity="0.72" />`
          );
        }
        labelsSvgParts.push(
          `<text x="${tx.toFixed(1)}" y="${ty.toFixed(1)}" text-anchor="${anchor}" font-family="${PRINT_MONO_FONT}" font-size="9.2" font-weight="600" fill="${labelFill}" stroke="${labelHaloFill}" stroke-width="2.8" paint-order="stroke fill" stroke-linejoin="round">${esc(labelText)}</text>`
        );
        break;
      }
    }
  }

  const compX = mx + 26;
  const compY = my + 28;
  const compassSvg = `
    <g transform="translate(${compX}, ${compY})" opacity="0.88">
      <circle cx="0" cy="0" r="14" fill="${theme.cardBg}" fill-opacity="0.86" stroke="${theme.ruleMuted}" stroke-width="0.9" />
      <polygon points="0,-12 3.2,0 0,-2.5" fill="${theme.rubric}" />
      <polygon points="0,-12 -3.2,0 0,-2.5" fill="${theme.ink}" />
      <polygon points="0,12 3.2,0 -3.2,0" fill="${theme.ruleMuted}" />
      <line x1="-11" y1="0" x2="11" y2="0" stroke="${theme.ruleMuted}" stroke-width="0.8" />
      <text x="0" y="-14.5" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="7.5" font-weight="600" fill="${theme.ink}">N</text>
    </g>
  `;

  const mappedBands = bandFrames.filter(
    (bf): bf is BandFrame & { readonly centroid: { readonly lat: number; readonly lng: number } } =>
      bf.centroid !== null
  );
  const trackDenom = Math.max(1, mappedBands.length - 1);
  const leadersSvg = mappedBands
    .map((bf, idx) => {
      const [, rawY] = proj(bf.centroid.lat, bf.centroid.lng);
      const edgeX = mx + mw;
      const cy = Math.max(my + 10, Math.min(my + mh - 10, rawY));
      const targetX = edgeX + 18;
      const targetY = (bf.yTop + bf.yBottom) / 2;
      const gutterX = edgeX + 3.2 + (idx / trackDenom) * 11.6;
      const dy = targetY - cy;
      const r = Math.min(4.0, Math.abs(dy) / 2) * Math.sign(dy);
      const absR = Math.abs(r);
      return `<path d="M${edgeX.toFixed(1)},${cy.toFixed(1)} L${(gutterX - absR).toFixed(1)},${cy.toFixed(1)} Q${gutterX.toFixed(1)},${cy.toFixed(1)} ${gutterX.toFixed(1)},${(cy + r).toFixed(1)} L${gutterX.toFixed(1)},${(targetY - r).toFixed(1)} Q${gutterX.toFixed(1)},${targetY.toFixed(1)} ${(gutterX + absR).toFixed(1)},${targetY.toFixed(1)} L${targetX.toFixed(1)},${targetY.toFixed(1)}" fill="none" stroke="${bf.accent}" stroke-width="1.05" stroke-dasharray="3,3" opacity="0.58" />`;
    })
    .join('\n');

  return {
    mapSvg: `
      <g>
        <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="${theme.mapWaterBg}" stroke="${theme.ruleMuted}" stroke-width="1.4" />
        <clipPath id="p5MapClip"><rect x="${mx}" y="${my}" width="${mw}" height="${mh}" /></clipPath>
        <g clip-path="url(#p5MapClip)">
          ${graticule.join('\n')}
          ${landSvg}
          ${lakesSvg}
          ${riversSvg}
          ${bordersSvg}
          ${graticuleLabels.join('\n')}
          ${hopsSvg.join('\n')}
          ${pinsSvg.join('\n')}
          ${labelsSvgParts.join('\n')}
          ${insetSvg}
          ${compassSvg}
        </g>
        <rect x="${mx}" y="${my}" width="${mw}" height="${mh}" fill="none" stroke="${theme.ruleMuted}" stroke-width="1.4" />
      </g>
    `,
    leadersSvg,
  };
}

interface EraBandSpec {
  readonly start: number;
  readonly end: number;
  readonly label: string;
  readonly fill: string;
  readonly opacity: number;
  readonly rubricated: boolean;
}

function buildDynamicEraBands(
  archive: PreparedPrintArchive,
  theme: PrintPaletteTheme
): readonly EraBandSpec[] {
  const { yearMin, yearMax } = archive;
  const span = Math.max(20, yearMax - yearMin);

  const emphasisYears = archive.milestoneEvents
    .filter((e) => e.emphasis && e.year >= yearMin + 10 && e.year <= yearMax - 10)
    .map((e) => e.year)
    .sort((a, b) => a - b);

  let peakStart: number | null = null;
  let peakEnd: number | null = null;
  if (emphasisYears.length >= 2) {
    let bestCount = 0;
    for (let i = 0; i < emphasisYears.length; i += 1) {
      const y0 = emphasisYears[i] as number;
      let j = i;
      while (j + 1 < emphasisYears.length && (emphasisYears[j + 1] as number) - y0 <= 12) {
        j += 1;
      }
      const count = j - i + 1;
      if (count >= 2 && count >= bestCount) {
        bestCount = count;
        peakStart = y0;
        peakEnd = Math.max(y0 + 4, emphasisYears[j] as number);
      }
    }
  }

  const oddFill = theme.eraOdd;
  const evenFill = theme.eraEven;
  const peakFill = theme.dark ? theme.rubricFill : '#C97A6B';

  const eras: EraBandSpec[] = [];
  if (peakStart !== null && peakEnd !== null && span >= 80) {
    const midEarly = Math.round((yearMin + peakStart) / 2 / 10) * 10;
    if (midEarly - yearMin >= 45 && peakStart - midEarly >= 45) {
      eras.push({
        start: yearMin,
        end: midEarly,
        label: `FOUNDING ERA · ${yearMin}–${midEarly}`,
        fill: oddFill,
        opacity: 0.34,
        rubricated: false,
      });
      eras.push({
        start: midEarly,
        end: peakStart,
        label: `MIGRATION & FRONTIER · ${midEarly}–${peakStart}`,
        fill: evenFill,
        opacity: 0.36,
        rubricated: false,
      });
    } else {
      eras.push({
        start: yearMin,
        end: peakStart,
        label: `EARLY ARCHIVE · ${yearMin}–${peakStart}`,
        fill: oddFill,
        opacity: 0.34,
        rubricated: false,
      });
    }

    eras.push({
      start: peakStart,
      end: peakEnd,
      label: peakEnd - peakStart >= 12 ? `FOCAL EPOCH · ${peakStart}–${peakEnd}` : `${peakStart}–${peakEnd}`,
      fill: peakFill,
      opacity: 0.16,
      rubricated: true,
    });

    const postSpan = yearMax - peakEnd;
    const centurySplit = Math.ceil(peakEnd / 50) * 50;
    if (postSpan >= 70 && centurySplit - peakEnd >= 25 && yearMax - centurySplit >= 35) {
      eras.push({
        start: peakEnd,
        end: centurySplit,
        label: `LATE ERA · ${peakEnd}–${centurySplit}`,
        fill: evenFill,
        opacity: 0.36,
        rubricated: false,
      });
      eras.push({
        start: centurySplit,
        end: yearMax,
        label: `MODERN ERA · ${centurySplit}–${yearMax}`,
        fill: oddFill,
        opacity: 0.26,
        rubricated: false,
      });
    } else if (yearMax > peakEnd) {
      eras.push({
        start: peakEnd,
        end: yearMax,
        label: `LATER GENERATIONS · ${peakEnd}–${yearMax}`,
        fill: evenFill,
        opacity: 0.34,
        rubricated: false,
      });
    }
    return eras;
  }

  const step = Math.max(10, Math.round(span / 3 / 10) * 10);
  const b1 = Math.min(yearMax, yearMin + step);
  const b2 = Math.min(yearMax, yearMin + step * 2);
  eras.push({
    start: yearMin,
    end: b1,
    label: `EARLY ERA · ${yearMin}–${b1}`,
    fill: oddFill,
    opacity: 0.34,
    rubricated: false,
  });
  if (b2 > b1) {
    eras.push({
      start: b1,
      end: b2,
      label: `MIDDLE ERA · ${b1}–${b2}`,
      fill: evenFill,
      opacity: 0.36,
      rubricated: false,
    });
  }
  if (yearMax > b2) {
    eras.push({
      start: b2,
      end: yearMax,
      label: `LATER ERA · ${b2}–${yearMax}`,
      fill: oddFill,
      opacity: 0.28,
      rubricated: false,
    });
  }
  return eras;
}

const OVERFLOW_CLEARANCE_THRESHOLD = 1.2;
const OVERFLOW_CLEARANCE_SQ = OVERFLOW_CLEARANCE_THRESHOLD * OVERFLOW_CLEARANCE_THRESHOLD;

const LABEL_CELL_X = 64;
const LABEL_INV_CELL_X = 1 / LABEL_CELL_X;
const LABEL_GRID_COLS = 76;
const LABEL_GRID_MAX_COL = LABEL_GRID_COLS - 1;
const LABEL_CELL_Y = 20;
const LABEL_INV_CELL_Y = 1 / LABEL_CELL_Y;
const LABEL_GRID_ROWS = 152;
const LABEL_GRID_MAX_ROW = LABEL_GRID_ROWS - 1;
const LABEL_ROW_INITIAL_CAP = 16;
const LABEL_ROW_STRIDE = 6; // [left, right, top, bottom, personKey, prefixMaxRight]

interface LabelRow {
  count: number;
  cap: number;
  data: Float64Array;
  binEnd: Uint16Array | null;
  minTop: number;
  maxBottom: number;
}

class MinLaneTree {
  private cap = 8;
  private tree = new Float64Array(16).fill(Infinity);
  count = 0;

  private grow(): void {
    const oldCap = this.cap;
    const newCap = oldCap * 2;
    const next = new Float64Array(newCap * 2).fill(Infinity);
    for (let i = 0; i < this.count; i += 1) {
      next[newCap + i] = this.tree[oldCap + i] as number;
    }
    for (let i = newCap - 1; i >= 1; i -= 1) {
      const l = next[i * 2] as number;
      const r = next[i * 2 + 1] as number;
      next[i] = Math.min(l, r);
    }
    this.cap = newCap;
    this.tree = next;
  }

  findFirstAtMost(limit: number): number {
    const tree = this.tree;
    if ((tree[1] as number) > limit) {
      return -1;
    }
    let idx = 1;
    const cap = this.cap;
    while (idx < cap) {
      const left = idx * 2;
      idx = (tree[left] as number) <= limit ? left : left + 1;
    }
    return idx - cap;
  }

  set(lane: number, endX: number): void {
    if (lane >= this.cap) {
      this.grow();
    }
    if (lane >= this.count) {
      this.count = lane + 1;
    }
    const tree = this.tree;
    let idx = this.cap + lane;
    tree[idx] = endX;
    idx >>= 1;
    while (idx >= 1) {
      const l = tree[idx * 2] as number;
      const r = tree[idx * 2 + 1] as number;
      const m = Math.min(l, r);
      if (tree[idx] === m) {
        break;
      }
      tree[idx] = m;
      idx >>= 1;
    }
  }
}

class TapestryLabelGrid {
  private readonly rows = new Array<LabelRow | undefined>(LABEL_GRID_ROWS);
  private readonly personIdToKey = new Map<string, number>();
  private nextPersonKey = 1;
  private hasEntries = false;
  lastKillRight = -Infinity;
  lastKillLeft = Infinity;

  resolvePersonKey(personId: string): number {
    return this.personIdToKey.get(personId) ?? -1;
  }

  insert(rect: RectBox, personId?: string): void {
    this.insertCoords(rect.left, rect.right, rect.top, rect.bottom, personId);
  }

  insertCoords(left: number, right: number, top: number, bottom: number, personId?: string): void {
    this.hasEntries = true;
    let personKey = 0;
    if (personId) {
      let key = this.personIdToKey.get(personId);
      if (key === undefined) {
        key = this.nextPersonKey;
        this.nextPersonKey += 1;
        this.personIdToKey.set(personId, key);
      }
      personKey = key;
    }

    const bx = Math.max(0, Math.min(LABEL_GRID_MAX_COL, Math.floor(left * LABEL_INV_CELL_X)));
    const minCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(top * LABEL_INV_CELL_Y)));
    const maxCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(bottom * LABEL_INV_CELL_Y)));
    const rows = this.rows;

    for (let cy = minCy; cy <= maxCy; cy += 1) {
      let row = rows[cy];
      if (row === undefined) {
        row = {
          count: 0,
          cap: LABEL_ROW_INITIAL_CAP,
          data: new Float64Array(LABEL_ROW_INITIAL_CAP * LABEL_ROW_STRIDE),
          binEnd: null,
          minTop: top,
          maxBottom: bottom,
        };
        rows[cy] = row;
      }

      const count = row.count;
      if (count >= row.cap) {
        const nextCap = row.cap * 2;
        const nextData = new Float64Array(nextCap * LABEL_ROW_STRIDE);
        nextData.set(row.data);
        row.data = nextData;
        row.cap = nextCap;
        if (row.binEnd === null) {
          const newBinEnd = new Uint16Array(LABEL_GRID_COLS + 1);
          for (let j = 0; j < count; j += 1) {
            const jb = Math.max(
              0,
              Math.min(
                LABEL_GRID_MAX_COL,
                Math.floor((nextData[j * LABEL_ROW_STRIDE] as number) * LABEL_INV_CELL_X)
              )
            );
            newBinEnd[jb + 1] = (newBinEnd[jb + 1] as number) + 1;
          }
          let acc = 0;
          for (let b = 1; b <= LABEL_GRID_COLS; b += 1) {
            acc += newBinEnd[b] as number;
            newBinEnd[b] = acc;
          }
          row.binEnd = newBinEnd;
        }
      }

      const data = row.data;
      const binEnd = row.binEnd;

      let pos = count;
      if (count > 0 && left < (data[(count - 1) * LABEL_ROW_STRIDE] as number)) {
        let lo = binEnd !== null ? (binEnd[bx] as number) : 0;
        let hi = binEnd !== null ? (binEnd[bx + 1] as number) : count;
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if ((data[mid * LABEL_ROW_STRIDE] as number) <= left) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        pos = lo;
        data.copyWithin((pos + 1) * LABEL_ROW_STRIDE, pos * LABEL_ROW_STRIDE, count * LABEL_ROW_STRIDE);
      }

      const off = pos * LABEL_ROW_STRIDE;
      data[off] = left;
      data[off + 1] = right;
      data[off + 2] = top;
      data[off + 3] = bottom;
      data[off + 4] = personKey;

      const prevMax = pos > 0 ? (data[off - 1] as number) : -Infinity;
      const newMax = Math.max(right, prevMax);
      data[off + 5] = newMax;
      for (
        let kOff = off + LABEL_ROW_STRIDE + 5, endOff = count * LABEL_ROW_STRIDE + 5;
        kOff <= endOff;
        kOff += LABEL_ROW_STRIDE
      ) {
        if ((data[kOff] as number) >= newMax) {
          break;
        }
        data[kOff] = newMax;
      }

      if (binEnd !== null) {
        for (let b = bx + 1; b <= LABEL_GRID_COLS; b += 1) {
          binEnd[b] = (binEnd[b] as number) + 1;
        }
      }

      row.count = count + 1;
      row.minTop = Math.min(row.minTop, top);
      row.maxBottom = Math.max(row.maxBottom, bottom);
    }
  }

  firstBlockingRightInRows(
    qLeft: number,
    qRight: number,
    qTop: number,
    qBottom: number,
    minCy: number,
    maxCy: number,
    ignoreKey = -1
  ): number {
    if (!this.hasEntries) {
      return -Infinity;
    }
    const qBx = Math.max(0, Math.min(LABEL_GRID_MAX_COL, Math.floor(qRight * LABEL_INV_CELL_X)));
    const rows = this.rows;
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const row = rows[cy];
      if (row === undefined || qBottom < row.minTop || qTop > row.maxBottom) {
        continue;
      }
      const data = row.data;
      const binEnd = row.binEnd;
      let lo: number;
      let hi: number;
      if (binEnd !== null) {
        hi = binEnd[qBx + 1] as number;
        if (hi === 0 || (data[hi * LABEL_ROW_STRIDE - 1] as number) < qLeft) {
          continue;
        }
        lo = binEnd[qBx] as number;
      } else {
        hi = row.count;
        if ((data[hi * LABEL_ROW_STRIDE - 1] as number) < qLeft) {
          continue;
        }
        lo = 0;
      }
      let i: number;
      if (hi - lo <= 4) {
        i = hi - 1;
        while (i >= lo && (data[i * LABEL_ROW_STRIDE] as number) > qRight) {
          i -= 1;
        }
      } else {
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if ((data[mid * LABEL_ROW_STRIDE] as number) <= qRight) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        i = lo - 1;
      }
      for (
        let off = i * LABEL_ROW_STRIDE;
        off >= 0 && (data[off + 5] as number) >= qLeft;
        off -= LABEL_ROW_STRIDE
      ) {
        const rRight = data[off + 1] as number;
        if (
          rRight >= qLeft &&
          qBottom >= (data[off + 2] as number) &&
          qTop <= (data[off + 3] as number) &&
          !(ignoreKey > 0 && (data[off + 4] as number) === ignoreKey)
        ) {
          return rRight;
        }
      }
    }
    return -Infinity;
  }

  hasOverlapCoords(
    left: number,
    right: number,
    top: number,
    bottom: number,
    pad: number,
    ignoreKey = -1
  ): boolean {
    const qTop = top - pad;
    const qBottom = bottom + pad;
    const minCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qTop * LABEL_INV_CELL_Y)));
    const maxCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qBottom * LABEL_INV_CELL_Y)));
    return (
      this.firstBlockingRightInRows(left - pad, right + pad, qTop, qBottom, minCy, maxCy, ignoreKey) >
      -Infinity
    );
  }

  evalOverflowSeparationInRows(
    left: number,
    right: number,
    top: number,
    bottom: number,
    minCy: number,
    maxCy: number,
    ignoreKey: number,
    abortAtOrBelow: number,
    skipBound: number,
    skipDir: 0 | 1 | -1
  ): number {
    this.lastKillRight = -Infinity;
    this.lastKillLeft = Infinity;
    const qLeft = left - OVERFLOW_CLEARANCE_THRESHOLD;
    const qRight = right + OVERFLOW_CLEARANCE_THRESHOLD;
    const qTop = top - OVERFLOW_CLEARANCE_THRESHOLD;
    const qBottom = bottom + OVERFLOW_CLEARANCE_THRESHOLD;
    const qBx = Math.max(0, Math.min(LABEL_GRID_MAX_COL, Math.floor(qRight * LABEL_INV_CELL_X)));
    const rows = this.rows;

    let bestOverlap = Infinity;
    let minDistSq = Infinity;
    let bestDx = 0;
    let bestDy = 0;
    const hasAbort = abortAtOrBelow > -Infinity;
    const abortPosSq = abortAtOrBelow > 0 ? abortAtOrBelow * abortAtOrBelow : -1;
    const canSkip = skipDir !== 0 && skipBound > -Infinity;
    const reqSkipOv = Math.max(0, -skipBound);

    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const row = rows[cy];
      if (row === undefined || qBottom < row.minTop || qTop > row.maxBottom) {
        continue;
      }
      const data = row.data;
      const binEnd = row.binEnd;
      let lo: number;
      let hi: number;
      if (binEnd !== null) {
        hi = binEnd[qBx + 1] as number;
        if (hi === 0 || (data[hi * LABEL_ROW_STRIDE - 1] as number) < qLeft) {
          continue;
        }
        lo = binEnd[qBx] as number;
      } else {
        hi = row.count;
        if ((data[hi * LABEL_ROW_STRIDE - 1] as number) < qLeft) {
          continue;
        }
        lo = 0;
      }
      let i: number;
      if (hi - lo <= 4) {
        i = hi - 1;
        while (i >= lo && (data[i * LABEL_ROW_STRIDE] as number) > qRight) {
          i -= 1;
        }
      } else {
        while (lo < hi) {
          const mid = (lo + hi) >>> 1;
          if ((data[mid * LABEL_ROW_STRIDE] as number) <= qRight) {
            lo = mid + 1;
          } else {
            hi = mid;
          }
        }
        i = lo - 1;
      }

      for (
        let off = i * LABEL_ROW_STRIDE;
        off >= 0 && (data[off + 5] as number) >= qLeft;
        off -= LABEL_ROW_STRIDE
      ) {
        const rRight = data[off + 1] as number;
        if (rRight < qLeft) {
          continue;
        }
        const rTop = data[off + 2] as number;
        const rBottom = data[off + 3] as number;
        if (rBottom < qTop || rTop > qBottom) {
          continue;
        }
        if (ignoreKey > 0 && (data[off + 4] as number) === ignoreKey) {
          continue;
        }
        const rLeft = data[off] as number;
        const dx = Math.max(0, rLeft - right, left - rRight);
        const dy = Math.max(0, rTop - bottom, top - rBottom);
        if (dx === 0 && dy === 0) {
          const ovX = Math.min(right, rRight) - Math.max(left, rLeft);
          const ovY = Math.min(bottom, rBottom) - Math.max(top, rTop);
          const overlapSep = -Math.min(ovX, ovY);
          if (overlapSep < bestOverlap) {
            bestOverlap = overlapSep;
            if (hasAbort && bestOverlap <= abortAtOrBelow) {
              if (canSkip && ovY >= reqSkipOv && right - left >= reqSkipOv && rRight - rLeft >= reqSkipOv) {
                if (skipDir === 1 && right - rLeft >= reqSkipOv) {
                  this.lastKillRight = rRight - reqSkipOv;
                } else if (skipDir === -1 && rRight - left >= reqSkipOv) {
                  this.lastKillLeft = rLeft + reqSkipOv;
                }
              }
              return bestOverlap;
            }
          }
        } else if (bestOverlap > 0) {
          const dSq = dx * dx + dy * dy;
          if (dSq < minDistSq) {
            minDistSq = dSq;
            bestDx = dx;
            bestDy = dy;
            if (abortPosSq >= 0 && minDistSq <= abortPosSq) {
              return Math.hypot(bestDx, bestDy);
            }
          }
        }
      }
    }

    if (bestOverlap <= 0) {
      return bestOverlap;
    }
    if (minDistSq >= OVERFLOW_CLEARANCE_SQ) {
      return OVERFLOW_CLEARANCE_THRESHOLD;
    }
    return Math.hypot(bestDx, bestDy);
  }
}

function evalOverflowCell(
  grid: TapestryLabelGrid,
  ignoreKey: number,
  xScan: number,
  yScan: number,
  bTop: number,
  bBottom: number,
  minCy: number,
  maxCy: number,
  pillW: number,
  baseTextX: number,
  yDistPenalty: number,
  state: Float64Array,
  skipMinPenalty = -Infinity,
  skipDir: 0 | 1 | -1 = 0
): boolean {
  const bLeft = xScan - 4;
  const bRight = xScan + pillW + 4;
  const distPenalty = Math.abs(xScan - baseTextX) * 0.004 + yDistPenalty;
  const bestSep = state[0] as number;
  const abortAtOrBelow =
    bestSep > -Infinity
      ? Math.min(OVERFLOW_CLEARANCE_THRESHOLD - 1e-6, bestSep + distPenalty - 1e-6)
      : -Infinity;
  const skipBound =
    bestSep > -Infinity && skipDir !== 0
      ? Math.min(OVERFLOW_CLEARANCE_THRESHOLD - 1e-6, bestSep + skipMinPenalty - 1e-6)
      : -Infinity;
  const sep = grid.evalOverflowSeparationInRows(
    bLeft,
    bRight,
    bTop,
    bBottom,
    minCy,
    maxCy,
    ignoreKey,
    abortAtOrBelow,
    skipBound,
    skipDir
  );
  if (sep >= OVERFLOW_CLEARANCE_THRESHOLD) {
    state[1] = xScan;
    state[2] = yScan;
    return true;
  }
  const score = sep - distPenalty;
  if (score > bestSep) {
    state[0] = score;
    state[1] = xScan;
    state[2] = yScan;
  }
  return false;
}

export function renderSpacetimeTapestrySvg(
  archive: PreparedPrintArchive,
  physicalSizeLabel: string,
  theme?: PrintPaletteTheme,
  platePxPerInch = 100
): string {
  const W = 4800;
  const H = 3000;
  const activeTheme = theme ?? getArchivalWallPrintPaletteTheme('parchment');

  if (archive.people.length === 0) {
    return renderEmptyArchivePlate({
      width: W,
      height: H,
      palette: activeTheme.id,
      plateNumber: 'V',
      plateTitle: 'Space–Time Tapestry',
      archiveTitle: archive.title,
      redactedCount: archive.stats.redactedCount,
    });
  }

  const { branches: themedBranches, branchByKey: themedBranchByKey } = buildThemeBranchMap(
    archive.branches,
    activeTheme
  );

  const { yearMin, yearMax } = archive;
  const plotLeft = 740;
  const plotRight = 4660;
  const plotWidth = plotRight - plotLeft;
  const yearSpanNum = Math.max(10, yearMax - yearMin);
  const pxPerYear = plotWidth / yearSpanNum;
  const yearToX = (y: number): number => plotLeft + (y - yearMin) * pxPerYear;

  const hasFrieze = archive.placeFrieze.length > 0;
  const plotTop = 355;
  const plotBottom = hasFrieze ? 2345 : 2740;
  const totalPlotH = plotBottom - plotTop;
  const isDenseArchive = archive.people.length > 85;

  const signatureSegIndex = new Map<string, number>();
  for (const [pid, tr] of archive.trajectories.entries()) {
    let bestIdx = 0;
    let bestScore = -1;
    tr.segments.forEach((seg, idx) => {
      let score = seg.endYear - seg.startYear;
      if ((tr.person.isFocal || tr.person.isFocalSpouse) && idx > 0 && score >= 12) {
        score += 18;
      }
      if (score > bestScore) {
        bestScore = score;
        bestIdx = idx;
      }
    });
    signatureSegIndex.set(pid, bestIdx);
  }

  const bandSegMap = new Map<string, BandSegmentItem[]>(archive.placeBands.map((b) => [b.id, []]));
  const bandUniquePeople = new Map<string, Set<string>>(
    archive.placeBands.map((b) => [b.id, new Set<string>()])
  );

  const estScale = isDenseArchive ? 0.74 : 1.0;

  for (const [pid, tr] of archive.trajectories.entries()) {
    const p = tr.person;
    const sigIdx = signatureSegIndex.get(pid) as number;
    const isHero = p.isFocal || p.isFocalSpouse;
    const maxPersonNameLen = isDenseArchive ? (isHero || p.isDirectLine ? 22 : 18) : 25;
    const dispName = shortName(p.fullName, maxPersonNameLen);
    const hasPortrait = Boolean(p.portraitHref);
    const estNameSz = (p.isFocal ? 18.5 : p.isFocalSpouse ? 17 : p.isDirectLine ? 15.2 : 14.0) * estScale;
    const estDateSz = (p.isFocal ? 14.2 : 12.8) * estScale;
    const estLabelW =
      dispName.length * (estNameSz * 0.54) +
      p.lifespanLabel.length * (estDateSz * 0.62) +
      24 +
      (hasPortrait ? (isHero ? 50 : 38 * estScale) : 0);

    tr.segments.forEach((seg, idx) => {
      const x1 = yearToX(seg.startYear);
      const x2 = Math.max(x1 + 14, yearToX(seg.endYear));
      const isSig = idx === sigIdx;
      const occLeft = x1 - (isSig && hasPortrait ? (isHero ? 24 : 18) : 6);
      const occRight = isSig ? Math.max(x2 + 12, x1 + estLabelW + 22) : x2 + 12;

      bandUniquePeople.get(seg.bandId)?.add(pid);
      bandSegMap.get(seg.bandId)?.push({
        personId: pid,
        person: p,
        segIndex: idx,
        isSig,
        isHero,
        hasPortrait,
        dispName,
        startYear: seg.startYear,
        endYear: seg.endYear,
        x1,
        x2,
        occLeft,
        occRight,
        lane: 0,
        y: plotTop,
      });
    });
  }

  const bandLayouts: Array<
    PrintPlaceBand & {
      readonly items: BandSegmentItem[];
      readonly laneCount: number;
      readonly peopleCount: number;
    }
  > = [];
  let totalLanes = 0;
  const minHorizLaneGap = isDenseArchive ? 34 : 38;

  archive.placeBands.forEach((b, bIdx) => {
    const items = bandSegMap.get(b.id) as BandSegmentItem[];
    items.sort((a, b2) => a.occLeft - b2.occLeft || a.occRight - b2.occRight);
    const laneTree = new MinLaneTree();
    for (const item of items) {
      let chosen = laneTree.findFirstAtMost(item.occLeft - minHorizLaneGap);
      if (chosen === -1) {
        chosen = laneTree.count;
      }
      laneTree.set(chosen, item.occRight);
      item.lane = chosen;
    }
    const laneCount = Math.max(3, laneTree.count);
    totalLanes += laneCount;
    const adaptedTint =
      activeTheme.id === 'parchment'
        ? b.tint
        : bIdx % 2 === 0
          ? activeTheme.bandEvenTint
          : activeTheme.bandOddTint;
    const adaptedAccent =
      activeTheme.id === 'parchment'
        ? b.accent
        : (activeTheme.bandAccents[bIdx % activeTheme.bandAccents.length] as string);
    bandLayouts.push({
      ...b,
      tint: adaptedTint,
      accent: adaptedAccent,
      items,
      laneCount,
      peopleCount: (bandUniquePeople.get(b.id) as Set<string>).size,
    });
  });

  const bandGap = 14;
  const usableH = totalPlotH - bandGap * Math.max(0, bandLayouts.length - 1);
  const laneStep = usableH / Math.max(1, totalLanes);
  const denseScale = Math.min(1, Math.max(0.68, laneStep / 24.5));

  let curY = plotTop;
  const bandFrames: BandFrame[] = [];
  const bandFrameById = new Map<string, BandFrame>();
  const segCoordsByPerson = new Map<string, BandSegmentItem[]>();
  const sigSegByPerson = new Map<string, BandSegmentItem>();
  const bandPadTop = isDenseArchive ? 6 : 10;
  const bandPadBottom = isDenseArchive ? 4 : 5;

  for (const bl of bandLayouts) {
    const bh = bl.laneCount * laneStep;
    const innerLaneStep = Math.max(12, (bh - bandPadTop - bandPadBottom) / bl.laneCount);
    const frame: BandFrame = { ...bl, yTop: curY, yBottom: curY + bh };
    bandFrames.push(frame);
    bandFrameById.set(frame.id, frame);
    for (const item of bl.items) {
      item.y = curY + bandPadTop + (item.lane + 0.56) * innerLaneStep;
      let list = segCoordsByPerson.get(item.personId);
      if (list === undefined) {
        list = [];
        segCoordsByPerson.set(item.personId, list);
      }
      list[item.segIndex] = item;
      if (item.isSig) {
        sigSegByPerson.set(item.personId, item);
      }
    }
    curY += bh + bandGap;
  }

  const getPersonYAtYear = (pid: string, yr: number): number => {
    const segs = segCoordsByPerson.get(pid) as BandSegmentItem[];
    for (const s of segs) {
      if (yr >= s.startYear && yr <= s.endYear) {
        return s.y;
      }
    }
    let best = segs[0] as BandSegmentItem;
    let bestDist = Infinity;
    for (const s of segs) {
      const dist = Math.min(Math.abs(yr - s.startYear), Math.abs(yr - s.endYear));
      if (dist < bestDist) {
        bestDist = dist;
        best = s;
      }
    }
    return best.y;
  };

  const eraBands = buildDynamicEraBands(archive, activeTheme);
  const eraBandWashesSvg: string[] = [];
  const eraBandLabelsSvg: string[] = [];
  for (const e of eraBands) {
    const x1 = yearToX(e.start);
    const x2 = yearToX(e.end);
    const w = Math.max(0, x2 - x1);
    const mx = (x1 + x2) / 2;
    const textFill = e.rubricated ? activeTheme.rubric : activeTheme.inkMuted;
    const showText = w >= 48;
    const fontSize = w < 120 ? 10.5 : e.rubricated ? 11.5 : 12.8;
    const lbl = w < 150 ? (e.label.split('·')[0] as string).trim() : e.label;
    const haloStroke = e.rubricated ? activeTheme.eraPeakHalo : activeTheme.sheetAltBg;
    eraBandWashesSvg.push(`
      <rect x="${x1.toFixed(1)}" y="${plotTop}" width="${w.toFixed(1)}" height="${totalPlotH}" fill="${e.fill}" opacity="${e.opacity}" />
      ${e.rubricated ? `<rect x="${x1.toFixed(1)}" y="274" width="${w.toFixed(1)}" height="30" fill="${e.fill}" opacity="0.22" />` : ''}
    `);
    if (showText) {
      eraBandLabelsSvg.push(
        `<text x="${mx.toFixed(1)}" y="294" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${fontSize}" font-weight="${e.rubricated ? '600' : '500'}" fill="${textFill}" letter-spacing="${w < 120 ? '0.4' : '1.4'}" paint-order="stroke fill" stroke="${haloStroke}" stroke-width="5.2" stroke-linejoin="round" ${TNUM_ATTR}>${esc(lbl)}</text>`
      );
    }
  }

  const centurySvg = computeCenturySpans(yearMin, yearMax)
    .map((c) => {
      const x1 = yearToX(c.start);
      const x2 = yearToX(c.end);
      const w = x2 - x1;
      const mx = (x1 + x2) / 2;
      const lbl = w < 130 ? c.label.replace(' CENTURY', ' C.') : c.label;
      return `
        <line x1="${x1.toFixed(1)}" y1="242" x2="${x1.toFixed(1)}" y2="274" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
        ${w >= 54 ? `<text x="${mx.toFixed(1)}" dx="1.6" y="264" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${w < 110 ? 14 : 16}" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="${w < 110 ? 1.8 : 3.2}">${esc(lbl)}</text>` : ''}
      `;
    })
    .join('\n');

  const gridStep = yearSpanNum > 100 ? 10 : 5;
  const eraCenturyTicksSvg: string[] = [];
  const axisTicksSvg: string[] = [];
  const plotGridLinesSvg: string[] = [];
  for (let yr = yearMin; yr <= yearMax; yr += gridStep) {
    const x = yearToX(yr);
    const isCentury = yr % 100 === 0;
    const isHalf = yr % 50 === 0;
    if (isCentury) {
      eraCenturyTicksSvg.push(
        `<line x1="${x.toFixed(1)}" y1="274" x2="${x.toFixed(1)}" y2="304" stroke="${activeTheme.ruleMuted}" stroke-width="1.15" opacity="0.65" />`
      );
    }
    axisTicksSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${isHalf ? 344 : 349}" x2="${x.toFixed(1)}" y2="${plotTop}" stroke="${isHalf ? activeTheme.gridCentury : activeTheme.ruleMuted}" stroke-width="${isHalf ? 1.3 : 0.9}" />
      <text x="${x.toFixed(1)}" y="332" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="${isHalf ? 14 : 12}" font-weight="${isHalf ? '600' : '400'}" fill="${isHalf ? activeTheme.ink : activeTheme.inkMuted}" ${TNUM_ATTR}>${yr}</text>
    `);
    plotGridLinesSvg.push(
      `<line x1="${x.toFixed(1)}" y1="${plotTop}" x2="${x.toFixed(1)}" y2="${plotBottom}" stroke="${isCentury ? activeTheme.gridCentury : isHalf ? activeTheme.gridHalf : activeTheme.gridDecade}" stroke-width="${isCentury ? 1.35 : isHalf ? 0.95 : 0.7}" stroke-dasharray="${isCentury ? '' : '3,4'}" opacity="${isCentury ? 0.85 : isHalf ? 0.72 : 0.62}" />`
    );
  }

  const bandBgSvg = bandFrames
    .map((bf) => {
      const bh = bf.yBottom - bf.yTop;
      const midY = (bf.yTop + bf.yBottom) / 2;
      const compact = bh < 84;
      const yEye = compact ? midY - 13.5 : midY - 17.5;
      const yTitle = midY + 3.5;
      const ySub = compact ? midY + 19 : midY + 22.5;
      const bandTitle = shortTitle(bf.title, 28);
      const titleFont =
        bandTitle.length > 20
          ? Math.max(13, (compact ? 14.5 : 15.6) - Math.max(0, bandTitle.length - 20) * 0.35)
          : compact
            ? 16
            : 18;
      return `
        <rect x="${plotLeft}" y="${bf.yTop.toFixed(1)}" width="${plotWidth}" height="${bh.toFixed(1)}" fill="${bf.tint}" opacity="${activeTheme.dark ? 0.86 : 0.68}" />
        <line x1="${plotLeft}" y1="${bf.yTop.toFixed(1)}" x2="${plotRight}" y2="${bf.yTop.toFixed(1)}" stroke="${activeTheme.ruleSubtle}" stroke-width="1.1" />
        <line x1="${plotLeft}" y1="${bf.yBottom.toFixed(1)}" x2="${plotRight}" y2="${bf.yBottom.toFixed(1)}" stroke="${activeTheme.ruleSubtle}" stroke-width="1.1" />
        <g>
          <rect x="448" y="${bf.yTop.toFixed(1)}" width="276" height="${bh.toFixed(1)}" rx="3" fill="${activeTheme.panelBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
          <rect x="448.6" y="${(bf.yTop + 0.6).toFixed(1)}" width="5.2" height="${(bh - 1.2).toFixed(1)}" rx="2" fill="${bf.accent}" />
          <text x="464" y="${yEye.toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="${compact ? 10.5 : 11.5}" font-weight="600" fill="${bf.accent}" letter-spacing="1.5" ${TNUM_ATTR}>BAND ${esc(bf.roman)} · ${bf.peopleCount} ${bf.peopleCount === 1 ? 'LIFE' : 'LIVES'}</text>
          <text x="464" y="${yTitle.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-size="${titleFont}" font-weight="600" fill="${activeTheme.ink}" letter-spacing="0.2">${esc(bandTitle)}</text>
          <text x="464" y="${ySub.toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="${compact ? 12 : 13}" fill="${activeTheme.inkMuted}">${esc(shortTitle(bf.subtitle, 32))}</text>
        </g>
      `;
    })
    .join('\n');

  const kinshipSvg: string[] = [];
  for (const child of archive.people) {
    if (child.parents.length === 0 || child.birthYear === null) {
      continue;
    }
    const cx = yearToX(child.birthYear);
    const cy = getPersonYAtYear(child.id, child.birthYear);
    let bestParent: { readonly pid: string; readonly py: number } | null = null;
    let bestDy = Infinity;
    for (const pid of child.parents) {
      const py = getPersonYAtYear(pid, child.birthYear);
      const dy = Math.abs(py - cy);
      if (dy < bestDy) {
        bestDy = dy;
        bestParent = { pid, py };
      }
    }
    if (bestParent && bestDy > 6) {
      const pObj = archive.byId.get(bestParent.pid) as PrintPerson;
      const col = (
        themedBranchByKey.get(pObj.branchKey) as NonNullable<ReturnType<typeof themedBranchByKey.get>>
      ).soft;
      const stitchOpacity = bestDy > 480 ? 0.18 : 0.28;
      kinshipSvg.push(
        `<line x1="${cx.toFixed(1)}" y1="${bestParent.py.toFixed(1)}" x2="${cx.toFixed(1)}" y2="${cy.toFixed(1)}" stroke="${col}" stroke-width="0.95" stroke-dasharray="2.5,3.5" opacity="${stitchOpacity}" />`
      );
    }
  }

  for (const me of archive.marriageEvents) {
    const [aId, bId] = me.pair;
    const x = yearToX(me.year);
    const y1 = getPersonYAtYear(aId, me.year);
    const y2 = getPersonYAtYear(bId, me.year);
    const midY = (y1 + y2) / 2;
    const isHero =
      (archive.byId.get(aId)?.isFocal || archive.byId.get(aId)?.isFocalSpouse) &&
      (archive.byId.get(bId)?.isFocal || archive.byId.get(bId)?.isFocalSpouse);
    kinshipSvg.push(`
      <line x1="${x.toFixed(1)}" y1="${y1.toFixed(1)}" x2="${x.toFixed(1)}" y2="${y2.toFixed(1)}" stroke="${isHero ? activeTheme.gold : activeTheme.accentSecondary}" stroke-width="${isHero ? 2.2 : 1.15}" opacity="${isHero ? 0.85 : 0.48}" />
      <polygon points="${x.toFixed(1)},${(midY - 5.5).toFixed(1)} ${(x + 4.5).toFixed(1)},${midY.toFixed(1)} ${x.toFixed(1)},${(midY + 5.5).toFixed(1)} ${(x - 4.5).toFixed(1)},${midY.toFixed(1)}" fill="${activeTheme.goldBright}" stroke="${activeTheme.accent}" stroke-width="1" />
    `);
  }

  interface PortraitBox extends RectBox {
    readonly personId: string;
    readonly cx: number;
    readonly cy: number;
    readonly pr: number;
  }
  const portraitRects: PortraitBox[] = [];
  const portraitInfoByPerson = new Map<string, PortraitBox>();
  const portraitGridCols = 76;
  const portraitGridRows = 48;
  const portraitCells = new Array<number[] | undefined>(portraitGridCols * portraitGridRows);
  for (const p of archive.people) {
    if (!p.portraitHref) {
      continue;
    }
    const segs = segCoordsByPerson.get(p.id) as BandSegmentItem[];
    const sig = segs.find((s) => s.isSig) as BandSegmentItem;
    const isHero = p.isFocal || p.isFocalSpouse;
    const pr = isHero ? Math.max(15, 18 * Math.max(0.88, denseScale)) : Math.max(9.8, 13.5 * denseScale);
    let cx = sig.x1 + pr + 5;
    const cy = sig.y;
    for (let pass = 0; pass < 4; pass += 1) {
      const cand: RectBox = {
        left: cx - pr - 4,
        right: cx + pr + 4,
        top: cy - pr - 4,
        bottom: cy + pr + 4,
      };
      const minCx = Math.max(
        0,
        Math.min(portraitGridCols - 1, Math.floor((cand.left - 4) * LABEL_INV_CELL_X))
      );
      const maxCx = Math.max(
        0,
        Math.min(portraitGridCols - 1, Math.floor((cand.right + 4) * LABEL_INV_CELL_X))
      );
      const minCy = Math.max(
        0,
        Math.min(portraitGridRows - 1, Math.floor((cand.top - 4) * LABEL_INV_CELL_X))
      );
      const maxCy = Math.max(
        0,
        Math.min(portraitGridRows - 1, Math.floor((cand.bottom + 4) * LABEL_INV_CELL_X))
      );
      let hitIdx = portraitRects.length;
      for (let gy = minCy; gy <= maxCy; gy += 1) {
        const rowOff = gy * portraitGridCols;
        for (let gx = minCx; gx <= maxCx; gx += 1) {
          const bucket = portraitCells[rowOff + gx];
          if (bucket === undefined) continue;
          for (let bi = 0; bi < bucket.length; bi += 1) {
            const idx = bucket[bi] as number;
            if (idx < hitIdx && rectsOverlap(cand, portraitRects[idx] as PortraitBox, 4)) {
              hitIdx = idx;
            }
          }
        }
      }
      if (hitIdx === portraitRects.length) break;
      const hit = portraitRects[hitIdx] as PortraitBox;
      cx = Math.min(plotRight - pr - 8, hit.right + pr + 6);
    }
    const rect: PortraitBox = {
      personId: p.id,
      left: cx - pr - 4,
      right: cx + pr + 4,
      top: cy - pr - 4,
      bottom: cy + pr + 4,
      cx,
      cy,
      pr,
    };
    const pRectIdx = portraitRects.length;
    portraitRects.push(rect);
    portraitInfoByPerson.set(p.id, rect);
    const minCx = Math.max(0, Math.min(portraitGridCols - 1, Math.floor(rect.left * LABEL_INV_CELL_X)));
    const maxCx = Math.max(0, Math.min(portraitGridCols - 1, Math.floor(rect.right * LABEL_INV_CELL_X)));
    const minCy = Math.max(0, Math.min(portraitGridRows - 1, Math.floor(rect.top * LABEL_INV_CELL_X)));
    const maxCy = Math.max(0, Math.min(portraitGridRows - 1, Math.floor(rect.bottom * LABEL_INV_CELL_X)));
    for (let gy = minCy; gy <= maxCy; gy += 1) {
      const rowOff = gy * portraitGridCols;
      for (let gx = minCx; gx <= maxCx; gx += 1) {
        const cellIdx = rowOff + gx;
        const bucket = portraitCells[cellIdx];
        if (bucket === undefined) {
          portraitCells[cellIdx] = [pRectIdx];
        } else {
          bucket.push(pRectIdx);
        }
      }
    }
  }

  const milestonePins = archive.milestoneEvents.map((me) => {
    const ex = yearToX(me.year);
    const bf = bandFrameById.get(me.bandId) as BandFrame;
    const pinY = me.personId ? getPersonYAtYear(me.personId, me.year) : (bf.yTop + bf.yBottom) / 2;
    const pinBox: RectBox = {
      left: ex - 8.5,
      right: ex + 8.5,
      top: pinY - 9.5,
      bottom: pinY + 9.5,
    };
    return { me, ex, pinY, pinBox };
  });

  const occupiedLabelGrid = new TapestryLabelGrid();
  for (const portraitRect of portraitRects) {
    occupiedLabelGrid.insert(portraitRect, portraitRect.personId);
  }
  for (const mp of milestonePins) {
    occupiedLabelGrid.insert(mp.pinBox);
  }
  const trajectoryPathsSvg: string[] = [];
  const portraitClipDefs: string[] = [];

  const focalStrokeMain = activeTheme.dark ? activeTheme.ink : '#1B2A41';
  const focalStrokeCore = activeTheme.dark ? activeTheme.goldBright : '#E2B26B';
  const spouseStrokeMain = activeTheme.dark ? activeTheme.gold : '#7A4612';
  const spouseStrokeCore = activeTheme.dark ? activeTheme.plotBg : '#E5B97A';

  for (const p of archive.people) {
    const segs = segCoordsByPerson.get(p.id) as BandSegmentItem[];
    const bc = themedBranchByKey.get(p.branchKey) as NonNullable<ReturnType<typeof themedBranchByKey.get>>;

    let d = '';
    for (let i = 0; i < segs.length; i += 1) {
      const s = segs[i] as BandSegmentItem;
      const hasPrev = i > 0;
      const hasNext = i < segs.length - 1;
      const segCurvePad = Math.min(16, (s.x2 - s.x1) * 0.35);
      const sx1 = hasPrev ? s.x1 + segCurvePad : s.x1;
      const sx2 = hasNext ? s.x2 - segCurvePad : s.x2;
      if (i === 0) {
        d += `M${sx1.toFixed(1)},${s.y.toFixed(1)} L${sx2.toFixed(1)},${s.y.toFixed(1)}`;
      } else {
        const prev = segs[i - 1] as BandSegmentItem;
        const prevCurvePad = Math.min(16, (prev.x2 - prev.x1) * 0.35);
        const px2 = prev.x2 - prevCurvePad;
        const mx = (px2 + sx1) / 2;
        d += ` C${mx.toFixed(1)},${prev.y.toFixed(1)} ${mx.toFixed(1)},${s.y.toFixed(1)} ${sx1.toFixed(1)},${s.y.toFixed(1)} L${sx2.toFixed(1)},${s.y.toFixed(1)}`;
      }
    }

    if (p.isFocal) {
      trajectoryPathsSvg.push(`
        <path d="${d}" fill="none" stroke="${activeTheme.plotHalo}" stroke-width="12.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.72" />
        <path d="${d}" fill="none" stroke="${activeTheme.goldBright}" stroke-width="11" stroke-linecap="round" stroke-linejoin="round" opacity="0.22" />
        <path d="${d}" fill="none" stroke="${focalStrokeMain}" stroke-width="6.2" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${d}" fill="none" stroke="${focalStrokeCore}" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" />
      `);
    } else if (p.isFocalSpouse) {
      trajectoryPathsSvg.push(`
        <path d="${d}" fill="none" stroke="${activeTheme.plotHalo}" stroke-width="10" stroke-linecap="round" stroke-linejoin="round" opacity="0.72" />
        <path d="${d}" fill="none" stroke="${activeTheme.goldBright}" stroke-width="8.5" stroke-linecap="round" stroke-linejoin="round" opacity="0.20" />
        <path d="${d}" fill="none" stroke="${spouseStrokeMain}" stroke-width="4.8" stroke-linecap="round" stroke-linejoin="round" />
        <path d="${d}" fill="none" stroke="${spouseStrokeCore}" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" />
      `);
    } else {
      const sw = (p.isDirectLine ? 3.2 : 2.1) * Math.max(0.84, denseScale);
      trajectoryPathsSvg.push(`
        <path d="${d}" fill="none" stroke="${activeTheme.plotHalo}" stroke-width="${(sw + 2.2).toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" opacity="0.68" />
        <path d="${d}" fill="none" stroke="${bc.main}" stroke-width="${sw.toFixed(1)}" stroke-linecap="round" stroke-linejoin="round" opacity="${p.isDirectLine ? 0.9 : 0.74}" />
      `);
    }

    const firstS = segs[0] as BandSegmentItem;
    const lastS = segs[segs.length - 1] as BandSegmentItem;
    trajectoryPathsSvg.push(`
        <circle cx="${firstS.x1.toFixed(1)}" cy="${firstS.y.toFixed(1)}" r="${p.isFocal ? 5.5 : p.isDirectLine ? 3.6 : 2.8}" fill="${activeTheme.plotBg}" stroke="${bc.main}" stroke-width="${p.isFocal ? 2.4 : 1.5}" />
        <line x1="${lastS.x2.toFixed(1)}" y1="${(lastS.y - (p.isFocal ? 8 : 4.5)).toFixed(1)}" x2="${lastS.x2.toFixed(1)}" y2="${(lastS.y + (p.isFocal ? 8 : 4.5)).toFixed(1)}" stroke="${bc.main}" stroke-width="${p.isFocal ? 2.4 : 1.5}" />
      `);
  }

  const personIdxById = new Map<string, number>();
  for (let i = 0; i < archive.people.length; i += 1) {
    personIdxById.set((archive.people[i] as PrintPerson).id, i);
  }

  const labelOrder = [...archive.people].sort((a, b) => {
    const priA = a.isFocal ? 3 : a.isFocalSpouse ? 2 : a.isDirectLine ? 1 : 0;
    const priB = b.isFocal ? 3 : b.isFocalSpouse ? 2 : b.isDirectLine ? 1 : 0;
    if (priA !== priB) return priB - priA;
    const sigA = sigSegByPerson.get(a.id) as BandSegmentItem;
    const sigB = sigSegByPerson.get(b.id) as BandSegmentItem;
    return sigA.x1 - sigB.x1;
  });

  const personLabelsSvg = new Array<string>(archive.people.length);
  const labelCandXY = new Float64Array(36);
  const overflowState = new Float64Array(3);
  const rowKillRightPos = new Float64Array(33);
  const rowKillLeftNeg = new Float64Array(33);
  const bandOverflowMisses = new Map<string, number>();
  let placedCollateralLabels = 0;
  const MAX_COLLATERAL_LABELS = 240;
  const MAX_BAND_OVERFLOW_MISSES = 6;
  const rectFillTail = `" rx="2.5" fill="${activeTheme.plotBg}" fill-opacity="0.93" />`;
  const textFontAttr = `" font-family="${PRINT_SERIF_FONT}" font-size="`;
  const textStrokeTail = `" paint-order="stroke fill" stroke="${activeTheme.plotHalo}" stroke-width="3.2" stroke-linejoin="round">`;
  const tspanFontAttr = `" font-family="${PRINT_MONO_FONT}" font-size="`;
  const tspanFillAttr = `" font-weight="400" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>`;

  for (let pIdx = 0; pIdx < labelOrder.length; pIdx += 1) {
    const p = labelOrder[pIdx] as PrintPerson;
    const isHero = p.isFocal || p.isFocalSpouse;
    const bc = themedBranchByKey.get(p.branchKey) as NonNullable<ReturnType<typeof themedBranchByKey.get>>;
    const sig = sigSegByPerson.get(p.id) as BandSegmentItem;
    const sigBandFrame =
      bandFrameById.get(
        p.placeId ? (archive.trajectories.get(p.id)?.segments[sig.segIndex]?.bandId ?? '') : ''
      ) ??
      bandFrames.find((bf) => sig.y >= bf.yTop && sig.y <= bf.yBottom) ??
      (bandFrames[0] as BandFrame);

    const pInfo = portraitInfoByPerson.get(p.id);
    let portraitSvg = '';
    if (pInfo && p.portraitHref) {
      const clipId = `p5_clip_${esc(p.id)}`;
      portraitClipDefs.push(
        `<clipPath id="${clipId}"><circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${pInfo.pr.toFixed(1)}" /></clipPath>`
      );
      portraitSvg = `
        <g data-qa-portrait="${esc(p.id)}">
          ${p.isFocal || p.isFocalSpouse ? `<circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${(pInfo.pr + 3.4).toFixed(1)}" fill="none" stroke="${activeTheme.goldBright}" stroke-width="1.5" />` : ''}
          <circle cx="${pInfo.cx.toFixed(1)}" cy="${pInfo.cy.toFixed(1)}" r="${(pInfo.pr + 1.5).toFixed(1)}" fill="${activeTheme.plotBg}" stroke="${p.isFocal ? focalStrokeMain : bc.main}" stroke-width="${p.isFocal || p.isFocalSpouse ? 2.2 : 1.5}" />
          <image href="${esc(p.portraitHref)}" x="${(pInfo.cx - pInfo.pr).toFixed(1)}" y="${(pInfo.cy - pInfo.pr).toFixed(1)}" width="${(pInfo.pr * 2).toFixed(1)}" height="${(pInfo.pr * 2).toFixed(1)}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMin slice" filter="url(#sepiaWarm)" />
        </g>
      `;
    }

    // Once the fixed canvas band saturates for lower-priority collateral relatives,
    // skip O(N^2) overflow scanning and omit illegible stacked pills (preserving portraits).
    if (
      !isHero &&
      !p.isDirectLine &&
      (placedCollateralLabels >= MAX_COLLATERAL_LABELS ||
        (bandOverflowMisses.get(sigBandFrame.id) ?? 0) >= MAX_BAND_OVERFLOW_MISSES)
    ) {
      personLabelsSvg[personIdxById.get(p.id) as number] = portraitSvg
        ? `<g data-id="${esc(p.id)}">${portraitSvg}</g>`
        : '';
      continue;
    }
    const textScale = isHero
      ? Math.max(0.88, denseScale)
      : p.isDirectLine
        ? denseScale
        : denseScale * (isDenseArchive ? 0.94 : 1.0);
    const nameSize = (p.isFocal ? 18.5 : p.isFocalSpouse ? 17 : p.isDirectLine ? 15.4 : 14.2) * textScale;
    const dateSize = (p.isFocal ? 14.2 : 13.0) * textScale;
    const dxSpan = isDenseArchive && !isHero ? 5.0 : 7.0;

    let showInlineDates = true;
    const namePartW = sig.dispName.length * (nameSize * 0.54);
    let pillW = namePartW + p.lifespanLabel.length * (dateSize * 0.62) + dxSpan + 14;
    const pillH = nameSize + 4.0;

    const minBaselineY = plotTop + nameSize * 0.88 + 3.0;
    const maxBaselineY = plotBottom - 6.0;
    const bandMinBaselineY = Math.max(minBaselineY, sigBandFrame.yTop + nameSize * 0.88 + 2.0);
    const bandMaxBaselineY = Math.min(maxBaselineY, sigBandFrame.yBottom - 3.5);
    const useBandYClamp = bandMaxBaselineY > bandMinBaselineY;
    const yClampLo = useBandYClamp ? bandMinBaselineY : minBaselineY;
    const yClampHi = useBandYClamp ? bandMaxBaselineY : maxBaselineY;

    let xClampHi = plotRight - pillW - 7;
    const xClampLo = plotLeft + 7;

    const rawBaseX = pInfo ? pInfo.cx + pInfo.pr + (isHero ? 11 : 8) : sig.x1 + 7;
    const baseTextX = rawBaseX < xClampLo ? xClampLo : Math.min(rawBaseX, xClampHi);
    const rawAboveY = sig.y - (p.isFocal ? 10.5 : p.isFocalSpouse ? 9.5 : 7.2 * textScale);
    const aboveY = rawAboveY < yClampLo ? yClampLo : Math.min(rawAboveY, yClampHi);
    const rawBelowY = sig.y + nameSize + 4.5;
    const belowY = rawBelowY < yClampLo ? yClampLo : Math.min(rawBelowY, yClampHi);

    const segSpan = Math.max(0, sig.x2 - baseTextX);
    const step075 = laneStep * 0.75;
    const step140 = laneStep * 1.4;
    const seg035 = Math.min(48, segSpan * 0.35);
    const seg065 = Math.min(96, segSpan * 0.65);

    labelCandXY[0] = baseTextX;
    labelCandXY[1] = aboveY;
    labelCandXY[2] = baseTextX;
    labelCandXY[3] = belowY;
    labelCandXY[4] = baseTextX + seg035;
    labelCandXY[5] = aboveY;
    labelCandXY[6] = baseTextX + seg065;
    labelCandXY[7] = aboveY;
    labelCandXY[8] = baseTextX + seg035;
    labelCandXY[9] = belowY;
    labelCandXY[10] = sig.x1 - pillW - 10;
    labelCandXY[11] = aboveY;
    labelCandXY[12] = sig.x2 + 10;
    labelCandXY[13] = aboveY;
    labelCandXY[14] = sig.x1 - pillW - 10;
    labelCandXY[15] = belowY;
    labelCandXY[16] = sig.x2 + 10;
    labelCandXY[17] = belowY;
    labelCandXY[18] = baseTextX;
    labelCandXY[19] = aboveY - step075;
    labelCandXY[20] = baseTextX;
    labelCandXY[21] = belowY + step075;
    labelCandXY[22] = baseTextX + 72;
    labelCandXY[23] = aboveY - step075;
    labelCandXY[24] = baseTextX + 72;
    labelCandXY[25] = belowY + step075;
    labelCandXY[26] = baseTextX + 140;
    labelCandXY[27] = aboveY;
    labelCandXY[28] = baseTextX + 140;
    labelCandXY[29] = belowY;
    labelCandXY[30] = sig.x1 - pillW - 56;
    labelCandXY[31] = aboveY;
    labelCandXY[32] = baseTextX;
    labelCandXY[33] = aboveY - step140;
    labelCandXY[34] = baseTextX;
    labelCandXY[35] = belowY + step140;

    const personIgnoreKey = occupiedLabelGrid.resolvePersonKey(p.id);
    let textX = baseTextX;
    let textY = aboveY;
    let placedClean = false;

    for (let ci = 0; ci < 36; ci += 2) {
      const rawX = labelCandXY[ci] as number;
      const rawY = labelCandXY[ci + 1] as number;
      const cx = rawX < xClampLo ? xClampLo : Math.min(rawX, xClampHi);
      const cy = rawY < yClampLo ? yClampLo : Math.min(rawY, yClampHi);
      if (
        !occupiedLabelGrid.hasOverlapCoords(
          cx - 4,
          cx + pillW + 4,
          cy - nameSize,
          cy + 4.5,
          2.5,
          personIgnoreKey
        )
      ) {
        textX = cx;
        textY = cy;
        placedClean = true;
        break;
      }
    }

    if (!placedClean) {
      let hitTop = false;
      let hitBottom = false;
      const dyUnit = Math.max(12, pillH * 0.78);
      outerBand: for (let dyStep = 0; dyStep <= 6; dyStep += 1) {
        const sgnStart = dyStep === 0 ? 1 : -1;
        for (let sgn = sgnStart; sgn <= 1; sgn += 2) {
          const rawY = aboveY + sgn * dyStep * dyUnit;
          const cy = rawY < yClampLo ? yClampLo : Math.min(rawY, yClampHi);
          if (sgn < 0 && cy <= bandMinBaselineY) {
            if (hitTop) continue;
            hitTop = true;
          } else if (sgn > 0 && dyStep > 0 && cy >= bandMaxBaselineY) {
            if (hitBottom) continue;
            hitBottom = true;
          }
          const topY = cy - nameSize;
          const botY = cy + 4.5;
          const qTop = topY - 1.8;
          const qBottom = botY + 1.8;
          const minCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qTop * LABEL_INV_CELL_Y)));
          const maxCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qBottom * LABEL_INV_CELL_Y)));
          let prevCx = Number.NaN;
          for (let dx = -280; dx <= 420; dx += 28) {
            const rawX = baseTextX + dx;
            const cx = rawX < xClampLo ? xClampLo : Math.min(rawX, xClampHi);
            if (cx === prevCx) continue;
            prevCx = cx;
            const blockRight = occupiedLabelGrid.firstBlockingRightInRows(
              cx - 4 - 1.8,
              cx + pillW + 4 + 1.8,
              qTop,
              qBottom,
              minCy,
              maxCy,
              personIgnoreKey
            );
            if (blockRight === -Infinity) {
              textX = cx;
              textY = cy;
              placedClean = true;
              break outerBand;
            }
            const clearCx = blockRight + 5.8;
            if (clearCx >= xClampHi) break;
            const skipSteps = Math.floor((clearCx - (baseTextX + dx)) / 28);
            if (skipSteps > 0) {
              dx += skipSteps * 28;
            }
          }
        }
      }
    }

    // On dense collateral tracks where full name + lifespan cannot fit cleanly, switch to compact name-only pill
    if (!placedClean && isDenseArchive && !isHero && !p.isDirectLine) {
      showInlineDates = false;
      pillW = namePartW + 12;
      xClampHi = plotRight - pillW - 7;
      let hitTop = false;
      let hitBottom = false;
      const dyUnit = Math.max(11, pillH * 0.74);
      outerCompact: for (let dyStep = 0; dyStep <= 7; dyStep += 1) {
        const sgnStart = dyStep === 0 ? 1 : -1;
        for (let sgn = sgnStart; sgn <= 1; sgn += 2) {
          const rawY = aboveY + sgn * dyStep * dyUnit;
          const cy = rawY < yClampLo ? yClampLo : Math.min(rawY, yClampHi);
          if (sgn < 0 && cy <= bandMinBaselineY) {
            if (hitTop) continue;
            hitTop = true;
          } else if (sgn > 0 && dyStep > 0 && cy >= bandMaxBaselineY) {
            if (hitBottom) continue;
            hitBottom = true;
          }
          const topY = cy - nameSize;
          const botY = cy + 4.5;
          const qTop = topY - 1.6;
          const qBottom = botY + 1.6;
          const minCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qTop * LABEL_INV_CELL_Y)));
          const maxCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qBottom * LABEL_INV_CELL_Y)));
          let prevCx = Number.NaN;
          for (let dx = -320; dx <= 460; dx += 24) {
            const rawX = baseTextX + dx;
            const cx = rawX < xClampLo ? xClampLo : Math.min(rawX, xClampHi);
            if (cx === prevCx) continue;
            prevCx = cx;
            const blockRight = occupiedLabelGrid.firstBlockingRightInRows(
              cx - 4 - 1.6,
              cx + pillW + 4 + 1.6,
              qTop,
              qBottom,
              minCy,
              maxCy,
              personIgnoreKey
            );
            if (blockRight === -Infinity) {
              textX = cx;
              textY = cy;
              placedClean = true;
              break outerCompact;
            }
            const clearCx = blockRight + 5.6;
            if (clearCx >= xClampHi) break;
            const skipSteps = Math.floor((clearCx - (baseTextX + dx)) / 24);
            if (skipSteps > 0) {
              dx += skipSteps * 24;
            }
          }
        }
      }
    }

    // Final bounded outward maximum-clearance scan so zero labels dump onto an occupied box
    if (!placedClean) {
      const xMin = plotLeft + 10;
      const xMax = plotRight - pillW - 10;
      const yMin = bandMinBaselineY;
      const yMax = bandMaxBaselineY;
      if (xMin <= xMax && yMin <= yMax) {
        const xStep = 36;
        const yStep = Math.max(11, pillH * 0.75);
        const anchorX = Math.max(xMin, Math.min(xMax, baseTextX));
        const anchorY = Math.max(yMin, Math.min(yMax, aboveY));
        const maxXSteps = 24;
        const maxYSteps = 16;
        const maxRadius = Math.max(maxXSteps, maxYSteps);
        overflowState[0] = -Infinity;
        overflowState[1] = textX;
        overflowState[2] = textY;
        rowKillRightPos.fill(-Infinity);
        rowKillLeftNeg.fill(Infinity);

        overflowScan: for (let radius = 0; radius <= maxRadius; radius += 1) {
          if (radius === 0) {
            const bTop = anchorY - nameSize;
            const bBottom = anchorY + 4.5;
            const minCy = Math.max(
              0,
              Math.min(
                LABEL_GRID_MAX_ROW,
                Math.floor((bTop - OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
              )
            );
            const maxCy = Math.max(
              0,
              Math.min(
                LABEL_GRID_MAX_ROW,
                Math.floor((bBottom + OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
              )
            );
            if (
              evalOverflowCell(
                occupiedLabelGrid,
                personIgnoreKey,
                anchorX,
                anchorY,
                bTop,
                bBottom,
                minCy,
                maxCy,
                pillW,
                baseTextX,
                Math.abs(anchorY - aboveY) * 0.01,
                overflowState
              )
            ) {
              placedClean = true;
              break;
            }
            continue;
          }
          const yLim = Math.min(radius, maxYSteps);
          const xLim = Math.min(radius, maxXSteps);
          if (radius <= maxYSteps) {
            const dyR = radius * yStep;
            const ixStart = Math.max(-xLim, Math.ceil((xMin - anchorX) / xStep));
            const ixEnd = Math.min(xLim, Math.floor((xMax - anchorX) / xStep));
            if (ixStart <= ixEnd) {
              for (let sgnY = -1; sgnY <= 1; sgnY += 2) {
                const yScan = anchorY + sgnY * dyR;
                if (yScan < yMin || yScan > yMax) continue;
                const bTop = yScan - nameSize;
                const bBottom = yScan + 4.5;
                const minCy = Math.max(
                  0,
                  Math.min(
                    LABEL_GRID_MAX_ROW,
                    Math.floor((bTop - OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
                  )
                );
                const maxCy = Math.max(
                  0,
                  Math.min(
                    LABEL_GRID_MAX_ROW,
                    Math.floor((bBottom + OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
                  )
                );
                const rowMinPenalty = Math.abs(yScan - aboveY) * 0.01;
                const rowSlot = sgnY * radius + maxYSteps;
                for (let ix = ixStart; ix <= ixEnd; ix += 1) {
                  const xScan = anchorX + ix * xStep;
                  const skipMinPen =
                    xScan >= baseTextX ? (xScan - baseTextX) * 0.004 + rowMinPenalty : rowMinPenalty;
                  if (
                    evalOverflowCell(
                      occupiedLabelGrid,
                      personIgnoreKey,
                      xScan,
                      yScan,
                      bTop,
                      bBottom,
                      minCy,
                      maxCy,
                      pillW,
                      baseTextX,
                      rowMinPenalty,
                      overflowState,
                      skipMinPen,
                      1
                    )
                  ) {
                    placedClean = true;
                    break overflowScan;
                  }
                  const killRight = occupiedLabelGrid.lastKillRight;
                  if (killRight > -Infinity) {
                    if (xScan >= baseTextX) {
                      rowKillRightPos[rowSlot] = Math.max(rowKillRightPos[rowSlot] as number, killRight + 4);
                    }
                    const skipSteps = Math.floor((killRight + 4 - xScan) / xStep);
                    if (skipSteps > 0) {
                      ix += skipSteps;
                    }
                  }
                }
              }
            }
          }
          if (radius <= maxXSteps) {
            const dxR = radius * xStep;
            const xNeg = anchorX - dxR;
            const xPos = anchorX + dxR;
            const negOk = xNeg >= xMin && xNeg <= xMax;
            const posOk = xPos >= xMin && xPos <= xMax;
            if (negOk || posOk) {
              const yInnerMax = radius <= maxYSteps ? yLim - 1 : yLim;
              const iyStart = Math.max(-yInnerMax, Math.ceil((yMin - anchorY) / yStep));
              const iyEnd = Math.min(yInnerMax, Math.floor((yMax - anchorY) / yStep));
              const negDir: 0 | -1 = xNeg <= baseTextX ? -1 : 0;
              const posDir: 0 | 1 = xPos >= baseTextX ? 1 : 0;
              const xPenNeg = Math.abs(xNeg - baseTextX) * 0.004;
              const xPenPos = Math.abs(xPos - baseTextX) * 0.004;
              for (let iy = iyStart; iy <= iyEnd; iy += 1) {
                const slot = iy + maxYSteps;
                const doNeg = negOk && xNeg < (rowKillLeftNeg[slot] as number);
                const doPos = posOk && xPos > (rowKillRightPos[slot] as number);
                if (!doNeg && !doPos) continue;
                const yScan = anchorY + iy * yStep;
                const bTop = yScan - nameSize;
                const bBottom = yScan + 4.5;
                const minCy = Math.max(
                  0,
                  Math.min(
                    LABEL_GRID_MAX_ROW,
                    Math.floor((bTop - OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
                  )
                );
                const maxCy = Math.max(
                  0,
                  Math.min(
                    LABEL_GRID_MAX_ROW,
                    Math.floor((bBottom + OVERFLOW_CLEARANCE_THRESHOLD) * LABEL_INV_CELL_Y)
                  )
                );
                const yDistPenalty = Math.abs(yScan - aboveY) * 0.01;
                if (doNeg) {
                  if (
                    evalOverflowCell(
                      occupiedLabelGrid,
                      personIgnoreKey,
                      xNeg,
                      yScan,
                      bTop,
                      bBottom,
                      minCy,
                      maxCy,
                      pillW,
                      baseTextX,
                      yDistPenalty,
                      overflowState,
                      xPenNeg + yDistPenalty,
                      negDir
                    )
                  ) {
                    placedClean = true;
                    break overflowScan;
                  }
                  const killLeft = occupiedLabelGrid.lastKillLeft;
                  if (killLeft < Infinity) {
                    rowKillLeftNeg[slot] = Math.min(rowKillLeftNeg[slot] as number, killLeft - pillW - 4);
                  }
                }
                if (doPos) {
                  if (
                    evalOverflowCell(
                      occupiedLabelGrid,
                      personIgnoreKey,
                      xPos,
                      yScan,
                      bTop,
                      bBottom,
                      minCy,
                      maxCy,
                      pillW,
                      baseTextX,
                      yDistPenalty,
                      overflowState,
                      xPenPos + yDistPenalty,
                      posDir
                    )
                  ) {
                    placedClean = true;
                    break overflowScan;
                  }
                  const killRight = occupiedLabelGrid.lastKillRight;
                  if (killRight > -Infinity) {
                    rowKillRightPos[slot] = Math.max(rowKillRightPos[slot] as number, killRight + 4);
                  }
                }
              }
            }
          }
        }
        textX = overflowState[1] as number;
        textY = overflowState[2] as number;
      }
      if (!placedClean && !isHero && !p.isDirectLine) {
        bandOverflowMisses.set(sigBandFrame.id, (bandOverflowMisses.get(sigBandFrame.id) ?? 0) + 1);
      }
    }

    if (!isHero && !p.isDirectLine) {
      placedCollateralLabels += 1;
    }

    occupiedLabelGrid.insertCoords(textX - 4, textX + pillW + 4, textY - nameSize, textY + 4.5);

    const dateSpanMarkup = showInlineDates
      ? `<tspan dx="${dxSpan.toFixed(1)}${tspanFontAttr}${dateSize.toFixed(1)}${tspanFillAttr}${esc(p.lifespanLabel)}</tspan>`
      : '';

    personLabelsSvg[personIdxById.get(p.id) as number] = `
      <g data-id="${esc(p.id)}" data-qa-label="person">
        <rect x="${(textX - 4.5).toFixed(1)}" y="${(textY - nameSize * 0.82 - 2).toFixed(1)}" width="${pillW.toFixed(1)}" height="${pillH.toFixed(1)}${rectFillTail}
        <text x="${textX.toFixed(1)}" y="${textY.toFixed(1)}${textFontAttr}${nameSize.toFixed(1)}" font-weight="${isHero || p.isDirectLine ? '600' : '500'}" fill="${p.isFocal ? activeTheme.inkStrong : bc.main}${textStrokeTail}${esc(sig.dispName)}${dateSpanMarkup}</text>
        ${portraitSvg}
      </g>
    `;
  }

  const eventCalloutsSvg: string[] = [];
  const calloutDyMags = [38, 62, 90, 122, 158, 198, 240] as const;
  const calloutDxMags = [140, 225, 310, 400, 490] as const;
  for (const { me, ex, pinY } of milestonePins) {
    const cardW = Math.max(
      (String(me.year).length + 3) * 8.2 + me.shortTitle.length * 7.6 + 26,
      me.subtitle.length * 6.8 + 26,
      196
    );
    const cardH = 48;
    const minCardX = plotLeft + 8;
    const maxCardX = plotRight - cardW - 8;
    const minCardY = plotTop + 8;
    const maxCardY = plotBottom - cardH - 8;

    let chosenLeft = 0;
    let chosenTop = 0;
    let hasChosen = false;

    const tryCardAtRow = (
      dx: number,
      cy: number,
      qTop: number,
      qBottom: number,
      minCy: number,
      maxCy: number,
      pad: number
    ): boolean => {
      const rawCx = ex + dx;
      const cx = rawCx < minCardX ? minCardX : Math.min(rawCx, maxCardX);
      if (
        occupiedLabelGrid.firstBlockingRightInRows(
          cx - pad,
          cx + cardW + pad,
          qTop,
          qBottom,
          minCy,
          maxCy
        ) === -Infinity
      ) {
        chosenLeft = cx;
        chosenTop = cy;
        hasChosen = true;
        return true;
      }
      return false;
    };

    const tryCard = (dx: number, dy: number, pad: number): boolean => {
      const rawCx = ex + dx;
      const cx = rawCx < minCardX ? minCardX : Math.min(rawCx, maxCardX);
      const rawCy = pinY + dy - cardH / 2;
      const cy = rawCy < minCardY ? minCardY : Math.min(rawCy, maxCardY);
      if (!occupiedLabelGrid.hasOverlapCoords(cx, cx + cardW, cy, cy + cardH, pad)) {
        chosenLeft = cx;
        chosenTop = cy;
        hasChosen = true;
        return true;
      }
      return false;
    };

    outerDy: for (let di = 0; di < calloutDyMags.length; di += 1) {
      const dyMag = calloutDyMags[di] as number;
      for (let sgn = -1; sgn <= 1; sgn += 2) {
        const dy = sgn * dyMag;
        const rawCy = pinY + dy - cardH / 2;
        const cy = rawCy < minCardY ? minCardY : Math.min(rawCy, maxCardY);
        const qTop = cy - 6;
        const qBottom = cy + cardH + 6;
        const minCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qTop * LABEL_INV_CELL_Y)));
        const maxCy = Math.max(0, Math.min(LABEL_GRID_MAX_ROW, Math.floor(qBottom * LABEL_INV_CELL_Y)));
        if (
          tryCardAtRow(14, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(-cardW - 14, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(-cardW / 2, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(84, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(-cardW - 84, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(168, cy, qTop, qBottom, minCy, maxCy, 6) ||
          tryCardAtRow(-cardW - 168, cy, qTop, qBottom, minCy, maxCy, 6)
        ) {
          break outerDy;
        }
      }
    }

    if (!hasChosen) {
      for (let xi = 0; xi < calloutDxMags.length; xi += 1) {
        const dxMag = calloutDxMags[xi] as number;
        if (
          tryCard(-cardW - dxMag, 0, 6) ||
          tryCard(dxMag, 0, 6) ||
          tryCard(-cardW - dxMag, 42, 6) ||
          tryCard(-cardW - dxMag, -42, 6) ||
          tryCard(dxMag, 42, 6) ||
          tryCard(dxMag, -42, 6)
        ) {
          break;
        }
      }
    }

    if (!hasChosen) {
      const xTryLeft = Math.max(minCardX, Math.min(maxCardX, ex - cardW - 20));
      const xTryRight = Math.max(minCardX, Math.min(maxCardX, ex + 20));
      for (let yScan = plotTop + 12; yScan < plotBottom - cardH - 12; yScan += 52) {
        if (!occupiedLabelGrid.hasOverlapCoords(xTryLeft, xTryLeft + cardW, yScan, yScan + cardH, 5)) {
          chosenLeft = xTryLeft;
          chosenTop = yScan;
          hasChosen = true;
          break;
        }
        if (!occupiedLabelGrid.hasOverlapCoords(xTryRight, xTryRight + cardW, yScan, yScan + cardH, 5)) {
          chosenLeft = xTryRight;
          chosenTop = yScan;
          hasChosen = true;
          break;
        }
      }
    }
    if (!hasChosen) {
      continue;
    }
    const chosenRight = chosenLeft + cardW;
    const chosenBottom = chosenTop + cardH;
    occupiedLabelGrid.insertCoords(chosenLeft, chosenRight, chosenTop, chosenBottom);

    const cardMidY = (chosenTop + chosenBottom) / 2;
    const insideX = ex >= chosenLeft + 12 && ex <= chosenRight - 12;
    let leaderPath: string;
    let endX: number;
    let endY: number;
    if (insideX) {
      endX = ex;
      endY = pinY < chosenTop ? chosenTop : chosenBottom;
      leaderPath = `M${ex.toFixed(1)},${pinY.toFixed(1)} L${endX.toFixed(1)},${endY.toFixed(1)}`;
    } else {
      endX = ex < chosenLeft ? chosenLeft : chosenRight;
      endY = cardMidY;
      const dy = endY - pinY;
      const dx = endX - ex;
      const r = Math.min(5, Math.abs(dy) / 2, Math.abs(dx) / 2);
      const sY = Math.sign(dy);
      const sX = Math.sign(dx);
      leaderPath = `M${ex.toFixed(1)},${pinY.toFixed(1)} L${ex.toFixed(1)},${(endY - sY * r).toFixed(1)} Q${ex.toFixed(1)},${endY.toFixed(1)} ${(ex + sX * r).toFixed(1)},${endY.toFixed(1)} L${endX.toFixed(1)},${endY.toFixed(1)}`;
    }
    const pinColor = me.emphasis ? activeTheme.rubric : activeTheme.gold;
    const pinFill = me.emphasis ? activeTheme.rubricFill : activeTheme.goldBright;

    eventCalloutsSvg.push(`
      <g data-qa-label="event" data-event-id="${esc(me.id)}">
        <path d="${leaderPath}" fill="none" stroke="${pinColor}" stroke-width="1.3" stroke-dasharray="2.5,2.5" opacity="0.86" />
        <circle cx="${endX.toFixed(1)}" cy="${endY.toFixed(1)}" r="2.2" fill="${pinColor}" />
        <polygon points="${ex.toFixed(1)},${(pinY - 8).toFixed(1)} ${(ex + 6.5).toFixed(1)},${pinY.toFixed(1)} ${ex.toFixed(1)},${(pinY + 8).toFixed(1)} ${(ex - 6.5).toFixed(1)},${pinY.toFixed(1)}" fill="${pinFill}" stroke="${activeTheme.plotBg}" stroke-width="1.5" />
        <rect x="${chosenLeft.toFixed(1)}" y="${chosenTop.toFixed(1)}" width="${cardW.toFixed(1)}" height="${cardH.toFixed(1)}" rx="3" fill="${activeTheme.cardHeroBg}" stroke="${pinColor}" stroke-width="1.25" filter="url(#softShadow)" />
        <rect x="${(chosenLeft + 0.8).toFixed(1)}" y="${(chosenTop + 0.8).toFixed(1)}" width="4" height="${(cardH - 1.6).toFixed(1)}" rx="2" fill="${pinColor}" />
        <text x="${(chosenLeft + 12).toFixed(1)}" y="${(chosenTop + 19.5).toFixed(1)}" font-family="${PRINT_MONO_FONT}" font-size="13.5" font-weight="600" fill="${pinColor}" ${TNUM_ATTR}>${me.year} <tspan font-family="${PRINT_SERIF_FONT}" font-size="14.8" font-weight="600" fill="${activeTheme.ink}">· ${esc(me.shortTitle)}</tspan></text>
        <text x="${(chosenLeft + 12).toFixed(1)}" y="${(chosenTop + 38).toFixed(1)}" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.2" fill="${activeTheme.inkMuted}">${esc(me.subtitle)}</text>
      </g>
    `);
  }

  const mapBox = { x: 96, y: 392, w: 334, h: 480 };
  const { mapSvg, leadersSvg } = buildDynamicCorridorMapSvg(archive, mapBox, bandFrames, activeTheme);

  const legendBranchRows = themedBranches.slice(0, 4).map((b, idx) => {
    const y = 176 + idx * 36;
    return `
      <line x1="18" y1="${y}" x2="86" y2="${y}" stroke="${b.main}" stroke-width="3.2" stroke-linecap="round" />
      <text x="98" y="${y + 5}" font-family="${PRINT_SERIF_FONT}" font-size="15" font-weight="600" fill="${b.main}">${esc(shortTitle(b.label, 24))}</text>
    `;
  });

  const focalPerson = archive.focalPerson as PrintPerson;
  const focalName = formatFocalKeyLabel(focalPerson, 31);
  const focalSpouseName = archive.focalSpouse
    ? formatFocalKeyLabel(archive.focalSpouse, 31)
    : 'Allied Lineage';

  const bandTitleById = new Map(
    archive.placeBands.map((b) => [b.id, (b.title.split('&')[0] as string).trim()])
  );
  const formatRoute = (person: PrintPerson | null, fallback: string): string => {
    if (!person) return fallback;
    const tr = archive.trajectories.get(person.id);
    if (!tr || tr.segments.length === 0) return fallback;
    const rawHops: string[] = [];
    for (const s of tr.segments) {
      const name = bandTitleById.get(s.bandId) as string;
      if (rawHops[rawHops.length - 1] !== name) {
        rawHops.push(name);
      }
    }
    if (rawHops.length === 1) {
      return shortTitle(rawHops[0] as string, 28);
    }
    const perHopMax = rawHops.length === 2 ? 14 : 11;
    const hops = rawHops.map((h) => shortTitle(h, perHopMax));
    return shortTitle(hops.join(' → '), 28);
  };

  const photoStatValue =
    archive.placeFrieze.length > 0
      ? `${archive.stats.portraitsCount} + ${archive.placeFrieze.length}`
      : String(archive.stats.portraitsCount);
  const photoStatSub =
    archive.placeFrieze.length > 0
      ? `${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'portrait' : 'portraits'} · ${archive.placeFrieze.length} ${archive.placeFrieze.length === 1 ? 'place view' : 'place views'}`
      : `${archive.stats.portraitsCount} archival ${archive.stats.portraitsCount === 1 ? 'portrait' : 'portraits'} embedded`;

  const leftLegendSvg = `
    <text x="96" y="378" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="2">CARTOGRAPHIC CORRIDOR MAP</text>
    ${mapSvg}
    <text x="96" y="894" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${archive.stats.placesCount} archival ${archive.stats.placesCount === 1 ? 'place' : 'places'} projected from real coordinates</text>
    <text x="96" y="912" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>with ${archive.migrationTransitions} cross-corridor migration ${archive.migrationTransitions === 1 ? 'arc' : 'arcs'}</text>

    <g transform="translate(96, 944)">
      <rect x="0" y="0" width="334" height="620" rx="4" fill="${activeTheme.panelBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
      <text x="18" y="30" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="2">TAPESTRY KEY &amp; THREADS</text>
      <line x1="18" y1="42" x2="316" y2="42" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />

      <line x1="18" y1="74" x2="86" y2="74" stroke="${focalStrokeMain}" stroke-width="6" stroke-linecap="round" />
      <line x1="18" y1="74" x2="86" y2="74" stroke="${focalStrokeCore}" stroke-width="2" stroke-linecap="round" />
      <text x="98" y="71" font-family="${PRINT_SERIF_FONT}" font-size="13.6" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${esc(focalName)}</text>
      <text x="98" y="89" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="11.8" fill="${activeTheme.inkMuted}">${esc(formatRoute(archive.focalPerson, 'Primary gilded focal thread'))}</text>

      <line x1="18" y1="126" x2="86" y2="126" stroke="${spouseStrokeMain}" stroke-width="4.8" stroke-linecap="round" />
      <line x1="18" y1="126" x2="86" y2="126" stroke="${spouseStrokeCore}" stroke-width="1.6" stroke-linecap="round" />
      <text x="98" y="123" font-family="${PRINT_SERIF_FONT}" font-size="13.6" font-weight="600" fill="${activeTheme.accent}" ${TNUM_ATTR}>${esc(focalSpouseName)}</text>
      <text x="98" y="141" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="11.8" fill="${activeTheme.inkMuted}">${esc(formatRoute(archive.focalSpouse, 'Paired focal union thread'))}</text>

      ${legendBranchRows.join('\n')}

      <line x1="18" y1="314" x2="316" y2="314" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />
      <path d="M18,342 C44,342 58,370 86,370" fill="none" stroke="${activeTheme.ink}" stroke-width="2.6" />
      <text x="98" y="353" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="${activeTheme.ink}">Geographic Migration Curve</text>
      <text x="98" y="371" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}">Smooth Bézier shift between bands</text>

      <line x1="52" y1="398" x2="52" y2="434" stroke="${activeTheme.inkMuted}" stroke-width="1.4" stroke-dasharray="2.5,3.5" />
      <circle cx="52" cy="434" r="3.5" fill="${activeTheme.plotBg}" stroke="${activeTheme.ink}" stroke-width="1.5" />
      <text x="98" y="413" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="${activeTheme.ink}">Parent–Child Birth Stitch</text>
      <text x="98" y="431" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}">Drops vertically at child’s birth year</text>

      <line x1="52" y1="458" x2="52" y2="494" stroke="${activeTheme.gold}" stroke-width="1.8" />
      <polygon points="52,470 57,476 52,482 47,476" fill="${activeTheme.goldBright}" stroke="${activeTheme.accent}" stroke-width="1" />
      <text x="98" y="473" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="${activeTheme.ink}">Spouse Marriage Clasp</text>
      <text x="98" y="491" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}">Gilded diamond at documented union</text>

      <polygon points="52,518 59,526 52,534 45,526" fill="${activeTheme.rubricFill}" stroke="${activeTheme.plotBg}" stroke-width="1.3" />
      <text x="98" y="524" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="${activeTheme.rubric}">Historical Milestone Pin</text>
      <text x="98" y="542" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${eventCalloutsSvg.length} ${eventCalloutsSvg.length === 1 ? 'turning point' : 'turning points'} pinned</text>

      <circle cx="52" cy="578" r="15" fill="${activeTheme.eraEven}" stroke="${activeTheme.ink}" stroke-width="1.8" />
      <circle cx="52" cy="578" r="19" fill="none" stroke="${activeTheme.gold}" stroke-width="1.2" />
      <text x="98" y="576" font-family="${PRINT_SERIF_FONT}" font-size="14.5" font-weight="600" fill="${activeTheme.ink}">Archival Portrait Cameo</text>
      <text x="98" y="594" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'archival photograph' : 'archival photographs'} embedded</text>
    </g>

    <g transform="translate(96, 1594)">
      <rect x="0" y="0" width="334" height="751" rx="4" fill="${activeTheme.panelBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
      <text x="18" y="30" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="2">ARCHIVE INVENTORY</text>
      <line x1="18" y1="42" x2="316" y2="42" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />
      ${[
        [
          String(archive.stats.peopleCount),
          archive.stats.peopleCount === 1 ? 'DOCUMENTED LIFE' : 'DOCUMENTED LIVES',
          `${archive.stats.generationsCount} ${archive.stats.generationsCount === 1 ? 'generation' : 'generations'}${archive.stats.redactedCount > 0 ? ` · ${archive.stats.redactedCount} redacted` : ''}`,
        ],
        [
          String(archive.stats.placesCount),
          archive.stats.placesCount === 1 ? 'HISTORICAL PLACE' : 'HISTORICAL PLACES',
          `${archive.placeBands.length} ${archive.placeBands.length === 1 ? 'geographic corridor' : 'geographic corridors'}`,
        ],
        [
          String(archive.stats.spansCount),
          archive.stats.spansCount === 1 ? 'RESIDENCE SPAN' : 'RESIDENCE SPANS',
          'Documented domiciles plotted',
        ],
        [
          String(archive.migrationTransitions),
          archive.migrationTransitions === 1 ? 'MIGRATION ARC' : 'MIGRATION ARCS',
          'Cross-corridor Bézier curves',
        ],
        [
          String(archive.stats.eventsCount),
          archive.stats.eventsCount === 1 ? 'ARCHIVAL EVENT' : 'ARCHIVAL EVENTS',
          `${eventCalloutsSvg.length} ${eventCalloutsSvg.length === 1 ? 'milestone' : 'milestones'} pinned`,
        ],
        [
          photoStatValue,
          archive.stats.portraitsCount + archive.placeFrieze.length === 1
            ? 'ARCHIVAL PHOTOGRAPH'
            : 'ARCHIVAL PHOTOGRAPHS',
          photoStatSub,
        ],
      ]
        .map(
          ([num, lbl, sub], idx) => `
          <g transform="translate(18, ${62 + idx * 82})">
            <text x="0" y="26" font-family="${PRINT_SERIF_FONT}" font-size="28" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${esc(num)}</text>
            <text x="92" y="14" font-family="${PRINT_MONO_FONT}" font-size="11.2" font-weight="600" fill="${activeTheme.accent}" letter-spacing="0.9">${esc(lbl)}</text>
            <text x="92" y="33" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="12.8" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${esc(sub)}</text>
            ${idx < 5 ? `<line x1="0" y1="54" x2="298" y2="54" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />` : ''}
          </g>
        `
        )
        .join('\n')}
      <line x1="18" y1="564" x2="316" y2="564" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />
      <text x="18" y="590" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="1.6">VISUAL DESIGN LINEAGE</text>
      <text x="18" y="616" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">Synthesizing Charles Joseph Minard’s</text>
      <text x="18" y="635" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">Carte Figurative (1869), E.\u00A0J. Marey’s</text>
      <text x="18" y="654" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">Graphical Train Schedule (1885), and</text>
      <text x="18" y="673" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">Sebastian Adams’s Synchronological</text>
      <text x="18" y="692" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">Chart (1871) in Kinloom’s warp-and-</text>
      <text x="18" y="711" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13.5" fill="${activeTheme.inkMuted}">weft archival cartographic language.</text>
    </g>
  `;

  let friezeSectionSvg = '';
  if (hasFrieze) {
    const friezeLeft = 96;
    const friezeRight = 4660;
    const friezeW = friezeRight - friezeLeft;
    const cardGap = 24;
    const cardCount = archive.placeFrieze.length;
    const photoCardW = Math.min(550, (friezeW - cardGap * Math.max(0, cardCount - 1)) / cardCount);
    const totalFriezeW = photoCardW * cardCount + cardGap * Math.max(0, cardCount - 1);
    const startX = friezeLeft + (friezeW - totalFriezeW) / 2;
    const photoTop = 2436;
    const photoImgH = 248;
    const photoCardH = 342;

    const badgeBg = activeTheme.dark ? activeTheme.sheetBg : '#1B2A41';
    const badgeFg = activeTheme.dark ? activeTheme.ink : '#F4EAD7';

    const friezeConnectors: string[] = [];
    const cards = archive.placeFrieze
      .map((sp, i) => {
        const cx = startX + i * (photoCardW + cardGap);
        const clipId = `p5_place_clip_${i}`;
        const cardMidX = cx + photoCardW / 2;
        const targetX = Math.max(plotLeft, Math.min(plotRight, yearToX(sp.year)));
        const targetY = plotBottom;
        const badgeW = sp.dateLabel.length * 8.2 + 20;
        const badgeX = cx + 20;
        friezeConnectors.push(`
          <path d="M${cardMidX.toFixed(1)},${photoTop} C${cardMidX.toFixed(1)},${photoTop - 42} ${targetX.toFixed(1)},${targetY + 42} ${targetX.toFixed(1)},${targetY}" fill="none" stroke="${activeTheme.gold}" stroke-width="1.25" stroke-dasharray="3,3" opacity="0.68" />
          <circle cx="${targetX.toFixed(1)}" cy="${targetY}" r="3.8" fill="${activeTheme.gold}" stroke="${activeTheme.plotBg}" stroke-width="1.2" />
        `);
        return `
          <g>
            <clipPath id="${clipId}"><rect x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" rx="2" /></clipPath>
            <rect x="${cx.toFixed(1)}" y="${photoTop}" width="${photoCardW.toFixed(1)}" height="${photoCardH}" rx="3" fill="${activeTheme.cardBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.4" filter="url(#softShadow)" />
            <rect x="${(cx + 5).toFixed(1)}" y="${photoTop + 5}" width="${(photoCardW - 10).toFixed(1)}" height="${photoCardH - 10}" rx="2" fill="none" stroke="${activeTheme.ruleSubtle}" stroke-width="0.9" />
            <image href="${esc(sp.photoHref)}" x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" clip-path="url(#${clipId})" preserveAspectRatio="xMidYMid slice" filter="url(#sepiaPhoto)" />
            <rect x="${(cx + 12).toFixed(1)}" y="${photoTop + 12}" width="${(photoCardW - 24).toFixed(1)}" height="${photoImgH}" rx="2" fill="none" stroke="${activeTheme.ruleMuted}" stroke-width="1" />
            <rect x="${badgeX.toFixed(1)}" y="${photoTop + 20}" width="${badgeW.toFixed(1)}" height="24" rx="2" fill="${badgeBg}" fill-opacity="0.9" stroke="${badgeFg}" stroke-opacity="0.38" stroke-width="0.8" />
            <text x="${(badgeX + badgeW / 2).toFixed(1)}" y="${photoTop + 36.5}" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="12.5" font-weight="600" fill="${badgeFg}" letter-spacing="0.8" ${TNUM_ATTR}>${esc(sp.dateLabel)}</text>
            <text x="${cardMidX.toFixed(1)}" y="${photoTop + photoImgH + 41}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="18.5" font-weight="600" fill="${activeTheme.ink}">${esc(sp.title)}</text>
            <text x="${cardMidX.toFixed(1)}" y="${photoTop + photoImgH + 63}" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="14.5" fill="${activeTheme.inkMuted}">${esc(sp.subtitle)}</text>
          </g>
        `;
      })
      .join('\n');

    const friezeMinYr = (archive.placeFrieze[0] as (typeof archive.placeFrieze)[number]).year;
    const friezeMaxYr = (
      archive.placeFrieze[archive.placeFrieze.length - 1] as (typeof archive.placeFrieze)[number]
    ).year;
    const friezeSpan = ` (${friezeMinYr === friezeMaxYr ? friezeMinYr : `${friezeMinYr}–${friezeMaxYr}`})`;
    const friezeHeader = `ARCHIVAL PLACE GALLERY · CHRONOLOGICAL LANDMARKS${friezeSpan}`;
    const friezeLineX = Math.min(4600, 96 + friezeHeader.length * 10.6 + 24);

    friezeSectionSvg = `
      <g>
        ${friezeConnectors.join('\n')}
        <rect x="92" y="2399" width="${(friezeLineX - 104).toFixed(0)}" height="22" fill="${activeTheme.plotBg}" />
        <text x="96" y="2414" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="2.4" ${TNUM_ATTR}>${esc(friezeHeader)}</text>
        <line x1="${friezeLineX.toFixed(0)}" y1="2410" x2="4660" y2="2410" stroke="${activeTheme.ruleSubtle}" stroke-width="1" />
        ${cards}
      </g>
    `;
  }

  const yearSpan = formatYearSpan(archive.minBirth, archive.maxDeath);
  const fullHeaderTitle = `${archive.title.toUpperCase()} · SPACE–TIME TAPESTRY`;
  const headerTitleSize = Math.min(
    52,
    Math.max(30, Math.floor(3800 / Math.max(1, fullHeaderTitle.length * 0.62)))
  );

  // Dynamic 1:1 colophon print scale ruler
  const scaleInches = Math.max(1, Math.min(4, Math.floor(420 / platePxPerInch)));
  const scaleTotalW = scaleInches * platePxPerInch;
  const scaleGroupX = W / 2 - scaleTotalW / 2;
  const colophonScaleTicks = Array.from({ length: scaleInches + 1 }, (_, idx) => {
    const tx = idx * platePxPerInch;
    return `
      <line x1="${tx.toFixed(1)}" y1="10" x2="${tx.toFixed(1)}" y2="26" stroke="${activeTheme.inkMuted}" stroke-width="1.4" />
      <text x="${tx.toFixed(1)}" y="42" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${idx}"</text>
    `;
  }).join('\n');

  const warmPortraitMatrix =
    activeTheme.id === 'parchment'
      ? '0.92 0.10 0.03 0 0.02  0.06 0.86 0.04 0 0.01  0.03 0.08 0.72 0 0  0 0 0 1 0'
      : activeTheme.portraitFilterMatrix;

  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}">
  <defs>
    <filter id="paperGrain" x="0%" y="0%" width="100%" height="100%">
      <feTurbulence type="fractalNoise" baseFrequency="0.65" numOctaves="3" stitchTiles="stitch" result="noise" />
      <feColorMatrix type="matrix" values="${activeTheme.grainMatrix}" />
    </filter>
    <filter id="sepiaWarm">
      <feColorMatrix type="matrix" values="${warmPortraitMatrix}" />
    </filter>
    <filter id="sepiaPhoto">
      <feColorMatrix type="matrix" values="${activeTheme.photoFilterMatrix}" />
    </filter>
    <filter id="softShadow" x="-10%" y="-10%" width="120%" height="125%">
      <feDropShadow dx="0" dy="2" stdDeviation="2.5" flood-color="${activeTheme.shadowColor}" flood-opacity="${activeTheme.shadowOpacity}" />
    </filter>
    ${portraitClipDefs.join('\n')}
  </defs>

  <rect x="0" y="0" width="${W}" height="${H}" fill="${activeTheme.sheetBg}" />
  <rect x="44" y="44" width="${W - 88}" height="${H - 88}" fill="${activeTheme.plotBg}" stroke="${activeTheme.matBevelOuter}" stroke-width="2.4" />
  <rect x="56" y="56" width="${W - 112}" height="${H - 112}" fill="none" stroke="${activeTheme.ruleMuted}" stroke-width="1.1" />
  <rect x="0" y="0" width="${W}" height="${H}" filter="url(#paperGrain)" pointer-events="none" />

  ${[
    [56, 56, 1, 1],
    [W - 56, 56, -1, 1],
    [56, H - 56, 1, -1],
    [W - 56, H - 56, -1, -1],
  ]
    .map(
      ([cx, cy, sx, sy]) => `
      <g transform="translate(${cx},${cy}) scale(${sx},${sy})">
        <path d="M0,26 L0,0 L26,0" fill="none" stroke="${activeTheme.matBevelOuter}" stroke-width="2.4" />
        <rect x="5" y="5" width="7" height="7" fill="${activeTheme.gold}" opacity="0.7" />
      </g>
    `
    )
    .join('\n')}

  <g>
    <rect x="96" y="88" width="334" height="114" rx="3" fill="${activeTheme.panelBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
    <text x="116" y="114" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${activeTheme.rubric}" letter-spacing="2.2">PLATE V · WALL TAPESTRY</text>
    <text x="116" y="141" font-family="${PRINT_SERIF_FONT}" font-size="20" font-weight="600" fill="${activeTheme.ink}">Space–Time Kinship Atlas</text>
    <text x="116" y="166" font-family="${PRINT_MONO_FONT}" font-size="12" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${esc(physicalSizeLabel.toUpperCase())}</text>
    <text x="116" y="188" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="${activeTheme.inkMuted}">After Minard (1869), Marey (1885) &amp; Adams (1871)</text>

    <text x="${W / 2}" dx="2.4" y="112" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="14" font-weight="600" fill="${activeTheme.accentSecondary}" letter-spacing="4.8">KINLOOM ARCHIVAL ATLAS · HISTORICAL EXHIBITION SERIES</text>
    <text x="${W / 2}" dx="1.0" y="170" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-size="${headerTitleSize}" font-weight="600" fill="${activeTheme.ink}" letter-spacing="2">${esc(fullHeaderTitle)}</text>
    <text x="${W / 2}" y="208" text-anchor="middle" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="22.5" fill="${activeTheme.inkSecondary}">${esc(archive.subtitle)}</text>

    <rect x="4326" y="88" width="334" height="114" rx="3" fill="${activeTheme.panelBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1.2" />
    <text x="4346" y="114" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${activeTheme.ink}" letter-spacing="1.8">VERIFIED ARCHIVAL CORPUS</text>
    <text x="4346" y="141" font-family="${PRINT_SERIF_FONT}" font-size="18.5" font-weight="600" fill="${activeTheme.ink}" ${TNUM_ATTR}>${archive.stats.peopleCount} ${archive.stats.peopleCount === 1 ? 'Life' : 'Lives'} · ${archive.stats.placesCount} ${archive.stats.placesCount === 1 ? 'Place' : 'Places'} · ${archive.stats.spansCount} ${archive.stats.spansCount === 1 ? 'Span' : 'Spans'}</text>
    <text x="4346" y="166" font-family="${PRINT_MONO_FONT}" font-size="12" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>${archive.stats.eventsCount} ${archive.stats.eventsCount === 1 ? 'EVENT' : 'EVENTS'} · ${archive.stats.portraitsCount} ${archive.stats.portraitsCount === 1 ? 'PORTRAIT' : 'PORTRAITS'} · ${archive.placeFrieze.length} ${archive.placeFrieze.length === 1 ? 'PLACE VIEW' : 'PLACE VIEWS'}</text>
    <text x="4346" y="188" font-family="${PRINT_SERIF_FONT}" font-style="italic" font-size="13" fill="${activeTheme.rubric}" ${TNUM_ATTR}>${archive.stats.redactedCount > 0 ? `${archive.stats.redactedCount} Living Record${archive.stats.redactedCount === 1 ? '' : 's'} Redacted for Privacy` : 'Public Privacy-Filtered Edition'}</text>

    <line x1="96" y1="226" x2="4660" y2="226" stroke="${activeTheme.ruleMuted}" stroke-width="1.4" />
  </g>

  <g>
    <rect x="${plotLeft}" y="242" width="${plotWidth}" height="32" fill="${activeTheme.eraEven}" stroke="${activeTheme.ruleMuted}" stroke-width="1" />
    <rect x="${plotLeft}" y="274" width="${plotWidth}" height="30" fill="${activeTheme.sheetAltBg}" stroke="${activeTheme.ruleMuted}" stroke-width="1" />
    ${centurySvg}
    ${eraBandWashesSvg.join('\n')}
    ${eraCenturyTicksSvg.join('\n')}
    ${eraBandLabelsSvg.join('\n')}
    ${axisTicksSvg.join('\n')}
  </g>

  <g>
    ${bandBgSvg}
    ${plotGridLinesSvg.join('\n')}
    ${leadersSvg}
    ${leftLegendSvg}
  </g>

  <rect x="${plotLeft}" y="${plotTop}" width="${plotWidth}" height="${totalPlotH}" fill="none" stroke="${activeTheme.gridCentury}" stroke-width="1.6" />

  <g>${kinshipSvg.join('\n')}</g>
  <g>${trajectoryPathsSvg.join('\n')}</g>
  <g>${personLabelsSvg.join('\n')}</g>
  <g>${eventCalloutsSvg.join('\n')}</g>
  ${friezeSectionSvg}

  <g>
    <line x1="96" y1="2814" x2="4660" y2="2814" stroke="${activeTheme.ruleMuted}" stroke-width="1.3" />
    <text x="96" y="2850" font-family="${PRINT_MONO_FONT}" font-size="13" font-weight="600" fill="${activeTheme.ink}" letter-spacing="1.4">COLOPHON · ${esc(archive.title.toUpperCase())}</text>
    <text x="96" y="2876" font-family="${PRINT_SERIF_FONT}" font-size="15.5" fill="${activeTheme.inkMuted}" ${TNUM_ATTR}>Generated from ${archive.stats.peopleCount} documented ${archive.stats.peopleCount === 1 ? 'life' : 'lives'}, ${archive.stats.placesCount} ${archive.stats.placesCount === 1 ? 'place' : 'places'}, ${archive.stats.spansCount} residence ${archive.stats.spansCount === 1 ? 'span' : 'spans'}, ${archive.migrationTransitions} ${archive.migrationTransitions === 1 ? 'migration' : 'migrations'}, and ${eventCalloutsSvg.length} pinned ${eventCalloutsSvg.length === 1 ? 'milestone' : 'milestones'} (${esc(yearSpan)}).${archive.stats.redactedCount > 0 ? ` ${archive.stats.redactedCount} living record${archive.stats.redactedCount === 1 ? '' : 's'} redacted.` : ''}</text>

    <g transform="translate(${scaleGroupX.toFixed(1)}, 2838)">
      <line x1="0" y1="18" x2="${scaleTotalW.toFixed(1)}" y2="18" stroke="${activeTheme.inkMuted}" stroke-width="1.5" />
      ${colophonScaleTicks}
      <text x="${(scaleTotalW / 2).toFixed(1)}" y="6" text-anchor="middle" font-family="${PRINT_MONO_FONT}" font-size="11.5" font-weight="600" fill="${activeTheme.inkSecondary}" letter-spacing="1.6" ${TNUM_ATTR}>1:1 PRINT SCALE · ${esc(physicalSizeLabel.toUpperCase())}</text>
    </g>

    ${renderBuiltWithKinloomBadge({ x: 4524, y: 2838, palette: activeTheme.id, scale: 1.25 })}
  </g>
</svg>`;
}

import type { Place } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildNearbySurveyLinks,
  computeSurveyGeometryMetrics,
  estimateInitialSurveyWidth,
  formatSurveyScopeLabel,
  type ProjectedEdgeIndicator,
  type ProjectedSurveyMarker,
  type SurveyLabelPlacement,
  selectInteractiveMarkerIds,
} from '../components/surveyMap/surveyMapHelpers.js';
import {
  abbreviateSurveyLabel,
  boxesOverlap,
  computeEdgeBadgeLayouts,
  estimateUiTextWidth,
  type SurveyBox,
  type SurveyEdgeBadgeLayout,
  type SurveyEdgeIndicator,
} from './surveyMapLayout.js';

function makePlace(id: string, name: string, lat: number, lng: number): Place {
  return {
    id,
    slug: id,
    name,
    full_name: `${name}, Sangamon County, Illinois`,
    place_type: 'town',
    parent_id: null,
    lat,
    lng,
  };
}

function makeSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (1664525 * state + 1013904223) >>> 0;
    return state / 0x100000000;
  };
}

function referenceComputeEdgeBadgeLayouts(params: {
  readonly edgeIndicators: readonly SurveyEdgeIndicator[];
  readonly width: number;
  readonly height: number;
  readonly fontSize: number;
  readonly compassBox: SurveyBox;
  readonly exclusionBoxes?: readonly SurveyBox[];
}): readonly SurveyEdgeBadgeLayout[] {
  const { edgeIndicators, width, height, fontSize, compassBox, exclusionBoxes = [] } = params;
  const placed: SurveyBox[] = [compassBox, ...exclusionBoxes];
  const layouts: SurveyEdgeBadgeLayout[] = [];
  const badgeH = Math.max(24, Math.ceil(fontSize + 10));
  const framePad = width <= 400 ? 10 : 6;
  const boxGap = 4;

  for (const ind of edgeIndicators) {
    const abbreviated = abbreviateSurveyLabel(ind.place.name);
    const maxNameLen = width <= 400 ? 13 : 16;
    const shortName =
      abbreviated.length > maxNameLen ? `${abbreviated.slice(0, maxNameLen - 1).trimEnd()}…` : abbreviated;
    const text = `${ind.arrow} ${shortName} · ${Math.round(ind.distanceMiles)}\u00A0mi`;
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
      if (!placed.some((p) => boxesOverlap(box, p))) {
        placed.push(box);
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

function referenceSelectInteractiveMarkerIds(
  markers: readonly ProjectedSurveyMarker[],
  pinSeparation: number
): Set<string> {
  const selected = new Set<string>();
  const acceptedPoints: { readonly x: number; readonly y: number }[] = [];
  for (const m of markers) {
    const tooClose = acceptedPoints.some((pt) => Math.hypot(pt.x - m.x, pt.y - m.y) < pinSeparation);
    if (!tooClose) {
      selected.add(m.place.id);
      acceptedPoints.push({ x: m.x, y: m.y });
    }
  }
  return selected;
}

describe('Survey Map spatial index parity', () => {
  it('matches O(N^2) computeEdgeBadgeLayouts bit-for-bit across dense, narrow, wide, and oversized exclusion scenarios', () => {
    const rng = makeSeededRng(42);
    const indicators: SurveyEdgeIndicator[] = Array.from({ length: 120 }, (_, i) => ({
      place: makePlace(`pl_edge_${i}`, i % 3 === 0 ? `Saint LongTownshipName ${i}` : `Town ${i}`, 40, -89),
      distanceMiles: 20 + rng() * 140,
      bearingDeg: Math.floor(rng() * 360),
      edgeX: 10 + rng() * 1180,
      edgeY: 10 + rng() * 580,
      cardinal: 'N',
      arrow: '↑',
    }));

    const exclusionBoxes: SurveyBox[] = [
      // Oversized box (> 64 grid cells) exercises the largeBoxes fallback path
      { x1: 200, x2: 1100, y1: 120, y2: 360 },
      ...Array.from({ length: 60 }, () => {
        const x = rng() * 1160;
        const y = rng() * 560;
        return { x1: x - 12, x2: x + 12, y1: y - 12, y2: y + 12 };
      }),
    ];

    for (const cfg of [
      { width: 1200, height: 600, fontSize: 11.5 },
      { width: 360, height: 190, fontSize: 12.4 },
    ]) {
      const compassBox: SurveyBox = { x1: cfg.width - 34, x2: cfg.width - 2, y1: 2, y2: 34 };
      const params = {
        edgeIndicators: indicators,
        width: cfg.width,
        height: cfg.height,
        fontSize: cfg.fontSize,
        compassBox,
        exclusionBoxes,
      };
      expect(computeEdgeBadgeLayouts(params)).toEqual(referenceComputeEdgeBadgeLayouts(params));
    }
  });

  it('matches O(N^2) selectInteractiveMarkerIds bit-for-bit across dense clusters, exact boundaries, and non-positive separation', () => {
    const rng = makeSeededRng(1337);
    const markers: ProjectedSurveyMarker[] = [
      // Boundary test: exact separation and epsilon below separation
      { place: makePlace('m_origin', 'Origin', 40, -89), distanceMiles: 1, x: 100, y: 100, inRadius: true },
      {
        place: makePlace('m_just_inside', 'Inside', 40, -89),
        distanceMiles: 2,
        x: 100 + 31.9999,
        y: 100,
        inRadius: true,
      },
      {
        place: makePlace('m_exact', 'Exact', 40, -89),
        distanceMiles: 3,
        x: 100 + 32,
        y: 100,
        inRadius: true,
      },
      ...Array.from({ length: 400 }, (_, i) => ({
        place: makePlace(`m_${i}`, `Place ${i}`, 40, -89),
        distanceMiles: 5 + i * 0.1,
        x: -100 + rng() * 900,
        y: -50 + rng() * 400,
        inRadius: true,
      })),
    ];

    for (const sep of [0, -10, Number.NaN, 12, 32, 56]) {
      const actual = [...selectInteractiveMarkerIds(markers, sep)];
      const expected = [...referenceSelectInteractiveMarkerIds(markers, sep)];
      expect(actual).toEqual(expected);
    }
  });

  it('covers surveyMapHelpers width estimation, geometry metrics, nearby link filtering, and scope labels', () => {
    expect(estimateInitialSurveyWidth(true)).toBe(0);
    expect(estimateInitialSurveyWidth(false)).toBe(0);

    const compactMetrics = computeSurveyGeometryMetrics({
      compact: true,
      isNarrow: false,
      measuredWidth: 0,
      scopeMode: 'exact',
    });
    expect(compactMetrics.width).toBe(280);
    expect(compactMetrics.scaleMiles).toBe(15);

    const narrowMetrics = computeSurveyGeometryMetrics({
      compact: false,
      isNarrow: true,
      measuredWidth: 320,
      scopeMode: 'county',
    });
    expect(narrowMetrics.width).toBe(360);
    expect(narrowMetrics.scaleMiles).toBe(25);

    const wideMetrics = computeSurveyGeometryMetrics({
      compact: false,
      isNarrow: false,
      measuredWidth: 800,
      scopeMode: 'radius15',
    });
    expect(wideMetrics.width).toBe(720);

    const p1 = makePlace('p1', 'Alpha', 40, -89);
    const p2 = makePlace('p2', 'Beta', 40.1, -89.1);
    const p3 = makePlace('p3', 'Gamma', 40.5, -89.5);
    const p4 = makePlace('p4', 'Delta', 41.0, -90.0);
    const markers: ProjectedSurveyMarker[] = [
      { place: p1, distanceMiles: 2, x: 100, y: 100, inRadius: true },
      { place: p2, distanceMiles: 4, x: 104, y: 104, inRadius: true },
      { place: p2, distanceMiles: 4, x: 104, y: 104, inRadius: true }, // duplicate seen branch
    ];
    const edgeIndicators: ProjectedEdgeIndicator[] = [
      {
        place: p3,
        distanceMiles: 40,
        bearingDeg: 45,
        edgeX: 300,
        edgeY: 10,
        cardinal: 'NE',
        arrow: '↗',
      },
      {
        place: p4,
        distanceMiles: 55,
        bearingDeg: 90,
        edgeX: 350,
        edgeY: 100,
        cardinal: 'E',
        arrow: '→',
      },
    ];
    const labelPlacement = new Map<string, SurveyLabelPlacement>([
      [
        'p1',
        {
          marker: markers[0]!,
          text: 'Alpha',
          labelX: 110,
          labelY: 100,
          anchor: 'start',
          box: { x1: 105, x2: 145, y1: 90, y2: 110 },
          tier: 1,
          connector: null,
        },
      ],
    ]);
    const nearby = buildNearbySurveyLinks({
      markers,
      edgeIndicators,
      interactiveMarkerIds: new Set(['p1']),
      labelPlacement,
      placedEdgeIds: new Set(['p3']),
    });
    expect(nearby.map((n) => n.place.id)).toEqual(['p2', 'p4']);

    expect(
      formatSurveyScopeLabel({
        scopeMode: 'exact',
        insideCount: 1,
        totalNeighborCount: 2,
        didAutoScale: true,
        effectiveMaxRadiusMiles: 60,
      })
    ).toContain('Exact parcel/town');
    expect(
      formatSurveyScopeLabel({
        scopeMode: 'county',
        insideCount: 1,
        totalNeighborCount: 3,
        didAutoScale: false,
        effectiveMaxRadiusMiles: 65,
      })
    ).toContain('County corridor');
    expect(
      formatSurveyScopeLabel({
        scopeMode: 'radius15',
        insideCount: 2,
        totalNeighborCount: 4,
        didAutoScale: false,
        effectiveMaxRadiusMiles: 42,
      })
    ).toContain('15-mi radius');
  });
});

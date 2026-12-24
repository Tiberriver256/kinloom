import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import type {
  ArchiveBundle,
  KinloomSiteConfig,
  KinshipEdge,
  KinshipPathResult,
  KinshipStep,
  Person,
  Place,
  PlaceDirectoryEntry,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  buildArchivalTreeModel,
  computeArchivalDiagramLayout,
  formatCardLifespan,
  formatEdtfLifespan,
  formatGenerationLabel,
  formatUnionOtherChildrenLabel,
  resolveInitialTreePreferences,
  resolveSemanticZoomLevel,
} from './archivalTreeModel.js';
import {
  formatArchivalEdtfDate,
  formatPublicEdtfDate,
  normalizeEraDesignations,
} from './edtfArchivalFormat.js';
import {
  computeLifespanOverlapSparkline,
  formatKinshipPresentation,
  partitionKinshipTopology,
} from './kinshipPresentation.js';
import {
  buildDirectoryUrlParams,
  buildPeopleDirectoryModel,
  extractAlphabetBucket,
  extractSurnameSortKey,
  formatLivingLifespan,
  formatPersonDirectoryLifespan,
  parseDirectoryFilterUrlParams,
  resolveEraBandId,
} from './peopleDirectoryModel.js';
import {
  buildPlacesDirectorySearchParams,
  buildPlacesDirectorySections,
  classifyPlaceEraBand,
  filterPlacesDirectory,
  getPlaceInitialLetter,
  parsePlaceRegion,
  parsePlacesDirectorySearchParams,
  slicePlacesSection,
} from './placesDirectoryModel.js';
import {
  abbreviateSurveyLabel,
  bearingToCardinal,
  boxesOverlap,
  boxIntersectsCircleStroke,
  boxIntersectsRectStroke,
  boxIntersectsSegment,
  computeBearingDegrees,
  computeCenterLabelPlacement,
  computeEdgeBadgeLayouts,
  computeLeaderEndpoint,
  computeSurveyLabelLayout,
  estimateMonoTextWidth,
  estimateUiTextWidth,
  projectAdaptiveSurveyPlaces,
  type SurveyBox,
} from './surveyMapLayout.js';
import {
  buildRidgelineGeometry,
  buildTimeSearchParams,
  cleanTimeActivityNote,
  computeRangeValueFromPointer,
  ensureTerminalPunctuation,
  extractFirstSentence,
  formatArchivalProse,
  formatCountWithUnit,
  formatGeographicCoordinates,
  formatYearSpan,
  type GeographicCoordinateStyle,
  parseTimeSearchParams,
  type TimeCategoryFilter,
  truncateAtWordBoundary,
} from './timeFormatting.js';
import {
  computeKinshipLoomLabelPlacements,
  computeKinshipLoomLayout,
  computeKinshipLoomSpotlight,
} from './tree/kinshipLoomModel.js';
import {
  estimateTreeLabelWidthPx,
  fitTreeCardNameToWidth,
  formatLineageGroupLabel,
  formatTreeCardName,
  formatTreeCardPlace,
} from './treeNodeDisplay.js';

const HEGEL_SETTINGS = {
  database: hegel.Database.disabled,
  derandomize: true,
  testCases: 50,
} as const;

const PLACE_TYPES = [
  'country',
  'state',
  'county',
  'city',
  'town',
  'township',
  'village',
  'cemetery',
  'farm',
  'other',
] as const;

const LINEAGE_GROUPS = ['pivot_ancestor', 'ancestor', 'descendant', 'collateral', 'spouse'] as const;

const BRANCH_IDS = ['alder_main', 'mercer_west', 'bramwell_east', 'vance_north'] as const;

const GEO_STYLES: readonly GeographicCoordinateStyle[] = [
  'decimal',
  'dms',
  'dms-prime',
  'signed-decimal',
  'signed-dms',
];

const TIME_CATEGORIES: readonly TimeCategoryFilter[] = ['all', 'cited', 'milestones', 'residence', 'context'];

function containsLeakToken(output: string, sourceTexts: readonly string[] = []): boolean {
  const tokens = ['NaN', 'undefined', 'null', 'Infinity'];
  for (const token of tokens) {
    if (output.includes(token) && !sourceTexts.some((s) => s.includes(token))) {
      return true;
    }
  }
  return false;
}

function makePlace(
  idx: number,
  overrides: Partial<Place> & { readonly lat: number; readonly lng: number; readonly name: string }
): Place {
  const { lat, lng, name, ...rest } = overrides;
  return {
    id: `pl_${idx}`,
    slug: `place-${idx}`,
    name,
    full_name: `${name}, Kent County, Michigan, United States`,
    place_type: 'town',
    parent_id: null,
    lat,
    lng,
    ...rest,
  };
}

function makePerson(idx: number, overrides: Partial<Person> = {}): Person {
  const surnames = ['Alder', 'Mercer', 'Bramwell', 'Vance', 'Hale'] as const;
  const given = `Person${idx}`;
  const surname = surnames[idx % surnames.length] ?? 'Alder';
  const birthYear = 1750 + (idx % 20) * 10;
  return {
    id: `per_${idx}`,
    slug: `person-${idx}-${surname.toLowerCase()}`,
    full_name: `${given} ${surname}`,
    given_name: given,
    surname,
    alt_names: [],
    sex: idx % 2 === 0 ? 'M' : 'F',
    is_living: false,
    lineage_group: idx === 0 ? 'pivot_ancestor' : (LINEAGE_GROUPS[idx % LINEAGE_GROUPS.length] ?? 'ancestor'),
    branch: BRANCH_IDS[idx % BRANCH_IDS.length] ?? 'alder_main',
    birth_edtf: String(birthYear),
    death_edtf: String(birthYear + 65),
    birth_year: birthYear,
    death_year: birthYear + 65,
    portrait_url: null,
    event_count: idx % 5,
    primary_place_id: null,
    ...overrides,
  };
}

function makeSiteConfig(): KinloomSiteConfig {
  return {
    site_title: 'Test Archive',
    site_tagline: 'Property test archive',
    default_branch_id: 'alder_main',
    branches: BRANCH_IDS.map((id) => ({
      id,
      label: id.replace('_', ' '),
      short_label: id.split('_')[0] ?? id,
    })),
    migration_eras: [
      { id: 'colonial', label: 'Colonial', start_year: 1600, end_year: 1799 },
      { id: 'frontier', label: 'Frontier', start_year: 1800, end_year: 1899 },
      { id: 'modern', label: 'Modern', start_year: 1900, end_year: 2025 },
    ],
  } as unknown as KinloomSiteConfig;
}

const safeNameGen = gs.sampledFrom([
  'Grand Rapids',
  'Mount Pleasant',
  'Fort Wayne',
  'Saint Joseph',
  'Kent County',
  'Georgetown Township',
  'Hudsonville',
  'New Amsterdam',
  'A',
  'Westmoreland County Agricultural District',
]);

const placeSpecGen = gs.record({
  name: safeNameGen,
  placeType: gs.sampledFrom([...PLACE_TYPES]),
  lat: gs.floats({ minValue: -80, maxValue: 80, allowNan: false, allowInfinity: false }),
  lng: gs.floats({ minValue: -179, maxValue: 179, allowNan: false, allowInfinity: false }),
});

const graphGen = gs.record({
  nodeCount: gs.integers({ minValue: 0, maxValue: 22 }),
  redactedCount: gs.integers({ minValue: 0, maxValue: 3 }),
  mode: gs.sampledFrom(['spine', 'full'] as const),
  allowCycles: gs.booleans(),
  viewportWidth: gs.integers({ minValue: 320, maxValue: 1920 }),
  viewportHeight: gs.integers({ minValue: 240, maxValue: 1200 }),
  rawEdges: gs.arrays(
    gs.record({
      from: gs.integers({ minValue: 0, maxValue: 21 }),
      to: gs.integers({ minValue: 0, maxValue: 21 }),
      relation: gs.sampledFrom(['parent', 'spouse'] as const),
    }),
    { minSize: 0, maxSize: 40 }
  ),
  birthYears: gs.arrays(gs.oneOf(gs.just(null), gs.integers({ minValue: 1620, maxValue: 2020 })), {
    minSize: 22,
    maxSize: 22,
  }),
});

function buildSyntheticGraph(spec: {
  readonly nodeCount: number;
  readonly redactedCount: number;
  readonly allowCycles: boolean;
  readonly rawEdges: readonly {
    readonly from: number;
    readonly to: number;
    readonly relation: 'parent' | 'spouse';
  }[];
  readonly birthYears: readonly (number | null)[];
}): { readonly people: Person[]; readonly kinship: KinshipEdge[] } {
  const people: Person[] = [];
  for (let i = 0; i < spec.nodeCount; i += 1) {
    const birthYear = spec.birthYears[i] ?? null;
    const deathYear = birthYear !== null ? birthYear + (i % 7 === 0 ? 2 : 64) : null;
    people.push(
      makePerson(i, {
        birth_year: birthYear,
        death_year: deathYear,
        birth_edtf: birthYear !== null ? String(birthYear) : '',
        death_edtf: deathYear !== null ? String(deathYear) : '',
      })
    );
  }
  for (let r = 0; r < spec.redactedCount; r += 1) {
    people.push(
      makePerson(spec.nodeCount + r, {
        id: `per_redacted_${r}`,
        slug: `living-${r}`,
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        is_living: true,
        birth_year: null,
        death_year: null,
        birth_edtf: '',
        death_edtf: '',
      })
    );
  }

  const kinship: KinshipEdge[] = [];
  const seen = new Set<string>();
  for (const edge of spec.rawEdges) {
    if (spec.nodeCount === 0) break;
    const fromIdx = edge.from % spec.nodeCount;
    const toIdx = edge.to % spec.nodeCount;
    if (!spec.allowCycles && edge.relation === 'parent' && fromIdx >= toIdx) {
      continue;
    }
    if (edge.relation === 'spouse' && fromIdx === toIdx) {
      continue;
    }
    const key = `${edge.relation}:${fromIdx}:${toIdx}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kinship.push({
      from: `per_${fromIdx}`,
      to: `per_${toIdx}`,
      relation: edge.relation,
    });
    if (edge.relation === 'spouse') {
      const revKey = `spouse:${toIdx}:${fromIdx}`;
      if (!seen.has(revKey)) {
        seen.add(revKey);
        kinship.push({
          from: `per_${toIdx}`,
          to: `per_${fromIdx}`,
          relation: 'spouse',
        });
      }
    }
  }
  return { people, kinship };
}

describe('surveyMapLayout Hegel properties', () => {
  it('geometric primitives are finite, symmetric, and well-behaved across arbitrary coordinates', () => {
    hegel.test((tc) => {
      const lat1 = tc.draw(gs.floats({ minValue: -89, maxValue: 89, allowNan: false, allowInfinity: false }));
      const lng1 = tc.draw(
        gs.floats({ minValue: -180, maxValue: 180, allowNan: false, allowInfinity: false })
      );
      const lat2 = tc.draw(gs.floats({ minValue: -89, maxValue: 89, allowNan: false, allowInfinity: false }));
      const lng2 = tc.draw(
        gs.floats({ minValue: -180, maxValue: 180, allowNan: false, allowInfinity: false })
      );
      const rawAngle = tc.draw(
        gs.floats({ minValue: -10000, maxValue: 10000, allowNan: false, allowInfinity: false })
      );

      const bearing = computeBearingDegrees(lat1, lng1, lat2, lng2);
      expect(Number.isFinite(bearing)).toBe(true);
      expect(bearing).toBeGreaterThanOrEqual(0);
      expect(bearing).toBeLessThan(360);

      const card = bearingToCardinal(rawAngle);
      expect(['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW']).toContain(card.cardinal);
      expect(card.arrow.length).toBeGreaterThan(0);

      const x1 = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }));
      const y1 = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }));
      const w1 = tc.draw(gs.integers({ minValue: 0, maxValue: 400 }));
      const h1 = tc.draw(gs.integers({ minValue: 0, maxValue: 400 }));
      const x2 = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }));
      const y2 = tc.draw(gs.integers({ minValue: 0, maxValue: 1000 }));
      const w2 = tc.draw(gs.integers({ minValue: 0, maxValue: 400 }));
      const h2 = tc.draw(gs.integers({ minValue: 0, maxValue: 400 }));

      const boxA: SurveyBox = { x1, x2: x1 + w1, y1, y2: y1 + h1 };
      const boxB: SurveyBox = { x1: x2, x2: x2 + w2, y1: y2, y2: y2 + h2 };
      expect(boxesOverlap(boxA, boxA)).toBe(true);
      expect(boxesOverlap(boxA, boxB)).toBe(boxesOverlap(boxB, boxA));

      const ep = computeLeaderEndpoint(x2, y2, boxA, 3);
      expect(Number.isFinite(ep.x2)).toBe(true);
      expect(Number.isFinite(ep.y2)).toBe(true);

      expect(typeof boxIntersectsCircleStroke(boxA, x2, y2, w2, 4)).toBe('boolean');
      expect(typeof boxIntersectsRectStroke(boxA, x2, y2, x2 + w2, y2 + h2, 4)).toBe('boolean');
      expect(typeof boxIntersectsSegment(boxA, x1, y1, x2, y2)).toBe('boolean');

      const label = tc.draw(gs.text({ maxSize: 40 }));
      const abbr = abbreviateSurveyLabel(label);
      expect(typeof abbr).toBe('string');
      expect(estimateMonoTextWidth(abbr, 12)).toBeGreaterThanOrEqual(12);
      expect(estimateUiTextWidth(abbr, 12)).toBeGreaterThanOrEqual(14);
    }, HEGEL_SETTINGS);
  });

  it('projectAdaptiveSurveyPlaces, edge badges, center placement, and label layout stay finite and collision-free across viewports 320px-1920px', () => {
    hegel.test((tc) => {
      const width = tc.draw(gs.integers({ minValue: 320, maxValue: 1920 }));
      const height = tc.draw(gs.integers({ minValue: 220, maxValue: 1080 }));
      const maxRadiusMiles = tc.draw(gs.integers({ minValue: 5, maxValue: 250 }));
      const scopeMode = tc.draw(gs.sampledFrom(['exact', 'radius15', 'county'] as const));
      const compact = tc.draw(gs.booleans());
      const centerSpec = tc.draw(placeSpecGen);
      const otherSpecs = tc.draw(gs.arrays(placeSpecGen, { minSize: 0, maxSize: 18 }));

      const center = makePlace(0, {
        name: centerSpec.name,
        place_type: 'town',
        lat: centerSpec.lat,
        lng: centerSpec.lng,
      });
      const allPlaces: Place[] = [
        center,
        ...otherSpecs.map((s, idx) =>
          makePlace(idx + 1, {
            name: `${s.name} ${idx + 1}`,
            place_type: (['country', 'state', 'county', 'town', 'homestead'].includes(s.placeType)
              ? s.placeType
              : 'town') as Place['place_type'],
            lat: s.lat,
            lng: s.lng,
          })
        ),
      ];

      const proj = projectAdaptiveSurveyPlaces({
        center,
        allPlaces,
        width,
        height,
        maxRadiusMiles,
      });

      expect(Number.isFinite(proj.effectiveMaxRadiusMiles)).toBe(true);
      expect(proj.effectiveMaxRadiusMiles).toBeGreaterThanOrEqual(maxRadiusMiles);

      const seenInBounds = new Set<string>();
      for (const m of proj.inBoundsMarkers) {
        expect(seenInBounds.has(m.place.id)).toBe(false);
        seenInBounds.add(m.place.id);
        expect(Number.isFinite(m.x)).toBe(true);
        expect(Number.isFinite(m.y)).toBe(true);
        expect(Number.isFinite(m.distanceMiles)).toBe(true);
        expect(m.x).toBeGreaterThanOrEqual(0);
        expect(m.y).toBeGreaterThanOrEqual(0);
        expect(m.x).toBeLessThanOrEqual(width);
        expect(m.y).toBeLessThanOrEqual(height);
      }

      const seenEdge = new Set<string>();
      for (const ind of proj.edgeIndicators) {
        expect(seenEdge.has(ind.place.id)).toBe(false);
        seenEdge.add(ind.place.id);
        expect(Number.isFinite(ind.edgeX)).toBe(true);
        expect(Number.isFinite(ind.edgeY)).toBe(true);
        expect(Number.isFinite(ind.distanceMiles)).toBe(true);
        expect(Number.isFinite(ind.bearingDeg)).toBe(true);
        expect(ind.edgeX).toBeGreaterThanOrEqual(0);
        expect(ind.edgeY).toBeGreaterThanOrEqual(0);
      }

      const compassBox: SurveyBox = { x1: width - 48, x2: width - 8, y1: 8, y2: 48 };
      const badges = computeEdgeBadgeLayouts({
        edgeIndicators: proj.edgeIndicators,
        width,
        height,
        fontSize: 11,
        compassBox,
      });
      for (let i = 0; i < badges.length; i += 1) {
        const b = badges[i];
        if (!b) continue;
        expect(Number.isFinite(b.rectX)).toBe(true);
        expect(Number.isFinite(b.rectY)).toBe(true);
        expect(Number.isFinite(b.rectW)).toBe(true);
        expect(Number.isFinite(b.rectH)).toBe(true);
        expect(b.rectW).toBeGreaterThan(0);
        expect(b.rectH).toBeGreaterThan(0);
        expect(containsLeakToken(b.text)).toBe(false);
        expect(boxesOverlap(b.box, compassBox)).toBe(false);
        for (let j = i + 1; j < badges.length; j += 1) {
          const other = badges[j];
          if (other) {
            expect(boxesOverlap(b.box, other.box)).toBe(false);
          }
        }
      }

      const isNarrow = width <= 480;
      const cx = width / 2;
      const cy = height / 2;
      const radiusPx = Math.min(width, height) * 0.25;
      const centerPlacement = computeCenterLabelPlacement({
        centerName: center.name,
        markers: proj.inBoundsMarkers,
        edgeBadgeBoxes: badges.map((b) => b.box),
        compassBox,
        cx,
        cy,
        width,
        height,
        compact,
        isNarrow,
        scopeMode,
        radiusPx,
      });
      expect(Number.isFinite(centerPlacement.x)).toBe(true);
      expect(Number.isFinite(centerPlacement.titleY)).toBe(true);
      expect(Number.isFinite(centerPlacement.box.x1)).toBe(true);
      expect(Number.isFinite(centerPlacement.box.x2)).toBe(true);
      expect(centerPlacement.box.x2).toBeGreaterThanOrEqual(centerPlacement.box.x1);
      expect(centerPlacement.box.y2).toBeGreaterThanOrEqual(centerPlacement.box.y1);

      const labels = computeSurveyLabelLayout({
        markers: proj.inBoundsMarkers,
        centerPlacement,
        edgeBadgeBoxes: badges.map((b) => b.box),
        compassBox,
        cx,
        cy,
        width,
        height,
        compact,
        isNarrow,
        scopeMode,
        radiusPx,
      });
      const placedList = [...labels.values()];
      for (let i = 0; i < placedList.length; i += 1) {
        const lbl = placedList[i];
        if (!lbl) continue;
        expect(Number.isFinite(lbl.lx)).toBe(true);
        expect(Number.isFinite(lbl.ly)).toBe(true);
        expect(lbl.box.x1).toBeGreaterThanOrEqual(0);
        expect(lbl.box.y1).toBeGreaterThanOrEqual(0);
        expect(lbl.box.x2).toBeLessThanOrEqual(width);
        expect(lbl.box.y2).toBeLessThanOrEqual(height);
        expect(containsLeakToken(lbl.text)).toBe(false);
        if (lbl.leader) {
          expect(Number.isFinite(lbl.leader.x1)).toBe(true);
          expect(Number.isFinite(lbl.leader.y1)).toBe(true);
          expect(Number.isFinite(lbl.leader.x2)).toBe(true);
          expect(Number.isFinite(lbl.leader.y2)).toBe(true);
        }
        for (let j = i + 1; j < placedList.length; j += 1) {
          const other = placedList[j];
          if (other) {
            expect(boxesOverlap(lbl.box, other.box)).toBe(false);
          }
        }
      }
    }, HEGEL_SETTINGS);
  });
});

describe('Archival Tree, Diagram Layout & Kinship Loom Hegel properties', () => {
  it('buildArchivalTreeModel and computeArchivalDiagramLayout produce finite bounds, unique IDs, and handle empty/disconnected/cyclic graphs', () => {
    hegel.test((tc) => {
      const spec = tc.draw(graphGen);
      const { people, kinship } = buildSyntheticGraph(spec);

      const model = buildArchivalTreeModel({
        people,
        kinship,
        mode: spec.mode,
      });

      expect(model.totalVisibleCount).toBe(model.visiblePeople.length);
      const visibleIds = new Set<string>();
      for (const p of model.visiblePeople) {
        expect(visibleIds.has(p.id)).toBe(false);
        visibleIds.add(p.id);
        expect(p.full_name.trim()).not.toBe('Living');
      }

      const unionIds = new Set<string>();
      for (const u of model.unions) {
        expect(unionIds.has(u.id)).toBe(false);
        unionIds.add(u.id);
      }

      const layout = computeArchivalDiagramLayout(model);

      expect(layout.nodes.length).toBe(layout.byId.size);
      expect(Number.isFinite(layout.bounds.minX)).toBe(true);
      expect(Number.isFinite(layout.bounds.maxX)).toBe(true);
      expect(Number.isFinite(layout.bounds.minY)).toBe(true);
      expect(Number.isFinite(layout.bounds.maxY)).toBe(true);
      expect(layout.bounds.maxX).toBeGreaterThanOrEqual(layout.bounds.minX);
      expect(layout.bounds.maxY).toBeGreaterThanOrEqual(layout.bounds.minY);

      const placedIds = new Set<string>();
      for (const n of layout.nodes) {
        expect(placedIds.has(n.person.id)).toBe(false);
        placedIds.add(n.person.id);
        expect(Number.isFinite(n.x)).toBe(true);
        expect(Number.isFinite(n.y)).toBe(true);
        expect(Number.isFinite(n.width)).toBe(true);
        expect(Number.isFinite(n.height)).toBe(true);
        expect(n.width).toBeGreaterThan(0);
        expect(n.height).toBeGreaterThan(0);
      }

      for (const hub of layout.hubs) {
        expect(Number.isFinite(hub.x)).toBe(true);
        expect(Number.isFinite(hub.y)).toBe(true);
        expect(Number.isFinite(hub.connectorY)).toBe(true);
        expect(Number.isFinite(hub.leftX)).toBe(true);
        expect(Number.isFinite(hub.rightX)).toBe(true);
      }

      for (const bus of layout.buses) {
        expect(Number.isFinite(bus.hubX)).toBe(true);
        expect(Number.isFinite(bus.hubY)).toBe(true);
        expect(Number.isFinite(bus.busY)).toBe(true);
        expect(Number.isFinite(bus.railMinX)).toBe(true);
        expect(Number.isFinite(bus.railMaxX)).toBe(true);
        for (const pt of bus.stemPoints) {
          expect(Number.isFinite(pt.x)).toBe(true);
          expect(Number.isFinite(pt.y)).toBe(true);
        }
        for (const drop of bus.childDrops) {
          expect(Number.isFinite(drop.x)).toBe(true);
          expect(Number.isFinite(drop.toY)).toBe(true);
          for (const pt of drop.points) {
            expect(Number.isFinite(pt.x)).toBe(true);
            expect(Number.isFinite(pt.y)).toBe(true);
          }
        }
      }

      for (const band of layout.genBands) {
        expect(Number.isFinite(band.y)).toBe(true);
        expect(Number.isFinite(band.height)).toBe(true);
        expect(band.height).toBeGreaterThanOrEqual(0);
        expect(containsLeakToken(band.label)).toBe(false);
        expect(containsLeakToken(band.yearRange)).toBe(false);
      }
    }, HEGEL_SETTINGS);
  });

  it('computeKinshipLoomLayout, label placements, and spotlight stay finite with unique IDs across 320px-1920px viewports', () => {
    hegel.test((tc) => {
      const spec = tc.draw(graphGen);
      const { people, kinship } = buildSyntheticGraph(spec);
      const model = buildArchivalTreeModel({ people, kinship, mode: spec.mode });

      const loom = computeKinshipLoomLayout({
        model,
        width: spec.viewportWidth,
        height: spec.viewportHeight,
      });

      expect(loom.width).toBe(spec.viewportWidth);
      expect(loom.height).toBe(spec.viewportHeight);
      expect(Number.isFinite(loom.minYear)).toBe(true);
      expect(Number.isFinite(loom.maxYear)).toBe(true);
      expect(loom.maxYear).toBeGreaterThanOrEqual(loom.minYear);

      const nodeIds = new Set<string>();
      for (const node of loom.nodes) {
        expect(nodeIds.has(node.person.id)).toBe(false);
        nodeIds.add(node.person.id);
        expect(Number.isFinite(node.x)).toBe(true);
        expect(Number.isFinite(node.y)).toBe(true);
        expect(node.x).toBeGreaterThanOrEqual(0);
        expect(node.y).toBeGreaterThanOrEqual(0);
        expect(Number.isFinite(node.effectiveYear)).toBe(true);
      }

      const threadIds = new Set<string>();
      for (const th of loom.threads) {
        expect(threadIds.has(th.id)).toBe(false);
        threadIds.add(th.id);
        expect(containsLeakToken(th.path)).toBe(false);
      }

      for (const tick of loom.decadeTicks) {
        expect(Number.isFinite(tick.year)).toBe(true);
        expect(Number.isFinite(tick.y)).toBe(true);
      }

      const visibleSet = new Set(loom.nodes.map((n) => n.person.id));
      const priorityId = loom.nodes[0]?.person.id ?? null;
      const placements = computeKinshipLoomLabelPlacements({
        nodes: loom.nodes,
        visiblePersonIds: visibleSet,
        width: spec.viewportWidth,
        height: spec.viewportHeight,
        priorityPersonId: priorityId,
      });
      expect(placements.size).toBe(loom.nodes.length);
      for (const placement of placements.values()) {
        expect(Number.isFinite(placement.x)).toBe(true);
        expect(Number.isFinite(placement.y)).toBe(true);
        expect(Number.isFinite(placement.width)).toBe(true);
        expect(Number.isFinite(placement.height)).toBe(true);
        expect(Number.isFinite(placement.boxX)).toBe(true);
        expect(Number.isFinite(placement.boxY)).toBe(true);
        expect(placement.width).toBeGreaterThan(0);
        expect(placement.height).toBeGreaterThan(0);
      }

      const spotlight = computeKinshipLoomSpotlight(model, priorityId);
      if (priorityId) {
        expect(spotlight).not.toBeNull();
        expect(spotlight?.highlightedPersonIds.has(priorityId)).toBe(true);
        expect(spotlight?.ancestorCount).toBeGreaterThanOrEqual(0);
        expect(spotlight?.descendantCount).toBeGreaterThanOrEqual(0);
      } else {
        expect(spotlight).toBeNull();
      }
    }, HEGEL_SETTINGS);
  });

  it('handles larger graphs (35-55 people) cleanly with finite bounds and unique nodes', () => {
    hegel.test(
      (tc) => {
        const count = tc.draw(gs.integers({ minValue: 35, maxValue: 55 }));
        const mode = tc.draw(gs.sampledFrom(['spine', 'full'] as const));
        const people = Array.from({ length: count }, (_, i) => makePerson(i));
        const kinship: KinshipEdge[] = [];
        for (let i = 1; i < count; i += 1) {
          const parentIdx = Math.floor((i - 1) / 3);
          kinship.push({ from: `per_${parentIdx}`, to: `per_${i}`, relation: 'parent' });
        }
        const model = buildArchivalTreeModel({ people, kinship, mode });
        const layout = computeArchivalDiagramLayout(model);
        const loom = computeKinshipLoomLayout({ model, width: 1280, height: 720 });

        expect(layout.nodes.length).toBe(layout.byId.size);
        expect(Number.isFinite(layout.bounds.maxX - layout.bounds.minX)).toBe(true);
        expect(Number.isFinite(layout.bounds.maxY - layout.bounds.minY)).toBe(true);
        expect(loom.nodes.length).toBe(model.visiblePeople.length);
      },
      { ...HEGEL_SETTINGS, testCases: 15 }
    );
  });

  it('tree helper formatters produce safe non-leaking strings across arbitrary inputs', () => {
    hegel.test((tc) => {
      const vw = tc.draw(gs.integers({ minValue: 320, maxValue: 1920 }));
      const zoom = tc.draw(gs.floats({ minValue: 0.05, maxValue: 4, allowNan: false, allowInfinity: false }));
      const genIdx = tc.draw(gs.integers({ minValue: 0, maxValue: 50 }));
      const hiddenCount = tc.draw(gs.integers({ minValue: 0, maxValue: 50 }));
      const totalCollateral = tc.draw(gs.integers({ minValue: 0, maxValue: 50 }));
      const visibleChildren = tc.draw(gs.integers({ minValue: 0, maxValue: 20 }));
      const isExpanded = tc.draw(gs.booleans());
      const mode = tc.draw(gs.sampledFrom(['spine', 'full'] as const));
      const birthYear = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1500, maxValue: 2025 })));
      const deathYear = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1500, maxValue: 2025 })));
      const isLiving = tc.draw(gs.booleans());

      const prefs = resolveInitialTreePreferences(vw);
      expect(['roll', 'diagram', 'loom']).toContain(prefs.surface);
      expect(['spine', 'full']).toContain(prefs.mode);
      expect(['overview', 'compact', 'detail']).toContain(resolveSemanticZoomLevel(zoom));

      const genLabel = formatGenerationLabel(genIdx);
      expect(containsLeakToken(genLabel)).toBe(false);

      const otherLabels = formatUnionOtherChildrenLabel({
        hiddenCount,
        totalCollateralCount: totalCollateral,
        visibleChildCount: visibleChildren,
        isExpanded,
        mode,
      });
      expect(containsLeakToken(otherLabels.buttonLabel)).toBe(false);
      expect(containsLeakToken(otherLabels.compactLabel)).toBe(false);
      expect(containsLeakToken(otherLabels.ariaLabel)).toBe(false);

      const cardLife = formatCardLifespan({
        birth_year: birthYear,
        death_year: deathYear,
        is_living: isLiving,
      });
      const edtfLife = formatEdtfLifespan({
        birth_edtf: birthYear !== null ? String(birthYear) : '',
        death_edtf: deathYear !== null ? String(deathYear) : '',
        birth_year: birthYear,
        death_year: deathYear,
        is_living: isLiving,
      });
      expect(containsLeakToken(cardLife)).toBe(false);
      expect(containsLeakToken(edtfLife)).toBe(false);
    }, HEGEL_SETTINGS);
  });
});

describe('edtfArchivalFormat Hegel properties', () => {
  it('formatArchivalEdtfDate and formatPublicEdtfDate are total, deterministic, and leak-free on arbitrary strings and structured EDTF inputs', () => {
    hegel.test((tc) => {
      const input = tc.draw(
        gs.oneOf<string | number | null | undefined>(
          gs.just(null),
          gs.just(undefined),
          gs.text({ maxSize: 40 }),
          gs.integers({ minValue: -3000, maxValue: 3000 }),
          gs.sampledFrom([
            '1778-01-05',
            '1781~',
            '1850?',
            '189X',
            '189X~',
            '/1820',
            '1820/',
            '../1820',
            '1820/..',
            '/',
            '../..',
            '1731/2',
            '1731/32~',
            '1731/2-02-14',
            '1731/2-02',
            '11/21 July 1605',
            '-44',
            '-44/-27',
            '50 A.D.',
            '176 B.C.E.',
            '1900-99-99',
            '1900-00-00',
            '1900-13',
          ])
        )
      );

      const archival1 = formatArchivalEdtfDate(input);
      const archival2 = formatArchivalEdtfDate(input, { register: 'archival' });
      const pub1 = formatPublicEdtfDate(input);
      const pub2 = formatArchivalEdtfDate(input, { register: 'public' });

      expect(archival1).toBe(archival2);
      expect(pub1).toBe(pub2);
      expect(typeof archival1).toBe('string');
      expect(typeof pub1).toBe('string');

      const src = typeof input === 'string' ? [input] : [];
      expect(containsLeakToken(archival1, src)).toBe(false);
      expect(containsLeakToken(pub1, src)).toBe(false);
    }, HEGEL_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: packages/ui/src/lib/edtfArchivalFormat.ts:95-105
  // Shrunk counterexample: edtf = NaN (also Infinity, -Infinity).
  // formatArchivalEdtfDate accepts `number` but does not check `Number.isFinite(edtf)` before `String(edtf).trim()`,
  // leaking literal `"NaN"` / `"Infinity"` into formatted display strings instead of returning `"Undated"`.
  it('formatArchivalEdtfDate handles non-finite numeric inputs without leaking NaN or Infinity', () => {
    hegel.test(
      (tc) => {
        const val = tc.draw(gs.sampledFrom([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]));
        const out = formatArchivalEdtfDate(val);
        expect(containsLeakToken(out)).toBe(false);
      },
      { ...HEGEL_SETTINGS, testCases: 10 }
    );
  });

  it('normalizeEraDesignations is total and idempotent', () => {
    hegel.test((tc) => {
      const raw = tc.draw(
        gs.oneOf(
          gs.text({ maxSize: 50 }),
          gs.sampledFrom(['50 A.D.', '176 B.C.E.', '44 B.C.', '2024 C.E.', 'AD 50', '4th century A.D.'])
        )
      );
      const once = normalizeEraDesignations(raw);
      const twice = normalizeEraDesignations(once);
      expect(twice).toBe(once);
    }, HEGEL_SETTINGS);
  });
});

describe('timeFormatting Hegel properties', () => {
  it('formatCountWithUnit, formatYearSpan, and formatGeographicCoordinates are total, deterministic, and leak-free', () => {
    hegel.test((tc) => {
      const count = tc.draw(
        gs.oneOf(
          gs.integers({ minValue: -100000, maxValue: 100000 }),
          gs.floats({ allowNan: true, allowInfinity: true })
        )
      );
      const countStr = formatCountWithUnit(count, 'record', 'records');
      expect(countStr).toBe(formatCountWithUnit(count, 'record', 'records'));
      expect(containsLeakToken(countStr)).toBe(false);

      const startYear = tc.draw(
        gs.oneOf<string | number | null | undefined>(
          gs.just(null),
          gs.just(undefined),
          gs.integers({ minValue: -500, maxValue: 2500 }),
          gs.text({ maxSize: 12 })
        )
      );
      const endYear = tc.draw(
        gs.oneOf<string | number | null | undefined>(
          gs.just(null),
          gs.just(undefined),
          gs.integers({ minValue: -500, maxValue: 2500 }),
          gs.text({ maxSize: 12 })
        )
      );
      const span = formatYearSpan(startYear, endYear);
      expect(span).toBe(formatYearSpan(startYear, endYear));
      const spanSources = [
        typeof startYear === 'string' ? startYear : '',
        typeof endYear === 'string' ? endYear : '',
      ];
      expect(containsLeakToken(span, spanSources)).toBe(false);

      const lat = tc.draw(gs.floats({ allowNan: true, allowInfinity: true }));
      const lng = tc.draw(gs.floats({ allowNan: true, allowInfinity: true }));
      const style = tc.draw(gs.sampledFrom([...GEO_STYLES]));
      const geo = formatGeographicCoordinates(lat, lng, style);
      expect(geo).toBe(formatGeographicCoordinates(lat, lng, style));
      expect(containsLeakToken(geo)).toBe(false);
    }, HEGEL_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM: packages/ui/src/lib/timeFormatting.ts:53-70
  // Shrunk counterexample: startYear = NaN, endYear = 1900 -> returns `"NaN–1900"` (also leaks `"Infinity"`).
  // formatYearSpan coerces numeric arguments via `String(startYear).trim()` without checking `Number.isFinite(...)`.
  it('formatYearSpan does not leak NaN or Infinity when passed non-finite numbers', () => {
    hegel.test(
      (tc) => {
        const bad = tc.draw(gs.sampledFrom([Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]));
        const out = formatYearSpan(bad, 1900);
        expect(containsLeakToken(out)).toBe(false);
      },
      { ...HEGEL_SETTINGS, testCases: 10 }
    );
  });

  it('prose formatting, punctuation, truncation, and note cleaning are total and respect length bounds', () => {
    hegel.test((tc) => {
      const text = tc.draw(gs.text({ maxSize: 260 }));
      const maxLen = tc.draw(gs.integers({ minValue: 2, maxValue: 200 }));

      const prose = formatArchivalProse(text);
      expect(prose).toBe(formatArchivalProse(text));
      expect(containsLeakToken(prose, [text])).toBe(false);

      const punctuated = ensureTerminalPunctuation(text);
      expect(containsLeakToken(punctuated, [text])).toBe(false);

      const truncated = truncateAtWordBoundary(text, maxLen);
      expect(truncated.length).toBeLessThanOrEqual(maxLen);
      expect(containsLeakToken(truncated, [text])).toBe(false);

      const first = extractFirstSentence(text);
      expect(containsLeakToken(first, [text])).toBe(false);

      const cleaned = cleanTimeActivityNote(text, null, maxLen);
      expect(cleaned.length).toBeLessThanOrEqual(maxLen);
      expect(containsLeakToken(cleaned, [text])).toBe(false);
    }, HEGEL_SETTINGS);
  });

  it('computeRangeValueFromPointer, buildRidgelineGeometry, and URL param helpers stay finite and valid', () => {
    hegel.test((tc) => {
      const clientX = tc.draw(
        gs.oneOf(
          gs.floats({ minValue: -500, maxValue: 2500, allowNan: false, allowInfinity: false }),
          gs.just(Number.NaN),
          gs.just(Number.POSITIVE_INFINITY)
        )
      );
      const trackLeft = tc.draw(
        gs.floats({ minValue: -200, maxValue: 500, allowNan: false, allowInfinity: false })
      );
      const trackWidth = tc.draw(
        gs.oneOf(
          gs.floats({ minValue: -10, maxValue: 1000, allowNan: false, allowInfinity: false }),
          gs.just(Number.NaN)
        )
      );
      const min = tc.draw(gs.integers({ minValue: 1600, maxValue: 1900 }));
      const max = tc.draw(gs.integers({ minValue: 1600, maxValue: 2025 }));
      const step = tc.draw(gs.integers({ minValue: 0, maxValue: 10 }));

      const val = computeRangeValueFromPointer({ clientX, trackLeft, trackWidth, min, max, step });
      if (val !== null) {
        expect(Number.isFinite(val)).toBe(true);
        if (max >= min) {
          expect(val).toBeGreaterThanOrEqual(min);
          expect(val).toBeLessThanOrEqual(max);
        }
      }

      const densityLen = tc.draw(gs.integers({ minValue: 0, maxValue: 40 }));
      const startYear = tc.draw(gs.integers({ minValue: 1650, maxValue: 1900 }));
      const aliveCounts = tc.draw(
        gs.arrays(gs.integers({ minValue: 0, maxValue: 50 }), { minSize: densityLen, maxSize: densityLen })
      );
      const eventCounts = tc.draw(
        gs.arrays(gs.integers({ minValue: 0, maxValue: 20 }), { minSize: densityLen, maxSize: densityLen })
      );
      const density = aliveCounts.map((aliveCount, i) => ({
        year: startYear + i,
        aliveCount,
        eventCount: eventCounts[i] ?? 0,
      }));
      const width = tc.draw(gs.integers({ minValue: 100, maxValue: 1200 }));
      const height = tc.draw(gs.integers({ minValue: 16, maxValue: 200 }));
      const activeYear = tc.draw(gs.integers({ minValue: 1500, maxValue: 2100 }));

      const ridge = buildRidgelineGeometry(density, activeYear, width, height);
      expect(Number.isFinite(ridge.activeX)).toBe(true);
      expect(ridge.activeX).toBeGreaterThanOrEqual(0);
      expect(ridge.activeX).toBeLessThanOrEqual(width);
      expect(containsLeakToken(ridge.linePath)).toBe(false);
      expect(containsLeakToken(ridge.areaPath)).toBe(false);

      const category = tc.draw(gs.sampledFrom([...TIME_CATEGORIES]));
      const validEras = new Set(['colonial', 'frontier', 'modern']);
      const era = tc.draw(gs.sampledFrom(['all', 'colonial', 'frontier', 'modern']));
      const builtParams = buildTimeSearchParams({ year: 1850, category, era });
      const parsed = parseTimeSearchParams(builtParams, validEras);
      expect(parsed.year).toBe(1850);
      expect(parsed.category).toBe(category);
      expect(parsed.era).toBe(era);
    }, HEGEL_SETTINGS);
  });
});

describe('treeNodeDisplay Hegel properties', () => {
  it('formatLineageGroupLabel, estimateTreeLabelWidthPx, fitTreeCardNameToWidth, formatTreeCardName, and formatTreeCardPlace are safe and bounded', () => {
    hegel.test((tc) => {
      const group = tc.draw(gs.oneOf(gs.sampledFrom([...LINEAGE_GROUPS]), gs.text({ maxSize: 30 })));
      const groupLabel = formatLineageGroupLabel(group);
      expect(typeof groupLabel).toBe('string');
      expect(containsLeakToken(groupLabel, [group])).toBe(false);

      const fullName = tc.draw(
        gs.oneOf(
          gs.text({ maxSize: 80 }),
          gs.sampledFrom([
            'John William "Jack" Alexander Alder Jr.',
            'Mary Elizabeth Van Der Berg III',
            'Anna',
            '   ',
            'Charles Montgomery Burns IV',
          ])
        )
      );
      const fontSizePx = tc.draw(
        gs.floats({ minValue: 8, maxValue: 24, allowNan: false, allowInfinity: false })
      );
      const maxWidthPx = tc.draw(gs.integers({ minValue: 24, maxValue: 260 }));
      const maxChars = tc.draw(gs.integers({ minValue: 4, maxValue: 40 }));

      const widthPx = estimateTreeLabelWidthPx(fullName, fontSizePx);
      expect(Number.isFinite(widthPx)).toBe(true);
      expect(widthPx).toBeGreaterThanOrEqual(0);

      const fitted = fitTreeCardNameToWidth(fullName, maxWidthPx, fontSizePx);
      expect(fitted).toBe(fitTreeCardNameToWidth(fullName, maxWidthPx, fontSizePx));
      expect(containsLeakToken(fitted, [fullName])).toBe(false);
      if (fitted.length > 2) {
        expect(estimateTreeLabelWidthPx(fitted, fontSizePx)).toBeLessThanOrEqual(maxWidthPx + 0.001);
      }

      const formatted = formatTreeCardName(fullName, maxChars);
      expect(formatted).toBe(formatTreeCardName(fullName, maxChars));
      expect(formatted.length).toBeLessThanOrEqual(maxChars + 2);
      expect(containsLeakToken(formatted, [fullName])).toBe(false);

      const placeName = tc.draw(
        gs.oneOf(
          gs.sampledFrom([
            'Township 4',
            'Justice Precinct 2',
            'Kent County',
            'Ottawa County',
            'Hudsonville',
            'Very Long Historical Parish Settlement County',
          ]),
          gs.text({ minSize: 1, maxSize: 40 })
        )
      );
      const parentPlace = makePlace(100, { name: 'Ottawa County', lat: 42.9, lng: -85.9 });
      const childPlace = makePlace(101, {
        name: placeName,
        parent_id: 'pl_100',
        lat: 42.9,
        lng: -85.9,
      });
      const placesById = new Map<string, Place>([
        [parentPlace.id, parentPlace],
        [childPlace.id, childPlace],
      ]);
      const placeMaxChars = tc.draw(gs.integers({ minValue: 2, maxValue: 30 }));
      const formattedPlace = formatTreeCardPlace(childPlace, placesById, placeMaxChars);
      expect(formattedPlace.length).toBeLessThanOrEqual(placeMaxChars);
      expect(containsLeakToken(formattedPlace, [placeName])).toBe(false);
      expect(formatTreeCardPlace(undefined, placesById, placeMaxChars)).toBe('');
    }, HEGEL_SETTINGS);
  });
});

describe('kinshipPresentation Hegel properties', () => {
  it('formatKinshipPresentation, partitionKinshipTopology, and computeLifespanOverlapSparkline produce safe strings and finite geometry', () => {
    hegel.test((tc) => {
      const fromId = tc.draw(gs.sampledFrom(['per_a', 'per_b']));
      const toId = tc.draw(gs.sampledFrom(['per_a', 'per_b']));
      const connected = tc.draw(gs.booleans());
      const relationshipLabel = tc.draw(
        gs.sampledFrom([
          '2nd cousin once removed',
          'great-grandmother of',
          'father of',
          'sibling',
          'half-sister of',
        ])
      );
      const nodeCount = tc.draw(gs.integers({ minValue: 0, maxValue: 8 }));
      const personIds = Array.from({ length: nodeCount }, (_, i) => `per_${i}`);
      const stepCount = tc.draw(gs.integers({ minValue: 0, maxValue: 8 }));
      const relations = tc.draw(
        gs.arrays(gs.sampledFrom(['parent', 'child', 'spouse'] as const), {
          minSize: stepCount,
          maxSize: stepCount,
        })
      );
      const steps: KinshipStep[] = relations.map((relation, i) => ({
        fromId: `per_${i}`,
        toId: `per_${i + 1}`,
        relation,
      }));

      const result: KinshipPathResult = {
        connected,
        steps,
        personIds,
        relationshipLabel,
        overlapYears: null,
        sharedPlaces: [],
      };

      const pres = formatKinshipPresentation({
        fromId,
        toId,
        personAName: 'Alice Alder',
        personBName: 'Benjamin Mercer',
        result,
      });
      for (const field of [
        pres.headingPrefix,
        pres.highlight,
        pres.headingSuffix,
        pres.subtitle,
        pres.hopsValue,
        pres.sharedPlacesEmptyText,
      ]) {
        expect(typeof field).toBe('string');
        expect(containsLeakToken(field)).toBe(false);
      }

      const topo = partitionKinshipTopology(personIds, steps);
      expect(topo.orderedNodes.length).toBe(personIds.length);
      if (topo.topology === 'v') {
        expect(topo.apex).not.toBeNull();
        expect(topo.ascending.length + 1 + topo.descending.length).toBe(topo.orderedNodes.length);
      } else {
        expect(topo.apex).toBeNull();
        expect(topo.ascending.length).toBe(0);
        expect(topo.descending.length).toBe(0);
      }

      const birthA = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1650, maxValue: 2010 })));
      const deathA = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1650, maxValue: 2025 })));
      const livingA = tc.draw(gs.booleans());
      const birthB = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1650, maxValue: 2010 })));
      const deathB = tc.draw(gs.oneOf(gs.just(null), gs.integers({ minValue: 1650, maxValue: 2025 })));
      const livingB = tc.draw(gs.booleans());
      const hasOverlap = tc.draw(gs.booleans());

      const overlapYears =
        hasOverlap && birthA !== null && birthB !== null
          ? {
              start: Math.max(birthA, birthB),
              end: Math.max(birthA, birthB) + 10,
              durationYears: 10,
            }
          : null;

      const sparkline = computeLifespanOverlapSparkline(
        { birth_year: birthA, death_year: deathA, is_living: livingA },
        { birth_year: birthB, death_year: deathB, is_living: livingB },
        overlapYears,
        2026
      );

      if (birthA === null || birthB === null) {
        expect(sparkline).toBeNull();
      } else {
        expect(sparkline).not.toBeNull();
        if (sparkline) {
          expect(Number.isFinite(sparkline.minYear)).toBe(true);
          expect(Number.isFinite(sparkline.maxYear)).toBe(true);
          expect(sparkline.maxYear).toBeGreaterThanOrEqual(sparkline.minYear);
          for (const bar of [sparkline.personA, sparkline.personB]) {
            expect(Number.isFinite(bar.leftPct)).toBe(true);
            expect(Number.isFinite(bar.widthPct)).toBe(true);
            expect(bar.leftPct).toBeGreaterThanOrEqual(0);
            expect(bar.leftPct).toBeLessThanOrEqual(100);
            expect(bar.widthPct).toBeGreaterThanOrEqual(2);
          }
          if (sparkline.overlap) {
            expect(Number.isFinite(sparkline.overlap.leftPct)).toBe(true);
            expect(Number.isFinite(sparkline.overlap.widthPct)).toBe(true);
            expect(sparkline.overlap.widthPct).toBeGreaterThanOrEqual(2);
          }
        }
      }
    }, HEGEL_SETTINGS);
  });
});

describe('Directory models (peopleDirectoryModel & placesDirectoryModel) Hegel properties', () => {
  it('peopleDirectoryModel partitions public people cleanly with unique section/person IDs and leak-free labels', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 0, maxValue: 24 }));
      const redactedCount = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }));
      const view = tc.draw(gs.sampledFrom(['generation', 'az'] as const));
      const branch = tc.draw(gs.sampledFrom(['all', ...BRANCH_IDS]));
      const onlyWithPhotos = tc.draw(gs.booleans());
      const query = tc.draw(gs.sampledFrom(['', 'Alder', 'Mercer', 'zzzz_no_match']));

      const people: Person[] = [
        ...Array.from({ length: count }, (_, i) =>
          makePerson(i, {
            birth_year: i % 5 === 0 ? null : 1650 + i * 16,
            is_living: i % 6 === 0,
            portrait_url: i % 3 === 0 ? `/img/${i}.jpg` : null,
          })
        ),
        ...Array.from({ length: redactedCount }, (_, r) =>
          makePerson(count + r, {
            id: `per_red_${r}`,
            full_name: 'Living',
            is_living: true,
            birth_year: null,
            death_year: null,
          })
        ),
      ];

      const bundle = {
        people,
        places: [],
        events: [],
        narratives: [],
        kinship: [],
        residence_spans: [],
      } as unknown as ArchiveBundle;

      const siteConfig = makeSiteConfig();
      const model = buildPeopleDirectoryModel({
        bundle,
        siteConfig,
        placesById: new Map(),
        filter: { view, branch, onlyWithPhotos, query },
      });

      expect(model.publicPeople.length).toBe(count);
      expect(model.filteredPeople.length).toBeLessThanOrEqual(model.publicPeople.length);

      const seenSectionIds = new Set<string>();
      const seenPersonIds = new Set<string>();
      for (const sec of model.sections) {
        expect(seenSectionIds.has(sec.id)).toBe(false);
        seenSectionIds.add(sec.id);
        expect(containsLeakToken(sec.heading)).toBe(false);
        for (const p of sec.people) {
          expect(seenPersonIds.has(p.id)).toBe(false);
          seenPersonIds.add(p.id);
          expect(p.full_name.trim()).not.toBe('Living');
          expect(containsLeakToken(formatLivingLifespan(p))).toBe(false);
          expect(containsLeakToken(formatPersonDirectoryLifespan(p))).toBe(false);
          expect(typeof extractSurnameSortKey(p)).toBe('string');
          expect(extractAlphabetBucket(p).length).toBeGreaterThan(0);
          expect(typeof resolveEraBandId(p.birth_year)).toBe('string');
        }
      }
      for (const p of model.livingPeople) {
        expect(seenPersonIds.has(p.id)).toBe(false);
        seenPersonIds.add(p.id);
        expect(p.full_name.trim()).not.toBe('Living');
        expect(containsLeakToken(formatLivingLifespan(p))).toBe(false);
      }
      expect(seenPersonIds.size).toBe(model.filteredPeople.length);

      const params = buildDirectoryUrlParams(new URLSearchParams(), { view, branch, onlyWithPhotos, query });
      const parsed = parseDirectoryFilterUrlParams(params, siteConfig.branches);
      expect(parsed.view).toBe(view);
      expect(parsed.onlyWithPhotos).toBe(onlyWithPhotos);
    }, HEGEL_SETTINGS);
  });

  it('placesDirectoryModel preserves entry counts across views, slices cleanly, and round-trips query params', () => {
    hegel.test((tc) => {
      const count = tc.draw(gs.integers({ minValue: 0, maxValue: 30 }));
      const view = tc.draw(gs.sampledFrom(['region', 'era', 'az'] as const));
      const stage = tc.draw(gs.sampledFrom(['all', 'colonial', 'frontier', 'modern']));
      const query = tc.draw(gs.sampledFrom(['', 'Kent', 'Michigan', 'no_match_xyz']));
      const expanded = tc.draw(gs.booleans());

      const regions = [
        'Kent County, Michigan, United States',
        'Ottawa County, Michigan, United States',
        'Yorkshire, England, United Kingdom',
        'Gelderland, Netherlands',
      ] as const;
      const stages = ['colonial', 'frontier', 'modern'] as const;

      const directory: PlaceDirectoryEntry[] = Array.from({ length: count }, (_, i) => {
        const regionStr = regions[i % regions.length] ?? regions[0];
        const name = `Place ${i}`;
        const place = makePlace(i, {
          name,
          full_name: `${name}, ${regionStr}`,
          lat: 42 + (i % 5) * 0.1,
          lng: -85 - (i % 5) * 0.1,
        });
        return {
          place,
          stage: stages[i % stages.length] ?? 'colonial',
          minYear: i % 4 === 0 ? null : 1680 + i * 10,
          maxYear: i % 4 === 0 ? null : 1720 + i * 10,
          eventCount: i + 1,
          people: [],
        };
      });

      const filtered = filterPlacesDirectory({ directory, stage, region: 'all', query });
      expect(filtered.length).toBeLessThanOrEqual(directory.length);

      const sections = buildPlacesDirectorySections({ entries: filtered, view });
      const seenSecIds = new Set<string>();
      let totalInSections = 0;
      for (const sec of sections) {
        expect(seenSecIds.has(sec.id)).toBe(false);
        seenSecIds.add(sec.id);
        expect(containsLeakToken(sec.heading)).toBe(false);
        totalInSections += sec.entries.length;
        const sliced = slicePlacesSection(sec.entries, expanded);
        expect(sliced.visible.length + sliced.hiddenCount).toBe(sec.entries.length);
      }
      expect(totalInSections).toBe(filtered.length);

      for (const entry of directory) {
        const reg = parsePlaceRegion(entry.place);
        expect(reg.key.length).toBeGreaterThan(0);
        expect(containsLeakToken(reg.heading)).toBe(false);
        expect(typeof classifyPlaceEraBand(entry.minYear)).toBe('string');
        expect(getPlaceInitialLetter(entry.place.name).length).toBeGreaterThan(0);
      }

      const validStages = new Set(stages);
      const sp = buildPlacesDirectorySearchParams({ view, stage, region: 'all', query: '' });
      const parsed = parsePlacesDirectorySearchParams(sp, validStages, new Set());
      expect(parsed.view).toBe(view);
      expect(parsed.stage).toBe(stage);
    }, HEGEL_SETTINGS);
  });
});

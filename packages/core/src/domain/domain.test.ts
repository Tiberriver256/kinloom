import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  KinshipEdge,
  Place,
  RawEvent,
  RawPerson,
  SourceRecord,
} from '../schemas/entities.js';
import { searchArchive } from './archiveSearch.js';
import { deriveArchiveStatus } from './archiveStatus.js';
import { buildLibrarianCitation, classifySourceTier, summarizeEventCitations } from './citations.js';
import {
  buildMigrationSegments,
  buildMigrationStops,
  buildPerPersonMigrationSegments,
  classifyMigrationStage,
  computeStopsBounds,
} from './geoMap.js';
import {
  compileKinshipEdgeGraph,
  describeBloodRelation,
  findKinshipPath,
  findKinshipPathInEdgeGraph,
} from './kinshipFinder.js';
import {
  journeyNext,
  journeyPlayToggle,
  journeyPrev,
  journeyReset,
  journeyTick,
  MAP_JOURNEY_INITIAL,
} from './mapJourney.js';
import { formatPublicCitation, formatPublicProvenance, formatPublicRepository } from './publicDisplay.js';
import { computeCoPresenceForEvent } from './radarEngine.js';
import { polarPointAvoidingTopLabel } from './radarGeometry.js';
import { buildFullSourceText, buildSourceTextFilename, formatFileSize } from './sourceExport.js';
import {
  buildPersonThumbMap,
  buildPlacesDirectory,
  computeTimeSnapshot,
  pickDefaultSnapshotYear,
  resolveCanonicalPlace,
} from './timeSnapshot.js';
import { resolveTimeYear } from './timeYear.js';

const TEST_CONFIG = parseKinloomConfig({
  site: {
    title: 'Whitman Family Archive',
    familyName: 'Whitman',
    gedcomSourceName: 'WHITMAN_ARCHIVE',
  },
  defaultBranchId: 'whitman_core',
  branches: [{ id: 'whitman_core', label: 'Whitman Core' }],
  migrationEras: [
    { id: 'atlantic', label: 'Atlantic Coast', minLng: -80 },
    { id: 'midwest', label: 'Midwest Valley', minLng: -100, maxLng: -80 },
    { id: 'pacific', label: 'Pacific Coast', maxLng: -100 },
  ],
  mapDefaults: { centerLat: 39, centerLng: -95, zoom: 4, minSpanDeg: 1.5 },
});

const PLACES: Place[] = [
  {
    id: 'plc_usa',
    slug: 'usa',
    name: 'USA',
    full_name: 'USA',
    place_type: 'country',
    parent_id: null,
    lat: 39.8,
    lng: -98.5,
  },
  {
    id: 'plc_boston',
    slug: 'boston-ma',
    name: 'Boston',
    full_name: 'Boston, Suffolk County, Massachusetts, USA',
    place_type: 'town',
    parent_id: 'plc_usa',
    lat: 42.36,
    lng: -71.06,
  },
  {
    id: 'plc_cedar',
    slug: 'cedar-oh',
    name: 'Cedar County',
    full_name: 'Cedar County, Ohio, USA',
    place_type: 'county',
    parent_id: 'plc_usa',
    lat: 40.1,
    lng: -83.1,
  },
  {
    id: 'plc_twp',
    slug: 'twp-1-cedar-oh',
    name: 'Township 1',
    full_name: 'Township 1, Cedar County, Ohio, USA',
    place_type: 'town',
    parent_id: 'plc_cedar',
    lat: 40.12,
    lng: -83.08,
  },
  {
    id: 'plc_portland',
    slug: 'portland-or',
    name: 'Portland',
    full_name: 'Portland, Multnomah County, Oregon, USA',
    place_type: 'town',
    parent_id: 'plc_usa',
    lat: 45.52,
    lng: -122.68,
  },
];

const PEOPLE: RawPerson[] = [
  {
    id: 'per_gparent',
    slug: 'edward-whitman',
    full_name: 'Edward Whitman',
    given_name: 'Edward',
    surname: 'Whitman',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1820',
    death_edtf: '1892',
    portrait_url: null,
  },
  {
    id: 'per_gmother',
    slug: 'hannah-larkin',
    full_name: 'Hannah Larkin',
    given_name: 'Hannah',
    surname: 'Larkin',
    alt_names: ['Hannah Whitman'],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1824',
    death_edtf: '1898',
    portrait_url: null,
  },
  {
    id: 'per_child_a',
    slug: 'thomas-whitman',
    full_name: 'Thomas Whitman',
    given_name: 'Thomas',
    surname: 'Whitman',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'descendant',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
  },
  {
    id: 'per_child_b',
    slug: 'alice-whitman',
    full_name: 'Alice Whitman',
    given_name: 'Alice',
    surname: 'Whitman',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'descendant',
    birth_edtf: '1853',
    death_edtf: '1925',
    portrait_url: null,
  },
];

const KINSHIP: KinshipEdge[] = [
  { from: 'per_gparent', to: 'per_gmother', relation: 'spouse' },
  { from: 'per_gmother', to: 'per_gparent', relation: 'spouse' },
  { from: 'per_gparent', to: 'per_child_a', relation: 'parent' },
  { from: 'per_child_a', to: 'per_gparent', relation: 'child' },
  { from: 'per_gmother', to: 'per_child_a', relation: 'parent' },
  { from: 'per_child_a', to: 'per_gmother', relation: 'child' },
  { from: 'per_gparent', to: 'per_child_b', relation: 'parent' },
  { from: 'per_child_b', to: 'per_gparent', relation: 'child' },
  { from: 'per_gmother', to: 'per_child_b', relation: 'parent' },
  { from: 'per_child_b', to: 'per_gmother', relation: 'child' },
];

const SOURCES: SourceRecord[] = [
  {
    id: 'src_census_1880',
    citation: '1880 Federal Census, sources/raw/census.pdf',
    source_type: 'census',
    repository: 'Repository archive (sources/)',
  },
];

const EVENTS: RawEvent[] = [
  {
    id: 'evt_birt_edward',
    title: 'Birth of Edward Whitman',
    scope: 'personal',
    event_kind: 'point_event',
    edtf_date: '1820',
    place_id: 'plc_boston',
    summary: 'Edward Whitman was born in Boston.',
    participants: [{ person_id: 'per_gparent', role: 'birth_subject' }],
    sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
  },
  {
    id: 'evt_resi_thomas_1880',
    title: 'Thomas Whitman resided in Cedar County',
    scope: 'personal',
    event_kind: 'residence_anchor',
    edtf_date: '1880',
    place_id: 'plc_twp',
    summary: 'Thomas Whitman enumerated in 1880.',
    participants: [{ person_id: 'per_child_a', role: 'resident' }],
    sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
  },
  {
    id: 'evt_resi_alice_1880',
    title: 'Alice Whitman resided in Cedar County',
    scope: 'personal',
    event_kind: 'residence_anchor',
    edtf_date: '1880',
    place_id: 'plc_cedar',
    summary: 'Alice Whitman enumerated in 1880.',
    participants: [{ person_id: 'per_child_b', role: 'resident' }],
    sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
  },
  {
    id: 'evt_resi_thomas_1900',
    title: 'Thomas Whitman resided in Portland',
    scope: 'personal',
    event_kind: 'residence_anchor',
    edtf_date: '1900',
    place_id: 'plc_portland',
    summary: 'Thomas Whitman moved west to Portland.',
    participants: [{ person_id: 'per_child_a', role: 'resident' }],
    sources: [{ source_id: 'src_census_1880', confidence: 'high' }],
  },
];

const { bundle } = compileArchive({
  people: PEOPLE,
  events: EVENTS,
  places: PLACES,
  sources: SOURCES,
  kinship: KINSHIP,
  media: [
    {
      id: 'med_stone',
      kind: 'headstone',
      person_ids: ['per_gparent', 'per_gmother'],
      file: '/media/photos/whitman-stone.jpg',
      caption: 'Joint headstone',
    },
  ],
  siteConfig: TEST_CONFIG,
  mode: 'public',
  generatedAt: '2026-11-24T00:00:00.000Z',
});

const placesById = new Map(bundle.places.map((p) => [p.id, p]));
const peopleById = new Map(bundle.people.map((p) => [p.id, p]));
const sourcesById = new Map(bundle.sources.map((s) => [s.id, s]));

describe('decoupled core domain algorithms', () => {
  it('finds shortest kinship path, overlap years, and shared places', () => {
    const sib = findKinshipPath({
      fromId: 'per_child_a',
      toId: 'per_child_b',
      bundle,
      placesById,
    });
    expect(sib.connected).toBe(true);
    expect(sib.relationshipLabel).toBe('Sibling of');
    expect(sib.overlapYears).toEqual({ start: 1853, end: 1920, durationYears: 67 });

    const parent = findKinshipPath({
      fromId: 'per_gparent',
      toId: 'per_child_a',
      bundle,
      placesById,
    });
    expect(parent.relationshipLabel).toBe('Parent of');
    expect(describeBloodRelation(2, 2)).toBe('1st Cousin of');
  });

  it('synthesizes inverse edges when kinship records are stored one-way (parent, child, or spouse)', () => {
    const oneWayKinship: KinshipEdge[] = [
      { from: 'per_ancestor', to: 'per_uncle', relation: 'parent' },
      { from: 'per_ancestor', to: 'per_grandmother', relation: 'parent' },
      { from: 'per_grandmother', to: 'per_mother', relation: 'parent' },
      { from: 'per_mother', to: 'per_grandchild', relation: 'parent' },
      { from: 'per_uncle', to: 'per_aunt_in_law', relation: 'spouse' },
    ];
    const ids = [
      'per_ancestor',
      'per_uncle',
      'per_grandmother',
      'per_mother',
      'per_grandchild',
      'per_aunt_in_law',
    ];
    const syntheticPeople = ids.map((id, idx) => ({
      ...bundle.people[0]!,
      id,
      slug: id,
      full_name: `Person ${idx}`,
      birth_year: 1910 + idx * 15,
      death_year: 1990 + idx * 5,
      is_living: false,
    }));
    const oneWayBundle: ArchiveBundle = {
      ...bundle,
      people: syntheticPeople,
      kinship: oneWayKinship,
      events: [],
    };

    const forward = findKinshipPath({
      fromId: 'per_uncle',
      toId: 'per_grandchild',
      bundle: oneWayBundle,
      placesById,
    });
    expect(forward.connected).toBe(true);
    expect(forward.relationshipLabel).toBe('Great-Aunt / Great-Uncle of');
    expect(forward.steps).toEqual([
      { fromId: 'per_uncle', toId: 'per_ancestor', relation: 'child' },
      { fromId: 'per_ancestor', toId: 'per_grandmother', relation: 'parent' },
      { fromId: 'per_grandmother', toId: 'per_mother', relation: 'parent' },
      { fromId: 'per_mother', toId: 'per_grandchild', relation: 'parent' },
    ]);

    const reverse = findKinshipPath({
      fromId: 'per_grandchild',
      toId: 'per_uncle',
      bundle: oneWayBundle,
      placesById,
    });
    expect(reverse.connected).toBe(true);
    expect(reverse.relationshipLabel).toBe('Great-Niece / Great-Nephew of');

    const spouseReverse = findKinshipPath({
      fromId: 'per_aunt_in_law',
      toId: 'per_uncle',
      bundle: oneWayBundle,
      placesById,
    });
    expect(spouseReverse.connected).toBe(true);
    expect(spouseReverse.relationshipLabel).toBe('Spouse of');

    const edgeGraph = compileKinshipEdgeGraph(oneWayKinship);
    const ogForward = findKinshipPathInEdgeGraph({
      fromId: 'per_uncle',
      toId: 'per_grandchild',
      graph: edgeGraph,
    });
    expect(ogForward.connected).toBe(true);
    expect(ogForward.relationshipLabel).toBe('Great-Aunt / Great-Uncle of');
  });

  it('deduplicates dense hub nodes beyond set-promotion threshold while preserving exact edge ordering', () => {
    const hubEdges: KinshipEdge[] = [];
    for (let i = 0; i < 14; i += 1) {
      const rel: KinshipEdge['relation'] = i % 3 === 0 ? 'parent' : i % 3 === 1 ? 'child' : 'spouse';
      hubEdges.push({ from: 'per_hub', to: `per_leaf_${i}`, relation: rel });
    }
    // Duplicates both before and after threshold promotion, plus explicit inverse edges
    hubEdges.push(
      { from: 'per_hub', to: 'per_leaf_0', relation: 'parent' },
      { from: 'per_hub', to: 'per_leaf_1', relation: 'child' },
      { from: 'per_hub', to: 'per_leaf_2', relation: 'spouse' },
      { from: 'per_hub', to: 'per_leaf_13', relation: 'child' },
      { from: 'per_leaf_0', to: 'per_hub', relation: 'child' },
      { from: 'per_leaf_1', to: 'per_hub', relation: 'parent' },
      { from: 'per_leaf_2', to: 'per_hub', relation: 'spouse' }
    );

    const graph = compileKinshipEdgeGraph(hubEdges);
    const hubIdx = graph.idxById.get('per_hub')!;
    const neighbors = graph.adjByIdx[hubIdx]!;
    expect(neighbors).toHaveLength(14);
    expect(neighbors.map((n) => graph.idByIdx[n.toIdx])).toEqual(
      Array.from({ length: 14 }, (_, i) => `per_leaf_${i}`)
    );
    expect(
      findKinshipPathInEdgeGraph({ fromId: 'per_leaf_0', toId: 'per_leaf_3', graph }).relationshipLabel
    ).toBe('Sibling of');
  });

  it('searches people, places, and events cleanly', () => {
    const res = searchArchive({ query: 'Portland', bundle, placesById });
    expect(res.some((r) => r.kind === 'place' && r.id === 'place:plc_portland')).toBe(true);
    expect(res.some((r) => r.kind === 'event' && r.id === 'event:evt_resi_thomas_1900')).toBe(true);
  });

  it('classifies citations, formats public provenance, and builds source text exports', () => {
    expect(classifySourceTier(sourcesById.get('src_census_1880'))).toBe('primary');
    expect(formatPublicCitation('1880 Federal Census, sources/raw/census.pdf')).toBe('1880 Federal Census');
    expect(formatPublicRepository('Repository archive (sources/)')).toBe('Family Archive');
    expect(formatPublicProvenance('sources/ancestry/a.jpg')).toBe('Ancestry Family Archive');

    const lib = buildLibrarianCitation(sourcesById.get('src_census_1880'), { confidence: 'high' });
    expect(lib.tier).toBe('primary');
    expect(lib.evidenceBasis).toBe('Direct evidence');

    const sum = summarizeEventCitations([{ source_id: 'src_census_1880', confidence: 'high' }], sourcesById);
    expect(sum.label).toBe('1 Source · 1 Primary');
    expect(sum.primaryCount).toBe(1);

    expect(formatFileSize(2048)).toBe('2 KB');
    expect(
      buildSourceTextFilename({
        source_id: 'src_1',
        title: 'Pioneer Diary 1880',
        author: 'E. Whitman',
        provenance: 'Family',
        pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'April 10.' }],
      })
    ).toBe('pioneer-diary-1880.txt');
    expect(
      buildFullSourceText({
        source_id: 'src_1',
        title: 'Pioneer Diary 1880',
        author: 'E. Whitman',
        provenance: 'Family',
        pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'April 10.' }],
      })
    ).toContain('=== Page 1 ===');
  });

  it('uses siteConfig migrationEras and mapDefaults in geoMap and timeSnapshot', () => {
    expect(classifyMigrationStage(placesById.get('plc_boston')!, TEST_CONFIG.migrationEras)).toBe('atlantic');
    expect(classifyMigrationStage(placesById.get('plc_portland')!, TEST_CONFIG.migrationEras)).toBe(
      'pacific'
    );

    const stops = buildMigrationStops(bundle, placesById, peopleById, {
      migrationEras: TEST_CONFIG.migrationEras,
    });
    expect(stops.map((s) => s.lineageStage)).toEqual(['atlantic', 'midwest', 'pacific']);
    expect(buildMigrationSegments(stops).length).toBe(2);
    expect(buildPerPersonMigrationSegments(stops).length).toBe(1);
    expect(computeStopsBounds([], TEST_CONFIG.mapDefaults)).not.toBeNull();

    // Census artifact Township 1 rolls up to Cedar County
    expect(resolveCanonicalPlace(placesById.get('plc_twp'), placesById)?.id).toBe('plc_cedar');

    // Non-portrait headstones are excluded from profile avatar thumbnails
    const thumbs = buildPersonThumbMap(bundle);
    expect(thumbs.get('per_gparent')).toBeUndefined();
    expect(thumbs.get('per_gmother')).toBeUndefined();

    const snap = computeTimeSnapshot(bundle, 1880, placesById);
    expect(snap.locatedCount).toBe(2);
    expect(pickDefaultSnapshotYear(bundle, placesById)).toBe(1880);

    const dir = buildPlacesDirectory(bundle, placesById, peopleById, TEST_CONFIG.migrationEras);
    expect(dir.some((d) => d.place.id === 'plc_cedar' && d.stage === 'midwest')).toBe(true);
  });

  it('computes radar co-presence, geometry, journey state machine, archiveStatus, and timeYear', () => {
    const thomasEv = bundle.events.find((e) => e.id === 'evt_resi_thomas_1880')!;
    const coPresence = computeCoPresenceForEvent(bundle, thomasEv, 'per_child_a', peopleById, placesById);
    expect(coPresence.some((c) => c.person.id === 'per_child_b')).toBe(true);

    const pt = polarPointAvoidingTopLabel(100, 100, 80, 0, 4, 0);
    expect(Math.hypot(pt.x - 100, pt.y - 100)).toBeCloseTo(80, 5);

    const stopIds = ['s1', 's2'];
    const s1 = journeyNext(MAP_JOURNEY_INITIAL, stopIds);
    expect(s1.selectedStopId).toBe('s1');
    const s2 = journeyPlayToggle(s1, stopIds);
    expect(s2.playing).toBe(true);
    const s3 = journeyTick(s2, stopIds);
    expect(s3.selectedStopId).toBe('s2');
    expect(journeyPrev(s3, stopIds).selectedStopId).toBe('s1');
    expect(journeyReset(s3).stepIndex).toBe(-1);

    expect(deriveArchiveStatus({ loading: true, error: null, bundle: null })).toBe('loading');
    expect(deriveArchiveStatus({ loading: false, error: 'boom', bundle })).toBe('error');
    expect(deriveArchiveStatus({ loading: false, error: null, bundle })).toBe('ready');
    expect(resolveTimeYear('1880', 1900)).toBe(1880);
    expect(resolveTimeYear('9999', 1900)).toBe(1900);
  });

  it('restricts buildPersonThumbMap to portrait and family_photo likenesses and excludes non-portrait media', () => {
    const thumbBundle: ArchiveBundle = {
      ...bundle,
      people: [
        {
          ...bundle.people[0]!,
          id: 'per_explicit_thumb',
          portrait_url: '/media/explicit-portrait.jpg',
          thumb_url: '/media/explicit-thumb.jpg',
        },
        {
          ...bundle.people[0]!,
          id: 'per_explicit_portrait',
          portrait_url: '/media/explicit-only.jpg',
          thumb_url: null,
        },
        {
          ...bundle.people[0]!,
          id: 'per_portrait_wins',
          portrait_url: null,
          thumb_url: null,
        },
        {
          ...bundle.people[0]!,
          id: 'per_family_only',
          portrait_url: null,
          thumb_url: null,
        },
        {
          ...bundle.people[0]!,
          id: 'per_non_portrait_only',
          portrait_url: null,
          thumb_url: null,
        },
      ],
      media: [
        {
          id: 'med_explicit_override',
          kind: 'portrait',
          person_id: 'per_explicit_thumb',
          file: '/media/should-not-override.jpg',
          caption: 'Portrait ignored because explicit thumb_url wins',
        },
        {
          id: 'med_family_first',
          kind: 'family_photo',
          person_ids: ['per_portrait_wins', 'per_family_only'],
          file: '/media/family-group.jpg',
          thumb_file: '/media/family-group-thumb.jpg',
          caption: 'Family photograph',
        },
        {
          id: 'med_portrait_second',
          kind: 'portrait',
          person_id: 'per_portrait_wins',
          file: '/media/solo-portrait.jpg',
          caption: 'Solo studio portrait',
        },
        {
          id: 'med_family_after_portrait',
          kind: 'family_photo',
          person_id: 'per_portrait_wins',
          file: '/media/family-lower-rank.jpg',
          caption: 'Lower priority family photo',
        },
        {
          id: 'med_milestone',
          kind: 'milestone',
          person_id: 'per_non_portrait_only',
          file: '/media/ship.jpg',
          caption: 'Steamship arrival',
        },
        {
          id: 'med_headstone',
          kind: 'headstone',
          person_id: 'per_non_portrait_only',
          file: '/media/grave.jpg',
          caption: 'Cemetery headstone',
        },
        {
          id: 'med_record',
          kind: 'record_scan',
          person_id: 'per_non_portrait_only',
          file: '/media/census.jpg',
          caption: 'Census record scan',
        },
        {
          id: 'med_doc',
          kind: 'document_scan',
          person_id: 'per_non_portrait_only',
          file: '/media/deed.jpg',
          caption: 'Land deed scan',
        },
      ],
    };

    const thumbs = buildPersonThumbMap(thumbBundle);
    expect(thumbs.get('per_explicit_thumb')).toBe('/media/explicit-thumb.jpg');
    expect(thumbs.get('per_explicit_portrait')).toBe('/media/explicit-only.jpg');
    expect(thumbs.get('per_portrait_wins')).toBe('/media/solo-portrait.jpg');
    expect(thumbs.get('per_family_only')).toBe('/media/family-group-thumb.jpg');
    expect(thumbs.has('per_non_portrait_only')).toBe(false);
  });

  it('property: kinshipFinder connectivity is symmetric across undirected edges', async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(...bundle.people.map((p) => p.id)),
        fc.constantFrom(...bundle.people.map((p) => p.id)),
        (a, b) => {
          const ab = findKinshipPath({ fromId: a, toId: b, bundle, placesById });
          const ba = findKinshipPath({ fromId: b, toId: a, bundle, placesById });
          expect(ab.connected).toBe(ba.connected);
          expect(ab.steps.length).toBe(ba.steps.length);
        }
      ),
      { numRuns: 30 }
    );
  });
});

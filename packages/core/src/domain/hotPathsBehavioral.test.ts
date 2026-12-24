import { describe, expect, it } from 'vitest';
import { compileArchive, compileArchiveDual } from '../compileArchive.js';
import { asRevisionId } from '../contracts.js';
import { type BundlePatchMutation, patchCompiledBundle } from '../patchArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  KinshipEdge,
  MediaItem,
  Narrative,
  Place,
  RawEvent,
  RawPerson,
  ReadingsBundle,
  SourceRecord,
} from '../schemas/entities.js';
import { buildExcerpt, searchArchive } from './archiveSearch.js';
import {
  computeLifeOverlap,
  describeBloodRelation,
  describeKinshipSteps,
  findKinshipPath,
} from './kinshipFinder.js';
import { buildPersonThumbMap, buildPlacesDirectory, resolveCanonicalPlace } from './placesDirectory.js';
import {
  computeTimeSnapshot,
  getSuggestedSnapshotYears,
  isPersonAliveInYear,
  pickDefaultSnapshotYear,
} from './timeSnapshot.js';

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Perf & Cache Invariants Archive',
    familyName: 'Alder',
    gedcomSourceName: 'PERF_SUITE',
    description: 'Behavioral Test Fixture',
  },
  privacy: {
    livingCutoffYears: 110,
    referenceYear: 2026,
    privateModeShowsBirthYear: true,
    privateModeShowsBirthDate: false,
    stripLivingPortraits: true,
    stripLivingResidenceSpans: true,
    markGedcomLivingConfidential: true,
  },
  branches: [
    {
      id: 'alder',
      label: 'Alder Line',
      surnames: ['Alder'],
      lineageGroups: ['alder'],
      supportsDirectMode: true,
    },
  ],
  anchorYears: [
    { year: 1880, label: '1880 Census' },
    { year: 1900, label: '1900 Census' },
    { year: 1920, label: '1920 Census' },
  ],
});

function createFixture() {
  const places: Place[] = [
    {
      id: 'pl-us',
      slug: 'united-states',
      name: 'United States',
      full_name: 'United States',
      place_type: 'country',
      parent_id: null,
      lat: 39.8,
      lng: -98.5,
    },
    {
      id: 'pl-mi',
      slug: 'michigan',
      name: 'Michigan',
      full_name: 'Michigan, USA',
      place_type: 'state',
      parent_id: 'pl-us',
      lat: 44.3,
      lng: -85.6,
    },
    {
      id: 'pl-ottawa',
      slug: 'ottawa-county',
      name: 'Ottawa County',
      full_name: 'Ottawa County, Michigan, USA',
      place_type: 'county',
      parent_id: 'pl-mi',
      lat: 42.95,
      lng: -86.0,
    },
    {
      id: 'pl-hudsonville',
      slug: 'hudsonville-mi',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, USA',
      place_type: 'town',
      parent_id: 'pl-ottawa',
      lat: 42.87,
      lng: -85.86,
      ancestor_ids: ['pl-ottawa', 'pl-mi', 'pl-us'],
      historical_names: [{ name: 'Georgetown Station', valid_from: '1850', valid_to: '1872' }],
      pronunciation: { ipa: 'ˈhʌdsənvɪl', phonetic: 'HUD-suhn-vil' },
      sources: [{ source_id: 's1', confidence: 'high' }],
      extensions: { gazetteerCode: 'MI-254' },
    },
    {
      id: 'pl-hudsonville-short',
      slug: 'hudsonville-short',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Michigan',
      place_type: 'town',
      parent_id: 'pl-ottawa',
      lat: 42.87,
      lng: -85.86,
    },
    {
      id: 'pl-ward1',
      slug: 'ward-1',
      name: 'Ward 1',
      full_name: 'Ward 1, Hudsonville, Michigan',
      place_type: 'homestead',
      parent_id: 'pl-hudsonville',
      lat: 42.87,
      lng: -85.86,
    },
    {
      id: 'pl-london',
      slug: 'london-uk',
      name: 'London',
      full_name: 'London, United Kingdom',
      place_type: 'town',
      parent_id: null,
      lat: 51.5,
      lng: 0.12,
    },
  ];

  const people: RawPerson[] = [
    {
      id: 'p1',
      slug: 'clara-alder-1855',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: ['Clara Mae Alder'],
      sex: 'F',
      is_living: false,
      lineage_group: 'alder',
      birth_edtf: '1855-04-12',
      death_edtf: '1932-11-03',
      portrait_url: '/media/clara.jpg',
      pronunciation: {
        ipa: 'ˈɔːldər',
        phonetic: 'AWL-der',
        variants: [{ label: 'Midwest', phonetic: 'AWL-der' }],
      },
      extensions: { researchPriority: 1 },
    },
    {
      id: 'p2',
      slug: 'henry-baker-1853',
      full_name: 'Henry Baker',
      given_name: 'Henry',
      surname: 'Baker',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'alder',
      birth_edtf: '1853',
      death_edtf: '1925',
      portrait_url: null,
    },
    {
      id: 'p3',
      slug: 'edith-baker-1882',
      full_name: 'Edith Baker',
      given_name: 'Edith',
      surname: 'Baker',
      alt_names: ['Edie'],
      sex: 'F',
      is_living: false,
      lineage_group: 'alder',
      birth_edtf: '1882',
      death_edtf: '1964',
      portrait_url: null,
    },
    {
      id: 'p4',
      slug: 'arthur-baker-1885',
      full_name: 'Arthur Baker',
      given_name: 'Arthur',
      surname: 'Baker',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'alder',
      birth_edtf: '',
      death_edtf: '',
      portrait_url: null,
    },
    {
      id: 'p5',
      slug: 'living-descendant',
      full_name: 'Nora Baker',
      given_name: 'Nora',
      surname: 'Baker',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'alder',
      birth_edtf: '1995-06-01',
      death_edtf: '',
      portrait_url: '/media/nora.jpg',
    },
  ];

  const sources: SourceRecord[] = [
    {
      id: 's1',
      citation: '1880 US Federal Census, Ottawa County, Michigan',
      source_type: 'census',
      has_primary_source: true,
    },
  ];

  const events: RawEvent[] = [
    {
      id: 'ev-1880',
      title: 'Clara Alder 1880 Census Enumeration',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1880-06-10',
      place_id: 'pl-ward1',
      summary:
        'Archival residence record places Clara and Henry in Georgetown Township. Enumerated together.',
      severity_rank: 5,
      participants: [
        { person_id: 'p1', role: 'head' },
        { person_id: 'p2', role: 'spouse' },
      ],
      sources: [{ source_id: 's1', confidence: 'high' }],
      alternate_dates: [{ edtf_date: '1880-06-11', source_id: 's1', note: 'Enumerator sheet header' }],
      alternate_places: [{ place_name: 'Jenison', source_id: 's1', note: 'Post office line' }],
      fact_conflicts: [{ claim: 'Age listed as 24', source_id: 's1', note: 'Off by one year' }],
      weather_metrics: { temp_f: 68 },
      extensions: { sheet: 14 },
    },
    {
      id: 'ev-1888',
      title: 'Homestead Deed Recorded',
      scope: 'personal',
      event_kind: 'residence_anchor',
      edtf_date: '1888-03-15',
      place_id: 'pl-hudsonville-short',
      summary: 'Purchased forty acres near Rush Creek! Recorded at Grand Haven.',
      severity_rank: 6,
      participants: [
        { person_id: 'p1', role: 'buyer' },
        { person_id: 'p2', role: 'buyer' },
        { person_id: 'p3', role: 'child' },
      ],
      sources: [{ source_id: 's1', confidence: 'high' }],
    },
    {
      id: 'ev-1900-arthur',
      title: 'Arthur Witnessed County Fair',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1900',
      place_id: 'pl-london',
      summary: '',
      participants: [{ person_id: 'p4', role: 'subject' }],
      sources: [],
    },
    {
      id: 'ev-1900-unplaced',
      title: 'Family Bible Entry',
      scope: 'personal',
      event_kind: 'point_event',
      edtf_date: '1900',
      place_id: null,
      summary: 'Inscribed family motto.',
      participants: [{ person_id: 'p3', role: 'subject' }],
      sources: [],
    },
    {
      id: 'ev-local-1888',
      title: 'Hudsonville Rail Depot Expanded',
      scope: 'local',
      event_kind: 'point_event',
      edtf_date: '1888',
      place_id: 'pl-ottawa',
      summary: 'Freight platform added.',
      participants: [],
      sources: [],
    },
    {
      id: 'ev-macro-span',
      title: 'Progressive Era Transformation',
      scope: 'national',
      event_kind: 'context_span',
      edtf_date: '1895/1905',
      place_id: 'pl-us',
      summary: 'Decade of industrial and agricultural reform.',
      severity_rank: 3,
      participants: [],
      sources: [],
    },
    {
      id: 'ev-macro-point',
      title: 'Turn of the Century Census Act',
      scope: 'national',
      event_kind: 'point_event',
      edtf_date: '1900',
      place_id: 'pl-us',
      summary: 'Permanent Census Office established.',
      severity_rank: 2,
      participants: [],
      sources: [],
    },
  ];

  const kinship: KinshipEdge[] = [
    { from: 'p1', to: 'p2', relation: 'spouse' },
    { from: 'p2', to: 'p1', relation: 'spouse' },
    { from: 'p1', to: 'p3', relation: 'parent' },
    { from: 'p3', to: 'p1', relation: 'child' },
    { from: 'p2', to: 'p3', relation: 'parent' },
    { from: 'p3', to: 'p2', relation: 'child' },
    { from: 'p1', to: 'p4', relation: 'parent' },
    { from: 'p4', to: 'p1', relation: 'child' },
  ];

  const media: MediaItem[] = [
    {
      id: 'm1',
      kind: 'portrait',
      person_id: 'p2',
      person_ids: ['p2'],
      file: '/media/henry.jpg',
      thumb_file: '/media/henry-thumb.jpg',
      caption: 'Henry Baker studio portrait',
      extensions: { tintype: true },
    },
    {
      id: 'm2',
      kind: 'family_photo',
      person_ids: ['p2', 'p3'],
      event_id: 'ev-1888',
      file: '/media/homestead.jpg',
      caption: 'Baker homestead porch',
    },
  ];

  const narratives: Narrative[] = [
    {
      id: 'n1',
      slug: 'rush-creek-homestead',
      subject_person_id: 'p1',
      title: 'Rush Creek Homestead',
      body_md: 'Clara Alder settled in Hudsonville with Nora Baker visiting generations later.',
      person_ids: ['p1'],
      place_ids: ['pl-hudsonville'],
      event_ids: ['ev-1888'],
      source_ids: ['s1'],
      extensions: { chapter: 1 },
    },
  ];

  return { places, people, sources, events, kinship, media, narratives };
}

describe('Core Hot-Path Caching, Shallow-Clone Invalidation & Behavioral Invariants', () => {
  it('reuses PreparedBaseArchive across repeated compileArchive and compileArchiveDual runs without cross-mutating outputs', () => {
    const fix = createFixture();
    const first = compileArchive({
      ...fix,
      siteConfig: {
        ...SITE_CONFIG,
        pronunciations: {
          alder: { ipa: 'ˈɔːldər', phonetic: 'AWL-der', match_full_name_contains: ['Alder'] },
          baker: { ipa: 'beɪkər', phonetic: 'BAY-ker' },
        },
      },
      mode: 'private',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const second = compileArchive({
      ...fix,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00Z',
    });

    expect(first.bundle.people.find((p) => p.id === 'p5')?.full_name).toBe('Nora Baker');
    expect(second.bundle.people.find((p) => p.id === 'p5')?.full_name).toBe('Living');

    first.bundle.events[0]!.title = 'MUTATED';
    const dualCold = compileArchiveDual({
      ...fix,
      events: fix.events.slice(),
      siteConfig: SITE_CONFIG,
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const dualWarm = compileArchiveDual({
      ...fix,
      siteConfig: SITE_CONFIG,
      generatedAt: '2026-06-01T00:00:00Z',
    });
    expect(dualCold.privateResult.bundle.events[0]?.title).toBe('Clara Alder 1880 Census Enumeration');
    expect(dualWarm.publicResult.bundle.residence_spans).toEqual(
      dualCold.publicResult.bundle.residence_spans
    );
  });

  it('indexes searchArchive across people, places (E & W), conflict notes, and readings with WeakMap cache invalidation', () => {
    const fix = createFixture();
    const { bundle } = compileArchive({
      ...fix,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));
    const readings: ReadingsBundle = {
      version: 1,
      event_page_map: {},
      documents: {
        s1: {
          source_id: 's1',
          title: 'Georgetown Ledger',
          author: 'Township Clerk',
          provenance: 'Ottawa County Archives',
          pages: [
            {
              page: 1,
              label: 'Page 1',
              file: '/scans/ledger-p1.txt',
              text: 'Clara Alder paid homestead tax in Hudsonville, and Clara Alder signed the receipt.',
            },
          ],
        },
      },
    };

    expect(searchArchive({ query: 'a', bundle, placesById })).toEqual([]);
    expect(searchArchive({ query: 'z q', bundle, placesById })).toEqual([]);
    expect(buildExcerpt('Short line without match', '', 10)).toBe('Short line without…');
    expect(buildExcerpt('Short line without match', 'missing', 10)).toBe('Short line without…');

    const hit1 = searchArchive({ query: 'Clara Alder', bundle, placesById, readings });
    const hit2 = searchArchive({ query: 'clara', bundle, placesById, readings });
    expect(hit1.find((r) => r.id === 'person:p1')?.score).toBe(120);
    expect(hit2.find((r) => r.id === 'person:p1')?.score).toBe(105);
    expect(hit1.some((r) => r.kind === 'reading')).toBe(true);

    const londonHit = searchArchive({ query: 'london', bundle, placesById });
    expect(londonHit.find((r) => r.id === 'place:pl-london')?.subtitle).toContain('0.12°E');
    const conflictHit = searchArchive({ query: 'jenison enumerator', bundle, placesById });
    expect(conflictHit.some((r) => r.id === 'event:ev-1880')).toBe(true);

    const shallowUpdated: ArchiveBundle = {
      ...bundle,
      people: bundle.people.filter((p) => p.id !== 'p1'),
    };
    const afterDrop = searchArchive({ query: 'Clara Alder', bundle: shallowUpdated, placesById });
    expect(afterDrop.some((r) => r.id === 'person:p1')).toBe(false);
  });

  it('matches multi-space multi-initial queries (e.g. "A  B" -> "A B Smith") and normalizes whitespace in excerpts', () => {
    const fix = createFixture();
    const { bundle } = compileArchive({
      ...fix,
      people: [
        ...fix.people,
        {
          id: 'p-initials',
          slug: 'a-b-smith',
          full_name: 'A B Smith',
          given_name: 'A B',
          surname: 'Smith',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'extended',
          birth_edtf: '1850',
          death_edtf: '1920',
          portrait_url: null,
        },
      ],
      siteConfig: SITE_CONFIG,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));

    const multiSpaceHit = searchArchive({ query: 'A  B', bundle, placesById });
    expect(multiSpaceHit.map((r) => r.id)).toContain('person:p-initials');
    expect(multiSpaceHit.find((r) => r.id === 'person:p-initials')?.score).toBe(105);

    const exactMultiSpace = searchArchive({ query: '  A   B   Smith  ', bundle, placesById });
    expect(exactMultiSpace.find((r) => r.id === 'person:p-initials')?.score).toBe(120);

    expect(buildExcerpt('Records show A B Smith lived in Hudsonville.', 'A  B', 12)).toContain('A B Smith');
  });

  it('preserves exact top-K score ordering and deterministic tie-breaking on short prefixes', () => {
    const fix = createFixture();
    const extraPeople: RawPerson[] = Array.from({ length: 10 }, (_, idx) => ({
      id: `p-tie-${idx}`,
      slug: `alder-person-${idx}`,
      full_name: idx < 3 ? 'Alder' : idx < 6 ? `Alder Alpha ${idx}` : `Middle Alder ${idx}`,
      given_name: 'Alder',
      surname: `Person${idx}`,
      alt_names: [],
      sex: 'U',
      is_living: false,
      lineage_group: 'alder',
      birth_edtf: '1880',
      death_edtf: '1950',
      portrait_url: null,
    }));
    const { bundle } = compileArchive({
      ...fix,
      people: [...fix.people, ...extraPeople],
      siteConfig: SITE_CONFIG,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));

    expect(searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 0 })).toEqual([]);

    const limited = searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 5 }).filter(
      (r) => r.kind === 'person'
    );
    const unlimited = searchArchive({ query: 'alder', bundle, placesById, limitPerKind: 100 }).filter(
      (r) => r.kind === 'person'
    );
    expect(limited).toEqual(unlimited.slice(0, 5));
    expect(limited.map((r) => r.score)).toEqual([120, 120, 120, 105, 105]);
  });

  it('computes kinship paths, cousin/in-law labels, life overlap, and invalidates WeakMap graph on shallow clone', () => {
    const fix = createFixture();
    const { bundle } = compileArchive({
      ...fix,
      siteConfig: SITE_CONFIG,
      mode: 'private',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));

    const same = findKinshipPath({ fromId: 'p1', toId: 'p1', bundle, placesById });
    expect(same.relationshipLabel).toBe('Same person');

    const sibling = findKinshipPath({ fromId: 'p3', toId: 'p4', bundle, placesById });
    const siblingWarm = findKinshipPath({ fromId: 'p3', toId: 'p4', bundle, placesById });
    expect(sibling.relationshipLabel).toBe('Sibling of');
    expect(siblingWarm).toEqual(sibling);

    const unknown = findKinshipPath({ fromId: 'missing', toId: 'p1', bundle, placesById });
    expect(unknown.connected).toBe(false);

    const disconnectedBundle: ArchiveBundle = { ...bundle, kinship: [] };
    expect(
      findKinshipPath({ fromId: 'p1', toId: 'p3', bundle: disconnectedBundle, placesById }).connected
    ).toBe(false);

    expect(describeBloodRelation(0, 0)).toBe('Same person');
    expect(describeBloodRelation(2, 0)).toBe('Grandchild of');
    expect(describeBloodRelation(3, 0)).toBe('Great-Grandchild of');
    expect(describeBloodRelation(4, 0)).toBe('2nd Great-Grandchild of');
    expect(describeBloodRelation(5, 0)).toBe('3rd Great-Grandchild of');
    expect(describeBloodRelation(13, 0)).toBe('11th Great-Grandchild of');
    expect(describeBloodRelation(0, 2)).toBe('Grandparent of');
    expect(describeBloodRelation(0, 3)).toBe('Great-Grandparent of');
    expect(describeBloodRelation(0, 6)).toBe('4th Great-Grandparent of');
    expect(describeBloodRelation(1, 2)).toBe('Aunt / Uncle of');
    expect(describeBloodRelation(2, 1)).toBe('Niece / Nephew of');
    expect(describeBloodRelation(1, 3)).toBe('Great-Aunt / Great-Uncle of');
    expect(describeBloodRelation(1, 4)).toBe('2nd Great-Aunt / Uncle of');
    expect(describeBloodRelation(3, 1)).toBe('Great-Niece / Great-Nephew of');
    expect(describeBloodRelation(4, 1)).toBe('2nd Great-Niece / Nephew of');
    expect(describeBloodRelation(2, 2)).toBe('1st Cousin of');
    expect(describeBloodRelation(2, 3)).toBe('1st Cousin once removed of');
    expect(describeBloodRelation(2, 4)).toBe('1st Cousin twice removed of');
    expect(describeBloodRelation(2, 5)).toBe('1st Cousin 3x removed of');

    expect(describeKinshipSteps([])).toBe('Same person');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'spouse' },
        { fromId: 'b', toId: 'c', relation: 'child' },
      ])
    ).toBe('Child-in-Law of');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'spouse' },
        { fromId: 'b', toId: 'c', relation: 'child' },
        { fromId: 'c', toId: 'd', relation: 'parent' },
      ])
    ).toBe('Sibling-in-Law of');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'parent' },
        { fromId: 'b', toId: 'c', relation: 'spouse' },
      ])
    ).toBe('Parent-in-Law of');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'child' },
        { fromId: 'b', toId: 'c', relation: 'parent' },
        { fromId: 'c', toId: 'd', relation: 'spouse' },
      ])
    ).toBe('Sibling-in-Law of');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'parent' },
        { fromId: 'b', toId: 'c', relation: 'child' },
      ])
    ).toBe('Connected by 2 genealogical steps');
    expect(
      describeKinshipSteps([
        { fromId: 'a', toId: 'b', relation: 'spouse' },
        { fromId: 'b', toId: 'c', relation: 'parent' },
        { fromId: 'c', toId: 'd', relation: 'spouse' },
      ])
    ).toBe('Related by marriage (3 steps)');

    const pA = bundle.people.find((p) => p.id === 'p1')!;
    const pD = bundle.people.find((p) => p.id === 'p4')!;
    expect(computeLifeOverlap(pA, pD, 2026)).toBeNull();
  });

  it('caches and clones buildPlacesDirectory, buildPersonThumbMap, computeTimeSnapshot, and getSuggestedSnapshotYears', () => {
    const fix = createFixture();
    const { bundle } = compileArchive({
      ...fix,
      siteConfig: SITE_CONFIG,
      mode: 'public',
      generatedAt: '2026-06-01T00:00:00Z',
    });
    const placesById = new Map(bundle.places.map((p) => [p.id, p]));
    const peopleById = new Map(bundle.people.map((p) => [p.id, p]));

    expect(resolveCanonicalPlace(undefined, placesById)).toBeNull();
    expect(resolveCanonicalPlace(placesById.get('pl-ward1'), placesById)?.id).toBe('pl-hudsonville');

    const thumbs = buildPersonThumbMap(bundle);
    expect(thumbs.get('p1')).toBe('/media/clara.jpg');
    expect(thumbs.get('p2')).toBe('/media/henry.jpg');
    expect(thumbs.get('p3')).toBe('/media/homestead.jpg');

    const dirCold = buildPlacesDirectory(bundle, placesById, peopleById);
    const dirWarm = buildPlacesDirectory(bundle, placesById, peopleById);
    expect(dirWarm).toEqual(dirCold);
    dirCold[0]!.people.pop();
    expect(buildPlacesDirectory(bundle, placesById, peopleById)[0]!.people.length).toBe(
      dirWarm[0]!.people.length
    );

    const p4 = bundle.people.find((p) => p.id === 'p4')!;
    expect(isPersonAliveInYear(p4, 1902, [1900], 2026)).toBe(true);
    expect(isPersonAliveInYear(p4, 1920, [], 2026)).toBe(false);

    const snap1884 = computeTimeSnapshot(bundle, 1884, placesById, 2026);
    const snap1888 = computeTimeSnapshot(bundle, 1888, placesById, 2026);
    const snap1900 = computeTimeSnapshot(bundle, 1900, placesById, 2026);
    expect(snap1884.locatedCount).toBeGreaterThan(0);
    expect(snap1888.lanes.some((l) => l.localEvents.length > 0)).toBe(true);
    expect(snap1900.macroEvents.length).toBe(2);

    const yearsCold = getSuggestedSnapshotYears(bundle, placesById, SITE_CONFIG.anchorYears);
    const yearsWarm = getSuggestedSnapshotYears(bundle, placesById, SITE_CONFIG.anchorYears);
    expect(yearsWarm).toEqual(yearsCold);
    expect(pickDefaultSnapshotYear(bundle, placesById, SITE_CONFIG.anchorYears)).toBe(1900);
  });

  it('reconciles residence spans incrementally via patchCompiledBundle with identical output to full compileArchive', () => {
    const fix = createFixture();
    const initial = compileArchive({
      ...fix,
      siteConfig: SITE_CONFIG,
      mode: 'private',
      generatedAt: '2026-06-01T00:00:00Z',
    }).bundle;

    const newAnchor: RawEvent = {
      id: 'ev-1894',
      title: '1894 State Census',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1894-06-01',
      place_id: 'pl-hudsonville',
      summary: 'Enumerated in Georgetown.',
      participants: [
        { person_id: 'p1', role: 'head' },
        { person_id: 'p2', role: 'spouse' },
      ],
      sources: [{ source_id: 's1', confidence: 'high' }],
    };

    const rev: BundlePatchMutation = {
      revision_id: asRevisionId(2),
      action: 'create',
      entity_type: 'event',
      entity_id: 'ev-1894',
      before_json: null,
      after_json: newAnchor,
    };

    const patched = patchCompiledBundle(initial, [rev], SITE_CONFIG, 'private', {
      generatedAt: '2026-06-02T00:00:00Z',
    });

    const full = compileArchive({
      ...fix,
      events: [...fix.events, newAnchor],
      siteConfig: SITE_CONFIG,
      mode: 'private',
      generatedAt: '2026-06-02T00:00:00Z',
      maxRevisionId: asRevisionId(2),
    }).bundle;

    expect(patched.residence_spans).toEqual(full.residence_spans);
    expect(patched.people).toEqual(full.people);
  });
});

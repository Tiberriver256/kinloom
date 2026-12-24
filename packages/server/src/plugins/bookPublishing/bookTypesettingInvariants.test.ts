import fs from 'node:fs';
import path from 'node:path';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  compileArchive,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  parseEventsYaml,
  parseKinloomConfigYaml,
  parseKinshipYaml,
  parseMediaYaml,
  parseNarrativesYaml,
  parsePeopleYaml,
  parsePlacesYaml,
  parseSourcesYaml,
  type SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { formatBranchLegendLabel } from './bookPlates.js';
import { buildBookInteriorCss } from './bookStyles.js';
import { typographize } from './bookTypography.js';
import { compileArchivalBook } from './compiler.js';
import { computeInteriorGeometry, inchesToPoints, roundToThousandth } from './geometry.js';
import {
  createCloudflareBrowserBindingPdfRenderer,
  createCloudflareBrowserPdfRenderer,
  createDeterministicPdfRenderer,
  inspectPdfPrepress,
} from './pdfEngine.js';
import { BOOK_TRIM_PRESET_IDS } from './types.js';
import { filterBundleForBookVolume, planArchivalBookVolumes } from './volumePlanner.js';

const REPO_ROOT = path.resolve(import.meta.dirname, '../../../../..');
const DEMO_DATA_DIR = path.join(REPO_ROOT, 'examples', 'demo', 'data');
const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function loadDemoBundle() {
  const read = (f: string) => fs.readFileSync(path.join(DEMO_DATA_DIR, f), 'utf8');
  const siteConfig = parseKinloomConfigYaml(read('kinloom.config.yaml'));
  const compiled = compileArchive({
    siteConfig,
    mode: 'private',
    people: parsePeopleYaml(read('people.yaml')),
    places: parsePlacesYaml(read('places.yaml')),
    sources: parseSourcesYaml(read('sources.yaml')),
    kinship: parseKinshipYaml(read('kinship.yaml')),
    events: parseEventsYaml(read('events.yaml')),
    media: parseMediaYaml(read('media.yaml')),
    narratives: parseNarrativesYaml(read('narratives.yaml')),
    generatedAt: '2026-11-30T12:00:00.000Z',
    referenceYear: 2026,
  });
  return { bundle: compiled.bundle, siteConfig };
}

const MALE_GIVEN_NAMES = ['Hendrik', 'Pieter', 'Willem', 'Cornelis', 'Johannes', 'Gerrit', 'Dirk'] as const;
const FEMALE_GIVEN_NAMES = [
  'Johanna',
  'Cornelia',
  'Maria',
  'Hendrika',
  'Geertruida',
  'Adriana',
  'Jacoba',
] as const;
const DUTCH_SURNAMES = [
  'Van Der Berg',
  'De Vries',
  'Bakker',
  'Visser',
  'Smit',
  'Meijer',
  'Mulder',
  'Bos',
  'Vos',
  'Peters',
  'Hendriks',
  'Van Leeuwen',
  'Dekker',
  'Brouwer',
] as const;
const GENERATION_MIDDLE_NAMES = ['Arend', 'Barent', 'Claes', 'Diederik'] as const;

/**
 * Builds a deterministic 56-person, 4-generation (7 married couples per generation)
 * synthetic Dutch-to-Michigan archive exercising:
 * - Single-newline `\n## Early Life\n` ATX headings inside long multi-paragraph narratives
 * - 15 chronological life events per person & long Evidence Explained deed citations
 * - Dutch `'s-Gravenhage` & street-numbered `1132 Alpine Ave NW, Grand Rapids, Michigan` places
 * - Complete 4-generation parent/child DAG spanning Volume 1 -> Volume 2+ across all 6 trims
 */
function buildFourGenMultiVolumeFixture(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
} {
  const places: Place[] = [
    {
      id: 'plc_s_gravenhage',
      slug: 's-gravenhage',
      name: "'s-Gravenhage",
      full_name: "'s-Gravenhage, South Holland, Netherlands",
      place_type: 'town',
      parent_id: null,
      lat: 52.0705,
      lng: 4.3007,
      summary:
        'Historic Dutch administrative municipality documented in Zuid-Holland civil and Reformed parish registers.',
    },
    {
      id: 'plc_alpine_ave',
      slug: '1132-alpine-ave-nw-grand-rapids',
      name: '1132 Alpine Ave NW',
      full_name: '1132 Alpine Ave NW, Grand Rapids, Michigan, United States',
      place_type: 'homestead',
      parent_id: null,
      lat: 42.9844,
      lng: -85.6897,
      summary:
        'West-side Grand Rapids frame homestead recorded in Kent County warranty deed libers and municipal directories.',
    },
    {
      id: 'plc_zwolle',
      slug: 'zwolle-overijssel',
      name: 'Zwolle',
      full_name: 'Zwolle, Overijssel, Netherlands',
      place_type: 'town',
      parent_id: null,
      lat: 52.5168,
      lng: 6.083,
      summary: 'Hanseatic market city along the IJssel corridor.',
    },
    {
      id: 'plc_kampen',
      slug: 'kampen-overijssel',
      name: 'Kampen',
      full_name: 'Kampen, Overijssel, Netherlands',
      place_type: 'town',
      parent_id: null,
      lat: 52.5554,
      lng: 5.9111,
      summary: 'Port municipality at the mouth of the IJssel River.',
    },
    {
      id: 'plc_zeeland_mi',
      slug: 'zeeland-ottawa-michigan',
      name: 'Zeeland',
      full_name: 'Zeeland, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.8125,
      lng: -86.0186,
      summary: 'Ottawa County Dutch agricultural settlement established in 1847.',
    },
    {
      id: 'plc_hudsonville_mi',
      slug: 'hudsonville-ottawa-michigan',
      name: 'Hudsonville',
      full_name: 'Hudsonville, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.8709,
      lng: -85.865,
      summary: 'Georgetown Township rail and muck-farming community between Holland and Grand Rapids.',
    },
    {
      id: 'plc_holland_mi',
      slug: 'holland-ottawa-michigan',
      name: 'Holland',
      full_name: 'Holland, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.7875,
      lng: -86.1089,
      summary: 'Lake Macatawa settlement anchoring the West Michigan Dutch kolonie.',
    },
    {
      id: 'plc_jenison_mi',
      slug: 'jenison-ottawa-michigan',
      name: 'Jenison',
      full_name: 'Jenison, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.907,
      lng: -85.792,
      summary: 'Grand River mill and ferry crossing in eastern Ottawa County.',
    },
  ];

  const lineageGroupByGen = [
    'dutch_origins',
    'provincial_burghers',
    'michigan_pioneers',
    'pivot_homesteaders',
  ] as const;

  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  const sources: SourceRecord[] = [];
  const events: ArchiveEvent[] = [];
  const narratives: Narrative[] = [];

  for (let gen = 0; gen < 4; gen += 1) {
    const baseGenBirth = 1740 + gen * 34;
    const middle = GENERATION_MIDDLE_NAMES[gen] ?? 'Arend';
    const lineageGroup = lineageGroupByGen[gen] ?? 'dutch_origins';

    for (let couple = 0; couple < 7; couple += 1) {
      for (let spouseSlot = 0; spouseSlot < 2; spouseSlot += 1) {
        const personIdx = gen * 14 + couple * 2 + spouseSlot;
        const isMale = spouseSlot === 0;
        const givenBase = isMale
          ? (MALE_GIVEN_NAMES[couple] ?? 'Hendrik')
          : (FEMALE_GIVEN_NAMES[couple] ?? 'Johanna');
        const givenName = `${givenBase} ${middle}`;
        const surname = DUTCH_SURNAMES[(couple * 2 + spouseSlot + gen) % DUTCH_SURNAMES.length] ?? 'Bakker';
        const fullName = `${givenName} ${surname}`;
        const birthYear = baseGenBirth + couple * 3 + spouseSlot;
        const deathYear = birthYear + 68;
        const id = `per_g${gen + 1}_c${couple + 1}_${isMale ? 'h' : 'w'}`;
        const primaryPlace = places[personIdx % places.length]!;

        people.push({
          id,
          slug: `g${gen + 1}-c${couple + 1}-${isMale ? 'h' : 'w'}`,
          gedcom_xref: `@I${personIdx + 1}@`,
          full_name: fullName,
          given_name: givenName,
          surname,
          alt_names: [],
          sex: isMale ? 'M' : 'F',
          is_living: false,
          lineage_group: lineageGroup,
          branch: couple % 2 === 0 ? 'van_der_berg' : 'de_vries',
          birth_edtf: `${birthYear}-03-14`,
          death_edtf: `${deathYear}-11-08`,
          portrait_url: null,
          has_primary_source: true,
          birth_year: birthYear,
          death_year: deathYear,
          event_count: 15,
          media_count: 0,
          primary_place_id: primaryPlace.id,
        });
      }

      const husbId = `per_g${gen + 1}_c${couple + 1}_h`;
      const wifeId = `per_g${gen + 1}_c${couple + 1}_w`;
      kinship.push(
        { from: husbId, to: wifeId, relation: 'spouse' },
        { from: wifeId, to: husbId, relation: 'spouse' }
      );

      if (gen > 0) {
        const husbParentsCouple = couple;
        const wifeParentsCouple = (couple + gen) % 7;
        kinship.push(
          { from: `per_g${gen}_c${husbParentsCouple + 1}_h`, to: husbId, relation: 'parent' },
          { from: `per_g${gen}_c${husbParentsCouple + 1}_w`, to: husbId, relation: 'parent' },
          { from: `per_g${gen}_c${wifeParentsCouple + 1}_h`, to: wifeId, relation: 'parent' },
          { from: `per_g${gen}_c${wifeParentsCouple + 1}_w`, to: wifeId, relation: 'parent' }
        );
      }
    }
  }

  const eventLabels = [
    { cat: 'birth', label: 'Birth and civil registration' },
    { cat: 'baptism', label: 'Reformed parish baptismal entry' },
    { cat: 'residence', label: 'Childhood household enumeration' },
    { cat: 'education', label: 'Parish catechism and guild apprenticeship' },
    { cat: 'residence', label: 'Provincial population register listing' },
    { cat: 'marriage', label: 'Civil marriage contract and banns' },
    { cat: 'land_deed', label: 'Homestead parcel warranty deed conveyance' },
    { cat: 'tax_roll', label: 'Municipal real-property assessment roll' },
    { cat: 'residence', label: 'Decennial federal census household schedule' },
    { cat: 'land_deed', label: 'Adjacent timber lot indenture recording' },
    { cat: 'occupation', label: 'Agricultural and carpentry ledger entry' },
    { cat: 'residence', label: 'State census enumeration and farm schedule' },
    { cat: 'land_deed', label: 'Homestead boundary quitclaim deed' },
    { cat: 'probate', label: 'Last will and testament execution' },
    { cat: 'death', label: 'Death registration and churchyard interment' },
  ] as const;

  people.forEach((person, pIdx) => {
    const birthYear = person.birth_year ?? 1750;
    const personSourceIds: string[] = [];

    for (let sIdx = 0; sIdx < 5; sIdx += 1) {
      const srcId = `src_p${pIdx + 1}_${sIdx + 1}`;
      personSourceIds.push(srcId);
      sources.push({
        id: srcId,
        citation: `Kent County & Zuid-Holland Joint Archival Microfilm Series, Register Liber ${20 + pIdx}, Folio ${110 + sIdx * 7}, ${person.full_name} instrument dated ${birthYear + 22 + sIdx * 6}, recording metes-and-bounds conveyance near 1132 Alpine Ave NW, Grand Rapids and prior burgher extract from 's-Gravenhage Municipal Protocol Book ${sIdx + 1}.`,
        author: 'Municipal Registrar',
        publisher: null,
        source_type: 'land_deed',
        repository: 'Regional Historical Archives',
        url: null,
        has_primary_source: true,
      });
    }

    const personEventIds: string[] = [];
    for (let eIdx = 0; eIdx < 15; eIdx += 1) {
      const spec = eventLabels[eIdx]!;
      const evYear = Math.min(person.death_year ?? birthYear + 68, birthYear + eIdx * 4);
      const evPlace =
        eIdx === 0
          ? places[0]! // 's-Gravenhage guaranteed in every person's timeline
          : eIdx === 14
            ? places[1]! // 1132 Alpine Ave NW guaranteed in every person's timeline
            : places[(pIdx + eIdx) % places.length]!;
      const evId = `evt_p${pIdx + 1}_${eIdx + 1}`;
      personEventIds.push(evId);
      const srcRef = personSourceIds[eIdx % personSourceIds.length]!;

      events.push({
        id: evId,
        title: `${spec.label} of ${person.full_name}`,
        scope: 'personal',
        event_kind: spec.cat === 'residence' ? 'residence_anchor' : 'point_event',
        category: spec.cat,
        edtf_date: `${evYear}-05-${String((eIdx % 27) + 1).padStart(2, '0')}`,
        alternate_dates: [],
        place_id: evPlace.id,
        place_precision: 'city',
        summary: `${spec.label} documented for ${person.full_name} at ${evPlace.full_name}.`,
        severity_rank: 1,
        participants: [{ person_id: person.id, role: 'primary' }],
        sources: [
          {
            source_id: srcRef,
            confidence: 'high',
            citation_detail: `Folio ${110 + eIdx}`,
          },
        ],
        has_primary_source: true,
        display_date: `${evYear}`,
        year: evYear,
        time_min: evYear,
        time_max: evYear,
        place_ancestors: [],
      });
    }

    const paragraphUnit = (topic: string, citeId: string) =>
      `${person.full_name} maintained carefully witnessed family, parish, and landholding records documenting ${topic} between 's-Gravenhage and West Michigan, bridging generational households through verified notarial instruments, assessment ledgers, and neighborhood conveyances.[^${citeId}] `.repeat(
        6
      );

    // Deliberately join paragraphs and `## Section` headings with SINGLE newlines (`\n## Early Life\n`)
    // to verify single-newline ATX headings never leak unparsed into `<p class="bio-para">` prose.
    const bodyMd = [
      paragraphUnit('ancestral household origins and municipal civil extracts', personSourceIds[0]!),
      '## Early Life',
      paragraphUnit('apprenticeship, parish catechism, and provincial burgher rolls', personSourceIds[1]!),
      '',
      paragraphUnit('kinship witnesses and maritime passage preparations', personSourceIds[2]!),
      '## Settlement & Land Deeds',
      paragraphUnit('Ottawa and Kent County homestead clearing and warranty deeds', personSourceIds[3]!),
      '',
      paragraphUnit(
        'frame construction near 1132 Alpine Ave NW and civic road petitions',
        personSourceIds[3]!
      ),
      '## Later Years & Estate',
      paragraphUnit(
        'estate inventory distribution, dower provisions, and family Bibles',
        personSourceIds[4]!
      ),
      '',
      paragraphUnit('intergenerational stewardship across surviving descendants', personSourceIds[4]!),
    ].join('\n');

    narratives.push({
      id: `nar_p${pIdx + 1}`,
      slug: `narrative-${person.slug}`,
      kind: 'biography',
      subject_person_id: person.id,
      title: `${person.full_name} (${birthYear}–${person.death_year}): From Zuid-Holland to West Michigan`,
      summary: `Documented life and archival deeds of ${person.full_name}.`,
      body_md: bodyMd,
      date_edtf: `${birthYear}`,
      person_ids: [person.id],
      place_ids: ['plc_s_gravenhage', 'plc_alpine_ave', person.primary_place_id ?? 'plc_zwolle'],
      event_ids: personEventIds,
      source_ids: personSourceIds,
      updated_at: '2026-12-08T12:00:00Z',
      has_primary_source: true,
    });
  });

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-08T12:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: events.length,
        residence_spans: 0,
        places: places.length,
        sources: sources.length,
        media: 0,
        narratives: narratives.length,
      },
    },
    people,
    events,
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship,
    sources,
    media: [],
    narratives,
  };

  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'Van Der Berg & De Vries Family Archive',
      familyName: 'Van Der Berg',
      gedcomSourceName: 'VANDERBERG_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'van_der_berg',
        label: 'Van Der Berg Line',
        surnames: ['Van Der Berg', 'Bakker', 'Smit'],
        lineageGroups: ['dutch_origins', 'provincial_burghers', 'michigan_pioneers', 'pivot_homesteaders'],
        supportsDirectMode: true,
      },
      {
        id: 'de_vries',
        label: 'De Vries Line',
        surnames: ['De Vries', 'Visser', 'Meijer'],
        lineageGroups: ['dutch_origins', 'provincial_burghers', 'michigan_pioneers', 'pivot_homesteaders'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'dutch_origins',
        title: 'Zuid-Holland & Overijssel Origins',
        lineageGroups: ['dutch_origins', 'provincial_burghers'],
        branchId: 'van_der_berg',
      },
      {
        id: 'michigan_settlement',
        title: 'Ottawa & Kent County Homesteaders',
        lineageGroups: ['michigan_pioneers', 'pivot_homesteaders'],
        branchId: 'de_vries',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 42.9,
      centerLng: -85.8,
      zoom: 6,
      minSpanDeg: 1.2,
    },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };

  return { bundle, siteConfig };
}

/**
 * Builds a multi-volume fixture spanning Volume 1 -> Volume 2+ across all 6 trims where:
 * - 8 deceased great-grandparents (1855..1862) and 4 deceased grandparents (1888..1893)
 *   land strictly in Volume 1,
 * - 56 deceased mid-century collateral relatives (1905..1946) force a multi-volume split even on Quarto,
 * - 2 living bridge parents (`Victor ConfidentialBridge` with `is_living: true`, and
 *   `Evelyn PrivateBridge` with `is_living: false`, `birth_edtf: '1952-09-14'`, no death date,
 *   inferred living under `siteConfig.privacy.livingCutoffYears: 101` at `referenceYear: 2026`)
 *   connect a deceased modern grandchild (`Lucas ModernRoot`, 1978–2021) in Volume 2+ back to
 *   those deceased Volume 1 grandparents!
 */
function buildLivingBridgeMultiVolumeFixture(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly vol1Grandparents: ReadonlyArray<{
    readonly id: string;
    readonly name: string;
    readonly lifespan: string;
  }>;
  readonly redactedBridgeTokens: readonly string[];
  readonly modernDeceasedChildId: string;
} {
  const places: Place[] = [
    {
      id: 'plc_leiden',
      slug: 'leiden-south-holland',
      name: 'Leiden',
      full_name: 'Leiden, South Holland, Netherlands',
      place_type: 'town',
      parent_id: null,
      lat: 52.1601,
      lng: 4.497,
      summary: 'University and textile municipality in South Holland.',
    },
    {
      id: 'plc_holland_city',
      slug: 'holland-michigan',
      name: 'Holland',
      full_name: 'Holland, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.7875,
      lng: -86.1089,
      summary: 'Lake Macatawa settlement in western Michigan.',
    },
    {
      id: 'plc_grand_rapids',
      slug: 'grand-rapids-michigan',
      name: 'Grand Rapids',
      full_name: 'Grand Rapids, Kent County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.9634,
      lng: -85.6681,
      summary: 'Furniture and river commerce center in Kent County.',
    },
  ];

  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  const sources: SourceRecord[] = [];
  const events: ArchiveEvent[] = [];
  const narratives: Narrative[] = [];

  const addDeceasedPerson = (spec: {
    readonly id: string;
    readonly givenName: string;
    readonly surname: string;
    readonly sex: 'M' | 'F';
    readonly birthYear: number;
    readonly deathYear: number;
    readonly lineageGroup: string;
    readonly richBiography: boolean;
  }): void => {
    const fullName = `${spec.givenName} ${spec.surname}`;
    const idx = people.length + 1;
    const eventCount = spec.richBiography ? 15 : 3;
    const place = places[idx % places.length]!;

    people.push({
      id: spec.id,
      slug: spec.id.replaceAll('_', '-'),
      gedcom_xref: `@I${idx}@`,
      full_name: fullName,
      given_name: spec.givenName,
      surname: spec.surname,
      alt_names: [],
      sex: spec.sex,
      is_living: false,
      lineage_group: spec.lineageGroup,
      branch: idx % 2 === 0 ? 'van_dijk' : 'hawthorne',
      birth_edtf: `${spec.birthYear}-04-12`,
      death_edtf: `${spec.deathYear}-10-19`,
      portrait_url: null,
      has_primary_source: true,
      birth_year: spec.birthYear,
      death_year: spec.deathYear,
      event_count: eventCount,
      media_count: 0,
      primary_place_id: place.id,
    });

    const srcIds: string[] = [];
    const srcCount = spec.richBiography ? 5 : 2;
    for (let s = 0; s < srcCount; s += 1) {
      const srcId = `src_${spec.id}_${s + 1}`;
      srcIds.push(srcId);
      sources.push({
        id: srcId,
        citation: `Ottawa & Kent County Historical Register Series, Liber ${30 + idx}, Folio ${100 + s * 9}, verified civil and probate extract for ${fullName} (${spec.birthYear}–${spec.deathYear}).`,
        author: 'County Clerk',
        publisher: null,
        source_type: 'probate',
        repository: 'Michigan Regional Archives',
        url: null,
        has_primary_source: true,
      });
    }

    const evIds: string[] = [];
    for (let e = 0; e < eventCount; e += 1) {
      const evYear = Math.min(spec.deathYear, spec.birthYear + e * 5);
      const evPlace = places[(idx + e) % places.length]!;
      const evId = `evt_${spec.id}_${e + 1}`;
      evIds.push(evId);
      events.push({
        id: evId,
        title:
          e === 0
            ? `Birth registration of ${fullName}`
            : e === eventCount - 1
              ? `Death and interment of ${fullName}`
              : `Archival household & deed entry ${e} for ${fullName}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: e === 0 ? 'birth' : e === eventCount - 1 ? 'death' : 'residence',
        edtf_date: `${evYear}-06-${String((e % 26) + 1).padStart(2, '0')}`,
        alternate_dates: [],
        place_id: evPlace.id,
        place_precision: 'city',
        summary: `Verified archival entry for ${fullName} at ${evPlace.full_name}.`,
        severity_rank: 1,
        participants: [{ person_id: spec.id, role: 'primary' }],
        sources: [
          { source_id: srcIds[e % srcIds.length]!, confidence: 'high', citation_detail: `p. ${e + 1}` },
        ],
        has_primary_source: true,
        display_date: `${evYear}`,
        year: evYear,
        time_min: evYear,
        time_max: evYear,
        place_ancestors: [],
      });
    }

    const paraRepeat = spec.richBiography ? 7 : 1;
    const makePara = (topic: string, citeId: string) =>
      `${fullName} appears across municipal civil registers, Reformed consistory minutes, and county land conveyances documenting ${topic} across South Holland and western Michigan.[^${citeId}] `.repeat(
        paraRepeat
      );

    const bodyMd = spec.richBiography
      ? [
          makePara('early household formation and provincial records', srcIds[0]!),
          '## Civic & Landholding Records',
          makePara('homestead deeds, road surveys, and decennial enumerations', srcIds[1]!),
          '',
          makePara('agricultural cooperative ledgers and timber conveyances', srcIds[2]!),
          '',
          makePara('parish school trusteeships and drainage petitions', srcIds[3]!),
          '## Later Years & Probate',
          makePara('testamentary distributions and surviving family witnesses', srcIds[4]!),
          '',
          makePara('estate inventory appraisals and dower settlements', srcIds[4]!),
        ].join('\n')
      : [
          makePara('early parish and civil registration', srcIds[0]!),
          '',
          makePara('family stewardship and estate settlement', srcIds[1]!),
        ].join('\n');

    narratives.push({
      id: `nar_${spec.id}`,
      slug: `bio-${spec.id}`,
      kind: 'biography',
      subject_person_id: spec.id,
      title: `${fullName} (${spec.birthYear}–${spec.deathYear}): Archival Dossier`,
      summary: `Biographical dossier of ${fullName}.`,
      body_md: bodyMd,
      date_edtf: `${spec.birthYear}`,
      person_ids: [spec.id],
      place_ids: [place.id],
      event_ids: evIds,
      source_ids: srcIds,
      updated_at: '2026-12-08T12:00:00Z',
      has_primary_source: true,
    });
  };

  // 1. 8 deceased great-grandparents (1855..1862) -> guaranteed in Volume 1
  const ggpSpecs = [
    {
      id: 'per_ggp_1',
      givenName: 'Gerrit',
      surname: 'Van Dijk',
      sex: 'M' as const,
      birthYear: 1855,
      deathYear: 1929,
    },
    {
      id: 'per_ggp_2',
      givenName: 'Maria',
      surname: 'Bakker',
      sex: 'F' as const,
      birthYear: 1856,
      deathYear: 1931,
    },
    {
      id: 'per_ggp_3',
      givenName: 'Anders',
      surname: 'Lindqvist',
      sex: 'M' as const,
      birthYear: 1857,
      deathYear: 1933,
    },
    {
      id: 'per_ggp_4',
      givenName: 'Sofia',
      surname: 'Berg',
      sex: 'F' as const,
      birthYear: 1858,
      deathYear: 1934,
    },
    {
      id: 'per_ggp_5',
      givenName: 'Thomas',
      surname: 'Hawthorne',
      sex: 'M' as const,
      birthYear: 1859,
      deathYear: 1935,
    },
    {
      id: 'per_ggp_6',
      givenName: 'Eleanor',
      surname: 'Reed',
      sex: 'F' as const,
      birthYear: 1860,
      deathYear: 1937,
    },
    {
      id: 'per_ggp_7',
      givenName: 'Niels',
      surname: 'Sorensen',
      sex: 'M' as const,
      birthYear: 1861,
      deathYear: 1938,
    },
    {
      id: 'per_ggp_8',
      givenName: 'Karen',
      surname: 'Holm',
      sex: 'F' as const,
      birthYear: 1862,
      deathYear: 1940,
    },
  ];
  for (const ggp of ggpSpecs) {
    addDeceasedPerson({ ...ggp, lineageGroup: 'early_origins', richBiography: false });
  }

  // 2. 4 deceased grandparents (1888..1893) -> guaranteed in Volume 1 across all 6 trims
  const vol1Grandparents = [
    {
      id: 'per_gp_pat_f',
      givenName: 'Willem',
      surname: 'Van Dijk',
      sex: 'M' as const,
      birthYear: 1888,
      deathYear: 1962,
    },
    {
      id: 'per_gp_pat_m',
      givenName: 'Clara',
      surname: 'Lindqvist',
      sex: 'F' as const,
      birthYear: 1890,
      deathYear: 1965,
    },
    {
      id: 'per_gp_mat_f',
      givenName: 'Arthur',
      surname: 'Hawthorne',
      sex: 'M' as const,
      birthYear: 1891,
      deathYear: 1967,
    },
    {
      id: 'per_gp_mat_m',
      givenName: 'Martha',
      surname: 'Sorensen',
      sex: 'F' as const,
      birthYear: 1893,
      deathYear: 1971,
    },
  ] as const;
  for (const gp of vol1Grandparents) {
    addDeceasedPerson({ ...gp, lineageGroup: 'early_origins', richBiography: false });
  }

  kinship.push(
    { from: 'per_ggp_1', to: 'per_ggp_2', relation: 'spouse' },
    { from: 'per_ggp_1', to: 'per_gp_pat_f', relation: 'parent' },
    { from: 'per_ggp_2', to: 'per_gp_pat_f', relation: 'parent' },
    { from: 'per_ggp_3', to: 'per_ggp_4', relation: 'spouse' },
    { from: 'per_ggp_3', to: 'per_gp_pat_m', relation: 'parent' },
    { from: 'per_ggp_4', to: 'per_gp_pat_m', relation: 'parent' },
    { from: 'per_ggp_5', to: 'per_ggp_6', relation: 'spouse' },
    { from: 'per_ggp_5', to: 'per_gp_mat_f', relation: 'parent' },
    { from: 'per_ggp_6', to: 'per_gp_mat_f', relation: 'parent' },
    { from: 'per_ggp_7', to: 'per_ggp_8', relation: 'spouse' },
    { from: 'per_ggp_7', to: 'per_gp_mat_m', relation: 'parent' },
    { from: 'per_ggp_8', to: 'per_gp_mat_m', relation: 'parent' },
    { from: 'per_gp_pat_f', to: 'per_gp_pat_m', relation: 'spouse' },
    { from: 'per_gp_mat_f', to: 'per_gp_mat_m', relation: 'spouse' }
  );

  // 3. 110 deceased mid-century collateral relatives (1905..1946) to guarantee >= 2 volumes on all 6 trims
  for (let i = 0; i < 110; i += 1) {
    const birthYear = 1905 + Math.floor(i * 0.37);
    const deathYear = Math.min(2018, birthYear + 72);
    const isMale = i % 2 === 0;
    const givenName = isMale
      ? `${MALE_GIVEN_NAMES[i % MALE_GIVEN_NAMES.length]!} Claes`
      : `${FEMALE_GIVEN_NAMES[i % FEMALE_GIVEN_NAMES.length]!} Claes`;
    const surname = DUTCH_SURNAMES[i % DUTCH_SURNAMES.length]!;
    addDeceasedPerson({
      id: `per_mid_col_${i + 1}`,
      givenName,
      surname,
      sex: isMale ? 'M' : 'F',
      birthYear,
      deathYear,
      lineageGroup: 'mid_century_branch',
      richBiography: true,
    });
  }

  // 4. Two living bridge parents:
  //    a) Explicit `is_living: true`
  //    b) `is_living: false` with recent birth year (`1952-09-14`) & no death date -> inferred living via siteConfig.privacy!
  people.push(
    {
      id: 'per_living_bridge_father',
      slug: 'victor-confidential-bridge',
      gedcom_xref: '@I901@',
      full_name: 'Victor ConfidentialBridge',
      given_name: 'Victor',
      surname: 'ConfidentialBridge',
      alt_names: [],
      sex: 'M',
      is_living: true,
      lineage_group: 'modern_branch',
      branch: 'van_dijk',
      birth_edtf: '1948-05-19',
      death_edtf: '',
      portrait_url: null,
      has_primary_source: true,
      birth_year: 1948,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: 'plc_holland_city',
    },
    {
      id: 'per_living_bridge_mother',
      slug: 'evelyn-private-bridge',
      gedcom_xref: '@I902@',
      full_name: 'Evelyn PrivateBridge',
      given_name: 'Evelyn',
      surname: 'PrivateBridge',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'modern_branch',
      branch: 'hawthorne',
      birth_edtf: '1952-09-14',
      death_edtf: '',
      portrait_url: null,
      has_primary_source: true,
      birth_year: 1952,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: 'plc_grand_rapids',
    },
    {
      id: 'per_living_modern_spouse',
      slug: 'hannah-confidential-spouse',
      gedcom_xref: '@I903@',
      full_name: 'Hannah ConfidentialSpouse',
      given_name: 'Hannah',
      surname: 'ConfidentialSpouse',
      alt_names: [],
      sex: 'F',
      is_living: true,
      lineage_group: 'pivot_modern',
      branch: 'van_dijk',
      birth_edtf: '1980-11-04',
      death_edtf: '',
      portrait_url: null,
      has_primary_source: true,
      birth_year: 1980,
      death_year: null,
      event_count: 1,
      media_count: 0,
      primary_place_id: 'plc_grand_rapids',
    }
  );

  // 5. Deceased modern child (1978–2021) placed in Volume 2+ and anchoring Chart 1 as focal pivot root
  const modernDeceasedChildId = 'per_modern_deceased_child';
  addDeceasedPerson({
    id: modernDeceasedChildId,
    givenName: 'Lucas',
    surname: 'ModernRoot',
    sex: 'M',
    birthYear: 1978,
    deathYear: 2021,
    lineageGroup: 'pivot_modern',
    richBiography: false,
  });

  kinship.push(
    { from: 'per_gp_pat_f', to: 'per_living_bridge_father', relation: 'parent' },
    { from: 'per_gp_pat_m', to: 'per_living_bridge_father', relation: 'parent' },
    { from: 'per_gp_mat_f', to: 'per_living_bridge_mother', relation: 'parent' },
    { from: 'per_gp_mat_m', to: 'per_living_bridge_mother', relation: 'parent' },
    { from: 'per_living_bridge_father', to: 'per_living_bridge_mother', relation: 'spouse' },
    { from: 'per_living_bridge_father', to: modernDeceasedChildId, relation: 'parent' },
    { from: 'per_living_bridge_mother', to: modernDeceasedChildId, relation: 'parent' },
    { from: modernDeceasedChildId, to: 'per_living_modern_spouse', relation: 'spouse' }
  );

  events.push({
    id: 'evt_modern_shared_marriage_with_living_spouse',
    title: 'Marriage of Lucas ModernRoot and Hannah ConfidentialSpouse',
    scope: 'family',
    event_kind: 'point_event',
    category: 'marriage',
    edtf_date: '2004-06-12',
    alternate_dates: [],
    place_id: 'plc_grand_rapids',
    place_precision: 'city',
    summary: 'Civil marriage of Lucas ModernRoot and Hannah ConfidentialSpouse in Grand Rapids.',
    severity_rank: 1,
    participants: [
      { person_id: modernDeceasedChildId, role: 'primary' },
      { person_id: 'per_living_modern_spouse', role: 'spouse' },
    ],
    sources: [],
    has_primary_source: true,
    time_min: 2004,
    time_max: 2004,
    display_date: '12 June 2004',
    year: 2004,
    place_ancestors: [],
  });

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-08T12:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 2,
        events: events.length,
        residence_spans: 0,
        places: places.length,
        sources: sources.length,
        media: 0,
        narratives: narratives.length,
      },
    },
    people,
    events,
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship,
    sources,
    media: [],
    narratives,
  };

  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'Van Dijk & Hawthorne Family Archive',
      familyName: 'Van Dijk',
      gedcomSourceName: 'VANDIJK_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'van_dijk',
        label: 'Van Dijk Line',
        surnames: ['Van Dijk', 'Lindqvist', 'ModernRoot'],
        lineageGroups: ['early_origins', 'mid_century_branch', 'modern_branch', 'pivot_modern'],
        supportsDirectMode: true,
      },
      {
        id: 'hawthorne',
        label: 'Hawthorne Line',
        surnames: ['Hawthorne', 'Sorensen'],
        lineageGroups: ['early_origins', 'mid_century_branch', 'modern_branch', 'pivot_modern'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'early_origins',
        title: 'Nineteenth-Century Origins',
        lineageGroups: ['early_origins'],
        branchId: 'van_dijk',
      },
      {
        id: 'modern_era',
        title: 'Twentieth-Century & Modern Descendants',
        lineageGroups: ['mid_century_branch', 'modern_branch', 'pivot_modern'],
        branchId: 'hawthorne',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 42.9,
      centerLng: -85.8,
      zoom: 6,
      minSpanDeg: 1.2,
    },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };

  return {
    bundle,
    siteConfig,
    vol1Grandparents: vol1Grandparents.map((gp) => ({
      id: gp.id,
      name: `${gp.givenName} ${gp.surname}`,
      lifespan: `${gp.birthYear}–${gp.deathYear}`,
    })),
    redactedBridgeTokens: [
      'ConfidentialBridge',
      'Victor ConfidentialBridge',
      'PrivateBridge',
      'Evelyn PrivateBridge',
      'ConfidentialSpouse',
      'Hannah ConfidentialSpouse',
      '1948-05-19',
      '1952-09-14',
      '1980-11-04',
    ],
    modernDeceasedChildId,
  };
}

const LONG_75_CHAR_CHAPTER_1_TITLE =
  'Pioneer Homesteaders of Oost-Gelderland & the Grand River Valley, 1760–1845';
const LONG_75_CHAR_CHAPTER_2_TITLE =
  'Twentieth-Century Descendants of Ottawa, Kent & Allegan Counties, 1846–1948';

/**
 * Builds a single-book stress archive exercising:
 * - Long unspaced/compound county-and-coordinate vital strings inside `.vital-table`
 * - A 14-child family inside `.dossier-rail` + 20 life events overflowing to continuation (`{{EVENTS_PG}}`)
 * - Frontispiece portrait cross-reference (`{{PERSON_PG:...}}`), adoptive+biological companion & 5-gen
 *   continuation pedigree charts (`{{CHART_PG:...}}`), kinship & small-chapter roster cards (`{{PG:...}}`),
 *   and Gazetteer-to-Atlas cross-references (`{{ATLAS_PG}}`)
 * - A 26-person chapter and a 38-person chapter each titled with an exact 75-character display heading
 */
function buildNarrowRailAndLargeChapterFixture(): {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly compoundBirthLocality: string;
  readonly compoundDeathLocality: string;
  readonly patriarchId: string;
} {
  const compoundBirthLocality =
    'Noordwijk-Binnen/Sint-Maartensregt-Municipality(52.2384N,04.4431E),Zuid-Holland,Netherlands';
  const compoundDeathLocality =
    'Georgetown-Hudsonville-Jamestown-TownshipLine(42.8709N,085.8650W),Ottawa-Kent-CountyBorder,Michigan';

  const places: Place[] = [
    {
      id: 'plc_compound_birth',
      slug: 'noordwijk-binnen-sint-maartensregt',
      name: 'Noordwijk-Binnen/Sint-Maartensregt',
      full_name: compoundBirthLocality,
      place_type: 'town',
      parent_id: null,
      lat: 52.2384,
      lng: 4.4431,
      summary: 'Compound Dutch municipal boundary record.',
    },
    {
      id: 'plc_compound_death',
      slug: 'georgetown-hudsonville-jamestown-line',
      name: 'Georgetown-Hudsonville-Jamestown-Line',
      full_name: compoundDeathLocality,
      place_type: 'homestead',
      parent_id: null,
      lat: 42.8709,
      lng: -85.865,
      summary: 'Compound Ottawa-Kent county survey line homestead.',
    },
    {
      id: 'plc_zutphen',
      slug: 'zutphen-gelderland',
      name: 'Zutphen',
      full_name: 'Zutphen, Oost-Gelderland, Netherlands',
      place_type: 'town',
      parent_id: null,
      lat: 52.14,
      lng: 6.195,
      summary: 'Historic walled market town in Oost-Gelderland.',
    },
    {
      id: 'plc_zeeland_twp',
      slug: 'zeeland-township-michigan',
      name: 'Zeeland Township',
      full_name: 'Zeeland Township, Ottawa County, Michigan, United States',
      place_type: 'town',
      parent_id: null,
      lat: 42.8125,
      lng: -86.0186,
      summary: 'Agricultural township in Ottawa County.',
    },
  ];

  const people: Person[] = [];
  const kinship: KinshipEdge[] = [];
  const sources: SourceRecord[] = [];
  const events: ArchiveEvent[] = [];
  const narratives: Narrative[] = [];

  const createMember = (spec: {
    readonly id: string;
    readonly givenName: string;
    readonly surname: string;
    readonly sex: 'M' | 'F';
    readonly birthYear: number;
    readonly deathYear: number;
    readonly lineageGroup: string;
    readonly branch: string;
    readonly eventCount?: number;
    readonly longNarrative?: boolean;
    readonly useCompoundVitals?: boolean;
  }): void => {
    const fullName = `${spec.givenName} ${spec.surname}`;
    const idx = people.length + 1;
    const evTotal = spec.eventCount ?? 2;
    const primaryPlace = spec.useCompoundVitals ? places[0]! : places[idx % places.length]!;

    people.push({
      id: spec.id,
      slug: spec.id.replaceAll('_', '-'),
      gedcom_xref: `@I${idx}@`,
      full_name: fullName,
      given_name: spec.givenName,
      surname: spec.surname,
      alt_names: [],
      sex: spec.sex,
      is_living: false,
      lineage_group: spec.lineageGroup,
      branch: spec.branch,
      birth_edtf: `${spec.birthYear}-03-11`,
      death_edtf: `${spec.deathYear}-11-22`,
      portrait_url: null,
      has_primary_source: true,
      birth_year: spec.birthYear,
      death_year: spec.deathYear,
      event_count: evTotal,
      media_count: spec.useCompoundVitals ? 1 : 0,
      primary_place_id: primaryPlace.id,
    });

    const srcId = `src_${spec.id}`;
    sources.push({
      id: srcId,
      citation: `Ottawa & Gelderland Archival Deed Roll, Liber ${10 + idx}, Folio ${40 + idx}, entry for ${fullName}.`,
      author: 'Archival Registrar',
      publisher: null,
      source_type: 'land_deed',
      repository: 'Regional Archives',
      url: null,
      has_primary_source: true,
    });

    const evIds: string[] = [];
    for (let e = 0; e < evTotal; e += 1) {
      const evId = `evt_${spec.id}_${e + 1}`;
      evIds.push(evId);
      const isBirth = e === 0;
      const isDeath = e === evTotal - 1 && evTotal > 1;
      const evYear = isBirth
        ? spec.birthYear
        : isDeath
          ? spec.deathYear
          : Math.min(spec.deathYear - 1, spec.birthYear + e * 3);
      const evPlace = spec.useCompoundVitals
        ? isBirth
          ? places[0]!
          : isDeath
            ? places[1]!
            : places[(e + 2) % places.length]!
        : places[(idx + e) % places.length]!;

      events.push({
        id: evId,
        title: isBirth
          ? `Birth record of ${fullName}`
          : isDeath
            ? `Death record of ${fullName}`
            : `Land & township survey record ${e} of ${fullName}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: isBirth ? 'birth' : isDeath ? 'death' : 'land_deed',
        edtf_date: `${evYear}-04-${String((e % 26) + 1).padStart(2, '0')}`,
        alternate_dates: [],
        place_id: evPlace.id,
        place_precision: 'city',
        summary: `Recorded archival event for ${fullName}.`,
        severity_rank: 1,
        participants: [{ person_id: spec.id, role: 'primary' }],
        sources: [{ source_id: srcId, confidence: 'high', citation_detail: `Folio ${40 + e}` }],
        has_primary_source: true,
        display_date: `${evYear}`,
        year: evYear,
        time_min: evYear,
        time_max: evYear,
        place_ancestors: [],
      });
    }

    const bodyMd = spec.longNarrative
      ? Array.from({ length: 6 }, (_, pIdx) =>
          `${fullName} stewarded family homesteads, drainage surveys, and consistory charters across Gelderland and the Grand River Valley (section ${pIdx + 1}).[^${srcId}] `.repeat(
            5
          )
        ).join('\n\n')
      : `${fullName} is documented in Gelderland and Ottawa County parish and land records.[^${srcId}]`;

    narratives.push({
      id: `nar_${spec.id}`,
      slug: `nar-${spec.id}`,
      kind: 'biography',
      subject_person_id: spec.id,
      title: `${fullName} (${spec.birthYear}–${spec.deathYear})`,
      summary: `Archival summary for ${fullName}.`,
      body_md: bodyMd,
      date_edtf: `${spec.birthYear}`,
      person_ids: [spec.id],
      place_ids: [primaryPlace.id],
      event_ids: evIds,
      source_ids: [srcId],
      updated_at: '2026-12-08T12:00:00Z',
      has_primary_source: true,
    });
  };

  // Chapter I: EXACTLY 26 people (5-gen ancestry + adoptive/biological parents + patriarch & matriarch + 14 children + 2 collaterals)
  createMember({
    id: 'per_anc_g1_f',
    givenName: 'Barent',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1702,
    deathYear: 1771,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_anc_g1_m',
    givenName: 'Aaltje',
    surname: 'Koster',
    sex: 'F',
    birthYear: 1705,
    deathYear: 1774,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_anc_g2_f',
    givenName: 'Hendrik',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1730,
    deathYear: 1798,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_anc_g2_m',
    givenName: 'Jannetje',
    surname: 'Bos',
    sex: 'F',
    birthYear: 1733,
    deathYear: 1801,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_anc_g3_f',
    givenName: 'Willem',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1758,
    deathYear: 1826,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_anc_g3_m',
    givenName: 'Geertje',
    surname: 'Mulder',
    sex: 'F',
    birthYear: 1760,
    deathYear: 1829,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_adopt_f',
    givenName: 'Roelof',
    surname: 'Stegeman',
    sex: 'M',
    birthYear: 1761,
    deathYear: 1831,
    lineageGroup: 'adoptive_veldhuis',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_adopt_m',
    givenName: 'Derkje',
    surname: 'Lammers',
    sex: 'F',
    birthYear: 1763,
    deathYear: 1834,
    lineageGroup: 'adoptive_veldhuis',
    branch: 'veldhuis',
  });

  const patriarchId = 'per_rail_patriarch';
  createMember({
    id: patriarchId,
    givenName: 'Cornelis',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1786,
    deathYear: 1859,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
    eventCount: 20,
    longNarrative: true,
    useCompoundVitals: true,
  });
  createMember({
    id: 'per_rail_matriarch',
    givenName: 'Hendrika',
    surname: 'Scholten',
    sex: 'F',
    birthYear: 1789,
    deathYear: 1862,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });

  for (let c = 1; c <= 14; c += 1) {
    const isMale = c % 2 === 1;
    const given = isMale
      ? `${MALE_GIVEN_NAMES[(c - 1) % MALE_GIVEN_NAMES.length]!} Jan`
      : `${FEMALE_GIVEN_NAMES[(c - 1) % FEMALE_GIVEN_NAMES.length]!} Anna`;
    const childId = `per_rail_child_${c}`;
    createMember({
      id: childId,
      givenName: given,
      surname: 'Veldhuis',
      sex: isMale ? 'M' : 'F',
      birthYear: 1810 + c,
      deathYear: 1875 + c,
      lineageGroup: 'pioneer_ch1',
      branch: 'veldhuis',
    });
    kinship.push(
      { from: patriarchId, to: childId, relation: 'parent' },
      { from: 'per_rail_matriarch', to: childId, relation: 'parent' }
    );
  }

  createMember({
    id: 'per_ch1_extra_1',
    givenName: 'Evert',
    surname: 'Brinkman',
    sex: 'M',
    birthYear: 1838,
    deathYear: 1906,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_ch1_extra_2',
    givenName: 'Berendina',
    surname: 'Huisman',
    sex: 'F',
    birthYear: 1841,
    deathYear: 1910,
    lineageGroup: 'pioneer_ch1',
    branch: 'veldhuis',
  });

  kinship.push(
    { from: 'per_anc_g1_f', to: 'per_anc_g1_m', relation: 'spouse' },
    { from: 'per_anc_g1_f', to: 'per_anc_g2_f', relation: 'parent' },
    { from: 'per_anc_g1_m', to: 'per_anc_g2_f', relation: 'parent' },
    { from: 'per_anc_g2_f', to: 'per_anc_g2_m', relation: 'spouse' },
    { from: 'per_anc_g2_f', to: 'per_anc_g3_f', relation: 'parent' },
    { from: 'per_anc_g2_m', to: 'per_anc_g3_f', relation: 'parent' },
    { from: 'per_anc_g3_f', to: 'per_anc_g3_m', relation: 'spouse' },
    { from: 'per_anc_g3_f', to: patriarchId, relation: 'parent' },
    { from: 'per_anc_g3_m', to: patriarchId, relation: 'parent' },
    { from: 'per_adopt_f', to: 'per_adopt_m', relation: 'spouse' },
    { from: 'per_adopt_f', to: patriarchId, relation: 'parent' },
    { from: 'per_adopt_m', to: patriarchId, relation: 'parent' },
    { from: patriarchId, to: 'per_rail_matriarch', relation: 'spouse' }
  );

  // Chapter II: EXACTLY 38 people
  for (let i = 1; i <= 38; i += 1) {
    const isMale = i % 2 === 1;
    const given = isMale
      ? `${MALE_GIVEN_NAMES[(i - 1) % MALE_GIVEN_NAMES.length]!} Dirk`
      : `${FEMALE_GIVEN_NAMES[(i - 1) % FEMALE_GIVEN_NAMES.length]!} Maria`;
    const surname = DUTCH_SURNAMES[(i - 1) % DUTCH_SURNAMES.length]!;
    createMember({
      id: `per_ch2_${i}`,
      givenName: given,
      surname,
      sex: isMale ? 'M' : 'F',
      birthYear: 1846 + i,
      deathYear: 1912 + (i % 34),
      lineageGroup: 'descendants_ch2',
      branch: 'scholten',
    });
  }

  // Chapter III: 4 people (small-cohort <= 6 `.roster-card` opener emitting `{{PG:...}}` + pivot root)
  createMember({
    id: 'per_ch3_pivot',
    givenName: 'Johannes',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1848,
    deathYear: 1922,
    lineageGroup: 'pivot_ch3',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_ch3_2',
    givenName: 'Aleida',
    surname: 'Kooistra',
    sex: 'F',
    birthYear: 1851,
    deathYear: 1925,
    lineageGroup: 'pivot_ch3',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_ch3_3',
    givenName: 'Frederik',
    surname: 'Veldhuis',
    sex: 'M',
    birthYear: 1876,
    deathYear: 1945,
    lineageGroup: 'pivot_ch3',
    branch: 'veldhuis',
  });
  createMember({
    id: 'per_ch3_4',
    givenName: 'Margaretha',
    surname: 'Terpstra',
    sex: 'F',
    birthYear: 1879,
    deathYear: 1949,
    lineageGroup: 'pivot_ch3',
    branch: 'veldhuis',
  });

  kinship.push(
    { from: 'per_rail_child_1', to: 'per_ch1_extra_2', relation: 'spouse' },
    { from: 'per_rail_child_1', to: 'per_ch3_pivot', relation: 'parent' },
    { from: 'per_ch1_extra_2', to: 'per_ch3_pivot', relation: 'parent' },
    { from: 'per_ch3_pivot', to: 'per_ch3_2', relation: 'spouse' },
    { from: 'per_ch3_pivot', to: 'per_ch3_3', relation: 'parent' },
    { from: 'per_ch3_2', to: 'per_ch3_3', relation: 'parent' }
  );

  sources.push({
    id: 'src_patriarch_portrait',
    citation: 'Veldhuis Family Daguerreotype Collection, Plate 1 (1852).',
    author: null,
    publisher: null,
    source_type: 'photograph',
    repository: 'Veldhuis Family Archive',
    url: null,
    has_primary_source: true,
  });

  const media: MediaItem[] = [
    {
      id: 'med_patriarch_portrait',
      kind: 'portrait',
      person_id: patriarchId,
      source_id: 'src_patriarch_portrait',
      file: TINY_PNG_DATA_URI,
      caption: 'Portrait of Cornelis Veldhuis (1852)',
    },
  ];

  const bundle: ArchiveBundle = {
    meta: {
      build_mode: 'public',
      generated_at: '2026-12-08T12:00:00Z',
      counts: {
        people: people.length,
        living_redacted: 0,
        events: events.length,
        residence_spans: 0,
        places: places.length,
        sources: sources.length,
        media: media.length,
        narratives: narratives.length,
      },
    },
    people,
    events,
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship,
    sources,
    media,
    narratives,
  };

  const siteConfig: KinloomSiteConfig = {
    schemaVersion: 1,
    site: {
      title: 'Veldhuis & Scholten Archival Chronicle',
      familyName: 'Veldhuis',
      gedcomSourceName: 'VELDHUIS_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'veldhuis',
        label: 'Veldhuis Line',
        surnames: ['Veldhuis', 'Stegeman'],
        lineageGroups: ['pioneer_ch1', 'adoptive_veldhuis', 'pivot_ch3'],
        supportsDirectMode: true,
      },
      {
        id: 'scholten',
        label: 'Scholten Line',
        surnames: ['Scholten'],
        lineageGroups: ['descendants_ch2'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'chapter_1_pioneers',
        title: LONG_75_CHAR_CHAPTER_1_TITLE,
        lineageGroups: ['pioneer_ch1', 'adoptive_veldhuis'],
        branchId: 'veldhuis',
      },
      {
        id: 'chapter_2_descendants',
        title: LONG_75_CHAR_CHAPTER_2_TITLE,
        lineageGroups: ['descendants_ch2'],
        branchId: 'scholten',
      },
      {
        id: 'chapter_3_pivots',
        title: 'Later Grand River Homesteaders',
        lineageGroups: ['pivot_ch3'],
        branchId: 'veldhuis',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: {
      centerLat: 42.87,
      centerLng: -85.86,
      zoom: 6,
      minSpanDeg: 1.2,
    },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      privateModeShowsBirthDate: false,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };

  return {
    bundle,
    siteConfig,
    compoundBirthLocality,
    compoundDeathLocality,
    patriarchId,
  };
}

/**
 * Simulates raw Chromium/Browser-Rendering PDF bytes (which carry `/MediaBox` without
 * `/BleedBox` or `/TrimBox`) by blanking `/BleedBox [...] /TrimBox [...]` with equal-length
 * ASCII spaces so every PDF 1.4 `xref` byte offset remains 100% intact.
 */
function stripPrepressBoxesPreservingXref(pdfBytes: Uint8Array): Uint8Array {
  const decoder = new TextDecoder('latin1');
  const encoder = new TextEncoder();
  const raw = decoder.decode(pdfBytes);
  const stripped = raw.replace(/\s*\/BleedBox\s*\[[^\]]+\]\s*\/TrimBox\s*\[[^\]]+\]/g, (match) =>
    ' '.repeat(match.length)
  );
  return encoder.encode(stripped);
}

describe('Bringhurst Classical Book Typesetting, Trim Geometry & Print CSS Invariants', () => {
  it('formats prose quotes, primes, coordinates, URLs/DOIs, en/em-dashes, and ellipses cleanly', () => {
    const raw =
      'At 5\' 10" near 39° 48\' 00" N, he wrote "Liberty & Union" (1861-1865, pp. 14-19) -- see https://doi.org/10.1000/182-99...';
    const out = typographize(raw);

    // Preserves height/coordinate straight primes and URLs intact
    expect(out).toContain(`5' 10"`);
    expect(out).toContain(`39° 48' 00" N`);
    expect(out).toContain('https://doi.org/10.1000/182-99');

    // Curly quotes, en-dashes on ranges, em-dash, and single U+2026 ellipsis
    expect(out).toContain('“Liberty & Union”');
    expect(out).toContain('1861–1865');
    expect(out).toContain('—');
    expect(out).toContain('…');
    expect(out).not.toContain('--');
    expect(out).not.toContain('...');
  });

  it('strips parenthetical year spans from SVG plate legends instead of slicing mid-year', () => {
    expect(formatBranchLegendLabel('Lincoln Line (1622–1985)', 24)).toBe('Lincoln Line');
    expect(formatBranchLegendLabel('Hanks & Johnston Line (1725–1861)', 24)).toBe('Hanks & Johnston Line');
    expect(
      formatBranchLegendLabel('Extraordinarily Long Colonial Virginia & Kentucky Lineage Branch', 22)
    ).toMatch(/…$/);
    expect(formatBranchLegendLabel('Lincoln Line (1622–1985)', 18).includes('(1622')).toBe(false);
  });

  it('enforces Bringhurst indent-or-margin exclusivity, asymmetric recto/verso gutters, and clean Place Index across 6x9 Trade & 8.5x11 Quarto', () => {
    const { bundle, siteConfig } = loadDemoBundle();

    for (const trimPreset of ['trade-6x9', 'quarto-8.5x11'] as const) {
      const geom = computeInteriorGeometry({
        trimPreset,
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
        interiorPageCount: 112,
      });
      const css = buildBookInteriorCss(geom, false);

      // Nitpick #15: flush-left opening paragraph, 1.35em indent on consecutive paragraphs with margin-top: 0
      expect(css).toContain('.bio-para {\n      margin: 0;\n      text-indent: 0;');
      expect(css).toContain('.bio-para + .bio-para {\n      margin-top: 0;\n      text-indent: 1.35em;');
      expect(css).toContain('.bio-para-opening');

      // Asymmetric binding gutter > fore-edge margin mirrored across .is-recto and .is-verso
      const rectoMatch =
        /\.book-page\.is-recto\s*\{\s*padding:\s*([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in/.exec(css);
      const versoMatch =
        /\.book-page\.is-verso\s*\{\s*padding:\s*([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in\s+([\d.]+)in/.exec(css);
      expect(rectoMatch).not.toBeNull();
      expect(versoMatch).not.toBeNull();
      const rectoOuter = Number(rectoMatch![2]);
      const rectoInner = Number(rectoMatch![4]);
      const versoInner = Number(versoMatch![2]);
      const versoOuter = Number(versoMatch![4]);
      expect(rectoInner).toBeGreaterThan(rectoOuter);
      expect(versoInner).toBe(rectoInner);
      expect(versoOuter).toBe(rectoOuter);

      const doc = compileArchivalBook({
        bundle,
        siteConfig,
        options: {
          trimPreset,
          generatedAtIso: '2026-11-30T12:00:00.000Z',
          referenceYear: 2026,
        },
      });

      // Even hardcover page count >= 24, display pages suppress running heads, TOC uses tabular folios
      expect(doc.pages.length % 2).toBe(0);
      expect(doc.pages.length).toBeGreaterThanOrEqual(24);
      for (const p of doc.pages) {
        if (
          p.kind === 'half-title' ||
          p.kind === 'frontispiece' ||
          p.kind === 'title' ||
          p.kind === 'copyright' ||
          p.kind === 'dedication' ||
          p.kind === 'chapter-opener' ||
          p.kind === 'colophon'
        ) {
          expect(p.suppressRunningHead).toBe(true);
        }
      }

      // Pedigree SVG legends contain zero sliced "(1622–198" artifacts
      expect(doc.interiorHtml).not.toContain('(1622–198…');
      expect(doc.interiorHtml).not.toContain('(1622–198<');

      // Place Index strips both ", United States" and ", USA" consistently
      const placeIndexPages = doc.pages.filter(
        (p) =>
          p.kind === 'index' && (p.heading.includes('Place') || p.htmlContent?.includes('Historic Places'))
      );
      expect(placeIndexPages.length).toBeGreaterThan(0);
      for (const idxPg of placeIndexPages) {
        expect(idxPg.htmlContent ?? '').not.toContain(', USA<');
        expect(idxPg.htmlContent ?? '').not.toContain(', United States<');
      }
    }
  });

  it('guarantees dark-mode-safe ink-on-paper custom properties and Bringhurst indentation in print.css', () => {
    const printCssPath = path.join(REPO_ROOT, 'packages/ui/src/styles/print.css');
    const printCss = fs.readFileSync(printCssPath, 'utf8');

    expect(printCss).toContain('@page :left');
    expect(printCss).toContain('@page :right');
    expect(printCss).toMatch(/:root\[data-theme=['"]dark['"]\]/);
    expect(printCss).toContain('--surface-canvas: #ffffff;');
    expect(printCss).toContain('--text-primary: #14171c;');
    expect(printCss).toContain('text-indent: 1.35em;');
    expect(printCss).toContain('margin-top: 0;');
    expect(printCss).not.toContain('transition: all');
  });

  it('enforces end-to-end plan -> slice -> compile page ceilings, single-newline ATX headings, cross-volume pedigree continuity, and A-Z index collation across all 6 trims', () => {
    const { bundle, siteConfig } = buildFourGenMultiVolumeFixture();
    const personNameById = new Map(bundle.people.map((p) => [p.id, p.full_name]));

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const plan = planArchivalBookVolumes({
        bundle,
        siteConfig,
        options: { trimPreset },
      });
      expect(plan.isMultiVolume).toBe(true);
      expect(plan.volumes.length).toBeGreaterThanOrEqual(2);

      const vol1Names = (plan.volumes[0]?.personIds ?? [])
        .map((id) => personNameById.get(id))
        .filter((name): name is string => Boolean(name));

      for (const vol of plan.volumes) {
        const slice = filterBundleForBookVolume(bundle, vol.personIds);
        const doc = compileArchivalBook({
          bundle: slice,
          siteConfig,
          options: {
            trimPreset,
            title: vol.title,
            subtitle: vol.subtitle,
            generatedAtIso: '2026-12-08T12:00:00.000Z',
            referenceYear: 2026,
          },
        });

        // 1. Hard page-ceiling, even signature parity, and report count consistency
        expect(doc.pages.length).toBeLessThanOrEqual(plan.maxVolumePages);
        expect(doc.pages.length % 2).toBe(0);
        expect(doc.pages.length).toBe(doc.report.counts.finalPageCount);

        // 2. Single-newline `\n## Early Life\n` ATX headings parse into subheads, never raw `##` inside `<p class="bio-para`
        expect(doc.interiorHtml).not.toMatch(
          /<p[^>]*class="[^"]*bio-para[^"]*"[^>]*>[\s\S]*?#{1,6}\s+Early Life[\s\S]*?<\/p>/
        );
        expect(doc.interiorHtml).not.toContain('## Early Life');
        expect(doc.interiorHtml).toContain('Early Life</h4>');

        // 3. Zero degenerate 1-box (`1 documented ancestor`) pedigree pages in Volume 2+;
        //    Volume 2+ pedigree charts resolve multi-generation parents reaching back to Volume 1!
        const pedigreePages = doc.pages.filter((p) => p.kind === 'pedigree');
        if (vol.volumeNumber >= 2) {
          expect(pedigreePages.length).toBeGreaterThan(0);
          for (const pedPg of pedigreePages) {
            expect(pedPg.subtitle ?? '').not.toMatch(/\b1 documented ancestor\b/i);
            expect(pedPg.subtitle ?? '').not.toMatch(/\bOne-Generation\b/i);
            expect(pedPg.htmlContent ?? '').not.toMatch(/\b1 documented ancestor\b/i);
          }
          const combinedPedigreeHtml = pedigreePages.map((p) => p.htmlContent ?? '').join('\n');
          const combinedPedigreeLines = pedigreePages.flatMap((p) => p.lines).join('\n');
          const priorVolumeNames = plan.volumes
            .slice(0, vol.volumeNumber - 1)
            .flatMap((v) => v.personIds)
            .map((id) => personNameById.get(id))
            .filter((name): name is string => Boolean(name));
          expect(
            combinedPedigreeHtml.includes('GEN. II') || combinedPedigreeHtml.includes('II · PARENTS')
          ).toBe(true);
          expect(priorVolumeNames.some((ancName) => combinedPedigreeLines.includes(ancName))).toBe(true);
          if (vol.volumeNumber === 2) {
            expect(vol1Names.some((ancName) => combinedPedigreeLines.includes(ancName))).toBe(true);
          }
        }

        // 4. Zero `#` index letter bucket entries for Dutch `'s-Gravenhage` or street-numbered `1132 Alpine Ave NW`
        const placeTerms = doc.indexEntries.filter((e) => e.category === 'place').map((e) => e.term);
        expect(placeTerms.some((t) => t.includes('Gravenhage'))).toBe(true);
        expect(placeTerms.some((t) => t.includes('Alpine Ave'))).toBe(true);

        const indexPages = doc.pages.filter((p) => p.kind === 'index');
        expect(indexPages.length).toBeGreaterThan(0);
        for (const idxPg of indexPages) {
          const html = idxPg.htmlContent ?? '';
          expect(html).not.toMatch(/<div class="index-letter">\s*#/);
        }
      }
    }
  }, 45_000);

  it('stamps identical /BleedBox and 9pt-inset /TrimBox (plus wrap-inset cover /TrimBox) across deterministic and Cloudflare browser PDF renderers', async () => {
    const { bundle, siteConfig } = loadDemoBundle();
    const deterministicRenderer = createDeterministicPdfRenderer();

    for (const trimPreset of ['quarto-8.5x11', 'trade-6x9', 'small-9x7-landscape'] as const) {
      const doc = compileArchivalBook({
        bundle,
        siteConfig,
        options: {
          trimPreset,
          generatedAtIso: '2026-12-08T12:00:00.000Z',
          referenceYear: 2026,
        },
      });

      const detInteriorBytes = await deterministicRenderer.renderInterior(doc);
      const detCoverBytes = await deterministicRenderer.renderCover(doc);

      const detInteriorAudit = inspectPdfPrepress(detInteriorBytes);
      const detCoverAudit = inspectPdfPrepress(detCoverBytes);

      const geom = doc.report.interiorGeometry;
      const coverDims = doc.report.coverDimensions;
      const wrapPt = inchesToPoints(coverDims.wrapAllowanceIn);

      // Verify deterministic baseline boxes: 9pt (0.125in) interior bleed inset & wrapAllowanceIn cover inset
      expect(detInteriorAudit.validHeader).toBe(true);
      expect(detInteriorAudit.validEof).toBe(true);
      expect(detInteriorAudit.bleedBoxPt).toEqual({
        x0: 0,
        y0: 0,
        x1: geom.bleedWidthPt,
        y1: geom.bleedHeightPt,
      });
      expect(detInteriorAudit.trimBoxPt).toEqual({
        x0: 9,
        y0: 9,
        x1: roundToThousandth(geom.bleedWidthPt - 9),
        y1: roundToThousandth(geom.bleedHeightPt - 9),
      });

      expect(detCoverAudit.validHeader).toBe(true);
      expect(detCoverAudit.validEof).toBe(true);
      expect(detCoverAudit.bleedBoxPt).toEqual({
        x0: 0,
        y0: 0,
        x1: coverDims.totalWidthPt,
        y1: coverDims.totalHeightPt,
      });
      expect(detCoverAudit.trimBoxPt).toEqual({
        x0: wrapPt,
        y0: wrapPt,
        x1: roundToThousandth(coverDims.totalWidthPt - wrapPt),
        y1: roundToThousandth(coverDims.totalHeightPt - wrapPt),
      });

      // Simulate Chromium printToPDF output (/MediaBox only, no /BleedBox or /TrimBox yet)
      const rawBrowserInteriorBytes = stripPrepressBoxesPreservingXref(detInteriorBytes);
      const rawBrowserCoverBytes = stripPrepressBoxesPreservingXref(detCoverBytes);
      expect(inspectPdfPrepress(rawBrowserInteriorBytes).trimBoxPt).toBeNull();
      expect(inspectPdfPrepress(rawBrowserCoverBytes).trimBoxPt).toBeNull();

      const browserRestRenderer = createCloudflareBrowserPdfRenderer({
        accountId: 'acct_test_prepress',
        apiToken: 'tok_test_prepress',
        fetchImpl: async (_input, init) => {
          const parsedBody = JSON.parse(String(init?.body ?? '{}')) as {
            readonly html?: string;
          };
          const isCover = (parsedBody.html ?? '').includes('cover-canvas');
          const bodyBytes = isCover ? rawBrowserCoverBytes : rawBrowserInteriorBytes;
          return new Response(Uint8Array.from(bodyBytes), {
            status: 200,
            headers: { 'content-type': 'application/pdf' },
          });
        },
      });

      const browserBindingRenderer = createCloudflareBrowserBindingPdfRenderer({
        binding: {
          async quickAction(action, payload) {
            expect(action).toBe('pdf');
            const { html } = payload as { readonly html?: unknown };
            const isCover = String(html ?? '').includes('cover-canvas');
            const bodyBytes = isCover ? rawBrowserCoverBytes : rawBrowserInteriorBytes;
            return new Response(Uint8Array.from(bodyBytes), {
              status: 200,
              headers: { 'content-type': 'application/pdf' },
            });
          },
        },
      });

      for (const renderer of [browserRestRenderer, browserBindingRenderer]) {
        const interiorPdf = await renderer.renderInterior(doc);
        const interiorPrepress = inspectPdfPrepress(interiorPdf);
        expect(interiorPrepress.validHeader).toBe(true);
        expect(interiorPrepress.validEof).toBe(true);
        expect(interiorPrepress.bleedBoxPt).toEqual(detInteriorAudit.bleedBoxPt);
        expect(interiorPrepress.trimBoxPt).toEqual(detInteriorAudit.trimBoxPt);

        const coverPdf = await renderer.renderCover(doc);
        const coverPrepress = inspectPdfPrepress(coverPdf);
        expect(coverPrepress.validHeader).toBe(true);
        expect(coverPrepress.validEof).toBe(true);
        expect(coverPrepress.bleedBoxPt).toEqual(detCoverAudit.bleedBoxPt);
        expect(coverPrepress.trimBoxPt).toEqual(detCoverAudit.trimBoxPt);
      }
    }
  });

  it('redacts living bridge parents as "Living — Private" with zero PII leaks while rendering deceased Volume 1 grandparents behind that bridge across all 6 trims', () => {
    const { bundle, siteConfig, vol1Grandparents, redactedBridgeTokens, modernDeceasedChildId } =
      buildLivingBridgeMultiVolumeFixture();

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const plan = planArchivalBookVolumes({
        bundle,
        siteConfig,
        options: { trimPreset, edition: 'public' },
      });
      expect(plan.isMultiVolume).toBe(true);
      expect(plan.volumes.length).toBeGreaterThanOrEqual(2);

      const vol1 = plan.volumes[0]!;
      const finalVol = plan.volumes[plan.volumes.length - 1]!;
      expect(finalVol.volumeNumber).toBeGreaterThanOrEqual(2);

      // Deceased grandparents live in Volume 1, while the modern deceased grandchild lives in Volume 2+
      for (const gp of vol1Grandparents) {
        expect(vol1.personIds).toContain(gp.id);
        expect(finalVol.personIds).not.toContain(gp.id);
      }
      expect(finalVol.personIds).toContain(modernDeceasedChildId);

      const finalSlice = filterBundleForBookVolume(bundle, finalVol.personIds);
      const doc = compileArchivalBook({
        bundle: finalSlice,
        siteConfig,
        options: {
          edition: 'public',
          trimPreset,
          title: finalVol.title,
          subtitle: finalVol.subtitle,
          generatedAtIso: '2026-12-08T12:00:00.000Z',
          referenceYear: 2026,
        },
      });

      // a) Strict living-bridge privacy redaction: zero leaks anywhere in HTML, cover, index, or page fields
      const serializedPages = doc.pages
        .map((p) =>
          [p.sectionTitle, p.heading, p.subtitle ?? '', p.htmlContent ?? '', ...p.lines, ...p.footnotes].join(
            '\n'
          )
        )
        .join('\n');
      const serializedIndex = doc.indexEntries.map((e) => e.term).join('\n');

      for (const secretToken of redactedBridgeTokens) {
        expect(doc.interiorHtml).not.toContain(secretToken);
        expect(doc.coverHtml).not.toContain(secretToken);
        expect(serializedPages).not.toContain(secretToken);
        expect(serializedIndex).not.toContain(secretToken);
      }

      const pedigreePages = doc.pages.filter((p) => p.kind === 'pedigree');
      expect(pedigreePages.length).toBeGreaterThan(0);
      const pedigreeHtml = pedigreePages.map((p) => p.htmlContent ?? '').join('\n');
      const pedigreeLines = pedigreePages.flatMap((p) => p.lines).join('\n');

      // Both explicit (`is_living: true`) and privacy-cutoff inferred living bridge parents render as 'Living — Private'
      // (compact 6x9 SVG boxes fit 'Living' visually while plain-text pedigree lines always carry 'Living — Private')
      expect(pedigreeHtml).toMatch(/>Living(?:\s+—\s+Private)?<\/text>/);
      if (trimPreset !== 'trade-6x9' && trimPreset !== 'small-9x7-landscape') {
        expect(pedigreeHtml).toContain('Living — Private');
      }
      expect(pedigreeLines).toContain('#2 Living — Private');
      expect(pedigreeLines).toContain('#3 Living — Private');

      // b) Cross-volume deceased continuity: all 4 deceased Volume 1 grandparents render with real names & lifespans behind the bridge!
      for (const gp of vol1Grandparents) {
        expect(pedigreeHtml).toContain(gp.name);
        expect(pedigreeHtml).toContain(gp.lifespan);
        expect(pedigreeLines).toContain(`${gp.name} (${gp.lifespan})`);
      }
    }
  }, 30_000);

  it('enforces narrow-rail long-token containment, 14-child & large-chapter roster bounds, and zero unresolved template tokens across all 6 trims', () => {
    expect(LONG_75_CHAR_CHAPTER_1_TITLE.length).toBe(75);
    expect(LONG_75_CHAR_CHAPTER_2_TITLE.length).toBe(75);

    const { bundle, siteConfig, compoundBirthLocality, compoundDeathLocality } =
      buildNarrowRailAndLargeChapterFixture();

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const doc = compileArchivalBook({
        bundle,
        siteConfig,
        options: {
          edition: 'public',
          trimPreset,
          generatedAtIso: '2026-12-08T12:00:00.000Z',
          referenceYear: 2026,
        },
      });

      expect(doc.pages.length % 2).toBe(0);
      expect(doc.pages.length).toBe(doc.report.counts.finalPageCount);

      // a1) CSS rail & vital-table wrapping containment across all 6 trims
      //     (compatible with both base 66c41f14 and agent-07's parallel table-layout: fixed + overflow-wrap: anywhere upgrade)
      const css = buildBookInteriorCss(doc.report.interiorGeometry, false);
      const railRule = /\.dossier-rail\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      const vitalTableRule = /\.vital-table\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';
      const vitalTdRule = /\.vital-table td\s*\{([^}]*)\}/.exec(css)?.[1] ?? '';

      expect(railRule).toMatch(/overflow(?:-x)?:\s*hidden/);
      expect(vitalTableRule).toContain('width: 100%');
      if (vitalTableRule.includes('table-layout')) {
        expect(vitalTableRule).toMatch(/table-layout:\s*fixed/);
      }
      expect(`${railRule}\n${vitalTdRule}`).toMatch(/overflow-wrap:\s*(?:anywhere|break-word)/);

      // Compound unspaced county-and-coordinate vital strings render cleanly inside the patriarch's vital-table
      const patriarchPage = doc.pages.find(
        (p) =>
          p.kind === 'biography' &&
          p.heading.includes('Cornelis Veldhuis') &&
          !p.heading.includes('continued')
      );
      expect(patriarchPage).toBeDefined();
      const patriarchHtml = patriarchPage?.htmlContent ?? '';
      expect(patriarchHtml).toContain('class="vital-table"');
      const normalizedPatriarchHtml = patriarchHtml.replaceAll('\u200B', '');
      expect(normalizedPatriarchHtml).toContain(compoundBirthLocality);
      expect(normalizedPatriarchHtml).toContain(compoundDeathLocality);

      // a2) 14-child dossier rail respects vertical budget with exact overflow accounting on compact trims
      expect(patriarchHtml).toContain('Children (14');
      if (trimPreset === 'trade-6x9' || trimPreset === 'small-9x7-landscape') {
        const childrenGroupMatch =
          /<span class="kinship-role">Children \(14[^<]*\)<\/span>([\s\S]*?)<\/div>/.exec(patriarchHtml);
        expect(childrenGroupMatch).not.toBeNull();
        const childrenGroupHtml = childrenGroupMatch?.[1] ?? '';
        const numberedChildMatches = childrenGroupHtml.match(/<em>[ivxlcdm]+\.<\/em>/g) ?? [];
        expect(numberedChildMatches.length).toBeLessThan(14);
        if (numberedChildMatches.length > 0) {
          expect(childrenGroupHtml).toContain(
            `+${14 - numberedChildMatches.length} additional children recorded`
          );
        }
      }

      // a3) Large-chapter openers (26-person Chapter I & 38-person Chapter II with 75-char titles)
      //     bound rendered roster rows and emit exact `additional biographical dossier` truncation notices
      const chapterOpeners = doc.pages.filter((p) => p.kind === 'chapter-opener');
      expect(chapterOpeners).toHaveLength(3);

      const expectedSizes = [26, 38] as const;
      expectedSizes.forEach((chapterSize, idx) => {
        const openerHtml = chapterOpeners[idx]?.htmlContent ?? '';
        const renderedRows = (openerHtml.match(/class="roster-row"/g) ?? []).length;
        expect(renderedRows).toBeGreaterThan(0);
        expect(renderedRows).toBeLessThanOrEqual(chapterSize);

        if (renderedRows < chapterSize) {
          const remainder = chapterSize - renderedRows;
          expect(openerHtml).toContain(`${remainder} additional biographical dossier`);
        } else {
          expect(openerHtml).not.toContain('additional biographical dossier');
        }

        if (trimPreset === 'small-9x7-landscape' || trimPreset === 'trade-6x9') {
          expect(renderedRows).toBeLessThanOrEqual(36);
        }
      });

      // Compact trims NEVER dump unbounded rows on large chapters — truncation notice is guaranteed
      if (trimPreset === 'small-9x7-landscape' || trimPreset === 'trade-6x9') {
        const compactLargeOpenersHtml = `${chapterOpeners[0]?.htmlContent ?? ''}\n${chapterOpeners[1]?.htmlContent ?? ''}`;
        expect(compactLargeOpenersHtml).toContain('additional biographical dossier');
      }

      // b) Zero unresolved template tokens anywhere in interiorHtml or compiled page headings/subtitles/HTML across all 6 trims
      for (const forbiddenToken of [
        '{{PG:',
        '{{EVENTS_PG}}',
        '{{ATLAS_PG}}',
        '{{CHART_PG:',
        '{{PERSON_PG:',
      ]) {
        expect(doc.interiorHtml).not.toContain(forbiddenToken);
      }
      expect(doc.interiorHtml).not.toMatch(/\{\{[A-Z_]+(?::[^}]*)?\}\}/);

      for (const page of doc.pages) {
        const pageMarkup = `${page.heading}\n${page.subtitle ?? ''}\n${page.htmlContent ?? ''}`;
        expect(pageMarkup).not.toMatch(/\{\{[A-Z_]+(?::[^}]*)?\}\}/);
      }
    }
  }, 30_000);
});

import fs from 'node:fs';
import path from 'node:path';
import {
  type ArchiveBundle,
  type ArchiveEvent,
  compileArchive,
  type KinloomSiteConfig,
  type KinshipEdge,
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
import { typographize } from './bookFormatting.js';
import { formatBranchLegendLabel } from './bookPlates.js';
import { buildBookInteriorCss } from './bookStyles.js';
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
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };

  return { bundle, siteConfig };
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
});

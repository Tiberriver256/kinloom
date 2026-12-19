import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compileArchive } from '../compileArchive.js';
import { parseKinloomConfig } from '../schemas/config.js';
import {
  type KinshipEdge,
  type Narrative,
  NarrativeSchema,
  type Place,
  type RawEvent,
  type RawPerson,
  type SourceRecord,
} from '../schemas/entities.js';
import { parseYaml } from '../yaml.js';
import {
  buildFilteredGedcom7,
  exportGedcom7,
  formatNarrativeSnotePayload,
  selectGedcomExportNarratives,
} from './export.js';
import { parseGedcomText } from './parse.js';
import { sliceGedcom } from './slice.js';

const THIS_DIR = path.dirname(fileURLToPath(import.meta.url));
const DEMO_DATA_DIR = path.resolve(THIS_DIR, '../../../../examples/demo/data');

function loadDemoYaml<T>(filename: string): T {
  const raw = readFileSync(path.join(DEMO_DATA_DIR, filename), 'utf8');
  return parseYaml(raw) as T;
}

describe('GEDCOM 7.0 SNOTE narrative export, privacy gating, and round-trip parsing', () => {
  it('exports demo archive narratives as deduplicated SNOTE records with INDI pointers and SOUR citations, and round-trips via parseGedcomText + sliceGedcom', () => {
    const people = loadDemoYaml<RawPerson[]>('people.yaml');
    const events = loadDemoYaml<RawEvent[]>('events.yaml');
    const places = loadDemoYaml<Place[]>('places.yaml');
    const sources = loadDemoYaml<SourceRecord[]>('sources.yaml');
    const kinship = loadDemoYaml<KinshipEdge[]>('kinship.yaml');
    const narratives = loadDemoYaml<unknown[]>('narratives.yaml').map((item) => NarrativeSchema.parse(item));

    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Lincoln Family Demo Archive',
        familyName: 'Lincoln',
        gedcomSourceName: 'LINCOLN_DEMO',
      },
    });

    const { bundle } = compileArchive({
      people,
      events,
      places,
      sources,
      kinship,
      narratives,
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-01T00:00:00.000Z',
    });

    const placesById = new Map(bundle.places.map((p) => [p.id, p]));
    const sourcesById = new Map(bundle.sources.map((s) => [s.id, s]));

    const gedcom = buildFilteredGedcom7({
      people: bundle.people,
      bundle,
      placesById,
      sourcesById,
      siteConfig,
      exportDate: new Date(Date.UTC(2026, 11, 1)),
    });

    // Strict GEDCOM 7.0: no legacy CONC tags
    expect(gedcom).not.toMatch(/^\d+\s+CONC\b/m);
    expect(gedcom).toContain('0 @N1@ SNOTE ');

    const parsed = parseGedcomText(gedcom);
    expect(parsed.snotes.size).toBe(bundle.narratives?.length ?? 0);

    // 5-person shared story ("From Hingham, Norfolk, to Linville Creek (1622–1788)") appears once as SNOTE
    // and is referenced by all 5 INDI records
    const atlanticMatches = [...parsed.snotes.values()].filter((sn) =>
      sn.text.startsWith('From Hingham, Norfolk, to Linville Creek (1622–1788)')
    );
    expect(atlanticMatches).toHaveLength(1);
    const atlanticSnote = atlanticMatches[0];
    expect(atlanticSnote).toBeDefined();
    expect(atlanticSnote?.sources.length).toBeGreaterThanOrEqual(4);
    for (const sXref of atlanticSnote?.sources ?? []) {
      expect(parsed.sours.has(sXref)).toBe(true);
    }

    const referencingAtlantic = [...parsed.indis.values()].filter((ind) =>
      ind.snotes.includes(atlanticSnote?.xref ?? '')
    );
    expect(referencingAtlantic).toHaveLength(5);

    // Abraham Lincoln (1809) gets personal biography SNOTE pointer BEFORE shared family stories
    const abeIndi = [...parsed.indis.values()].find(
      (ind) =>
        ind.fullName === 'Abraham Lincoln' &&
        ind.events.some((e) => e.tag === 'BIRT' && e.date.includes('1809'))
    );
    expect(abeIndi).toBeDefined();
    expect(abeIndi?.snotes.length).toBeGreaterThanOrEqual(2);
    const firstAbeSnote = parsed.snotes.get(abeIndi?.snotes[0] ?? '');
    expect(firstAbeSnote?.text).toContain('Abraham Lincoln in Original Records (1809–1865)');

    // Round-trip through sliceGedcom recovers narratives, person_ids, and source_ids
    const sliced = sliceGedcom(gedcom, {
      rootXref: abeIndi?.xref ?? '@I1@',
      ancestorSurnames: ['Lincoln'],
      referenceYear: 2026,
    });
    expect(sliced.narratives.length).toBeGreaterThanOrEqual(3);
    expect(sliced.stats.totalNarratives).toBe(sliced.narratives.length);

    const recoveredBio = sliced.narratives.find((n) =>
      n.title.includes('Abraham Lincoln in Original Records')
    );
    expect(recoveredBio).toBeDefined();
    expect(recoveredBio?.kind).toBe('biography');
    expect(recoveredBio?.subject_person_id).toBeDefined();
    expect(recoveredBio?.person_ids).toHaveLength(1);
    expect(recoveredBio?.source_ids.length).toBeGreaterThanOrEqual(5);
    const slicedSourceIds = new Set(sliced.sources.map((s) => s.id));
    for (const sid of recoveredBio?.source_ids ?? []) {
      expect(slicedSourceIds.has(sid)).toBe(true);
    }

    const recoveredShared = sliced.narratives.find((n) =>
      n.title.includes('From Hingham, Norfolk, to Linville Creek')
    );
    expect(recoveredShared).toBeDefined();
    expect(recoveredShared?.kind).toBe('family_story');
    expect(recoveredShared?.person_ids).toHaveLength(5);
    expect(recoveredShared?.source_ids.length).toBeGreaterThanOrEqual(4);
  });

  it('enforces living-person privacy gating on living-only biographies and shared narratives in public and private exports', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_ARCHIVE' },
      privacy: { markGedcomLivingConfidential: true },
    });

    const rawPeople: RawPerson[] = [
      {
        id: 'per_william',
        slug: 'william-alder',
        full_name: 'William Alder',
        given_name: 'William',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'ancestors',
        branch: 'primary',
        birth_edtf: '1880',
        death_edtf: '1955',
        portrait_url: null,
      },
      {
        id: 'per_alex_living',
        slug: 'alex-garcia',
        full_name: 'Alex Garcia',
        given_name: 'Alex',
        surname: 'Garcia',
        alt_names: [],
        sex: 'M',
        is_living: true,
        lineage_group: 'descendants',
        branch: 'primary',
        birth_edtf: '1992-06-15',
        death_edtf: '',
        portrait_url: null,
      },
    ];

    const rawSources: SourceRecord[] = [
      {
        id: 'src_diary',
        citation: 'Alder Family Ledger (1920)',
        source_type: 'archival_index',
        repository: 'County Historical Society',
      },
    ];

    const rawNarratives: Narrative[] = [
      {
        id: 'nar_living_bio',
        slug: 'alex-garcia-bio',
        kind: 'biography',
        subject_person_id: 'per_alex_living',
        title: 'Biography of Alex Garcia',
        summary: 'Private notes about Alex Garcia.',
        body_md: 'Alex Garcia lives in Portland and works as an engineer.',
        person_ids: ['per_alex_living'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_diary'],
      },
      {
        id: 'nar_living_subject_with_deceased',
        slug: 'alex-garcia-memoir',
        kind: 'biography',
        subject_person_id: 'per_alex_living',
        title: 'Alex Garcia Remembers William Alder',
        body_md: 'Alex Garcia visited William Alder homestead.',
        person_ids: ['per_alex_living', 'per_william'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_shared_mixed',
        slug: 'alder-homestead-story',
        kind: 'family_story',
        title: 'Homestead Legacy of William Alder and Alex Garcia',
        summary: 'Passed down from William Alder to Alex Garcia.',
        body_md: 'William Alder built the barn. Later Alex Garcia restored the timber frame.',
        person_ids: ['per_william', 'per_alex_living'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_diary'],
      },
    ];

    const { bundle: privateBundle } = compileArchive({
      people: rawPeople,
      events: [],
      places: [],
      sources: rawSources,
      kinship: [],
      narratives: rawNarratives,
      siteConfig,
      mode: 'private',
      generatedAt: '2026-12-01T00:00:00.000Z',
    });

    const placesById = new Map(privateBundle.places.map((p) => [p.id, p]));
    const sourcesById = new Map(privateBundle.sources.map((s) => [s.id, s]));

    // 1. Default buildFilteredGedcom7 (includeRedactedLiving: false) on a private bundle:
    //    must omit living-only and living-subject narratives, and scrub living names from shared narratives
    const restrictedGedcom = buildFilteredGedcom7({
      people: privateBundle.people,
      bundle: privateBundle,
      placesById,
      sourcesById,
      siteConfig,
      includeRedactedLiving: false,
    });

    expect(restrictedGedcom).not.toContain('Portland');
    expect(restrictedGedcom).not.toContain('Remembers William Alder');
    const parsedRestricted = parseGedcomText(restrictedGedcom);
    expect(parsedRestricted.snotes.size).toBe(1);
    const sharedSnote = parsedRestricted.snotes.get('@N1@');
    expect(sharedSnote?.text).toContain('William Alder');
    expect(sharedSnote?.text).not.toContain('Alex Garcia');
    expect(sharedSnote?.text).toContain('Living');
    // Living INDI must not receive the scrubbed SNOTE pointer
    const livingIndi = [...parsedRestricted.indis.values()].find((i) => i.fullName === 'Alex Garcia');
    expect(livingIndi?.resn).toBe('CONFIDENTIAL');
    expect(livingIndi?.snotes).toEqual([]);

    // 2. exportGedcom7 in private mode with markGedcomLivingConfidential: true (default):
    //    living confidential individuals still do NOT receive unredacted biographies
    const confidentialGedcom = exportGedcom7(privateBundle, siteConfig);
    expect(confidentialGedcom).not.toContain('Portland');
    expect(confidentialGedcom).not.toContain('Remembers William Alder');
    const parsedConfidential = parseGedcomText(confidentialGedcom);
    expect(parsedConfidential.snotes.size).toBe(1);
    expect(parsedConfidential.snotes.get('@N1@')?.text).not.toContain('Alex Garcia');

    // 3. Explicit opt-out: includeRedactedLiving: true AND markGedcomLivingConfidential: false
    const nonConfidentialConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_ARCHIVE' },
      privacy: { markGedcomLivingConfidential: false },
    });
    const unredactedGedcom = exportGedcom7(privateBundle, nonConfidentialConfig, {
      includeRedactedLiving: true,
    });
    const parsedUnredacted = parseGedcomText(unredactedGedcom);
    expect(parsedUnredacted.snotes.size).toBe(3);
    expect(unredactedGedcom).toContain('Alex Garcia lives in Portland');
  });

  it('escapes and unescapes leading @ characters, preserves multiline CONT paragraphs, and parses INDI/FAM NOTE and SNOTE tags', () => {
    const payload = formatNarrativeSnotePayload({
      title: '@Archive Heading',
      summary: 'Contact steward@example.org for copies.',
      body_md: 'Paragraph one.\n@leading-at-line\n\nParagraph two.',
    });
    expect(payload).toBe(
      '@Archive Heading\n\nContact steward@example.org for copies.\n\nParagraph one.\n@leading-at-line\n\nParagraph two.'
    );

    const gedcom = `0 HEAD
1 GEDC
2 VERS 7.0
0 @S1@ SOUR
1 TITL Town Register
0 @N1@ SNOTE @@Archive Heading
1 CONT
1 CONT Contact steward@example.org for copies.
1 CONT
1 CONT Paragraph one.
1 CONT @@leading-at-line
1 CONT
1 CONT Paragraph two.
1 SOUR @S1@
1 SOUR @S1@
0 @N2@ SNOTE
1 CONT First line after empty header
1 CONT Second line
0 @N3@ NOTE Legacy 5.5.1 shared note
1 CONT Second line of legacy note
0 @I1@ INDI
1 NAME Sidney /Jones/
1 SEX M
1 BIRT
2 DATE 1850
1 DEAT
2 DATE 1920
1 SNOTE @N1@
1 NOTE @N3@
1 NOTE Inline bio title
2 CONT Inline bio body with @@symbol
1 FAMS @F1@
0 @I2@ INDI
1 NAME Clara /Jones/
1 SEX F
1 BIRT
2 DATE 1852
1 DEAT
2 DATE 1925
1 FAMS @F1@
0 @F1@ FAM
1 HUSB @I1@
1 WIFE @I2@
1 SNOTE @N2@
1 NOTE Family inline note title
2 CONT Family inline detail
0 TRLR
`;

    const parsed = parseGedcomText(gedcom);
    expect(parsed.snotes.size).toBe(3);
    expect(parsed.snotes.get('@N1@')?.text).toBe(payload);
    expect(parsed.snotes.get('@N1@')?.sources).toEqual(['@S1@']);
    expect(parsed.snotes.get('@N2@')?.text).toBe('First line after empty header\nSecond line');
    expect(parsed.snotes.get('@N3@')?.text).toBe('Legacy 5.5.1 shared note\nSecond line of legacy note');

    const i1 = parsed.indis.get('@I1@');
    expect(i1?.snotes).toEqual(['@N1@', '@N3@']);
    expect(i1?.notes).toEqual(['Inline bio title\nInline bio body with @symbol']);

    const f1 = parsed.fams.get('@F1@');
    expect(f1?.snotes).toEqual(['@N2@']);
    expect(f1?.notes).toEqual(['Family inline note title\nFamily inline detail']);

    const sliced = sliceGedcom(gedcom, {
      rootXref: '@I1@',
      ancestorSurnames: ['Jones'],
      referenceYear: 2026,
    });
    expect(sliced.narratives).toHaveLength(5);
    expect(sliced.stats.totalNarratives).toBe(5);

    const n1 = sliced.narratives.find((n) => n.id === 'nar_ged_n1');
    expect(n1?.title).toBe('@Archive Heading');
    expect(n1?.body_md).toContain('@leading-at-line');
    expect(n1?.body_md).toContain('steward@example.org');
    expect(n1?.source_ids).toEqual(['src_ged_s1']);

    const famSnote = sliced.narratives.find((n) => n.id === 'nar_ged_n2');
    expect(famSnote?.kind).toBe('family_story');
    expect(famSnote?.person_ids).toHaveLength(2);

    const inlineIndi = sliced.narratives.find((n) => n.title === 'Inline bio title');
    expect(inlineIndi?.kind).toBe('biography');
    expect(inlineIndi?.body_md).toBe('Inline bio body with @symbol');

    const inlineFam = sliced.narratives.find((n) => n.title === 'Family inline note title');
    expect(inlineFam?.kind).toBe('family_story');
    expect(inlineFam?.person_ids).toHaveLength(2);
  });

  it('handles empty bundles and redacted placeholders in selectGedcomExportNarratives without emitting SNOTE records', () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Empty Archive', familyName: 'Jones', gedcomSourceName: 'EMPTY_ARCHIVE' },
    });
    const { bundle } = compileArchive({
      people: [
        {
          id: 'per_living_placeholder',
          slug: 'living',
          full_name: 'Living',
          given_name: 'Living',
          surname: '',
          alt_names: [],
          sex: 'U',
          is_living: true,
          lineage_group: 'extended',
          branch: 'primary',
          birth_edtf: '',
          death_edtf: '',
          portrait_url: null,
        },
      ],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      generatedAt: '2026-12-01T00:00:00.000Z',
    });

    const selected = selectGedcomExportNarratives({
      people: bundle.people,
      bundle,
      siteConfig,
      includeRedactedLiving: false,
    });
    expect(selected.orderedNarratives).toEqual([]);
    expect(selected.narrativeXrefById.size).toBe(0);
    expect(selected.snoteXrefsByPersonId.size).toBe(0);
  });
});

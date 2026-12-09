import type {
  ArchiveBundle,
  ArchiveEvent,
  KinloomSiteConfig,
  MediaItem,
  Narrative,
  Person,
  Place,
  SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  compressPageRanges,
  formatCompactNoteRefs,
  formatInlineProofCaption,
  formatUniquePlateMeta,
  renderMarkdownBlocksWithProofs,
  splitPlateTitleAndContext,
} from './bookFormatting.js';
import {
  buildChronologicalChapters,
  buildChronologicalSortYears,
  doesPersonMatchLineageSection,
  filterBundleForBookVolume,
  planArchivalBookVolumes,
  sortPeopleOldestToYoungest,
} from './volumePlanner.js';

const TINY_PNG_DATA_URI =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

function makePerson(id: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id,
    gedcom_xref: `@${id}@`,
    full_name: `Sidney ${id} Jones`,
    given_name: `Sidney ${id}`,
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'jones_main',
    branch: 'jones',
    birth_edtf: '',
    death_edtf: '',
    portrait_url: null,
    extensions: {},
    has_primary_source: true,
    birth_year: null,
    death_year: null,
    event_count: 0,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeMinimalSiteConfig(overrides: Partial<KinloomSiteConfig> = {}): KinloomSiteConfig {
  return {
    site: {
      title: 'Jones & Garcia Synthetic Family Archive',
      familyName: 'Jones & Garcia Family',
      subtitle: 'Synthetic archival test edition',
      accentColor: '#1B2A4A',
    },
    privacy: { stripLivingPortraits: true, stripLivingResidenceSpans: true },
    branches: [
      { id: 'jones', label: 'Jones Branch', lineageGroups: ['jones_main'], surnames: ['Jones'] },
      { id: 'garcia', label: 'Garcia Branch', lineageGroups: ['garcia_main'], surnames: ['Garcia'] },
    ],
    lineageSections: [
      {
        id: 'sec-jones',
        title: 'Jones Lineage',
        subtitle: 'Synthetic Jones ancestors',
        branchId: 'jones',
        lineageGroups: ['shared_group'],
      },
      {
        id: 'sec-garcia',
        title: 'Garcia Lineage',
        subtitle: 'Synthetic Garcia ancestors',
        branchId: 'garcia',
        lineageGroups: ['shared_group'],
      },
      {
        id: 'sec-branch-only',
        title: 'Branch Only Section',
        subtitle: 'Matches by branchId alone',
        branchId: 'garcia',
        lineageGroups: [],
      },
    ],
    migrationEras: [{ id: 'era1', label: 'Early', startYear: 1400, endYear: 2050, color: '#1B2A4A' }],
    ...overrides,
  } as unknown as KinloomSiteConfig;
}

describe('bookFormatting branch coverage', () => {
  it('exercises splitPlateTitleAndContext across separators, parentheses, fallbacks, and hard slices', () => {
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short archival plate')).toEqual({
      title: 'Short archival plate',
      context: '',
    });

    // Colon separator inside bounds with balanced parentheses
    const colonSplit = splitPlateTitleAndContext(
      'County Courthouse Survey (1848): Original plat map showing homestead lots along the river bend in eastern township.',
      60
    );
    expect(colonSplit.title).toBe('County Courthouse Survey (1848)');
    expect(colonSplit.context).toContain('Original plat map');

    // Unbalanced parenthesis before first colon skipped in favor of next valid separator
    const unbalancedColon = splitPlateTitleAndContext(
      'Archival Ledger (Volume II: Part A) — Complete parish register recorded by the county clerk in autumn 1852.',
      60
    );
    expect(unbalancedColon.title).toBe('Archival Ledger (Volume II: Part A)');
    expect(unbalancedColon.context).toContain('Complete parish register');

    // Sentence split skipping abbreviation ("St.") and unbalanced parens
    const sentenceSplit = splitPlateTitleAndContext(
      'St. Clair Township Deed Register (pp. 12). Recorded following the winter boundary survey of eighteen seventy four.',
      60
    );
    expect(sentenceSplit.title).toContain('St. Clair Township Deed Register');
    expect(sentenceSplit.context).toContain('Recorded following');

    // Sentence split where first match is too short (< minTitleChars) and second exceeds maxTitleChars
    const sentenceTooShortThenTooLong = splitPlateTitleAndContext(
      'Entry one. This is a remarkably long second sentence without commas that keeps running well past the sixty character mark.',
      40
    );
    expect(sentenceTooShortThenTooLong.title.length).toBeLessThanOrEqual(40);
    expect(sentenceTooShortThenTooLong.context.length).toBeGreaterThan(0);

    // Comma split searching backwards with unbalanced parens skipped
    const commaSplit = splitPlateTitleAndContext(
      'Homestead Patent Record, Cedar Ridge (Lot 4, Block 2) filed at the regional land office during the spring settlement.',
      45
    );
    expect(commaSplit.title).toBe('Homestead Patent Record');
    expect(commaSplit.context).toContain('Cedar Ridge');

    // Space fallback stripping trailing punctuation
    const spaceFallback = splitPlateTitleAndContext(
      'UnpunctuatedArchivalLedgerEntryWithLongWords— next clause continues with additional historical details beyond max length.',
      48
    );
    expect(spaceFallback.title).not.toMatch(/[,:;–—-]+$/);
    expect(spaceFallback.context.length).toBeGreaterThan(0);

    // Hard slice fallback when no spaces exist at all
    const noSpaces = 'A'.repeat(110);
    const hardSplit = splitPlateTitleAndContext(noSpaces, 40);
    expect(hardSplit.title).toHaveLength(40);
    expect(hardSplit.context).toHaveLength(70);
  });

  it('exercises formatUniquePlateMeta Find a Grave studio echo trimming and dedup branches', () => {
    const trimmed = formatUniquePlateMeta(
      'Gravestone of Sidney Jones at Oakwood Cemetery',
      '1892',
      'Find a Grave Memorial 123456, Oakwood Studio, Springfield, Illinois'
    );
    expect(trimmed).toContain('Find a Grave Memorial 123456');
    expect(trimmed).not.toContain('Oakwood Studio');

    const kept = formatUniquePlateMeta(
      'Gravestone of Sidney Jones in 1892',
      '1892',
      'Find a Grave Memorial 123456, Riverbend Studio, Springfield, Illinois'
    );
    expect(kept).toContain('Riverbend Studio');
  });

  it('exercises formatInlineProofCaption across empty, sentence, semicolon, medium, comma, space, and hard-limit truncation', () => {
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('Brief record note')).toBe('Brief record note.');

    // Sentence boundary with unbalanced parens skipped before valid sentence boundary
    const withParens =
      'County census enumeration (note: Vol. 2. entry continued) lists household members clearly. Additional commentary follows here for a long tail that exceeds the limit.';
    const sentCut = formatInlineProofCaption(withParens, 100);
    expect(sentCut.endsWith('.')).toBe(true);
    expect(sentCut).not.toContain('Additional commentary');

    // Semicolon fallback when no sentence boundary >= 55 exists
    const semiText =
      'Enumeration sheet lists Sidney Jones and Alex Garcia in the third ward of Springfield; additional clerk marginalia records the parcel boundary and tax assessment in detail';
    const semiCut = formatInlineProofCaption(semiText, 95);
    expect(semiCut.endsWith('.')).toBe(true);
    expect(semiCut).not.toContain('marginalia');

    // Medium length <= Math.max(maxChars, 130) returns full text with period
    const mediumText =
      'Household register entry naming Sidney Jones and Zhang Wei as neighboring farmers along the creek road in 1884';
    expect(formatInlineProofCaption(mediumText, 80)).toBe(`${mediumText}.`);

    // Comma boundary ellipsis truncation (> 130 chars, no sentence or semicolon break)
    const commaText =
      'Enumeration schedule for the western precinct of Sangamon County in Illinois, recording Sidney Jones and Zhang Wei as joint landowners, with extensive unpunctuated acreage notes extending well beyond the limit';
    const commaCut = formatInlineProofCaption(commaText, 120);
    expect(commaCut.endsWith('…')).toBe(true);

    // Space boundary ellipsis truncation (no comma in >= 55% window)
    const spaceText = `${'word '.repeat(35)}ending`;
    const spaceCut = formatInlineProofCaption(spaceText, 100);
    expect(spaceCut.endsWith('…')).toBe(true);

    // Hard-limit truncation when there are no spaces or commas at all
    const denseText = 'X'.repeat(160);
    const denseCut = formatInlineProofCaption(denseText, 80);
    expect(denseCut.endsWith('…')).toBe(true);
    expect(denseCut.length).toBeLessThanOrEqual(80);
  });

  it('exercises renderMarkdownBlocksWithProofs leading H1 stripping, inline media proof tokens, and compact note refs', () => {
    const md = [
      '# Leading Biography Title',
      '## Early Years ca. 1840',
      'Sidney Jones settled here [^src_a|med_1][^src_a][^src_missing][^|med_only].',
      '> Quoted archival passage from the ledger.',
    ].join('\n\n');

    const blocks = renderMarkdownBlocksWithProofs(md, {
      stripLeadingH1: true,
      dropCapFirst: true,
      resolveFootnote: (sourceId) => (sourceId === 'src_a' ? 3 : null),
    });

    expect(blocks.some((b) => b.plainText === 'Leading Biography Title')).toBe(false);
    expect(blocks[0]?.kind).toBe('heading');
    expect(blocks[0]?.html).toContain('no-caps');
    const para = blocks.find((b) => b.kind === 'paragraph');
    expect(para?.html).toContain('<sup class="cite-ref">3</sup>');
    expect(para?.proofRefs.some((r) => r.sourceId === 'src_a' && r.mediaId === 'med_1')).toBe(true);

    expect(compressPageRanges([])).toBe('');
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([5, 1, 2, 3, 5, 8])).toBe('1–3,5,8');
  });
});

describe('volumePlanner branch coverage', () => {
  it('exercises doesPersonMatchLineageSection across shared-branch and branch-only rules', () => {
    const cfg = makeMinimalSiteConfig();
    const sections = cfg.lineageSections;
    const jonesSec = sections[0]!;
    const branchOnlySec = sections[2]!;

    expect(
      doesPersonMatchLineageSection({ lineage_group: 'other', branch: 'jones' }, jonesSec, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'garcia' }, jonesSec, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'jones' }, jonesSec, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'anything', branch: 'garcia' }, branchOnlySec, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'anything', branch: 'jones' }, branchOnlySec, sections)
    ).toBe(false);
  });

  it('exercises buildChronologicalSortYears, sortPeopleOldestToYoungest, and buildChronologicalChapters across all inference paths and centuries', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    const people: Person[] = [
      makePerson('p_direct', { birth_year: 1450, birth_edtf: '1450', full_name: 'Alpha Jones' }),
      makePerson('p_edtf', { birth_edtf: '1520~', full_name: 'Beta Jones' }),
      makePerson('p_spouse', { full_name: 'Spouse Of Direct' }),
      makePerson('p_child_of_direct', { full_name: 'Child Of Direct' }),
      makePerson('p_parent_of_edtf', { full_name: 'Parent Of Edtf' }),
      makePerson('p_evt_year', { full_name: 'Event Year Person' }),
      makePerson('p_evt_edtf', { full_name: 'Event Edtf Person' }),
      makePerson('p_death_num', { death_year: 1710, full_name: 'Death Num Person' }),
      makePerson('p_death_edtf', { death_edtf: '1820', full_name: 'Death Edtf Person' }),
      makePerson('p_undated_a', { birth_edtf: 'invalid', full_name: 'Undated A' }),
      makePerson('p_undated_b', { full_name: 'Undated A' }),
      makePerson('p_1600a', { birth_year: 1620 }),
      makePerson('p_1600b', { birth_year: 1640 }),
      makePerson('p_1600c', { birth_year: 1660 }),
      makePerson('p_1900a', { birth_year: 1910 }),
      makePerson('p_1900b', { birth_year: 1920 }),
      makePerson('p_1900c', { birth_year: 1930 }),
      makePerson('p_2000a', { birth_year: 2005 }),
      makePerson('p_2000b', { birth_year: 2010 }),
      makePerson('p_2000c', { birth_year: 2015 }),
      makePerson('p_2100a', { birth_year: 2105 }),
      makePerson('p_2100b', { birth_year: 2110 }),
      makePerson('p_2100c', { birth_year: 2115 }),
    ];

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_direct', to: 'p_spouse', relation: 'spouse' },
      { from: 'p_direct', to: 'p_child_of_direct', relation: 'parent' },
      { from: 'p_parent_of_edtf', to: 'p_edtf', relation: 'parent' },
    ];

    const events: ArchiveEvent[] = [
      {
        id: 'evt_undated',
        title: 'Undated event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: 'not-a-year',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: 'No year',
        severity_rank: 1,
        participants: [{ person_id: 'p_undated_a', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: null,
        time_max: null,
        display_date: '',
        year: null,
        place_ancestors: [],
      },
      {
        id: 'evt_num',
        title: 'Numeric year event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1680',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: 'Has year',
        severity_rank: 1,
        participants: [{ person_id: 'p_evt_year', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: 1680,
        time_max: 1680,
        display_date: '1680',
        year: 1680,
        place_ancestors: [],
      },
      {
        id: 'evt_edtf',
        title: 'EDTF year event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1740~',
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: 'Has edtf only',
        severity_rank: 1,
        participants: [{ person_id: 'p_evt_edtf', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: null,
        time_max: null,
        display_date: 'c. 1740',
        year: null,
        place_ancestors: [],
      },
    ];

    const sortYears = buildChronologicalSortYears(people, kinship, events);
    expect(sortYears.get('p_spouse')).toBe(1450);
    expect(sortYears.get('p_child_of_direct')).toBe(1478);
    expect(sortYears.get('p_parent_of_edtf')).toBe(1492);
    expect(sortYears.get('p_evt_year')).toBe(1680);
    expect(sortYears.get('p_evt_edtf')).toBe(1740);
    expect(sortYears.get('p_death_num')).toBe(1655);
    expect(sortYears.get('p_death_edtf')).toBe(1765);
    expect(sortYears.get('p_undated_a')).toBe(9999);

    const { sorted } = sortPeopleOldestToYoungest(people, kinship, events);
    expect(sorted[0]?.id).toBe('p_direct');

    const chapters = buildChronologicalChapters(people, kinship, events);
    expect(chapters.length).toBeGreaterThanOrEqual(4);
    expect(chapters.some((c) => c.title.includes('Sixteenth') || c.title.includes('Seventeenth'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('22th-Century') || c.title.includes('Twenty-First'))).toBe(
      true
    );

    // Undated-only chapter falls back to Documented Family Chronicle
    const undatedOnly = buildChronologicalChapters([makePerson('u1')], [], []);
    expect(undatedOnly).toHaveLength(1);
    expect(undatedOnly[0]?.title).toBe('Documented Family Chronicle');
    expect(undatedOnly[0]?.subtitle).toBe('Chronological biographical dossiers and archival records');

    // Undated bucket alongside a dated century (>= 3 undated people so tail is not merged)
    const withUndatedBucket = buildChronologicalChapters(
      [
        makePerson('d1', { birth_year: 1810 }),
        makePerson('d2', { birth_year: 1820 }),
        makePerson('d3', { birth_year: 1830 }),
        makePerson('u1'),
        makePerson('u2'),
        makePerson('u3'),
      ],
      [],
      []
    );
    expect(withUndatedBucket.some((c) => c.id.startsWith('era-undated-'))).toBe(true);
  });

  it('exercises filterBundleForBookVolume and planArchivalBookVolumes with branchId, living flags, mixed source refs, and media kinds', () => {
    const people: Person[] = [
      makePerson('per_1', {
        birth_year: 1810,
        branch: 'jones',
        lineage_group: 'jones_main',
        primary_place_id: 'plc_1',
        event_count: 10,
      }),
      makePerson('per_2', {
        birth_year: 1840,
        branch: 'garcia',
        lineage_group: 'garcia_main',
        primary_place_id: 'plc_2',
        event_count: 2,
      }),
      makePerson('per_living', {
        birth_year: 1995,
        is_living: true,
        branch: 'jones',
        lineage_group: 'jones_main',
      }),
    ];

    const places: Place[] = [
      {
        id: 'plc_1',
        slug: 'town-1',
        name: 'Town 1',
        full_name: 'Town 1, Illinois',
        place_type: 'town',
        lat: 39.8,
        lng: -89.6,
        parent_id: 'plc_parent',
        summary: 'Synthetic town',
      },
      {
        id: 'plc_parent',
        slug: 'illinois',
        name: 'Illinois',
        full_name: 'Illinois, United States',
        place_type: 'state',
        lat: 40.0,
        lng: -89.0,
        parent_id: null,
        summary: 'Synthetic state',
      },
      {
        id: 'plc_2',
        slug: 'town-2',
        name: 'Town 2',
        full_name: 'Town 2, Ohio',
        place_type: 'town',
        lat: 40.1,
        lng: -83.0,
        parent_id: null,
        summary: 'Synthetic town 2',
      },
    ];

    const sources: SourceRecord[] = [
      {
        id: 'src_str',
        citation: 'String ref census citation',
        author: 'Clerk',
        publisher: 'County Press',
        source_type: 'census',
        repository: 'State Archives',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_obj_id',
        citation: 'Object id ref citation',
        author: null,
        publisher: null,
        source_type: 'vital',
        repository: null,
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_media',
        citation: 'Media linked source citation',
        author: null,
        publisher: null,
        source_type: 'photo',
        repository: null,
        url: null,
        has_primary_source: true,
      },
    ];

    const events: ArchiveEvent[] = [
      {
        id: 'evt_1',
        title: 'Settlement',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1835',
        alternate_dates: [],
        place_id: 'plc_1',
        place_precision: 'city',
        summary: 'Settled in Town 1',
        severity_rank: 1,
        participants: [{ person_id: 'per_1', role: 'primary' }],
        sources: [
          'src_str' as unknown as ArchiveEvent['sources'][number],
          { id: 'src_obj_id' } as unknown as ArchiveEvent['sources'][number],
        ],
        has_primary_source: true,
        time_min: 1835,
        time_max: 1835,
        display_date: '1835',
        year: 1835,
        place_ancestors: ['plc_parent'],
      },
    ];

    const narratives: Narrative[] = [
      {
        id: 'nar_1',
        slug: 'bio-per-1',
        kind: 'biography',
        subject_person_id: 'per_1',
        title: 'Bio',
        summary: 'Summary',
        body_md: '## Childhood\n\nLived in Town 1 [^src_str|med_inline] and kept records.',
        date_edtf: '1835',
        person_ids: ['per_1'],
        place_ids: ['plc_parent'],
        event_ids: ['evt_1'],
        source_ids: ['src_str'],
      },
      {
        id: 'nar_empty',
        slug: 'empty-bio',
        kind: 'biography',
        subject_person_id: 'per_2',
        title: 'Empty',
        summary: 'Empty',
        body_md: '',
        date_edtf: null,
        person_ids: [],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      },
    ];

    const media: MediaItem[] = [
      {
        id: 'med_inline',
        file: TINY_PNG_DATA_URI,
        kind: 'record_scan',
        caption: 'Record scan',
        person_ids: [],
        event_id: 'evt_1',
        source_id: 'src_media',
      },
      {
        id: 'med_portrait_1',
        file: TINY_PNG_DATA_URI,
        kind: 'portrait',
        caption: 'Primary portrait',
        person_ids: ['per_1'],
      },
      {
        id: 'med_portrait_2',
        file: TINY_PNG_DATA_URI,
        kind: 'portrait',
        caption: 'Second portrait (exhibition)',
        person_ids: ['per_1'],
      },
      {
        id: 'med_unrenderable',
        file: 'not-a-valid-image.pdf',
        kind: 'family_photo',
        caption: 'PDF attachment',
        person_ids: ['per_1'],
      },
    ];

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: events.length,
          residence_spans: 0,
          places: places.length,
          sources: sources.length,
          narratives: narratives.length,
          media: media.length,
        },
      },
      people,
      places,
      sources,
      events,
      kinship: [{ from: 'per_1', to: 'per_2', relation: 'parent' }],
      narratives,
      media,
      residence_spans: [],
      place_ancestors: {},
    };

    const filtered = filterBundleForBookVolume(bundle, ['per_1']);
    expect(filtered.people).toHaveLength(1);
    expect(filtered.sources.map((s) => s.id).sort()).toEqual(['src_media', 'src_obj_id', 'src_str']);
    expect(filtered.places.map((p) => p.id).sort()).toEqual(['plc_1', 'plc_parent']);
    // Re-filtering preserves existing ancestralContext
    const refiltered = filterBundleForBookVolume(filtered, ['per_1']);
    expect(refiltered.ancestralContext?.people).toHaveLength(3);

    const siteConfig = makeMinimalSiteConfig();
    const branchPlanPublic = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { branchId: 'jones', edition: 'public', includeLiving: false },
    });
    expect(branchPlanPublic.volumes[0]?.peopleCount).toBe(1);

    const branchPlanPrivate = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { branchId: 'jones', edition: 'private', includeLiving: true },
    });
    expect(branchPlanPrivate.volumes[0]?.peopleCount).toBe(2);

    // Empty eligible people branch
    const emptyPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { branchId: 'nonexistent-branch', edition: 'public' },
    });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // Undated single-person volume subtitle branch
    const undatedBundle: ArchiveBundle = {
      ...bundle,
      people: [makePerson('per_undated_only', { full_name: 'Sidney Undated Jones' })],
      events: [],
      narratives: [],
      media: [],
      kinship: [],
    };
    const undatedPlan = planArchivalBookVolumes({ bundle: undatedBundle, siteConfig });
    expect(undatedPlan.volumes[0]?.subtitle).toBe('Sidney Undated Jones');

    // Multi-volume with asymmetric weights and spouse pair straddling the cut boundary
    const manyPeople: Person[] = Array.from({ length: 12 }, (_, i) =>
      makePerson(`mv_${i + 1}`, {
        birth_year: 1780 + i * 10,
        birth_edtf: `${1780 + i * 10}`,
        full_name: `Sidney ${i + 1} Jones`,
        event_count: i < 4 ? 14 : 2,
      })
    );
    const manyNarratives: Narrative[] = manyPeople.map((p, idx) => ({
      id: `mv_nar_${idx + 1}`,
      slug: `mv-bio-${idx + 1}`,
      kind: 'biography',
      subject_person_id: p.id,
      title: `Bio ${idx + 1}`,
      summary: 'Summary',
      body_md: `Detailed archival chronicle for ${p.full_name}. `.repeat(idx === 0 || idx === 11 ? 350 : 90),
      date_edtf: p.birth_edtf,
      person_ids: [p.id],
      place_ids: ['plc_1'],
      event_ids: [],
      source_ids: ['src_str'],
    }));
    // Pair consecutive people as spouses so any interior cut straddles a spouse pair
    const spouseKinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < manyPeople.length - 1; i += 1) {
      spouseKinship.push({
        from: manyPeople[i]!.id,
        to: manyPeople[i + 1]!.id,
        relation: 'spouse',
      });
    }
    const multiVolBundle: ArchiveBundle = {
      ...bundle,
      meta: {
        ...bundle.meta,
        counts: { ...bundle.meta.counts, people: manyPeople.length, narratives: manyNarratives.length },
      },
      people: manyPeople,
      narratives: manyNarratives,
      kinship: spouseKinship,
    };
    const multiPlan = planArchivalBookVolumes({
      bundle: multiVolBundle,
      siteConfig,
      targetVolumePages: 42,
      maxVolumePages: 52,
    });
    expect(multiPlan.isMultiVolume).toBe(true);
    expect(multiPlan.totalVolumes).toBeGreaterThanOrEqual(2);
  });
});

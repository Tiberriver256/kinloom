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
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  compressPageRanges,
  formatArchivalDate,
  formatBindingProse,
  formatCompactNoteRefs,
  formatConfidenceBadge,
  formatCoordinates,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatPaperStockProse,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  pluralize,
  renderMarkdownBlocksWithProofs,
  renderMarkdownParagraphsHtml,
  restoreNordicPlaceDiacritics,
  splitPlateTitleAndContext,
  stripMarkdownLinksAndImages,
  toRomanLower,
  typographize,
} from './bookFormatting.js';
import {
  buildChronologicalChapters,
  buildChronologicalSortYears,
  doesPersonMatchLineageSection,
  filterBundleForBookVolume,
  planArchivalBookVolumes,
} from './volumePlanner.js';

function makePerson(id: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id,
    gedcom_xref: null,
    full_name: `Sidney ${id} Jones`,
    given_name: `Sidney ${id}`,
    surname: 'Jones',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'jones_main',
    branch: 'jones',
    birth_edtf: '1850',
    death_edtf: '1920',
    portrait_url: null,
    extensions: {},
    has_primary_source: true,
    birth_year: 1850,
    death_year: 1920,
    event_count: 2,
    media_count: 0,
    primary_place_id: null,
    ...overrides,
  };
}

function makeSiteConfig(): KinloomSiteConfig {
  return {
    schemaVersion: 1,
    site: {
      title: 'Jones Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'JONES_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
    branches: [
      {
        id: 'jones',
        label: 'Jones Line',
        surnames: ['Jones'],
        lineageGroups: ['jones_main'],
        supportsDirectMode: true,
      },
    ],
    lineageSections: [
      {
        id: 'jones_a',
        title: 'Jones Branch A',
        lineageGroups: ['shared_group'],
        branchId: 'branch_a',
      },
      {
        id: 'jones_b',
        title: 'Jones Branch B',
        lineageGroups: ['shared_group'],
        branchId: 'branch_b',
      },
      {
        id: 'branch_only',
        title: 'Branch Only',
        lineageGroups: [],
        branchId: 'branch_c',
      },
    ],
    featuredKinshipPairs: [],
    migrationEras: [],
    mapDefaults: { centerLat: 42.9, centerLng: -85.6, zoom: 7, minSpanDeg: 1.2 },
    privacy: {
      livingCutoffYears: 101,
      privateModeShowsBirthYear: true,
      stripLivingPortraits: true,
      stripLivingResidenceSpans: true,
      markGedcomLivingConfidential: true,
    },
  };
}

describe('bookFormatting branch coverage', () => {
  it('exercises typographize, bindNonBreakingJoins, and soft wrapping of long tokens', () => {
    expect(typographize('')).toBe('');
    expect(bindNonBreakingJoins('')).toBe('');
    expect(toRomanLower(14)).toBe('xiv');
    expect(pluralize(1, 'volume')).toBe('1 volume');
    expect(pluralize(3, 'volume')).toBe('3 volumes');
    expect(pluralize(2, 'index', 'indices')).toBe('2 indices');

    // Coordinates, feet/inches, dimensions, slash compounds, URIs, and chained NBSP runs
    const rich = typographize(
      `Coords 42° 52' 14" N and 85° 51.4' W, 52' 14" N, height 5' 10", frame 8' × 10' and 4" by 5", ` +
        `Grand Rapids/Hudsonville 1880-1890 pp. 10-14 '98 "quoted" -- see https://archive.example.com/1880-1890`
    );
    expect(rich).toContain(`42° 52' 14" N`);
    expect(rich).toContain(`5' 10"`);
    expect(rich).toContain(`8' × 10'`);
    expect(rich).toContain(`4" by 5"`);
    expect(rich).toContain('https://archive.example.com/1880-1890');
    expect(rich).toContain('Grand Rapids/\u200BHudsonville');

    // Chained NBSP release over 18 chars
    const nbsp = bindNonBreakingJoins('p.\u00A014\u00A0VeryLongArchivalIdentifierToken\u00A0End');
    expect(nbsp).toContain('VeryLongArchivalIdentifierToken End');

    // Long unbreakable token wrapping in provenance
    const prov = cleanArchivalProvenance(
      'Archive_Record/VeryLongUnbrokenHexIdentifier1234567890abcdef1234567890 via Wikimedia Commons (Public Domain)'
    );
    expect(prov).toContain('\u200B');
    expect(cleanArchivalProvenance('')).toBe('');
    expect(cleanArchivalCaptionText("Portrait ('Sidney') (LCCN 2010123456)...")).toContain('“Sidney”');
    expect(restoreNordicPlaceDiacritics('Alvsborgs lan and Hjulsjo and Terjarv')).toContain('Älvsborgs län');
  });

  it('exercises formatArchivalDate, formatLongProseDate, coordinates, binding, and paper stock helpers', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate('1880-05-04/1890-06-12')).toBe('4 May 1880–12 June 1890');
    expect(formatArchivalDate('../1850-03-10?')).toBe('Before 10 March 1850 (uncertain)');
    expect(formatArchivalDate('1850-03/..')).toBe('After March 1850');
    expect(formatArchivalDate('1850~?')).toBe('c.\u00A01850?');
    expect(formatArchivalDate('1850-13-40')).toBe('1850–13-40');
    expect(formatArchivalDate('Spring 1850')).toBe('Spring 1850');

    expect(formatLongProseDate('2026-04-09T12:00:00Z')).toBe('April 9, 2026');
    expect(formatLongProseDate('2026-99-01')).toBe('2026-99-01');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');

    expect(formatCoordinates(-33.86, -151.21)).toBe('33.86° S, 151.21° W');
    expect(formatCoordinates(42.9, 10.5)).toBe('42.90° N, 10.50° E');
    expect(formatBindingProse('hardcover-casewrap-matte')).toContain('Matte');
    expect(formatBindingProse('hardcover-casewrap-glossy')).toContain('Glossy');
    expect(formatPaperStockProse('80lb-coated-white-color')).toContain('80');
    expect(formatPaperStockProse('60lb-uncoated-white-color')).toContain('60');
  });

  it('exercises splitPlateTitleAndContext across sentence, comma, colon, word, and hard-cut boundaries', () => {
    expect(splitPlateTitleAndContext('Short plate title', 92)).toEqual({
      title: 'Short plate title',
      context: '',
    });

    // Colon separator
    const colonSplit = splitPlateTitleAndContext(
      'Homestead Survey Plat of Springfield: Recorded in Book Four of Deeds with full metes and bounds description',
      45
    );
    expect(colonSplit.title).toBe('Homestead Survey Plat of Springfield');
    expect(colonSplit.context).toContain('Recorded in Book Four');

    // Sentence boundary (skipping Dr. abbreviation and unbalanced parens)
    const sentSplit = splitPlateTitleAndContext(
      'Dr. Alex Garcia portrait (taken in 1882). Original tintype preserved in the family album for generations',
      60
    );
    expect(sentSplit.title).toBe('Dr. Alex Garcia portrait (taken in 1882)');
    expect(sentSplit.context).toContain('Original tintype');

    // Comma boundary
    const commaSplit = splitPlateTitleAndContext(
      'Photograph of the wooden mill beside the river valley, captured during the autumn harvest festival in Illinois',
      65
    );
    expect(commaSplit.title).toBe('Photograph of the wooden mill beside the river valley');
    expect(commaSplit.context).toContain('captured during');

    // Space fallback when no punctuation separator fits
    const spaceSplit = splitPlateTitleAndContext(
      'Unpunctuated archival caption describing a large family gathering outdoors near the county courthouse lawn',
      40
    );
    expect(spaceSplit.title.length).toBeLessThanOrEqual(40);
    expect(spaceSplit.context.length).toBeGreaterThan(0);

    // Hard-cut fallback when there are no spaces at all
    const hardSplit = splitPlateTitleAndContext('A'.repeat(60), 25);
    expect(hardSplit.title).toBe('A'.repeat(25));
    expect(hardSplit.context).toBe('A'.repeat(35));
  });

  it('exercises formatUniquePlateMeta, compressPageRanges, stripMarkdownLinksAndImages, and formatInlineProofCaption', () => {
    expect(
      formatUniquePlateMeta(
        'Alexander Gardner studio portrait of Sidney Jones in 1865',
        '1865',
        'Alexander Gardner, Find a Grave Memorial 12345, Gardner Studio, Washington'
      )
    ).toBe('Find a Grave Memorial 12345');

    expect(
      formatUniquePlateMeta(
        'Portrait of Sidney Jones',
        '1880',
        'Portrait of Sidney Jones archival collection'
      )
    ).toBe('1880');

    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53, 60], new Set([51]), true)).toContain(
      '<strong class="idx-principal">51–53</strong>'
    );

    expect(stripMarkdownLinksAndImages('plain text')).toBe('plain text');
    expect(stripMarkdownLinksAndImages('![alt](img.png) and [unclosed and [link](unclosed')).toBe(
      'alt and [unclosed and [link](unclosed'
    );
    expect(stripMarkdownLinksAndImages('[label](https://archive.example.com) and [](empty)')).toBe(
      'label and [](empty)'
    );

    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('Census ED 59-33 lines 10-14.')).toBe('Census ED 59-33 lines 10–14.');

    // Long caption hitting sentence boundary, semicolon fallback, and comma/space ellipsis truncation
    const longSentence =
      'First complete archival sentence describing the county land grant and witness signatures. ' +
      'Second very long sentence that continues well past the maximum character limit for inline proof captions.';
    expect(formatInlineProofCaption(longSentence, 120)).toBe(
      'First complete archival sentence describing the county land grant and witness signatures.'
    );

    const longSemi =
      'County marriage register entry naming both parents and officiating minister; ' +
      'additional marginalia recorded decades later by the county clerk in a separate volume';
    expect(formatInlineProofCaption(longSemi, 110)).toBe(
      'County marriage register entry naming both parents and officiating minister.'
    );

    const longComma =
      'Detailed county tax assessment schedule listing acreage and livestock valuation across several townships, ' +
      'compiled by the county assessor in late autumn without any earlier sentence terminator';
    expect(formatInlineProofCaption(longComma, 140)).toMatch(/…$/);
  });

  it('exercises renderMarkdownBlocksWithProofs, formatEvidenceExplainedSource, and index/note helpers', () => {
    expect(renderMarkdownBlocksWithProofs('   ')).toEqual([]);
    const htmlBlocks = renderMarkdownParagraphsHtml(
      '# Ignored Heading\n\n## Ca. 1850 Early Years\n\n> Quoted diary entry [^src_1|med_1]\n\n`per_1`\n\nBody **bold** *italic* text.',
      {
        stripLeadingH1: true,
        dropCapFirst: true,
        citeSuperscript: '1',
        resolveFootnote: (id) => (id === 'src_1' ? 2 : null),
      }
    );
    expect(htmlBlocks.some((h) => h.includes('no-caps'))).toBe(true);
    expect(htmlBlocks.some((h) => h.includes('bio-blockquote'))).toBe(true);
    expect(htmlBlocks.some((h) => h.includes('bio-para-opening'))).toBe(true);

    // Fallback citeSuperscript when no inline footnotes exist
    const fallbackBlocks = renderMarkdownBlocksWithProofs('Simple paragraph without footnotes.', {
      citeSuperscript: '4',
    });
    expect(fallbackBlocks[0]?.html).toContain('<sup class="cite-ref">4</sup>');

    const src: SourceRecord = {
      id: 'src_1',
      citation:
        '1880 U.S. Census, Record Group 64, Shepherdsville, KY: County Press, History of the Town (Chicago: Press, 1890)',
      author: 'Alex Garcia',
      publisher: 'National Archives',
      repository: 'Library of Virginia',
      source_type: 'census',
      url: null,
      has_primary_source: true,
    };
    const formatted = formatEvidenceExplainedSource(src, true);
    expect(formatted.text).toContain('Record Group 29');
    expect(formatted.text).toContain('Shepherdsville, Kentucky:');
    expect(formatted.html).toContain('<em>');
    expect(formatEvidenceExplainedSource(src, false).html).toBe(formatted.text);

    expect(
      isDraftPlaceholderSource({
        ...src,
        citation: 'Pending primary verification stub',
      })
    ).toBe(true);
    expect(buildPersonIndexName(makePerson('p1', { surname: '' }), 'Dates unknown', true)).toBe(
      'Sidney p1 Jones'
    );
    expect(buildPersonIndexName(makePerson('p1'), '1850–1920', true)).toBe('Jones, Sidney p1 (1850–1920)');
    expect(formatConfidenceBadge('high').tier).toBe('confirmed');
    expect(formatConfidenceBadge('inferred').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');
    expect(isRenderableImageUri('')).toBe(false);
    expect(isRenderableImageUri('photo.png')).toBe(true);
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([1, 2, 3, 7, 9, 10])).toBe('1–3,7,9–10');
  });
});

describe('volumePlanner branch coverage', () => {
  it('exercises doesPersonMatchLineageSection across shared branches and branch-only sections', () => {
    const sections = makeSiteConfig().lineageSections;
    const secA = sections[0];
    const secBranchOnly = sections[2];
    if (!secA || !secBranchOnly) return;

    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'branch_a' }, secA, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'branch_b' }, secA, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'other_group', branch: 'branch_c' },
        secBranchOnly,
        sections
      )
    ).toBe(true);
  });

  it('exercises buildChronologicalSortYears fallback inference chain and century chapter merging', () => {
    const people: Person[] = [
      makePerson('p_1400', { birth_year: 1450, birth_edtf: '1450' }),
      makePerson('p_1500', { birth_year: 1550, birth_edtf: '1550' }),
      makePerson('p_1600', { birth_year: 1650, birth_edtf: '1650' }),
      makePerson('p_parent', { birth_year: 1700, birth_edtf: '1700' }),
      makePerson('p_from_parent', { birth_year: null, birth_edtf: '' }),
      makePerson('p_child', { birth_year: 1810, birth_edtf: '1810' }),
      makePerson('p_from_child', { birth_year: null, birth_edtf: '' }),
      makePerson('p_from_event', { birth_year: null, birth_edtf: '' }),
      makePerson('p_from_death', { birth_year: null, birth_edtf: '', death_year: 1900, death_edtf: '1900' }),
      makePerson('p_undated', { birth_year: null, birth_edtf: '', death_year: null, death_edtf: '' }),
      makePerson('p_2000', { birth_year: 2005, birth_edtf: '2005' }),
      makePerson('p_2000b', { birth_year: 2006, birth_edtf: '2006' }),
      makePerson('p_2000c', { birth_year: 2007, birth_edtf: '2007' }),
    ];
    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_parent', to: 'p_from_parent', relation: 'parent' },
      { from: 'p_from_child', to: 'p_child', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_undated',
        title: 'Undated event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '',
        alternate_dates: [],
        place_id: null,
        place_precision: 'city',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: false,
        time_min: null,
        time_max: null,
        display_date: '',
        year: null,
        place_ancestors: [],
      },
      {
        id: 'evt_dated',
        title: 'Dated event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1842',
        alternate_dates: [],
        place_id: null,
        place_precision: 'city',
        summary: '',
        severity_rank: 1,
        participants: [{ person_id: 'p_from_event', role: 'primary' }],
        sources: [],
        has_primary_source: true,
        time_min: 1842,
        time_max: 1842,
        display_date: '1842',
        year: 1842,
        place_ancestors: [],
      },
    ];

    const sortYears = buildChronologicalSortYears(people, kinship, events);
    expect(sortYears.get('p_from_parent')).toBe(1728);
    expect(sortYears.get('p_from_child')).toBe(1782);
    expect(sortYears.get('p_from_event')).toBe(1842);
    expect(sortYears.get('p_from_death')).toBe(1845);
    expect(sortYears.get('p_undated')).toBe(9999);

    expect(buildChronologicalChapters([], [], [])).toEqual([]);
    const chapters = buildChronologicalChapters(people, kinship, events);
    expect(chapters.length).toBeGreaterThanOrEqual(2);
  });

  it('exercises empty branch filtering, multi-volume smoothing, spouse-pair nudging, and volume bundle slicing', () => {
    const people: Person[] = Array.from({ length: 16 }, (_, idx) =>
      makePerson(`per_${idx + 1}`, {
        birth_year: 1760 + idx * 10,
        birth_edtf: `${1760 + idx * 10}`,
        event_count: idx % 3 === 0 ? 12 : 2,
        primary_place_id: 'plc_1',
        branch: idx === 15 ? 'other_branch' : 'jones',
        is_living: idx === 14,
      })
    );
    const places: Place[] = [
      {
        id: 'plc_1',
        slug: 'springfield',
        name: 'Springfield',
        full_name: 'Springfield, Illinois',
        place_type: 'town',
        lat: 39.78,
        lng: -89.65,
        parent_id: 'plc_parent',
        summary: 'County seat.',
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
        summary: 'State.',
      },
    ];
    const sources: SourceRecord[] = [
      {
        id: 'src_1',
        citation: 'County Census 1850',
        author: 'Clerk',
        publisher: null,
        source_type: 'census',
        repository: 'County Archives',
        url: null,
        has_primary_source: true,
      },
    ];
    const media: MediaItem[] = [
      {
        id: 'med_bad',
        file: '',
        caption: 'Unrenderable',
        kind: 'portrait',
        date_edtf: '1850',
        source_id: 'src_1',
        person_id: 'per_1',
        person_ids: ['per_1'],
        event_id: 'evt_1',
        provenance: null,
      },
      {
        id: 'med_portrait',
        file: '/media/p1.jpg',
        caption: 'Portrait',
        kind: 'portrait',
        date_edtf: '1850',
        source_id: 'src_1',
        person_id: 'per_1',
        person_ids: ['per_1'],
        event_id: null,
        provenance: null,
      },
      {
        id: 'med_scan',
        file: '/media/s1.jpg',
        caption: 'Scan',
        kind: 'record_scan',
        date_edtf: '1850',
        source_id: 'src_1',
        person_id: 'per_1',
        person_ids: ['per_1'],
        event_id: null,
        provenance: null,
      },
    ];
    const events: ArchiveEvent[] = people.map((p, idx) => ({
      id: `evt_${idx + 1}`,
      title: `Record ${idx + 1}`,
      scope: 'personal',
      event_kind: 'point_event',
      category: 'life_milestone',
      edtf_date: `${p.birth_year ?? 1800}`,
      alternate_dates: [],
      place_id: 'plc_1',
      place_precision: 'city',
      summary: 'Record',
      severity_rank: 1,
      participants: [{ person_id: p.id, role: 'primary' }],
      sources: [{ source_id: 'src_1', confidence: 'high' }],
      has_primary_source: true,
      time_min: p.birth_year ?? 1800,
      time_max: p.birth_year ?? 1800,
      display_date: `${p.birth_year ?? 1800}`,
      year: p.birth_year ?? 1800,
      place_ancestors: ['plc_parent'],
    }));
    // Make early people prose-heavy and later people light so smoothing shifts cuts in both directions
    const narratives: Narrative[] = people.map((p, idx) => ({
      id: `nar_${idx + 1}`,
      slug: `bio-${idx + 1}`,
      kind: 'biography',
      subject_person_id: p.id,
      title: `Bio ${idx + 1}`,
      summary: 'Summary',
      body_md:
        idx < 6
          ? `## Section\n\n${'Detailed biography prose with citation [^src_1|med_scan]. '.repeat(140)}`
          : '',
      date_edtf: `${p.birth_year ?? 1800}`,
      person_ids: [p.id],
      place_ids: ['plc_1'],
      event_ids: [`evt_${idx + 1}`],
      source_ids: ['src_1'],
      updated_at: '2026-01-01T00:00:00Z',
      has_primary_source: true,
      extensions: {},
    }));
    // Pair adjacent people as spouses so volume boundary cuts trigger spouse-pair nudging
    const kinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < people.length - 1; i += 2) {
      const a = people[i];
      const b = people[i + 1];
      if (a && b) {
        kinship.push({ from: a.id, to: b.id, relation: 'spouse' });
      }
    }

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 1,
          places: places.length,
          events: events.length,
          residence_spans: 0,
          sources: sources.length,
          media: media.length,
          narratives: narratives.length,
        },
      },
      people,
      places,
      place_ancestors: { plc_1: ['plc_parent'] },
      residence_spans: [],
      events,
      sources,
      media,
      kinship,
      narratives,
    };

    const siteConfig = makeSiteConfig();

    // Empty branch filter
    const emptyPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { branchId: 'nonexistent_branch' },
    });
    expect(emptyPlan.volumes).toEqual([]);

    // Branch filter + tight page cap to force multi-volume smoothing & spouse nudging
    const multiPlan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { branchId: 'jones', trimPreset: 'small-9x7-landscape' },
      targetVolumePages: 34,
      maxVolumePages: 46,
    });
    expect(multiPlan.isMultiVolume).toBe(true);
    expect(multiPlan.volumes.length).toBeGreaterThanOrEqual(2);

    const scoped = filterBundleForBookVolume(bundle, multiPlan.volumes[0]?.personIds ?? []);
    expect(scoped.ancestralContext?.people.length).toBe(bundle.people.length);
    expect(scoped.places.some((pl) => pl.id === 'plc_parent')).toBe(true);
  });
});

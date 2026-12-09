import {
  type ArchiveBundle,
  type ArchiveEvent,
  type KinloomSiteConfig,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  parseKinloomConfig,
  type SourceRecord,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
  resolveIndexCollationKey,
  splitArchivalPlateCaption,
  splitCitationHtmlAtClauseBoundary,
} from './bookBackMatter.js';
import {
  type AhnentafelPedigreeChart,
  classifyProofPrintLayout,
  paginateEndnotesByLineBudget,
  parseImageBytesDimensions,
  parseImageDataUriDimensions,
} from './bookDataModel.js';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  compressPageRanges,
  formatArchivalDate,
  formatCompactNoteRefs,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatLongProseDate,
  formatUniquePlateMeta,
  renderMarkdownBlocksWithProofs,
  splitPlateTitleAndContext,
  typographize,
} from './bookFormatting.js';
import { packPedigreeChartsIntoPlates, renderAhnentafelPedigreePlateSvg } from './bookPedigreeLayout.js';
import { computeInteriorGeometry } from './geometry.js';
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
    slug: `person-${id}`,
    gedcom_xref: `@I_${id}@`,
    full_name: `Sidney ${id} Mercer`,
    given_name: `Sidney ${id}`,
    surname: 'Mercer',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'mercer_main',
    branch: 'mercer',
    birth_edtf: '1850',
    death_edtf: '1915',
    portrait_url: null,
    extensions: {},
    has_primary_source: true,
    birth_year: 1850,
    death_year: 1915,
    event_count: 2,
    media_count: 0,
    primary_place_id: 'plc_1',
    ...overrides,
  };
}

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Mercer Family Archive',
      familyName: 'Mercer',
      gedcomSourceName: 'MERCER_ARCHIVE',
      description: 'Synthetic Archive Chronicle',
      footerCredit: 'Mercer Archive Stewards',
    },
    lineageSections: [
      {
        id: 'sec_a',
        title: 'Mercer Branch A',
        subtitle: 'Branch A',
        lineageGroups: ['shared_group'],
        branchId: 'branch_a',
      },
      {
        id: 'sec_b',
        title: 'Mercer Branch B',
        subtitle: 'Branch B',
        lineageGroups: ['shared_group'],
        branchId: 'branch_b',
      },
      {
        id: 'sec_branch_only',
        title: 'Branch Only',
        subtitle: 'No lineageGroups',
        lineageGroups: [],
        branchId: 'branch_only',
      },
    ],
  });
}

describe('bookFormatting branch coverage', () => {
  it('handles typographize primes, URIs, dimension pairs, slash wrap points, and non-breaking joins', () => {
    expect(typographize('')).toBe('');
    expect(
      typographize(
        `See https://archive.example.com/1850-1860 and ark:/12345/abc-123 and 10.1234/test-2025 at 42° 52' 14" N or 85° 51.4' W, 52' 14" N, 5' 10", 8' × 10', 4" × 5", 8' x 10" in Grand Rapids/Hudsonville.`
      )
    ).toContain('https://archive.example.com/1850-1860');
    expect(typographize(`Dimensions 8' × 10' and 4" by 5"`)).toContain(`8' × 10'`);
    expect(typographize(`42° 52' 14" N`)).toContain(`42° 52' 14" N`);
    expect(typographize(`Grand Rapids/Hudsonville`)).toContain('/\u200B');
    // Chained non-breaking spaces exceeding 18 chars get released cleanly
    const chained = bindNonBreakingJoins('123456\u00A0acres\u00A0789012\u00A0miles\u00A0345\u00A0ft.');
    expect(chained).toContain(' ');
  });

  it('formats archival dates, long prose dates, and intervals across edge cases', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate(null)).toBe('');
    expect(formatArchivalDate('1850/1860')).toBe('1850–1860');
    expect(formatArchivalDate('../1850-05-12')).toBe('Before 12 May 1850');
    expect(formatArchivalDate('1850-05-12/..')).toBe('After 12 May 1850');
    expect(formatArchivalDate('1850-05-12?')).toBe('12 May 1850 (uncertain)');
    expect(formatArchivalDate('1850-05~')).toBe('c.\u00A0May 1850');
    expect(formatArchivalDate('1850-05?')).toBe('May 1850 (uncertain)');
    expect(formatArchivalDate('1850?')).toBe('1850?');
    expect(formatArchivalDate('1850-99-40')).toBe('1850–99-40');
    expect(formatArchivalDate('Summer 1850')).toBe('Summer 1850');

    expect(formatLongProseDate('1850-05-12T10:00:00Z')).toBe('May 12, 1850');
    expect(formatLongProseDate('1850-99-12')).toBe('1850-99-12');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');
  });

  it('splits verbose plate titles across colon, dash, semicolon, sentence, comma, space, and hard-slice boundaries', () => {
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short title')).toEqual({ title: 'Short title', context: '' });

    // Colon split with unbalanced paren skipped, then valid colon split
    const colonRes = splitPlateTitleAndContext(
      'Mercer Homestead (East Wing: Unclosed; Still Open) Archive Plate: Detailed field survey recorded across three counties in Michigan',
      80
    );
    expect(colonRes.title.length).toBeLessThanOrEqual(80);
    expect(colonRes.context.length).toBeGreaterThan(0);

    // Sentence boundary with abbreviation ("St.") and unbalanced parens skipped before real sentence split
    const sentRes = splitPlateTitleAndContext(
      'St. Clair County (Record No. 12. See ledger) Homestead Plate. Recorded by county surveyor in autumn of 1882 across western Michigan.',
      75
    );
    expect(sentRes.title).toContain('Homestead Plate');
    expect(sentRes.context).toContain('Recorded by county surveyor');

    // Comma boundary with unbalanced paren skipped to earlier valid comma
    const commaRes = splitPlateTitleAndContext(
      'Mercer Family Homestead in Kent County, Michigan (surveyed in 1882, east parcel, north lot) preserved in county archives for future generations',
      75
    );
    expect(commaRes.title).toBe('Mercer Family Homestead in Kent County');
    expect(commaRes.context.length).toBeGreaterThan(0);

    // Space fallback when no punctuation separator fits
    const spaceRes = splitPlateTitleAndContext(
      'Mercer Family Homestead Portrait Taken Outside The Barn In Western Michigan During Autumn Harvest Season',
      45
    );
    expect(spaceRes.title.length).toBeLessThanOrEqual(45);
    expect(spaceRes.context.length).toBeGreaterThan(0);

    // Hard-slice fallback when there are no spaces at all
    const hardRes = splitPlateTitleAndContext('A'.repeat(120), 40);
    expect(hardRes.title).toHaveLength(40);
    expect(hardRes.context).toHaveLength(80);
  });

  it('cleans plate metadata, Find a Grave echoes, inline proof captions, markdown footnotes, and Evidence Explained sources', () => {
    expect(cleanArchivalProvenance('')).toBe('');
    expect(
      cleanArchivalCaptionText(`Portrait ('Elder') (LCCN 12345); all subjects confirmed deceased.`)
    ).toContain('“Elder”');

    const fgEcho = formatUniquePlateMeta(
      'Headstone of Sidney Mercer at Oakridge Cemetery in 1890',
      '1890',
      'Find a Grave Memorial 987654, Oakridge Cemetery, Grand Rapids, Michigan'
    );
    expect(fgEcho).toBe('Find a Grave Memorial 987654');

    const fgNoEcho = formatUniquePlateMeta(
      'Headstone of Sidney Mercer',
      '1890',
      'Find a Grave Memorial 987654, Greenwood Cemetery, Grand Rapids, Michigan'
    );
    expect(fgNoEcho).toContain('Greenwood Cemetery');

    // compressPageRanges edge cases
    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([1, 2, 3, 5, 8, 9])).toBe('1–3, 5, 8–9');
    expect(compressPageRanges([4, 4, 4])).toBe('4');

    // formatInlineProofCaption edge cases: empty, <= maxChars, sentence with open paren, semicolon fallback, <=130 fallback, comma/space/hard truncation
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('Short proof note.', 100)).toBe('Short proof note.');
    const parenSent =
      'Primary census entry (recorded by Dr. A. Smith. See folio 12) confirms household residence. Additional marginal note recorded by clerk in 1880 for verification.';
    expect(formatInlineProofCaption(parenSent, 110)).toContain('confirms household residence.');

    const semiCaption =
      'County land patent issued to Sidney Mercer for eighty acres in Kent County Michigan; recorded in Liber 14 Folio 220 with sworn witness testimony attached to the deed';
    expect(formatInlineProofCaption(semiCaption, 100)).toBe(
      'County land patent issued to Sidney Mercer for eighty acres in Kent County Michigan.'
    );

    const shortNoBreak = 'A'.repeat(110);
    expect(formatInlineProofCaption(shortNoBreak, 80).replaceAll('\u200B', '')).toBe(`${shortNoBreak}.`);

    const commaLong =
      'County land patent issued to Sidney Mercer for eighty acres in Kent County Michigan, recorded in Liber fourteen folio two hundred twenty with sworn witness testimony';
    expect(formatInlineProofCaption(commaLong, 100)).toMatch(/…$/);

    const spaceLong =
      'County land patent issued to Sidney Mercer for eighty acres in Kent County Michigan recorded in Liber fourteen folio two hundred twenty with sworn witness testimony';
    expect(formatInlineProofCaption(spaceLong, 100)).toMatch(/…$/);

    const noSpaceLong = 'X'.repeat(160);
    expect(formatInlineProofCaption(noSpaceLong, 80)).toMatch(/…$/);

    // renderMarkdownBlocksWithProofs with pipe mediaId and unresolved footnote
    const mdBlocks = renderMarkdownBlocksWithProofs(
      'See record [^src_1|med_1] and unresolved [^src_missing|] with **bold** and *italic*.',
      { resolveFootnote: (id) => (id === 'src_1' ? 7 : null) }
    );
    expect(mdBlocks[0]?.html).toContain('<sup class="cite-ref">7</sup>');
    expect(mdBlocks[0]?.proofRefs.some((r) => r.sourceId === 'src_1' && r.mediaId === 'med_1')).toBe(true);

    // formatEvidenceExplainedSource institutional dedupe + asHtml=false + BOOK_IMPRINT_TITLE_RE
    const src: SourceRecord = {
      id: 'src_lv',
      citation: 'County Deed Book, Library of Virginia (Richmond: State Press, 1892).',
      author: 'Library of Virginia',
      publisher: 'National Archives',
      repository: 'Library of Congress',
      source_type: 'vital_record',
      url: null,
      has_primary_source: true,
    };
    const plain = formatEvidenceExplainedSource(src, false);
    expect(plain.text).toBe(plain.html);
    const html = formatEvidenceExplainedSource(src, true);
    expect(html.html).toContain('<em>');

    const srcDedupe: SourceRecord = {
      id: 'src_dedupe',
      citation: 'NARA Microfilm M593, Library of Congress Collection, Library of Virginia Index.',
      author: 'National Archives and Records Administration',
      publisher: 'Library of Congress',
      repository: 'Library of Virginia',
      source_type: 'census',
      url: null,
      has_primary_source: true,
    };
    const deduped = formatEvidenceExplainedSource(srcDedupe, true);
    expect(deduped.text).not.toContain('; Library of Virginia');

    // buildPersonIndexName & formatCompactNoteRefs
    expect(buildPersonIndexName(makePerson('p1', { surname: '' }), '1850–1915', false)).toContain('Sidney');
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([10, 11, 12, 15])).toBe('10–12,15');
  });
});

describe('volumePlanner branch coverage', () => {
  it('matches lineage sections across shared groups, branch fallbacks, and empty groups', () => {
    const cfg = makeSiteConfig();
    const sections = cfg.lineageSections;
    const secA = sections[0];
    const secBranchOnly = sections[2];
    if (!secA || !secBranchOnly) {
      throw new Error('Missing synthetic lineage sections');
    }

    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'branch_a' }, secA, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'shared_group', branch: 'branch_b' }, secA, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'other', branch: 'branch_a' }, secA, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'anything', branch: 'branch_only' },
        secBranchOnly,
        sections
      )
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'anything', branch: 'other' }, secBranchOnly, sections)
    ).toBe(false);
  });

  it('infers chronological sort years from spouse, parent, child, event, death year, and fallback 9999', () => {
    const dated = makePerson('dated', {
      birth_year: 1850,
      birth_edtf: '1850-03-01',
      full_name: 'Alex Mercer',
    });
    const undatedSpouse = makePerson('spouse', {
      birth_year: null,
      birth_edtf: 'unknown',
      death_year: null,
      death_edtf: '',
      full_name: 'Alex Mercer',
    });
    const undatedChild = makePerson('child', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const undatedParent = makePerson('parent', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const undatedByEvent = makePerson('evt_only', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const undatedByDeathNum = makePerson('death_num', {
      birth_year: null,
      birth_edtf: '',
      death_year: 1900,
      death_edtf: '',
    });
    const undatedByDeathEdtf = makePerson('death_edtf', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '1910-06',
    });
    const completelyUndated = makePerson('nodates', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'dated', to: 'spouse', relation: 'spouse' },
      { from: 'dated', to: 'child', relation: 'parent' },
      { from: 'parent', to: 'dated', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_1',
        title: 'Undated event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: 'unknown',
        display_date: 'Unknown',
        year: null,
        time_min: null,
        time_max: null,
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: 'No year',
        severity_rank: 1,
        participants: [{ person_id: 'evt_only', role: 'primary' }],
        sources: [],
      },
      {
        id: 'evt_2',
        title: 'Dated event via edtf',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'life_milestone',
        edtf_date: '1875-04-01',
        display_date: '1875',
        year: null,
        time_min: null,
        time_max: null,
        alternate_dates: [],
        place_id: null,
        place_precision: 'unknown',
        summary: 'Has edtf year',
        severity_rank: 1,
        participants: [{ person_id: 'evt_only', role: 'primary' }],
        sources: [],
      },
    ];

    const people = [
      completelyUndated,
      undatedByDeathEdtf,
      undatedByDeathNum,
      undatedByEvent,
      undatedChild,
      undatedSpouse,
      undatedParent,
      dated,
    ];
    const sortYears = buildChronologicalSortYears(people, kinship, events);
    expect(sortYears.get('spouse')).toBe(1850);
    expect(sortYears.get('child')).toBe(1878);
    expect(sortYears.get('parent')).toBe(1822);
    expect(sortYears.get('evt_only')).toBe(1875);
    expect(sortYears.get('death_num')).toBe(1845);
    expect(sortYears.get('death_edtf')).toBe(1855);
    expect(sortYears.get('nodates')).toBe(9999);

    const { sorted } = sortPeopleOldestToYoungest(people, kinship, events);
    expect(sorted[0]?.id).toBe('parent');
    expect(sorted[sorted.length - 1]?.id).toBe('nodates');
  });

  it('builds chronological chapters across centuries 15-22, merges tiny edge buckets, and handles undated cohorts', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    // Single undated person -> Documented Family Chronicle
    const singleUndated = makePerson('u1', {
      birth_year: null,
      birth_edtf: '',
      death_year: null,
      death_edtf: '',
    });
    const singleCh = buildChronologicalChapters([singleUndated], [], []);
    expect(singleCh).toHaveLength(1);
    expect(singleCh[0]?.title).toBe('Documented Family Chronicle');

    // Multi-century cohort spanning 15th through 22nd century + 3 undated relatives + tiny edge buckets
    const people: Person[] = [
      makePerson('c15_1', { birth_year: 1450, birth_edtf: '1450' }),
      makePerson('c15_2', { birth_year: 1460, birth_edtf: '1460' }),
      makePerson('c15_3', { birth_year: 1470, birth_edtf: '1470' }),
      makePerson('c16_1', { birth_year: 1520, birth_edtf: '1520' }),
      makePerson('c16_2', { birth_year: 1540, birth_edtf: '1540' }),
      makePerson('c16_3', { birth_year: 1560, birth_edtf: '1560' }),
      makePerson('c17_1', { birth_year: 1620, birth_edtf: '1620' }),
      makePerson('c17_2', { birth_year: 1640, birth_edtf: '1640' }),
      makePerson('c17_3', { birth_year: 1660, birth_edtf: '1660' }),
      makePerson('c21_1', { birth_year: 2005, birth_edtf: '2005' }),
      makePerson('c21_2', { birth_year: 2010, birth_edtf: '2010' }),
      makePerson('c21_3', { birth_year: 2015, birth_edtf: '2015' }),
      makePerson('c22_1', { birth_year: 2105, birth_edtf: '2105' }),
      makePerson('c22_2', { birth_year: 2110, birth_edtf: '2110' }),
      makePerson('c22_3', { birth_year: 2115, birth_edtf: '2115' }),
      makePerson('und_1', {
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makePerson('und_2', {
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
      makePerson('und_3', {
        birth_year: null,
        birth_edtf: '',
        death_year: null,
        death_edtf: '',
      }),
    ];
    const chapters = buildChronologicalChapters(people, [], []);
    expect(chapters.some((c) => c.title.includes('Fifteenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Sixteenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Seventeenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Twenty-First-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('22th-Century'))).toBe(true);
    expect(chapters.some((c) => c.title === 'Additional Documented Relatives')).toBe(true);

    // Tiny head (<3) and tiny tail (<3) edge buckets merge into neighbors
    const edgePeople: Person[] = [
      makePerson('h1', { birth_year: 1690, birth_edtf: '1690' }),
      makePerson('m1', { birth_year: 1720, birth_edtf: '1720' }),
      makePerson('m2', { birth_year: 1740, birth_edtf: '1740' }),
      makePerson('m3', { birth_year: 1760, birth_edtf: '1760' }),
      makePerson('n1', { birth_year: 1820, birth_edtf: '1820' }),
      makePerson('n2', { birth_year: 1840, birth_edtf: '1840' }),
      makePerson('n3', { birth_year: 1860, birth_edtf: '1860' }),
      makePerson('t1', { birth_year: 1905, birth_edtf: '1905' }),
    ];
    const edgeChapters = buildChronologicalChapters(edgePeople, [], []);
    expect(edgeChapters).toHaveLength(2);
  });

  it('plans volumes with empty eligibility, branch filters, rich media/narratives, smoothing, and spouse nudges', () => {
    const siteConfig = makeSiteConfig();
    const emptyBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 1,
          living_redacted: 1,
          places: 0,
          events: 0,
          residence_spans: 0,
          sources: 0,
          narratives: 0,
          media: 0,
        },
      },
      people: [makePerson('liv1', { is_living: true })],
      places: [],
      events: [],
      residence_spans: [],
      place_ancestors: {},
      sources: [],
      kinship: [],
      narratives: [],
      media: [],
    };
    const emptyPlan = planArchivalBookVolumes({ bundle: emptyBundle, siteConfig });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // Branch filter with living exclusion
    const branchPlan = planArchivalBookVolumes({
      bundle: {
        ...emptyBundle,
        people: [
          makePerson('b1', { branch: 'north', lineage_group: 'lg_north', is_living: false }),
          makePerson('b2', { branch: 'north', lineage_group: 'lg_north', is_living: true }),
          makePerson('b3', { branch: 'south', lineage_group: 'lg_south', is_living: false }),
        ],
      },
      siteConfig,
      options: { branchId: 'north' },
    });
    expect(branchPlan.totalPeopleCount).toBe(1);

    // Rich imbalanced cohort triggering smoothing (leftEst - rightEst > 18 AND rightEst - leftEst > 18),
    // spouse nudge, place_ancestors, inline narrative refs, exhibitionMedia >= 20, and non-renderable media
    const people: Person[] = Array.from({ length: 18 }, (_, i) =>
      makePerson(`p${i + 1}`, {
        birth_year: 1780 + i * 10,
        birth_edtf: `${1780 + i * 10}`,
        death_year: 1845 + i * 10,
        death_edtf: `${1845 + i * 10}`,
        event_count: i === 0 ? 15 : 4,
        primary_place_id: 'plc_1',
      })
    );
    const places: Place[] = [
      {
        id: 'plc_1',
        slug: 'town-1',
        name: 'Town 1',
        full_name: 'Town 1, Michigan',
        place_type: 'town',
        lat: 42.9,
        lng: -85.6,
        parent_id: 'plc_parent',
        summary: 'Synthetic town.',
      },
      {
        id: 'plc_parent',
        slug: 'kent-county',
        name: 'Kent County',
        full_name: 'Kent County, Michigan',
        place_type: 'county',
        lat: 42.95,
        lng: -85.55,
        parent_id: null,
        summary: 'Synthetic county.',
      },
    ];
    const sources: SourceRecord[] = Array.from({ length: 10 }, (_, i) => ({
      id: `src_${i + 1}`,
      citation: `County Record ${i + 1}`,
      author: 'Clerk',
      publisher: 'County Press',
      repository: 'County Archives',
      source_type: 'census',
      url: null,
      has_primary_source: true,
    }));
    const media: MediaItem[] = [
      // Non-renderable file
      {
        id: 'med_bad',
        kind: 'family_photo',
        file: '',
        caption: 'Missing file',
        person_ids: ['p1'],
        source_id: 'src_1',
      },
      // Event-linked media + 22 exhibition photos to hit uniqueExhibitionMedia >= 20
      ...Array.from({ length: 22 }, (_, i) => ({
        id: `med_ex_${i + 1}`,
        kind: 'family_photo' as const,
        file: TINY_PNG_DATA_URI,
        caption: `Exhibition photo ${i + 1}`,
        person_ids: [people[i % people.length]?.id ?? 'p1'],
        event_id: i === 0 ? 'evt_1' : undefined,
        source_id: 'src_1',
      })),
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_1',
        title: 'Migration event',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1820',
        display_date: '1820',
        year: 1820,
        time_min: 1820,
        time_max: 1820,
        alternate_dates: [],
        place_id: 'plc_1',
        place_ancestors: ['plc_parent'],
        place_precision: 'city',
        summary: 'Moved to Town 1.',
        severity_rank: 1,
        participants: [{ person_id: 'p1', role: 'primary' }],
        sources: [{ source_id: 'src_1', confidence: 'high' }],
      },
    ];
    const narratives: Narrative[] = [
      {
        id: 'nar_heavy',
        slug: 'heavy-bio',
        title: 'Heavy Biography',
        subject_person_id: 'p1',
        person_ids: ['p1', 'p2'],
        place_ids: ['plc_1'],
        event_ids: [],
        source_ids: ['src_1', 'src_2'],
        body_md: `## Early Years\n\n${'Extensive documented archival prose about the frontier household. '.repeat(260)} [^src_3|med_ex_1]`,
      },
      {
        id: 'nar_empty',
        slug: 'empty-bio',
        title: 'Empty Bio',
        subject_person_id: 'p3',
        person_ids: [],
        place_ids: [],
        event_ids: [],
        source_ids: [],
        body_md: '',
      },
    ];
    // Add spouse pairs at multiple adjacent indices so a cut boundary is guaranteed to straddle one
    const kinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < people.length - 1; i += 2) {
      const a = people[i];
      const b = people[i + 1];
      if (a && b) {
        kinship.push({ from: a.id, to: b.id, relation: 'spouse' });
      }
    }

    const richBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          places: places.length,
          events: events.length,
          residence_spans: 0,
          sources: sources.length,
          narratives: narratives.length,
          media: media.length,
        },
      },
      people,
      places,
      events,
      residence_spans: [],
      place_ancestors: {},
      sources,
      kinship,
      narratives,
      media,
    };

    const multiPlan = planArchivalBookVolumes({
      bundle: richBundle,
      siteConfig,
      targetVolumePages: 42,
      maxVolumePages: 56,
    });
    expect(multiPlan.isMultiVolume).toBe(true);
    expect(multiPlan.totalVolumes).toBeGreaterThanOrEqual(2);

    const vol1 = multiPlan.volumes[0];
    if (!vol1) {
      throw new Error('Expected at least one volume');
    }
    const sliced = filterBundleForBookVolume(richBundle, vol1.personIds);
    expect(sliced.people.length).toBe(vol1.peopleCount);
  });
});

describe('bookBackMatter and bookDataModel pagination branch coverage', () => {
  it('exercises paginateEndnotesByLineBudget across empty, overflow, and tail rebalancing paths', () => {
    expect(paginateEndnotesByLineBudget([], () => '')).toEqual([]);

    // Trigger maxItemsPerPage overflow and backward tail rebalancing
    const items = Array.from({ length: 10 }, (_, i) =>
      `Citation ${i + 1}: County Archives record book entry covering household residence and land transfer.`.repeat(
        i < 9 ? 2 : 1
      )
    );
    const pages = paginateEndnotesByLineBudget(items, (x) => x, {
      charsPerLine: 40,
      maxLinesPerPage: 30,
      maxItemsPerPage: 4,
    });
    expect(pages.length).toBeGreaterThanOrEqual(2);
    expect(pages[0]?.startNum).toBe(1);

    // Trigger liftsRuntSafely vs maxItemsPerPage stop
    const tightPages = paginateEndnotesByLineBudget(
      Array.from({ length: 13 }, (_, i) => `Short archival citation ${i + 1}.`),
      (x) => x,
      { charsPerLine: 40, maxLinesPerPage: 40, maxItemsPerPage: 6 }
    );
    expect(tightPages.length).toBeGreaterThanOrEqual(2);
  });

  it('exercises splitCitationHtmlAtClauseBoundary across HTML tags, parens, punctuation tiers, and fallback passes', () => {
    expect(splitCitationHtmlAtClauseBoundary('', '1. ', 40, 10)).toBeNull();
    expect(splitCitationHtmlAtClauseBoundary('NoSpacesAtAllInThisSingleToken', '1. ', 40, 5)).toBeNull();

    // Rich HTML with <em>, <br/>, parens, brackets, semicolons, periods, commas, and spaces
    const htmlWithClauses =
      'County Record <em>Liber 14 Folio 220</em><br/> (recorded by St. Clair County [Dist. 2; vol. 3], Michigan); ' +
      'Sworn testimony of Sidney Mercer regarding the eastern eighty-acre homestead parcel. ' +
      'Recorded in the county clerk ledger, verified by two witnesses, and archived in the state repository for preservation.';
    const split1 = splitCitationHtmlAtClauseBoundary(htmlWithClauses, '12. ', 34, 6, 2);
    expect(split1).not.toBeNull();
    expect(split1?.part1Html.length).toBeGreaterThan(0);
    expect(split1?.part2Html.length).toBeGreaterThan(0);

    // Comma & space fallback when no top-level semicolon or period exists in the target window
    const commaOnly =
      'County ledger entry for Sidney Mercer of Kent County Michigan, recorded in volume fourteen, ' +
      'certified by the township clerk, witnessed by neighbors, filed in the autumn court session, preserved in state archives';
    const split2 = splitCitationHtmlAtClauseBoundary(commaOnly, '9. ', 30, 5, 1.5);
    expect(split2).not.toBeNull();

    // Pass 2 fallback with long unbreakable <em>...</em> spanning the tail window
    const longEm = `Introductory archival note for household record; <em>${'unbreakable italic documentary citation clause '.repeat(8)}</em> trailing archive note.`;
    const split3 = splitCitationHtmlAtClauseBoundary(longEm, '5. ', 34, 10, 1.5);
    expect(split3 === null || split3.part1Plain.length > 0).toBe(true);
  });

  it('exercises resolveIndexCollationKey across person/place categories, Dutch proclitics, ordinals, and symbols', () => {
    expect(resolveIndexCollationKey('', 'place')).toEqual({ displayTerm: '', letter: 'A', sortKey: '' });
    expect(resolveIndexCollationKey('Unknown, Maja', 'person').displayTerm).toContain('Maja (1747–1815)');
    expect(resolveIndexCollationKey('UNK, Alex', 'person').displayTerm).toContain('Alex (—)');
    expect(resolveIndexCollationKey('Hogkull, John A', 'person').displayTerm).toContain('Högkull, John A.');
    expect(resolveIndexCollationKey('Nystrom, Stina', 'person').displayTerm).toContain('Nyström');
    expect(resolveIndexCollationKey('Sjogren, Carl', 'person').displayTerm).toContain('Sjögren');

    expect(
      resolveIndexCollationKey('1132 Alpine Ave NW, Grand Rapids, Michigan, United States', 'place')
        .displayTerm
    ).toContain('Grand Rapids, Michigan — 1132 Alpine Ave NW');
    expect(resolveIndexCollationKey('420 Oak Street', 'place').displayTerm).toBe('Oak Street — 420');
    expect(resolveIndexCollationKey("'s-Gravenhage, South Holland", 'place').letter).toBe('G');
    expect(resolveIndexCollationKey("'t Loo, Gelderland", 'place').letter).toBe('L');
    expect(resolveIndexCollationKey('4th Street NW', 'place').sortKey).toContain('fourth');
    expect(resolveIndexCollationKey('99th Meridian Road', 'place').sortKey).toContain('meridian');
    expect(resolveIndexCollationKey('1880', 'place').letter).toBe('#');
  });

  it('exercises splitArchivalPlateCaption, packPhotoPlateChunks, paginateGazetteerByRowHeight, and paginateScholarlyEndnotes', () => {
    expect(splitArchivalPlateCaption('', 'Fallback Plate').title).toBe('Fallback Plate');
    expect(
      splitArchivalPlateCaption(
        'Mercer Homestead in Kent County, Michigan: Built in 1882 on eighty acres along the Grand River Valley during the frontier settlement era.'
      ).context
    ).toContain('Built in 1882');

    const tradeGeom = computeInteriorGeometry({
      trimPreset: 'trade-6x9',
      paperStock: '60lb-uncoated-white-color',
      binding: 'hardcover-casewrap-matte',
      interiorPageCount: 240,
    });
    const landscapeGeom = computeInteriorGeometry({
      trimPreset: 'us-letter-landscape',
      paperStock: '60lb-uncoated-white-color',
      binding: 'hardcover-casewrap-matte',
      interiorPageCount: 240,
    });

    const packed = packPhotoPlateChunks(
      Array.from({ length: 7 }, (_, i) => ({
        id: `m${i}`,
        caption: `Archival plate ${i + 1}: Homestead view recorded in 188${i}.`,
        widthPx: i % 2 === 0 ? 1200 : 800,
        heightPx: i % 2 === 0 ? 800 : 1200,
      })),
      tradeGeom
    );
    expect(packed.length).toBeGreaterThanOrEqual(2);

    expect(paginateGazetteerByRowHeight([], tradeGeom)).toEqual([]);
    const gazPlaces = Array.from({ length: 18 }, (_, i) => ({
      id: `plc_${i}`,
      name: `Township ${i + 1}`,
      full_name: `Township ${i + 1}, Kent County, Michigan`,
      place_type: 'town' as const,
      lat: 42.9 + i * 0.01,
      lng: -85.6 - i * 0.01,
      summary: `Historical agricultural settlement ${i + 1} documented across federal census schedules and county plat atlases.`,
    }));
    const gazPages = paginateGazetteerByRowHeight(gazPlaces, landscapeGeom, {
      hasThumbnail: new Set(['plc_0', 'plc_1', 'plc_2']),
      getRefsLabel: (p) => `Referenced on pp. 12–18 (${p.name})`,
    });
    expect(gazPages.length).toBeGreaterThanOrEqual(2);

    const gazFnPages = paginateGazetteerByRowHeight(gazPlaces.slice(0, 3), tradeGeom, {
      hasThumbnail: (p) => p.id === 'plc_0',
    });
    expect(gazFnPages.length).toBeGreaterThanOrEqual(1);

    // paginateScholarlyEndnotes empty + default SourceRecord formatter + custom formatter
    expect(paginateScholarlyEndnotes([], tradeGeom).pages).toEqual([]);
    const srcItems: SourceRecord[] = Array.from({ length: 14 }, (_, i) => ({
      id: `s_${i}`,
      citation: `1880 U.S. Census, Kent County, Michigan, population schedule, Township ${i + 1}, p. ${i + 10}, dwelling ${i + 1}, family ${i + 2}; NARA microfilm publication T9, roll 587.`,
      author: 'U.S. Census Bureau',
      publisher: null,
      repository: 'National Archives',
      source_type: 'census',
      url: null,
      has_primary_source: true,
    }));
    const endnoteRes = paginateScholarlyEndnotes(srcItems, tradeGeom);
    expect(endnoteRes.pages.length).toBeGreaterThanOrEqual(1);
  });
});

describe('bookPedigreeLayout branch coverage', () => {
  it('renders narrow trade-6x9 pedigree plates exercising subtitle compaction, callout wrapping, and spouse abbreviation', () => {
    const makeChart = (
      code: string,
      subtitle: string,
      backRef: string,
      spouseNote: string,
      biologicalLineRef?: string
    ): AhnentafelPedigreeChart => ({
      chartId: `chart_${code.replace(/\s+/g, '_').toLowerCase()}`,
      chartCode: code,
      title: `Pedigree of Sidney Alexander Bartholomew Mercer`,
      subtitle,
      maxDepth: 2,
      rootPersonId: `p_${code}_1`,
      parentChartCode: code === 'Chart 1' ? undefined : 'Chart 1',
      backRef,
      slots: [
        {
          ahnentafelNum: 1,
          col: 0,
          rowInCol: 0,
          personId: `p_${code}_1`,
          name: 'Sidney Alexander Bartholomew Mercer',
          lifespan: '1850–1915',
          vitalPlaces: 'Grand Rapids, MI → Chicago, IL',
          branchColor: '#1B2A4A',
          isRedactedLiving: false,
          spouseChartRef: spouseNote,
          companionChartRef: biologicalLineRef,
        },
        {
          ahnentafelNum: 2,
          col: 1,
          rowInCol: 0,
          personId: `p_${code}_2`,
          name: 'William Henry Mercer',
          lifespan: '1820–1890',
          vitalPlaces: 'Albany, NY → Grand Rapids, MI',
          branchColor: '#1B2A4A',
          isRedactedLiving: false,
        },
        {
          ahnentafelNum: 3,
          col: 1,
          rowInCol: 1,
          personId: `p_${code}_3`,
          name: 'Clara Elizabeth Henderson',
          lifespan: '1824–1895',
          vitalPlaces: 'Detroit, MI',
          branchColor: '#8C4A32',
          isRedactedLiving: false,
        },
      ],
      connectors: [
        { childAhnentafel: 1, parentAhnentafel: 2, kind: 'biological' },
        { childAhnentafel: 1, parentAhnentafel: 3, kind: 'adoptive' },
      ],
    });

    const charts: AhnentafelPedigreeChart[] = [
      makeChart(
        'Chart 1',
        'Four-Generation Ancestor Pedigree · 7 documented ancestors · Generations I–IV',
        '← From Chart 1, #8 · Continuation ({{CHART_PG:Chart 1}})',
        'm. Margaret Elizabeth Catherine Henderson · Chart 2 ({{CHART_PG:Chart 2}})',
        'Biological Line → Chart 1B (p. 42)'
      ),
      makeChart(
        'Chart 2',
        'Three-Generation Continuation · 5 documented ancestors · Generations II–IV',
        '← From Chart 1, #4 (p. 12)',
        'm. Elizabeth Anne Marie Van Der Berg-Henderson · Charts 3–4 (pp. 44–46)'
      ),
      makeChart(
        'Chart 3',
        'Two-Generation Ancestor Pedigree · 1 documented ancestor',
        '← From Chart 2 ({{CHART_PG:Chart 2}})',
        'm. Eleanor Victoria Josephine Montgomery-Smith'
      ),
    ];

    const plates = packPedigreeChartsIntoPlates(charts, { trimPreset: 'trade-6x9' });
    expect(plates.length).toBeGreaterThanOrEqual(1);
    const legend = [
      { id: 'navy', label: 'Mercer Line', color: '#1B2A4A' },
      { id: 'terracotta', label: 'Henderson Line', color: '#8C4A32' },
    ];
    for (const plate of plates) {
      const svg = renderAhnentafelPedigreePlateSvg(plate, legend, { trimPreset: 'trade-6x9' });
      expect(svg).toContain('<svg');
      expect(svg).toContain('</svg>');
    }
  });
});

describe('bookDataModel image parser & bookBackMatter index pagination branch coverage', () => {
  it('parses PNG, WebP (VP8X/VP8/VP8L), JPEG (SOF0/SOF2/RST/EOI), and data URI dimensions', () => {
    expect(parseImageBytesDimensions(new Uint8Array(10))).toBeNull();

    // Valid PNG
    const png = new Uint8Array(24);
    png.set([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a], 0);
    new DataView(png.buffer).setUint32(16, 640, false);
    new DataView(png.buffer).setUint32(20, 480, false);
    expect(parseImageBytesDimensions(png)).toEqual({ width: 640, height: 480, aspectRatio: 1.333 });

    // WebP VP8X
    const webpX = new Uint8Array(30);
    webpX.set([0x52, 0x49, 0x46, 0x46], 0);
    webpX.set([0x57, 0x45, 0x42, 0x50], 8);
    webpX.set([0x56, 0x50, 0x38, 0x58], 12);
    webpX[24] = 99;
    webpX[27] = 49;
    expect(parseImageBytesDimensions(webpX)).toEqual({ width: 100, height: 50, aspectRatio: 2 });

    // WebP VP8
    const webpLossy = new Uint8Array(30);
    webpLossy.set([0x52, 0x49, 0x46, 0x46], 0);
    webpLossy.set([0x57, 0x45, 0x42, 0x50], 8);
    webpLossy.set([0x56, 0x50, 0x38, 0x20], 12);
    new DataView(webpLossy.buffer).setUint16(26, 320, true);
    new DataView(webpLossy.buffer).setUint16(28, 200, true);
    expect(parseImageBytesDimensions(webpLossy)).toEqual({ width: 320, height: 200, aspectRatio: 1.6 });

    // WebP VP8L
    const webpLossless = new Uint8Array(30);
    webpLossless.set([0x52, 0x49, 0x46, 0x46], 0);
    webpLossless.set([0x57, 0x45, 0x42, 0x50], 8);
    webpLossless.set([0x56, 0x50, 0x38, 0x4c], 12);
    webpLossless[21] = 15;
    webpLossless[22] = 0;
    webpLossless[23] = 4;
    webpLossless[24] = 0;
    expect(parseImageBytesDimensions(webpLossless)?.width).toBe(16);

    // JPEG with APP0 + RST0 + SOF0
    const jpeg = new Uint8Array(32);
    jpeg.set(
      [0xff, 0xd8, 0x00, 0xff, 0xd0, 0xff, 0xe0, 0x00, 0x04, 0x00, 0x00, 0xff, 0xc0, 0x00, 0x0b, 0x08],
      0
    );
    new DataView(jpeg.buffer).setUint16(16, 400, false);
    new DataView(jpeg.buffer).setUint16(18, 800, false);
    expect(parseImageBytesDimensions(jpeg)).toEqual({ width: 800, height: 400, aspectRatio: 2 });

    // JPEG ending at SOS / invalid segLen
    const jpegSos = new Uint8Array(24);
    jpegSos.set([0xff, 0xd8, 0xff, 0xda], 0);
    expect(parseImageBytesDimensions(jpegSos)).toBeNull();
    const jpegBadSeg = new Uint8Array(24);
    jpegBadSeg.set([0xff, 0xd8, 0xff, 0xe0, 0x00, 0x01], 0);
    expect(parseImageBytesDimensions(jpegBadSeg)).toBeNull();

    // parseImageDataUriDimensions edge cases & cache hit
    expect(parseImageDataUriDimensions('https://archive.example.com/a.png')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/png;base64')).toBeNull();
    expect(parseImageDataUriDimensions('data:image/png,raw')).toBeNull();
    const longUri = `${TINY_PNG_DATA_URI}${'A'.repeat(240)}`;
    const firstParse = parseImageDataUriDimensions(longUri);
    const secondParse = parseImageDataUriDimensions(longUri);
    expect(firstParse).toEqual(secondParse);

    // classifyProofPrintLayout across all branches
    expect(classifyProofPrintLayout({ width: 2500, height: 1000, aspectRatio: 2.5 }).layout).toBe(
      'panoramic-strip'
    );
    expect(classifyProofPrintLayout({ width: 1500, height: 1000, aspectRatio: 1.5 }).layout).toBe(
      'landscape-card'
    );
    expect(classifyProofPrintLayout({ width: 800, height: 1000, aspectRatio: 0.8 }).layout).toBe(
      'portrait-card'
    );
    expect(
      classifyProofPrintLayout(null, 'record_scan', '1880 Federal Census population schedule').layout
    ).toBe('panoramic-strip');
    expect(classifyProofPrintLayout(null, 'headstone', 'Grave marker').layout).toBe('portrait-card');
    expect(classifyProofPrintLayout(null, 'document_scan', 'County death certificate 1890').layout).toBe(
      'portrait-card'
    );
    expect(classifyProofPrintLayout(null, 'document_scan', 'General land plat map').layout).toBe(
      'landscape-card'
    );
  });

  it('paginates balanced person and place indexes across empty, place-only, and Fostrom/Fostrum multi-page runs', () => {
    const tradeGeom = computeInteriorGeometry({
      trimPreset: 'trade-6x9',
      paperStock: '60lb-uncoated-white-color',
      binding: 'hardcover-casewrap-matte',
      interiorPageCount: 240,
    });

    expect(paginateIndexSectionsBalanced([], tradeGeom).pages).toEqual([]);

    const placesOnly = Array.from({ length: 45 }, (_, i) => ({
      term: `Township ${String.fromCharCode(65 + (i % 26))}${i}, Kent County, Michigan`,
      category: 'place' as const,
      pages: [10 + i, 11 + i],
    }));
    const placesOnlyRes = paginateIndexSectionsBalanced(placesOnly, tradeGeom);
    expect(placesOnlyRes.pages.length).toBeGreaterThanOrEqual(1);

    const mixedEntries = [
      { term: 'Fostrom, Anders', category: 'person' as const, pages: [12, 14] },
      { term: 'Fostrum, Erik', category: 'person' as const, pages: [18, 22] },
      ...Array.from({ length: 80 }, (_, i) => ({
        term: `Mercer${String.fromCharCode(65 + (i % 26))}, Sidney ${i}`,
        category: 'person' as const,
        pages: [20 + i],
      })),
      ...placesOnly,
    ];
    const mixedRes = paginateIndexSectionsBalanced(mixedEntries, tradeGeom);
    expect(mixedRes.pages.length).toBeGreaterThanOrEqual(2);
    expect(mixedRes.personEntries.length).toBeGreaterThan(0);
    expect(mixedRes.placeEntries.length).toBeGreaterThan(0);
  });
});

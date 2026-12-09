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
import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  estimateWrappedLines,
  packPhotoPlateChunks,
  paginateGazetteerByRowHeight,
  paginateScholarlyEndnotes,
  splitArchivalPlateCaption,
} from './bookBackMatter.js';
import {
  bindNonBreakingJoins,
  buildPersonIndexName,
  formatCompactNoteRefs,
  formatConfidenceBadge,
  formatEvidenceExplainedSource,
  formatInlineProofCaption,
  formatUniquePlateMeta,
  isDraftPlaceholderSource,
  isRenderableImageUri,
  pluralize,
  renderMarkdownBlocksWithProofs,
  splitPlateTitleAndContext,
  toRomanLower,
  toRomanUpper,
  typographize,
} from './bookFormatting.js';
import { computeInteriorGeometry } from './geometry.js';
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
    gedcom_xref: `@${id}@`,
    full_name: `Person ${id}`,
    given_name: 'Person',
    surname: id,
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'stout_main',
    branch: 'stout',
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

const BASE_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Stout Family Archive',
    subtitle: 'Chronicles',
    familyName: 'Stout',
    gedcomSourceName: 'STOUT_ARCHIVE',
  },
  deployment: { mode: 'public' },
  lineageSections: [
    { id: 'sec_a', title: 'Branch A', lineageGroups: ['shared_group'], branchId: 'branch_a' },
    { id: 'sec_b', title: 'Branch B', lineageGroups: ['shared_group'], branchId: 'branch_b' },
    { id: 'sec_c', title: 'Branch Only', lineageGroups: [], branchId: 'branch_c' },
  ],
});

describe('bookFormatting branch coverage', () => {
  it('covers typographize, bindNonBreakingJoins, Roman numerals, and helper utilities', () => {
    expect(toRomanUpper(1999)).toBe('MCMXCIX');
    expect(toRomanLower(42)).toBe('xlii');
    expect(pluralize(1, 'folio')).toBe('1 folio');
    expect(pluralize(3, 'folio')).toBe('3 folios');
    expect(pluralize(2, 'entry', 'entries')).toBe('2 entries');

    expect(bindNonBreakingJoins('')).toBe('');
    expect(bindNonBreakingJoins('p. 14 and Gen. III and § 2 and 80 acres')).toContain('p.\u00A014');
    // Chained non-breaking spaces exceed 18 visible chars and release second nbsp
    expect(bindNonBreakingJoins('VeryLongIdentifier\u00A0PartTwo\u00A0PartThree')).toContain(' ');

    expect(typographize('')).toBe('');
    // DMS coordinates with and without seconds, physical measurements, dimension pairs, URIs, and slash compounds
    expect(typographize(`42° 52' 14" N and 85° 51.4' W`)).toContain(`42° 52' 14"`);
    expect(typographize(`52' 14" N and 5' 10" tall and 8' × 10' and 4" by 5"`)).toContain(`8' × 10'`);
    expect(
      typographize(`See https://example.com/a-b-c and ark:/61903/1:1:ABCD-123 and 10.1234/ab-cd`)
    ).toContain('https://example.com/a-b-c');
    expect(typographize('Grand Rapids/Hudsonville and 1890/1895 and short/a')).toContain(
      'Rapids/\u200BHudsonville'
    );
  });

  it('covers splitPlateTitleAndContext across all clause separators, unbalanced parens, and hard-cut fallbacks', () => {
    // Short caption returns unchanged
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short Title', 40)).toEqual({ title: 'Short Title', context: '' });

    // Colon separator with balanced parens, skipping unbalanced parens earlier
    const colonCap =
      'Portrait of Arthur (taken in: 1898 Studio) in Bedford: Original silver gelatin print preserved in family folio.';
    const colonRes = splitPlateTitleAndContext(colonCap, 60);
    expect(colonRes.title).toContain('Bedford');
    expect(colonRes.context).toContain('Original silver gelatin');

    // Sentence split ('. ') skipping abbreviation and unbalanced parens
    const sentCap =
      'Homestead of Dr. Arthur Stout in Bedford County. Photographed from the east pasture during harvest season.';
    const sentRes = splitPlateTitleAndContext(sentCap, 60);
    expect(sentRes.title).toBe('Homestead of Dr. Arthur Stout in Bedford County');
    expect(sentRes.context).toContain('Photographed');

    // Sentence split where first period is inside unbalanced parens, second is beyond maxTitleChars
    const unbalSent =
      'Homestead of Arthur Stout (see St. Louis notes. Appendix B) in rural Middlesex County Massachusetts forever.';
    const unbalSentRes = splitPlateTitleAndContext(unbalSent, 65);
    expect(unbalSentRes.title.length).toBeLessThanOrEqual(65);

    // Comma split (', ')
    const commaCap =
      'Old stone mill on the north bank of the Concord River, Middlesex County, Massachusetts, photographed at dawn';
    const commaRes = splitPlateTitleAndContext(commaCap, 60);
    expect(commaRes.title).toContain('Concord River');
    expect(commaRes.context).toContain('Middlesex County');

    // Space fallback when no clause separators exist
    const spaceCap =
      'Archival family photograph showing the stone barn and orchard hillside without punctuation anywhere at all';
    const spaceRes = splitPlateTitleAndContext(spaceCap, 50);
    expect(spaceRes.title.length).toBeLessThanOrEqual(50);
    expect(spaceRes.context.length).toBeGreaterThan(0);

    // Hard-cut fallback when no spaces exist at all
    const noSpaceCap = 'A'.repeat(120);
    const hardRes = splitPlateTitleAndContext(noSpaceCap, 40);
    expect(hardRes.title).toBe('A'.repeat(40));
    expect(hardRes.context).toBe('A'.repeat(80));
  });

  it('covers formatUniquePlateMeta, formatInlineProofCaption, renderMarkdownBlocksWithProofs, and formatEvidenceExplainedSource', () => {
    // Photographer credit stripping and Find a Grave studio echo trimming
    expect(
      formatUniquePlateMeta(
        'Portrait by Alexander Gardner at Brady Studio, 1865',
        '1865',
        'Alexander Gardner, Library of Congress'
      )
    ).toBe('Library of Congress');
    expect(
      formatUniquePlateMeta(
        'Gravestone at Hillside Cemetery',
        '1920',
        'Find a Grave Memorial 12345, Hillside Photography, Bedford'
      )
    ).toBe('1920 · Find a Grave Memorial 12345');
    expect(
      formatUniquePlateMeta(
        'Gravestone in Bedford',
        '1920',
        'Find a Grave Memorial 12345, Oakwood Studio, Bedford'
      )
    ).toContain('Oakwood Studio');

    // formatInlineProofCaption: empty, short, sentence boundary with parens, semicolon fallback, medium length, comma/space/hard-cut ellipsis
    expect(formatInlineProofCaption('')).toBe('');
    expect(formatInlineProofCaption('1900 U.S. Census, ED 59-33, p. 4', 120)).toBe(
      '1900 U.S. Census, ED 59-33, p.\u00A04.'
    );
    const longSentence =
      'First complete archival sentence documenting the household residence in Middlesex County (see note 4. appendix). Second detailed sentence that pushes total length past the limit for truncation.';
    expect(formatInlineProofCaption(longSentence, 125)).toMatch(/\.$/);
    const semiOnly =
      'Detailed household enumeration of Arthur Stout and family residing along the post road in Bedford Township; additional marginal clerk annotations added in 1905 regarding property valuation and farm acreage';
    expect(formatInlineProofCaption(semiOnly, 115)).toBe(
      'Detailed household enumeration of Arthur Stout and family residing along the post road in Bedford Township.'
    );
    // Length <= max(maxChars, 130) returns full cleaned sentence
    const mediumClause = 'A'.repeat(100);
    expect(formatInlineProofCaption(mediumClause, 80)).toMatch(/\.$/);
    // Long comma clause > 130 chars -> comma ellipsis
    const commaLong =
      'Detailed household enumeration of Arthur Stout residing in Bedford Township, Middlesex County, Commonwealth of Massachusetts, recorded by assistant marshal during the summer enumeration';
    expect(formatInlineProofCaption(commaLong, 90)).toMatch(/…$/);
    // Long unbroken token > 130 chars -> hard-cut ellipsis
    expect(formatInlineProofCaption('X'.repeat(160), 70)).toMatch(/…$/);

    // renderMarkdownBlocksWithProofs: stripLeadingH1, inline [^src|media], unresolved footnote, duplicate footnotes
    const blocks = renderMarkdownBlocksWithProofs(
      '# Leading Heading\n\n## Subhead ca. 1880\n\nBody text[^src_1|med_1][^src_1][^src_missing][^src_2|].',
      {
        stripLeadingH1: true,
        resolveFootnote: (id) => (id === 'src_1' ? 1 : id === 'src_2' ? 2 : null),
      }
    );
    expect(blocks).toHaveLength(2);
    expect(blocks[0]?.kind).toBe('heading');
    expect(blocks[1]?.html).toContain('<sup class="cite-ref">1,2</sup>');
    expect(blocks[1]?.proofRefs.length).toBe(4);

    // formatEvidenceExplainedSource: institutional deduplication (NARA, Library of Congress, Library of Virginia) and BOOK_IMPRINT_TITLE_RE
    const naraSrc: SourceRecord = {
      id: 'src_nara',
      citation:
        '1880 U.S. Federal Census, NARA Record Group 64, Library of Congress, Library of Virginia; Library of Virginia, History of the Town of Hingham (Boston: Press, 1893), Custom Chronicle (Salem: Press, 1890)',
      author: 'National Archives',
      publisher: 'Library of Congress',
      repository: 'Library of Virginia',
      source_type: 'census',
      url: null,
      has_primary_source: true,
    };
    const formattedHtml = formatEvidenceExplainedSource(naraSrc, true);
    expect(formattedHtml.text).toContain('Record Group 29');
    expect(formattedHtml.html).toContain('<em>History of the Town of Hingham</em>');
    expect(formattedHtml.html).toContain('<em>Custom Chronicle</em>');
    expect(formatEvidenceExplainedSource(naraSrc, false).html).toBe(formattedHtml.text);

    // Misc helpers
    expect(isDraftPlaceholderSource(naraSrc)).toBe(false);
    expect(isDraftPlaceholderSource({ ...naraSrc, citation: 'Compiled demo tree placeholder' })).toBe(true);
    expect(
      buildPersonIndexName(
        makePerson('p1', { full_name: 'Arthur Stout', given_name: 'Arthur', surname: 'Stout' }),
        '1878–1949',
        true
      )
    ).toBe('Stout, Arthur (1878–1949)');
    expect(formatConfidenceBadge('confirmed').tier).toBe('confirmed');
    expect(formatConfidenceBadge('inferred').tier).toBe('inferred');
    expect(formatConfidenceBadge('low').tier).toBe('possible');
    expect(isRenderableImageUri('')).toBe(false);
    expect(isRenderableImageUri('photo.png')).toBe(true);
    expect(formatCompactNoteRefs([])).toBe('');
    expect(formatCompactNoteRefs([5])).toBe('5');
    expect(formatCompactNoteRefs([1, 2, 3, 7, 9, 10])).toBe('1–3,7,9–10');
  });
});

describe('volumePlanner branch coverage', () => {
  it('covers doesPersonMatchLineageSection across shared groups, branch-only sections, and mismatches', () => {
    const sections = BASE_SITE_CONFIG.lineageSections;
    const secA = sections[0]!;
    const secC = sections[2]!;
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
      doesPersonMatchLineageSection({ lineage_group: 'anything', branch: 'branch_c' }, secC, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'anything', branch: 'branch_a' }, secC, sections)
    ).toBe(false);
  });

  it('covers buildChronologicalSortYears fallback chain and buildChronologicalChapters across all centuries and edge buckets', () => {
    const pSpouseKnown = makePerson('p_sp_known', { birth_year: 1820, birth_edtf: '1820' });
    const pSpouseUndated = makePerson('p_sp_undated');
    const pParentKnown = makePerson('p_par_known', { birth_year: 1790, birth_edtf: '1790' });
    const pChildOfParent = makePerson('p_child_of_par');
    const pParentOfChild = makePerson('p_par_of_child');
    const pChildKnown = makePerson('p_child_known', { birth_year: 1880, birth_edtf: '1880' });
    const pEventOnly = makePerson('p_evt_only');
    const pDeathYear = makePerson('p_death_yr', { death_year: 1855 });
    const pDeathEdtf = makePerson('p_death_edtf', { death_edtf: '1860-05' });
    const pCompletelyUndated = makePerson('p_undated');

    const kinship: ArchiveBundle['kinship'] = [
      { from: pSpouseKnown.id, to: pSpouseUndated.id, relation: 'spouse' },
      { from: pParentKnown.id, to: pChildOfParent.id, relation: 'parent' },
      { from: pParentOfChild.id, to: pChildKnown.id, relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'e1',
        title: 'Census 1870',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1870',
        display_date: '1870',
        time_min: null,
        time_max: null,
        year: null,
        place_id: null,
        summary: '',
        participants: [{ person_id: pEventOnly.id, role: 'subject' }],
        sources: [],
      },
      {
        id: 'e2',
        title: 'Census 1860',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '1860',
        display_date: '1860',
        time_min: 1860,
        time_max: 1860,
        year: 1860,
        place_id: null,
        summary: '',
        participants: [{ person_id: pEventOnly.id, role: 'subject' }],
        sources: [],
      },
      {
        id: 'e3',
        title: 'Undated',
        scope: 'family',
        event_kind: 'point_event',
        edtf_date: '',
        display_date: '',
        time_min: null,
        time_max: null,
        year: null,
        place_id: null,
        summary: '',
        participants: [{ person_id: pCompletelyUndated.id, role: 'subject' }],
        sources: [],
      },
    ];

    const years = buildChronologicalSortYears(
      [
        pSpouseKnown,
        pSpouseUndated,
        pParentKnown,
        pChildOfParent,
        pParentOfChild,
        pChildKnown,
        pEventOnly,
        pDeathYear,
        pDeathEdtf,
        pCompletelyUndated,
      ],
      kinship,
      events
    );
    expect(years.get(pSpouseUndated.id)).toBe(1820);
    expect(years.get(pChildOfParent.id)).toBe(1818);
    expect(years.get(pParentOfChild.id)).toBe(1852);
    expect(years.get(pEventOnly.id)).toBe(1860);
    expect(years.get(pDeathYear.id)).toBe(1800);
    expect(years.get(pDeathEdtf.id)).toBe(1805);
    expect(years.get(pCompletelyUndated.id)).toBe(9999);

    // Empty people
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    // All centuries (1300s default, 1400s, 1500s, 1600s, 1700s, 1800s, 1900s, 2000s, plus >=3 undated people)
    const centuryPeople: Person[] = [];
    for (const baseYear of [1350, 1450, 1550, 1650, 1750, 1850, 1950, 2005]) {
      for (let i = 0; i < 3; i += 1) {
        centuryPeople.push(
          makePerson(`p_${baseYear}_${i}`, {
            full_name: `Relative ${baseYear}-${i}`,
            birth_year: baseYear + i,
            birth_edtf: `${baseYear + i}`,
          })
        );
      }
    }
    for (let i = 0; i < 3; i += 1) {
      centuryPeople.push(makePerson(`p_undated_${i}`, { full_name: `Undated ${i}` }));
    }
    const chapters = buildChronologicalChapters(centuryPeople, [], []);
    expect(chapters.some((c) => c.title.includes('14th-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Fifteenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Sixteenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Seventeenth-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Twenty-First-Century'))).toBe(true);
    expect(chapters.some((c) => c.title.includes('Additional Documented Relatives'))).toBe(true);

    // Single undated person chapter
    const singleUndated = buildChronologicalChapters([makePerson('only_one')], [], []);
    expect(singleUndated[0]?.title).toBe('Documented Family Chronicle');
    expect(singleUndated[0]?.subtitle).toBe('Chronological biographical dossiers and archival records');

    // Tiny head (<3) and tiny tail (<3) buckets merge into adjacent middle bucket
    const edgeBuckets = buildChronologicalChapters(
      [
        makePerson('head_1', { birth_year: 1680, birth_edtf: '1680' }),
        makePerson('mid_1', { birth_year: 1720, birth_edtf: '1720' }),
        makePerson('mid_2', { birth_year: 1730, birth_edtf: '1730' }),
        makePerson('mid_3', { birth_year: 1740, birth_edtf: '1740' }),
        makePerson('tail_1', { birth_year: 1820, birth_edtf: '1820' }),
      ],
      [],
      []
    );
    expect(edgeBuckets).toHaveLength(1);
    expect(edgeBuckets[0]?.people).toHaveLength(5);
  });

  it('covers planArchivalBookVolumes empty, branch filtering, smoothing, spouse-pair nudging, and exhibition gallery tiers', () => {
    const emptyBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 0,
          living_redacted: 0,
          places: 0,
          events: 0,
          residence_spans: 0,
          sources: 0,
          media: 0,
          narratives: 0,
        },
      },
      people: [],
      places: [],
      sources: [],
      events: [],
      kinship: [],
      residence_spans: [],
      place_ancestors: {},
      media: [],
      narratives: [],
    };
    const emptyPlan = planArchivalBookVolumes({ bundle: emptyBundle, siteConfig: BASE_SITE_CONFIG });
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // Build a skewed multi-volume bundle with 24 people, 22 exhibition photos, spouse pairs across cuts, and living people
    const people: Person[] = Array.from({ length: 24 }, (_, i) =>
      makePerson(`p_${i}`, {
        full_name: `Member ${i} Stout`,
        birth_year: 1780 + i * 6,
        birth_edtf: `${1780 + i * 6}`,
        branch: i < 22 ? 'stout' : 'other_branch',
        lineage_group: i < 22 ? 'stout_main' : 'other_group',
        is_living: i === 23,
        primary_place_id: 'plc_1',
      })
    );
    // Make adjacent pairs spouses so multi-volume cuts straddle spouse pairs
    const kinship: ArchiveBundle['kinship'] = [];
    for (let i = 0; i < 20; i += 2) {
      kinship.push({
        from: `p_${i}`,
        to: `p_${i + 1}`,
        relation: 'spouse',
      });
    }
    const sources: SourceRecord[] = Array.from({ length: 12 }, (_, i) => ({
      id: `src_${i}`,
      citation: `Archival source ${i} with extended description.`,
      author: 'Clerk',
      publisher: null,
      source_type: 'census',
      repository: 'County Archives',
      url: null,
      has_primary_source: true,
    }));
    const places: Place[] = [
      {
        id: 'plc_1',
        slug: 'bedford-ma',
        name: 'Bedford',
        full_name: 'Bedford, Massachusetts',
        place_type: 'town',
        parent_id: null,
        lat: 42.49,
        lng: -71.27,
        summary: 'Historic town.',
      },
    ];
    // Skew narrative lengths heavily so smoothing moves cuts in both directions
    const narratives: Narrative[] = people.map((p, i) => ({
      id: `nar_${i}`,
      slug: `nar-${i}`,
      subject_person_id: p.id,
      title: p.full_name,
      body_md:
        i < 4
          ? `# ${p.full_name}\n\n${'Very detailed historical biography paragraph. '.repeat(260)}[^src_0|med_0]`
          : `Short biography for ${p.full_name}[^src_${i % 12}].`,
      person_ids: [p.id],
      place_ids: ['plc_1'],
      event_ids: [],
      source_ids: [`src_${i % 12}`],
    }));
    const media: MediaItem[] = Array.from({ length: 22 }, (_, i) => ({
      id: `med_${i}`,
      kind: 'family_photo',
      caption: `Archival photograph ${i}`,
      file: `/media/photo-${i}.jpg`,
      person_ids: [`p_${i % 20}`],
      place_id: 'plc_1',
      date_edtf: '1890',
      provenance: 'Family Album',
      source_id: `src_${i % 12}`,
    }));

    const skewedBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 1,
          places: places.length,
          events: 0,
          residence_spans: 0,
          sources: sources.length,
          media: media.length,
          narratives: narratives.length,
        },
      },
      people,
      places,
      sources,
      events: [],
      kinship,
      residence_spans: [],
      place_ancestors: {},
      media,
      narratives,
    };

    // Tight maxVolumePages forces multi-volume splitting, smoothing, and spouse-pair nudging
    const multiPlan = planArchivalBookVolumes({
      bundle: skewedBundle,
      siteConfig: BASE_SITE_CONFIG,
      options: {
        trimPreset: 'small-9x7-landscape',
        branchId: 'stout',
        edition: 'public',
        includeLiving: false,
      },
      targetVolumePages: 34,
      maxVolumePages: 42,
    });
    expect(multiPlan.isMultiVolume).toBe(true);
    expect(multiPlan.totalVolumes).toBeGreaterThanOrEqual(2);
    expect(multiPlan.totalPeopleCount).toBe(22);

    // Medium exhibition count (8..19) on trade-6x9 narrow portrait trim
    const midMediaPlan = planArchivalBookVolumes({
      bundle: { ...skewedBundle, media: media.slice(0, 12) },
      siteConfig: BASE_SITE_CONFIG,
      options: { trimPreset: 'trade-6x9' },
      targetVolumePages: 40,
      maxVolumePages: 48,
    });
    expect(midMediaPlan.totalVolumes).toBeGreaterThanOrEqual(1);

    // filterBundleForBookVolume & buildVolumeMetricsContext edge branches:
    // subject_person_id, person_ids, body_md with inline citations & subheads, place_ancestors, event_id media, proof/portrait/non-renderable media kinds
    const richBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-01-01T00:00:00Z',
        counts: {
          people: 2,
          living_redacted: 0,
          places: 2,
          events: 1,
          residence_spans: 0,
          sources: 2,
          media: 4,
          narratives: 2,
        },
      },
      people: [
        makePerson('p_rich_1', {
          birth_year: 1840,
          birth_edtf: '1840',
          event_count: 9,
          primary_place_id: 'plc_child',
        }),
        makePerson('p_rich_2', { birth_year: 1842, birth_edtf: '1842', event_count: 2 }),
      ],
      places: [
        {
          id: 'plc_child',
          slug: 'child',
          name: 'Child',
          full_name: 'Child, Parent',
          place_type: 'town',
          parent_id: 'plc_parent',
          lat: 42.5,
          lng: -71.3,
          summary: '',
        },
        {
          id: 'plc_parent',
          slug: 'parent',
          name: 'Parent',
          full_name: 'Parent County',
          place_type: 'county',
          parent_id: null,
          lat: 42.5,
          lng: -71.3,
          summary: '',
        },
      ],
      sources: [
        {
          id: 'src_obj_1',
          citation: 'Deed Book 1',
          author: 'Clerk',
          publisher: 'County',
          repository: 'Hall',
          source_type: 'deed',
          url: null,
          has_primary_source: true,
        },
        {
          id: 'src_obj_2',
          citation: 'Probate 2',
          author: null,
          publisher: null,
          repository: null,
          source_type: 'probate',
          url: null,
          has_primary_source: true,
        },
      ],
      events: [
        {
          id: 'evt_rich',
          title: 'Land purchase',
          scope: 'family',
          event_kind: 'point_event',
          edtf_date: '1870',
          display_date: '1870',
          time_min: 1870,
          time_max: 1870,
          year: 1870,
          place_id: 'plc_child',
          place_ancestors: ['plc_parent'],
          summary: 'Purchased land',
          participants: [{ person_id: 'p_rich_1', role: 'subject' }],
          sources: [
            { source_id: 'src_obj_1', confidence: 'high' },
            { source_id: 'src_obj_2', confidence: 'high' },
          ],
        },
      ],
      kinship: [],
      residence_spans: [],
      place_ancestors: { plc_child: ['plc_parent'] },
      media: [
        {
          id: 'med_scan',
          caption: 'Census scan',
          file: '/media/scan.jpg',
          kind: 'record_scan',
          person_ids: [],
          event_id: 'evt_rich',
          source_id: 'src_obj_1',
        },
        {
          id: 'med_port_1',
          caption: 'Primary',
          file: '/media/p1.jpg',
          kind: 'portrait',
          person_ids: ['p_rich_1'],
          source_id: 'src_obj_2',
        },
        {
          id: 'med_port_2',
          caption: 'Secondary',
          file: '/media/p2.jpg',
          kind: 'portrait',
          person_ids: ['p_rich_1'],
        },
        {
          id: 'med_bad',
          caption: 'Unrenderable',
          file: '',
          kind: 'family_photo',
          person_ids: ['p_rich_1'],
        },
      ],
      narratives: [
        {
          id: 'nar_rich',
          slug: 'nar-rich',
          subject_person_id: 'p_rich_1',
          person_ids: ['p_rich_2'],
          place_ids: ['plc_parent'],
          event_ids: [],
          title: 'Biography',
          body_md:
            '## Early Years\n\nLived in Child[^src_obj_1|med_scan] with `per_rich_1` and [link](https://example.com).',
          source_ids: ['src_obj_2'],
        },
        {
          id: 'nar_empty',
          slug: 'nar-empty',
          subject_person_id: 'p_rich_2',
          person_ids: [],
          place_ids: [],
          event_ids: [],
          source_ids: [],
          title: 'Empty',
          body_md: '',
        },
      ],
    };

    const scoped = filterBundleForBookVolume(richBundle, ['p_rich_1']);
    expect(scoped.people.map((p) => p.id)).toEqual(['p_rich_1']);
    expect(scoped.places.map((p) => p.id)).toContain('plc_parent');
    expect((scoped.media ?? []).map((m) => m.id)).toContain('med_scan');
    const rescoped = filterBundleForBookVolume(scoped, ['p_rich_1']);
    expect(rescoped.ancestralContext?.people).toHaveLength(2);

    const richPlan = planArchivalBookVolumes({
      bundle: richBundle,
      siteConfig: BASE_SITE_CONFIG,
      options: { trimPreset: 'a4-landscape' },
    });
    expect(richPlan.totalPeopleCount).toBe(2);
  });

  it('covers bookBackMatter splitArchivalPlateCaption, packPhotoPlateChunks, and paginateGazetteerByRowHeight branches', () => {
    // splitArchivalPlateCaption across all separator tiers and fallbacks
    expect(splitArchivalPlateCaption('')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('Short title')).toEqual({ title: 'Short title', context: '' });
    expect(
      splitArchivalPlateCaption(
        'Homestead of Arthur Stout in Bedford — Photographed from the east pasture during late summer harvest season in 1898.'
      ).title
    ).toContain('Bedford');
    expect(
      splitArchivalPlateCaption(
        'Homestead of Arthur Stout in Bedford; preserved in the Middlesex County Historical Society archival vault.'
      ).title
    ).toContain('Bedford');
    expect(
      splitArchivalPlateCaption(
        'Homestead of Arthur Stout in Bedford. Photographed from the east pasture during late summer harvest season.'
      ).title
    ).toContain('Bedford');
    expect(
      splitArchivalPlateCaption(
        'Homestead of Arthur Stout in Bedford, Middlesex County, Massachusetts, photographed at dawn in 1898 without a period'
      ).context
    ).toContain('photographed');
    expect(splitArchivalPlateCaption('Z'.repeat(120)).title).toBe('Z'.repeat(88));

    // packPhotoPlateChunks across empty, quarto-8.5x11 (tall), trade-6x9 (narrow), small-9x7-landscape (compact), a4-landscape
    const makeGeom = (trimPreset: 'quarto-8.5x11' | 'trade-6x9' | 'small-9x7-landscape' | 'a4-landscape') =>
      computeInteriorGeometry({
        trimPreset,
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        interiorPageCount: 120,
      });
    const quartoGeom = makeGeom('quarto-8.5x11');
    const tradeGeom = makeGeom('trade-6x9');
    const compactGeom = makeGeom('small-9x7-landscape');
    const a4Geom = makeGeom('a4-landscape');
    expect(packPhotoPlateChunks([], quartoGeom)).toEqual([]);

    const samplePlates = [
      {
        id: 'pl1',
        caption:
          'Arthur Stout Homestead: Original silver gelatin print taken in Bedford County during the autumn of 1898.',
        date_edtf: '1898',
        provenance: 'Family Collection',
      },
      {
        id: 'pl2',
        caption: 'Short Portrait',
        date_edtf: null,
        provenance: null,
      },
      {
        id: 'pl3',
        caption:
          'Extended Group Portrait: Standing in front of the old stone barn with neighbors and cousins on reunion day.',
        date_edtf: '1904',
        provenance: 'Town Archives',
      },
    ];
    for (const geom of [quartoGeom, tradeGeom, compactGeom, a4Geom]) {
      const chunks = packPhotoPlateChunks(samplePlates, geom, { firstPageIsSectionOpener: true });
      expect(chunks.length).toBeGreaterThanOrEqual(1);
    }

    // paginateGazetteerByRowHeight: empty, single-page fast path, multi-page DP with Set/function/undefined hasThumbnail & compact height
    expect(paginateGazetteerByRowHeight([], quartoGeom)).toEqual([]);
    const makePlace = (i: number): Place => ({
      id: `plc_g_${i}`,
      slug: `place-${i}`,
      name: `Town ${i}`,
      full_name: `Town ${i}, County ${i % 3}, Massachusetts`,
      place_type: 'town',
      parent_id: null,
      lat: 42.5 + i * 0.01,
      lng: -71.3 - i * 0.01,
      summary: `Historical farming settlement established in ${1750 + i} along the river valley.`,
    });
    const twoPlaces = [makePlace(1), makePlace(2)];
    const fastPath = paginateGazetteerByRowHeight(twoPlaces, quartoGeom);
    expect(fastPath).toHaveLength(1);

    const manyPlaces = Array.from({ length: 17 }, (_, i) => makePlace(i + 1));
    const pagedSet = paginateGazetteerByRowHeight(manyPlaces, compactGeom, {
      hasThumbnail: new Set(manyPlaces.map((p) => p.id)),
      getRefsLabel: (p) => `Refs for ${p.name}`,
    });
    expect(pagedSet.length).toBeGreaterThanOrEqual(2);
    const pagedFn = paginateGazetteerByRowHeight(manyPlaces, tradeGeom, {
      hasThumbnail: () => true,
    });
    expect(pagedFn.length).toBeGreaterThanOrEqual(2);
  });

  it('covers estimateWrappedLines, splitArchivalPlateCaption priorities, and paginateScholarlyEndnotes splitting', () => {
    expect(estimateWrappedLines('', 40)).toBe(0);
    expect(
      estimateWrappedLines(
        'https://archive.example.org/records/ark:/12345/very-long-identifier-token-without-spaces',
        20
      )
    ).toBeGreaterThan(3);
    expect(
      estimateWrappedLines(
        'See https://archive.example.org/records/ark:/12345/very-long-identifier-token-without-spaces for details',
        20
      )
    ).toBeGreaterThan(4);

    // splitArchivalPlateCaption across all delimiter tiers and punctuation-free fallback
    expect(splitArchivalPlateCaption('')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('Short Title')).toEqual({ title: 'Short Title', context: '' });
    expect(
      splitArchivalPlateCaption(
        'Arthur Stout Farmstead — Photographic plate made in Bedford County during the harvest of 1898 showing the barn and orchard.'
      ).context
    ).toContain('Photographic plate');
    expect(
      splitArchivalPlateCaption(
        'Arthur Stout Farmstead in Bedford; photographic plate made during the harvest of 1898 showing the old stone barn and orchard.'
      ).context
    ).toContain('photographic plate');
    expect(
      splitArchivalPlateCaption(
        'Arthur Stout Farmstead (Dr. J. Smith collection). Photographic plate made during the harvest of 1898 showing the old stone barn.'
      ).context
    ).toContain('Photographic plate');
    expect(
      splitArchivalPlateCaption(
        'Arthur Stout Farmstead in Bedford County, photographic plate made during the harvest of 1898 showing the old stone barn and orchard'
      ).context
    ).toContain('photographic plate');
    expect(
      splitArchivalPlateCaption(
        'Arthur Stout Farmstead in Bedford County Massachusetts photographic plate made during the harvest of 1898 showing the old stone barn'
      ).context.length
    ).toBeGreaterThan(10);

    const compactGeom = computeInteriorGeometry({
      trimPreset: 'small-9x7-landscape',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      interiorPageCount: 120,
    });
    const tradeGeom = computeInteriorGeometry({
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      interiorPageCount: 120,
    });

    // Empty items
    expect(paginateScholarlyEndnotes([], compactGeom).pages).toEqual([]);

    // SourceRecord items (default formatter) + mega-citation triggering HTML split across pages
    const megaClause = Array.from(
      { length: 28 },
      (_, idx) =>
        `<em>Archival Ledger Vol. ${idx + 1}</em>, Bedford County Clerk (folio ${idx + 10}; see Dr. A. Smith notes), microfilm reel ${idx + 100}.`
    ).join(' ');
    const sources: SourceRecord[] = [
      {
        id: 'src_mega',
        citation: megaClause,
        author: 'County Clerk',
        publisher: 'Bedford Press',
        repository: 'Middlesex Archives',
        source_type: 'vital',
        url: null,
        has_primary_source: true,
      },
      ...Array.from(
        { length: 18 },
        (_, i): SourceRecord => ({
          id: `src_${i}`,
          citation: `1900 U.S. Federal Census, Bedford Township, Middlesex County, Massachusetts, sheet ${i + 1}, dwelling ${i + 10}, family ${i + 12}; NARA microfilm publication T623, roll 654, digital image accessed via archive repository.`,
          author: null,
          publisher: null,
          repository: 'National Archives',
          source_type: 'census',
          url: null,
          has_primary_source: true,
        })
      ),
    ];

    const resCompact = paginateScholarlyEndnotes(sources, compactGeom);
    expect(resCompact.pages.length).toBeGreaterThanOrEqual(2);
    expect(resCompact.pages.some((p) => p.segments.some((s) => s.isContinuation))).toBe(true);

    // Custom non-SourceRecord items with HTML inline tags and word-only mega citation
    const wordOnlyLabel = `WordOnly ${Array.from({ length: 180 }, (_, i) => `token${i}`).join(' ')}`;
    const customItems = [
      { html: wordOnlyLabel, text: wordOnlyLabel },
      {
        html: 'Plain short note with <em>emphasis</em> and <br/> break.',
        text: 'Plain short note with emphasis and  break.',
      },
    ];
    const resTrade = paginateScholarlyEndnotes(customItems, tradeGeom, (item) => ({
      html: item.html,
      text: item.text,
    }));
    expect(resTrade.pages.length).toBeGreaterThanOrEqual(1);
  });
});

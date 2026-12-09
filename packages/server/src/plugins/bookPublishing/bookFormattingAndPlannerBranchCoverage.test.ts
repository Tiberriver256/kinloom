import type {
  ArchiveBundle,
  ArchiveEvent,
  KinloomSiteConfig,
  KinshipEdge,
  Person,
  Place,
} from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  estimateWrappedLines,
  measureGazetteerGridHeightPt,
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
  resolveIndexCollationKey,
  splitArchivalPlateCaption,
  splitCitationHtmlAtClauseBoundary,
} from './bookBackMatter.js';
import { buildAhnentafelPedigreeCharts } from './bookDataModel.js';
import {
  bindNonBreakingJoins,
  compressPageRanges,
  formatArchivalDate,
  formatInlineProofCaption,
  formatLongProseDate,
  formatUniquePlateMeta,
  renderMarkdownBlocksWithProofs,
  splitPlateTitleAndContext,
  typographize,
} from './bookFormatting.js';
import { packPedigreeChartsIntoPlates, renderAhnentafelPedigreePlateSvg } from './bookPedigreeLayout.js';
import { formatBranchLegendLabel, renderBookMigrationAtlasSvg } from './bookPlates.js';
import { computeInteriorGeometry } from './geometry.js';
import type { RedactedBookArchive } from './privacyGate.js';
import {
  buildChronologicalChapters,
  buildChronologicalSortYears,
  doesPersonMatchLineageSection,
  planArchivalBookVolumes,
  sortPeopleOldestToYoungest,
} from './volumePlanner.js';

function makePerson(
  overrides: Partial<Person> & {
    id: string;
    full_name: string;
    sources?: unknown;
    tags?: unknown;
    primary_place_id?: string | null | undefined;
  }
): Person {
  return {
    id: overrides.id,
    full_name: overrides.full_name,
    lineage_group: overrides.lineage_group ?? 'alder',
    branch: overrides.branch,
    birth_year: overrides.birth_year,
    birth_edtf: overrides.birth_edtf,
    death_year: overrides.death_year,
    death_edtf: overrides.death_edtf,
    primary_place_id: overrides.primary_place_id ?? null,
    is_living: overrides.is_living ?? false,
    sources: overrides.sources ?? [],
    tags: overrides.tags ?? [],
  } as unknown as Person;
}

const TEST_SITE_CONFIG = {
  site: { title: 'Alder Archive' },
  lineageSections: [],
} as unknown as KinloomSiteConfig;

describe('bookFormatting branch coverage', () => {
  it('covers bindNonBreakingJoins and typographize edge cases', () => {
    expect(bindNonBreakingJoins('')).toBe('');
    expect(bindNonBreakingJoins('p. 14 and 80 acres and § 3')).toContain('p.\u00A014');
    // Chained NBSPs and >18 char compound release
    const released = bindNonBreakingJoins('LongIdentifierToken\u00A0SecondLongToken\u00A0ThirdToken');
    expect(released).toContain(' ');

    expect(typographize('')).toBe('');
    // DMS coordinates with and without seconds, feet/inches, and dimension pairs
    expect(typographize("Location 42° 52' 14\" N and 85° 51.4' W")).toContain('42° 52\' 14" N');
    expect(typographize('Frame 8\' × 10\' and 4" x 5"')).toContain("8' × 10'");
    expect(typographize('Frame 4" x 5"')).toContain('4" x 5"');
    // Slash compounds: short (<12), numeric, URI-protected, and long word compound
    expect(
      typographize('a/b 12/34/567890 https://archive.example.com/a/b/c GrandRapids/Hudsonville')
    ).toContain('GrandRapids/\u200BHudsonville');
  });

  it('covers formatArchivalDate and formatLongProseDate edge cases', () => {
    expect(formatArchivalDate('')).toBe('');
    expect(formatArchivalDate(null)).toBe('');
    expect(formatArchivalDate('1850/1860')).toBe('1850–1860');
    expect(formatArchivalDate('../1860')).toBe('Before 1860');
    expect(formatArchivalDate('1850/..')).toBe('After 1850');
    expect(formatArchivalDate('1850-05-12~?')).toContain('12 May 1850');
    expect(formatArchivalDate('1850-05?')).toBe('May 1850 (uncertain)');
    expect(formatArchivalDate('1850?')).toBe('1850?');
    expect(formatArchivalDate('1850-13-45')).toBe('1850–13-45');
    expect(formatArchivalDate('1850-13')).toBe('1850–13');
    expect(formatArchivalDate('circa Spring')).toBe('circa Spring');
    expect(formatArchivalDate('/1860')).toBe('/1860');

    expect(formatLongProseDate('2026-04-09T12:00:00Z')).toBe('April 9, 2026');
    expect(formatLongProseDate('not-a-date')).toBe('not-a-date');
    expect(formatLongProseDate('2026-13-01')).toBe('2026-13-01');
  });

  it('covers splitPlateTitleAndContext across all clause separators and fallbacks', () => {
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Short archival title')).toEqual({
      title: 'Short archival title',
      context: '',
    });

    // Colon separator (and unbalanced parens skip before valid separator)
    const colonSplit = splitPlateTitleAndContext(
      'Alder Homestead Ledger (Box 4: Folded): Original township plat map and survey notes from the county archive',
      60
    );
    expect(colonSplit.title).toBe('Alder Homestead Ledger (Box 4: Folded)');
    expect(colonSplit.context).toContain('Original township plat map');

    // Em-dash separator
    const dashSplit = splitPlateTitleAndContext(
      'Sidney Jones Portrait in Springfield — Photographed outside the brick courthouse during the autumn term of court',
      60
    );
    expect(dashSplit.title).toBe('Sidney Jones Portrait in Springfield');
    expect(dashSplit.context).toContain('Photographed outside');

    // Semicolon separator
    const semiSplit = splitPlateTitleAndContext(
      'Township Assessment Roll for District Four; compiled by the county clerk with handwritten marginal annotations',
      60
    );
    expect(semiSplit.title).toBe('Township Assessment Roll for District Four');
    expect(semiSplit.context).toContain('compiled by the county clerk');

    // Sentence boundary (skipping abbreviation St. and unbalanced parens)
    const sentenceSplit = splitPlateTitleAndContext(
      'St. Clair Parish Register (Vol. 2. Copy). Recorded births and marriages for the river valley families in autumn',
      55
    );
    expect(sentenceSplit.title).toBe('St. Clair Parish Register (Vol.\u00A02. Copy)');
    expect(sentenceSplit.context).toContain('Recorded births');

    // Comma separator with unbalanced parens skipped
    const commaSplit = splitPlateTitleAndContext(
      'Riverbend General Store Ledger, Oakridge County (Sheet 1, Copy), showing dry goods purchases across three winters',
      68
    );
    expect(commaSplit.title).toContain('Riverbend General Store Ledger');
    expect(commaSplit.context.length).toBeGreaterThan(0);

    // Space fallback with trailing punctuation stripped
    const spaceFallback = splitPlateTitleAndContext(
      'Unpunctuated archival ledger photograph showing forty handwritten family entries without any clause break markers at all',
      45
    );
    expect(spaceFallback.title.length).toBeLessThanOrEqual(45);
    expect(spaceFallback.context.length).toBeGreaterThan(0);

    // Hard character cut fallback when no spaces exist
    const hardCut = splitPlateTitleAndContext('A'.repeat(120), 40);
    expect(hardCut.title).toBe('A'.repeat(40));
    expect(hardCut.context).toBe('A'.repeat(80));
  });

  it('covers formatUniquePlateMeta, compressPageRanges, formatInlineProofCaption, and renderMarkdownBlocksWithProofs', () => {
    expect(
      formatUniquePlateMeta(
        'Portrait of Sidney Jones by Mathew Brady in the 1860s',
        '1864-02-09',
        'Mathew Brady, Find a Grave Memorial 12345, Brady Studio, Washington'
      )
    ).toBe('Find a Grave Memorial 12345');

    expect(
      formatUniquePlateMeta(
        'Portrait of Alex Garcia',
        '1890',
        'Find a Grave Memorial 99999, Oakridge Studio, Ohio'
      )
    ).toContain('Oakridge Studio');

    expect(compressPageRanges([])).toBe('');
    expect(compressPageRanges([10, 51, 52, 53], new Set([10]), true)).toContain(
      '<strong class="idx-principal">10</strong>'
    );

    expect(formatInlineProofCaption('   ')).toBe('');
    expect(formatInlineProofCaption('Short proof note.')).toBe('Short proof note.');
    // Sentence boundary respecting parentheses
    const parenCaption = formatInlineProofCaption(
      'First archival record (see Vol. 2. Note inside parens) describes the farm. Second sentence explains the transfer of eighty acres to the younger branch of the Alder family in great detail across several county deeds.',
      120
    );
    expect(parenCaption.endsWith('.')).toBe(true);
    // Semicolon fallback
    const semiCaption = formatInlineProofCaption(
      'Long archival deed transcription covering the eastern half of section twelve without early periods; recorded in the county courthouse ledger with witness signatures and clerk seal',
      110
    );
    expect(semiCaption.endsWith('.')).toBe(true);
    // <= 130 fallback when maxChars is smaller (softWrapLongArchivalTokens inserts U+200B breaks)
    expect(formatInlineProofCaption('A'.repeat(100), 80).replaceAll('\u200B', '')).toBe(
      `${'A'.repeat(100)}.`
    );
    // Comma truncation and space/hard truncation
    expect(
      formatInlineProofCaption(
        'First clause of a very long unpunctuated deed entry, second clause with additional witness names, third clause with land description and metes and bounds',
        95
      )
    ).toContain('…');
    expect(formatInlineProofCaption('X'.repeat(200), 90)).toContain('…');

    expect(renderMarkdownBlocksWithProofs('')).toEqual([]);
    const blocks = renderMarkdownBlocksWithProofs(
      '# Ignored Title\n\n## Early Life ca. 1850\n\nNarrative with **bold**, *italic*, and proof[^src_1|med_1][^src_1][^src_missing].\n\n> Quoted letter excerpt[^src_2]',
      {
        stripLeadingH1: true,
        dropCapFirst: true,
        resolveFootnote: (id) => (id === 'src_1' ? 1 : id === 'src_2' ? 2 : null),
      }
    );
    expect(blocks.some((b) => b.kind === 'heading' && b.html.includes('no-caps'))).toBe(true);
    expect(blocks.some((b) => b.kind === 'paragraph' && b.proofRefs.length === 3)).toBe(true);
    expect(blocks.some((b) => b.kind === 'blockquote' && b.html.includes('cite-ref'))).toBe(true);
  });
});

describe('volumePlanner and bookBackMatter branch coverage', () => {
  it('covers doesPersonMatchLineageSection across lineageGroups, shared groups, and branchId fallback', () => {
    const sections: KinloomSiteConfig['lineageSections'] = [
      { id: 's1', title: 'Alder East', lineageGroups: ['alder'], branchId: 'east' },
      { id: 's2', title: 'Alder West', lineageGroups: ['alder'], branchId: 'west' },
      { id: 's3', title: 'Branch Only', lineageGroups: [], branchId: 'north' },
    ];
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'alder', branch: 'east' }, sections[0]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'alder', branch: 'west' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'birch', branch: 'east' }, sections[0]!, sections)
    ).toBe(false);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'any', branch: 'north' }, sections[2]!, sections)
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection({ lineage_group: 'any', branch: 'south' }, sections[2]!, sections)
    ).toBe(false);
  });

  it('covers buildChronologicalSortYears, sortPeopleOldestToYoungest, and buildChronologicalChapters', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    const people: Person[] = [
      makePerson({ id: 'p_parent', full_name: 'Sidney Jones', birth_year: 1740 }),
      makePerson({ id: 'p_from_parent', full_name: 'Alex Garcia' }),
      makePerson({ id: 'p_child', full_name: 'Zhang Wei', birth_edtf: '1820-03-01' }),
      makePerson({ id: 'p_from_child', full_name: 'Pat Morgan' }),
      makePerson({ id: 'p_from_event', full_name: 'Sam Rivera' }),
      makePerson({ id: 'p_from_death', full_name: 'Lee Taylor', death_year: 1920 }),
      makePerson({ id: 'p_from_death_edtf', full_name: 'Kim Brooks', death_edtf: '1950-06' }),
      makePerson({ id: 'p_undated', full_name: 'Robin Quinn' }),
      makePerson({ id: 'p_spouse', full_name: 'Casey Jordan' }),
    ];

    const kinship: ArchiveBundle['kinship'] = [
      { from: 'p_parent', to: 'p_from_parent', relation: 'parent' },
      { from: 'p_from_child', to: 'p_child', relation: 'parent' },
      { from: 'p_parent', to: 'p_spouse', relation: 'spouse' },
    ];
    const events: ArchiveBundle['events'] = [
      {
        id: 'evt_1',
        title: 'Census',
        type: 'census',
        year: 1850,
        participants: [{ person_id: 'p_from_event', role: 'subject' }],
      } as unknown as ArchiveBundle['events'][number],
      {
        id: 'evt_2',
        title: 'Earlier Deed',
        type: 'land',
        edtf_date: '1842-05',
        participants: [{ person_id: 'p_from_event', role: 'subject' }],
      } as unknown as ArchiveBundle['events'][number],
      {
        id: 'evt_3',
        title: 'Undated Note',
        type: 'other',
        participants: [{ person_id: 'p_undated', role: 'subject' }],
      } as unknown as ArchiveBundle['events'][number],
    ];

    const years = buildChronologicalSortYears(people, kinship, events);
    expect(years.get('p_parent')).toBe(1740);
    expect(years.get('p_spouse')).toBe(1740);
    expect(years.get('p_from_parent')).toBe(1768);
    expect(years.get('p_from_child')).toBe(1792);
    expect(years.get('p_from_event')).toBe(1842);
    expect(years.get('p_from_death')).toBe(1865);
    expect(years.get('p_from_death_edtf')).toBe(1895);
    expect(years.get('p_undated')).toBe(9999);

    const { sorted } = sortPeopleOldestToYoungest(people, kinship, events);
    expect(sorted[0]?.id).toBe('p_spouse');
    expect(sorted[1]?.id).toBe('p_parent');

    // Multi-century chapters including tiny head/tail merge and 15th..21st + 14th century ordinals
    const centuryPeople: Person[] = [
      makePerson({ id: 'c14_1', full_name: 'A1', birth_year: 1350 }),
      makePerson({ id: 'c15_1', full_name: 'B1', birth_year: 1450 }),
      makePerson({ id: 'c15_2', full_name: 'B2', birth_year: 1460 }),
      makePerson({ id: 'c15_3', full_name: 'B3', birth_year: 1470 }),
      makePerson({ id: 'c16_1', full_name: 'C1', birth_year: 1550 }),
      makePerson({ id: 'c16_2', full_name: 'C2', birth_year: 1560 }),
      makePerson({ id: 'c16_3', full_name: 'C3', birth_year: 1570 }),
      makePerson({ id: 'c17_1', full_name: 'D1', birth_year: 1650 }),
      makePerson({ id: 'c17_2', full_name: 'D2', birth_year: 1660 }),
      makePerson({ id: 'c17_3', full_name: 'D3', birth_year: 1670 }),
      makePerson({ id: 'c18_1', full_name: 'E1', birth_year: 1750 }),
      makePerson({ id: 'c18_2', full_name: 'E2', birth_year: 1760 }),
      makePerson({ id: 'c18_3', full_name: 'E3', birth_year: 1770 }),
      makePerson({ id: 'c19_1', full_name: 'F1', birth_year: 1850 }),
      makePerson({ id: 'c19_2', full_name: 'F2', birth_year: 1860 }),
      makePerson({ id: 'c19_3', full_name: 'F3', birth_year: 1870 }),
      makePerson({ id: 'c20_1', full_name: 'G1', birth_year: 1950 }),
      makePerson({ id: 'c20_2', full_name: 'G2', birth_year: 1960 }),
      makePerson({ id: 'c20_3', full_name: 'G3', birth_year: 1970 }),
      makePerson({ id: 'c21_1', full_name: 'H1', birth_year: 2005 }),
      makePerson({ id: 'c21_2', full_name: 'H2', birth_year: 2010 }),
      makePerson({ id: 'c21_3', full_name: 'H3', birth_year: 2015 }),
      makePerson({ id: 'u_1', full_name: 'Undated Tail' }),
    ];
    const chapters = buildChronologicalChapters(centuryPeople, [], []);
    expect(chapters.length).toBeGreaterThanOrEqual(5);

    // Single undated person exercises fallback title & subtitle
    const undatedOnly = buildChronologicalChapters(
      [makePerson({ id: 'solo', full_name: 'Solo Undated' })],
      [],
      []
    );
    expect(undatedOnly[0]?.title).toBe('Documented Family Chronicle');
  });

  it('covers estimateWrappedLines and splitArchivalPlateCaption edge cases', () => {
    expect(estimateWrappedLines('   ', 20)).toBe(0);
    expect(estimateWrappedLines('A'.repeat(35), 10)).toBe(4);
    expect(estimateWrappedLines(`intro ${'B'.repeat(25)} end`, 10)).toBeGreaterThanOrEqual(4);

    expect(splitArchivalPlateCaption('', '')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('', 'Fallback Title')).toEqual({
      title: 'Fallback Title',
      context: '',
    });
    expect(
      splitArchivalPlateCaption(
        'Alder Family Homestead in Oakridge County — Photographed from the southern pasture fence during the autumn harvest of 1889'
      ).title
    ).toBe('Alder Family Homestead in Oakridge County');
    expect(
      splitArchivalPlateCaption(
        'Alder Family Homestead in Oakridge County; photographed from the southern pasture fence during the autumn harvest of 1889'
      ).title
    ).toBe('Alder Family Homestead in Oakridge County');
    expect(
      splitArchivalPlateCaption(
        'St. Clair County Courthouse Ledger (Vol. 2. Copy). Recorded deeds and plats for the river valley township families across three decades'
      ).title
    ).toBe('St. Clair County Courthouse Ledger (Vol.\u00A02. Copy)');
    expect(
      splitArchivalPlateCaption(
        'Riverbend General Store Ledger, Oakridge County, Ohio, showing dry goods purchases and handwritten account balances for local farms'
      ).context.length
    ).toBeGreaterThan(0);
    expect(
      splitArchivalPlateCaption(
        'Unpunctuated archival ledger photograph showing forty handwritten family entries without any clause break markers at all in the whole caption'
      ).context.length
    ).toBeGreaterThan(0);
    expect(splitArchivalPlateCaption('Z'.repeat(120)).title).toBe('Z'.repeat(88));
  });

  it('covers planArchivalBookVolumes across empty, branch-filtered, single-volume, and multi-volume smoothed/spouse-nudged splits', () => {
    const emptyBundle = {
      meta: { version: '1', generated_at: '2026-01-01T00:00:00Z' },
      people: [makePerson({ id: 'living_1', full_name: 'Living Person', is_living: true, branch: 'east' })],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
    } as unknown as ArchiveBundle;

    const emptyPlan = planArchivalBookVolumes({
      bundle: emptyBundle,
      siteConfig: TEST_SITE_CONFIG,
      options: { edition: 'public' },
    });
    expect(emptyPlan.volumes).toEqual([]);

    const branchFiltered = planArchivalBookVolumes({
      bundle: emptyBundle,
      siteConfig: TEST_SITE_CONFIG,
      options: { edition: 'public', branchId: 'east' },
    });
    expect(branchFiltered.totalPeopleCount).toBe(0);

    const privateBranch = planArchivalBookVolumes({
      bundle: emptyBundle,
      siteConfig: TEST_SITE_CONFIG,
      options: { edition: 'private', includeLiving: true, branchId: 'east' },
    });
    expect(privateBranch.totalPeopleCount).toBe(1);

    // Build a multi-volume synthetic archive with heavy asymmetric prose, >7 prose-free events,
    // mixed media kinds, mixed source reference shapes, and spouses straddling cut boundaries
    const multiPeople: Person[] = [];
    const multiEvents: ArchiveBundle['events'][number][] = [];
    const multiMedia: NonNullable<ArchiveBundle['media']>[number][] = [];
    const multiNarratives: NonNullable<ArchiveBundle['narratives']>[number][] = [];
    const multiSources: ArchiveBundle['sources'][number][] = [];
    const multiKinship: ArchiveBundle['kinship'][number][] = [];

    for (let i = 0; i < 18; i += 1) {
      const pid = `per_${i}`;
      const sid = `src_${i}`;
      multiSources.push({
        id: sid,
        title: `County Ledger ${i}`,
        citation: `County Courthouse, Ledger ${i}, pp. 1-${i + 10}, archived in Oakridge County.`,
        classification: 'original',
      } as unknown as ArchiveBundle['sources'][number]);

      const heavyProse = i < 6;
      multiPeople.push(
        makePerson({
          id: pid,
          full_name: `Alder Relative ${String(i).padStart(2, '0')}`,
          birth_year: 1780 + i * 8,
          branch: 'main',
          sources:
            i % 3 === 0
              ? [sid]
              : i % 3 === 1
                ? ([{ source_id: sid }] as unknown as string[])
                : ([{ id: sid }] as unknown as string[]),
        })
      );

      if (heavyProse) {
        multiNarratives.push({
          id: `nar_${i}`,
          person_id: pid,
          body_md: `## Early Years\n\n${'Detailed archival biography prose sentence. '.repeat(140)}\n\n## Later Years\n\n${'Additional documented county records. '.repeat(120)}`,
        } as unknown as NonNullable<ArchiveBundle['narratives']>[number]);
      } else if (i === 7) {
        // >7 events with 0 prose
        for (let e = 0; e < 9; e += 1) {
          multiEvents.push({
            id: `evt_${i}_${e}`,
            title: `Event ${e}`,
            type: 'residence',
            year: 1840 + e,
            place_id: `pla_${e % 3}`,
            sources: [sid],
            participants: [{ person_id: pid, role: 'subject' }],
          } as unknown as ArchiveBundle['events'][number]);
        }
      }

      // Mix of renderable and non-renderable media kinds
      multiMedia.push(
        {
          id: `med_doc_${i}`,
          kind: 'record_scan',
          file: `/media/doc_${i}.jpg`,
          caption: `Document ${i}`,
          person_ids: [pid],
        } as unknown as NonNullable<ArchiveBundle['media']>[number],
        {
          id: `med_port_${i}`,
          kind: 'portrait',
          file: `/media/port_${i}.jpg`,
          caption: `Portrait ${i}`,
          person_ids: [pid],
        } as unknown as NonNullable<ArchiveBundle['media']>[number],
        {
          id: `med_exh_${i}`,
          kind: 'photo',
          file: `/media/photo_${i}.jpg`,
          caption: `Photo ${i}`,
          person_ids: [pid],
        } as unknown as NonNullable<ArchiveBundle['media']>[number],
        {
          id: `med_pdf_${i}`,
          kind: 'document_scan',
          file: `/media/raw_${i}.pdf`,
          caption: `Non-image PDF ${i}`,
          person_ids: [pid],
        } as unknown as NonNullable<ArchiveBundle['media']>[number]
      );

      // Pair adjacent people as spouses so volume cuts encounter spouse pairs
      if (i % 2 === 1) {
        multiKinship.push({ from: `per_${i - 1}`, to: pid, relation: 'spouse' });
      }
    }

    const multiBundle = {
      meta: { version: '1', generated_at: '2026-01-01T00:00:00Z' },
      people: multiPeople,
      events: multiEvents,
      places: [
        { id: 'pla_0', name: 'Oakridge', full_name: 'Oakridge, Ohio' },
        { id: 'pla_1', name: 'Riverbend', full_name: 'Riverbend, Illinois' },
        { id: 'pla_2', name: 'Cedarville', full_name: 'Cedarville, Michigan' },
      ],
      sources: multiSources,
      kinship: multiKinship,
      media: multiMedia,
      narratives: multiNarratives,
    } as unknown as ArchiveBundle;

    const multiPlan = planArchivalBookVolumes({
      bundle: multiBundle,
      siteConfig: TEST_SITE_CONFIG,
      options: { trimPreset: 'trade-6x9', edition: 'public' },
      targetVolumePages: 34,
      maxVolumePages: 42,
    });
    expect(multiPlan.isMultiVolume).toBe(true);
    expect(multiPlan.totalVolumes).toBeGreaterThanOrEqual(2);
    expect(multiPlan.volumes.reduce((sum, v) => sum + v.peopleCount, 0)).toBe(18);

    // Also exercise back-heavy asymmetric prose (triggers rightEst - leftEst > 18 smoothing)
    const backHeavyNarratives = Array.from({ length: 6 }, (_, idx) => ({
      id: `nar_back_${idx}`,
      person_id: `per_${12 + idx}`,
      body_md: `## Later Chronicle\n\n${'Extensive documented family narrative prose paragraph. '.repeat(260)}`,
    })) as unknown as NonNullable<ArchiveBundle['narratives']>[number][];
    const backHeavyPlan = planArchivalBookVolumes({
      bundle: {
        ...multiBundle,
        narratives: backHeavyNarratives,
      } as unknown as ArchiveBundle,
      siteConfig: TEST_SITE_CONFIG,
      options: { trimPreset: 'trade-6x9', edition: 'public' },
      targetVolumePages: 40,
      maxVolumePages: 52,
    });
    expect(backHeavyPlan.isMultiVolume).toBe(true);
  });

  it('covers splitCitationHtmlAtClauseBoundary, paginateScholarlyEndnotes, paginateGazetteerByRowHeight, and resolveIndexCollationKey', () => {
    expect(splitCitationHtmlAtClauseBoundary('', '1. ', 60, 5)).toBeNull();
    const htmlSplit = splitCitationHtmlAtClauseBoundary(
      '<em>Oakridge County Deed Book 4</em>, fol. 12 (see note; kept in vault). Recorded 12 May 1874, verified by county clerk, with witness signatures.',
      '1. ',
      32,
      3,
      1.5
    );
    expect(htmlSplit?.part1Html.length).toBeGreaterThan(0);
    expect(htmlSplit?.part2Html.length).toBeGreaterThan(0);

    const geom = computeInteriorGeometry({
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      interiorPageCount: 120,
    });

    // Default formatter with { citation } object, plain strings, and page-exceeding entries triggering forcedSplit & unbreakable fallback
    const longClause =
      'County Courthouse Probate Packet 412; estate inventory recorded in Oakridge County; witness testimony verified by clerk; land survey attached; '.repeat(
        65
      );
    const endnoteResult = paginateScholarlyEndnotes<unknown>(
      [
        { citation: 'Short citation record.' },
        'Plain string citation entry.',
        { citation: longClause },
        { citation: 'UNBREAKABLETOKEN'.repeat(260) },
      ],
      geom
    );
    expect(endnoteResult.pages.length).toBeGreaterThanOrEqual(2);

    // Gazetteer pagination with enough cards to span multiple pages and exercise orphan donor
    const gazetteerPlaces = Array.from({ length: 19 }, (_, idx) => ({
      id: `pla_gaz_${idx}`,
      name: `Township ${idx + 1}, Oakridge County`,
      full_name: `Township ${idx + 1}, Oakridge County, Ohio`,
      place_type: 'township',
      lat: 41.5,
      lng: -83.2,
      summary: 'Historic settlement along the valley river corridor with documented census and deed records.',
      dates: '1840–1910',
      coords: '41.50° N, 83.20° W',
      peopleCount: 4,
      eventCount: 7,
    }));
    const gazPages = paginateGazetteerByRowHeight(gazetteerPlaces, geom);
    expect(gazPages.length).toBeGreaterThanOrEqual(2);
    expect(measureGazetteerGridHeightPt([], 2)).toBe(0);

    // Index pagination with 0 people and >0 places (place-only index path) and both empty
    expect(paginateIndexSectionsBalanced([], geom).pages).toEqual([]);
    const placeOnlyIndex = paginateIndexSectionsBalanced(
      Array.from({ length: 12 }, (_, idx) => ({
        category: 'place' as const,
        term: `Township ${idx + 1}, Oakridge County`,
        pages: [10 + idx, 20 + idx],
      })),
      geom
    );
    expect(placeOnlyIndex.pages.length).toBeGreaterThanOrEqual(1);

    // Index collation keys across empty, Unknown person, Dutch proclitics, numeric street addresses, ordinals, and symbol fallback
    expect(resolveIndexCollationKey('', 'place').letter).toBe('A');
    expect(resolveIndexCollationKey('Unknown, Maja', 'person').displayTerm).toBe('Maja (1747–1815)');
    expect(resolveIndexCollationKey('UNK, Clara', 'person').displayTerm).toBe('Clara (—)');
    expect(resolveIndexCollationKey('Nystrom, Erik A', 'person').displayTerm).toContain('Nyström');
    expect(resolveIndexCollationKey("'s-Gravenhage", 'place').letter).toBe('G');
    expect(resolveIndexCollationKey('4th Street NW, USA', 'place').letter).toBe('F');
    expect(resolveIndexCollationKey('120 Main Street, Oakridge, United States', 'place').displayTerm).toBe(
      'Oakridge — 120 Main Street'
    );
    expect(resolveIndexCollationKey('420 Oak Avenue', 'place').displayTerm).toBe('Oak Avenue — 420');
    expect(resolveIndexCollationKey('999 Pine Road', 'place').letter).toBe('P');
    expect(resolveIndexCollationKey('***', 'place').letter).toBe('#');
  });

  it('covers buildAhnentafelPedigreeCharts, packPedigreeChartsIntoPlates, and renderAhnentafelPedigreePlateSvg across narrow and wide trims', () => {
    const places: Place[] = [
      {
        id: 'pl_oh',
        name: 'Oakridge Township, Ohio, United States',
        place_type: 'township',
      } as unknown as Place,
      { id: 'pl_il', name: 'Riverbend County, Illinois, USA', place_type: 'county' } as unknown as Place,
      { id: 'pl_se', name: 'Hogkull Parish, Kalmar, Sweden', place_type: 'parish' } as unknown as Place,
      {
        id: 'pl_long',
        name: 'Very Long Historic Settlement Valley Creek Township, Michigan',
        place_type: 'township',
      } as unknown as Place,
    ];

    // Build a 5-generation ancestor tree with long names, unbroken single-word name, spouse cross-refs, and places
    const people: Person[] = [];
    const kinship: KinshipEdge[] = [];
    const events: ArchiveEvent[] = [];

    const makeGenTree = (prefix: string, rootName: string, birthBase: number): void => {
      for (let ahn = 1; ahn <= 23; ahn += 1) {
        const id = `${prefix}_${ahn}`;
        const gen = Math.floor(Math.log2(ahn));
        const name =
          ahn === 1
            ? rootName
            : ahn === 2
              ? 'SupercalifragilisticexpialidociousLongName'
              : ahn === 3
                ? 'Sidney Alexander Montgomery Bartholomew Jones'
                : `${prefix.toUpperCase()} Ancestor Number ${ahn} Middle Surname`;
        people.push(
          makePerson({
            id,
            full_name: name,
            birth_year: birthBase - gen * 27,
            death_year: birthBase - gen * 27 + 68,
            lineage_group: ahn % 2 === 0 ? 'alder' : 'birch',
            branch: ahn % 2 === 0 ? 'east' : 'west',
            primary_place_id: places[ahn % places.length]?.id ?? null,
          })
        );
        if (ahn >= 2) {
          kinship.push({
            from: id,
            to: `${prefix}_${Math.floor(ahn / 2)}`,
            relation: 'parent',
          });
        }
        events.push(
          {
            id: `ev_b_${id}`,
            title: 'Born at parish',
            category: 'birth',
            year: birthBase - gen * 27,
            place_id: places[ahn % places.length]?.id,
            participants: [{ person_id: id, role: 'subject' }],
          } as ArchiveEvent,
          {
            id: `ev_d_${id}`,
            title: 'Buried at cemetery',
            category: 'burial',
            year: birthBase - gen * 27 + 68,
            place_id: places[(ahn + 1) % places.length]?.id,
            participants: [{ person_id: id, role: 'subject' }],
          } as ArchiveEvent
        );
      }
    };

    makeGenTree('a', 'Alex Benjamin Christopher Garcia', 1920);
    makeGenTree('b', 'Zhang Wei Elizabeth Morgan-Taylor', 1922);
    kinship.push({ from: 'a_1', to: 'b_1', relation: 'spouse' });

    const { charts } = buildAhnentafelPedigreeCharts({
      fullPeople: people,
      fullKinship: kinship,
      scopedPeople: people,
      scopedKinship: kinship,
      places,
      events,
      rootPersonId: 'a_1',
    });
    expect(charts.length).toBeGreaterThanOrEqual(2);

    expect(packPedigreeChartsIntoPlates([])).toEqual([]);

    const legend = [
      { id: 'alder', label: 'Alder Eastern Branch (Very Long Parenthetical Description)', color: '#1f4e5f' },
      { id: 'birch', label: 'Birch Western Historical Lineage Extended Label Name', color: '#8a3b2c' },
    ];

    for (const trimPreset of ['trade-6x9', 'quarto-8.5x11', 'us-letter-landscape'] as const) {
      const plates = packPedigreeChartsIntoPlates(charts, { trimPreset });
      expect(plates.length).toBeGreaterThanOrEqual(1);
      for (const plate of plates) {
        const svg = renderAhnentafelPedigreePlateSvg(plate, legend, { trimPreset });
        expect(svg).toContain('<svg');
      }
    }
  });

  it('covers renderBookMigrationAtlasSvg and formatBranchLegendLabel across portrait, trade, compact landscape, sub-municipal filters, and >6/>24 hub ranking', () => {
    expect(formatBranchLegendLabel('Alder Branch (Extended Notes)', 12)).toBe('Alder Branch');
    expect(formatBranchLegendLabel('VeryLongUnbrokenLineageIdentifierWithoutSpaces', 16)).toContain('…');

    const atlasPeople: Person[] = [
      makePerson({ id: 'mp_1', full_name: 'Sidney Jones', birth_year: 1750, death_year: 1825 }),
      makePerson({ id: 'mp_2', full_name: 'Alex Garcia', birth_year: 1810, death_year: 1885 }),
    ];

    const atlasPlaces: Place[] = [
      // Sub-municipal places filtered out by place_type and extensions.site_kind
      {
        id: 'pl_sub1',
        name: 'Oakridge Cemetery',
        place_type: 'cemetery',
        lat: 42.9,
        lng: -85.6,
      } as unknown as Place,
      {
        id: 'pl_sub2',
        name: 'Riverbend Chapel',
        place_type: 'town',
        lat: 42.8,
        lng: -85.5,
        extensions: { site_kind: 'church' },
      } as unknown as Place,
      // 7 European stops (triggers rawInsetStops.length > 6 rankByFreq)
      ...(Array.from({ length: 7 }, (_, i) => ({
        id: `pl_eu_${i}`,
        name: `Parish ${i + 1}, Sweden`,
        place_type: 'parish',
        lat: 56.5 + i * 0.4,
        lng: 13.5 + i * 0.5,
      })) as unknown as Place[]),
      // 6 Lower Michigan stops (triggers useMichiganInset)
      ...(Array.from({ length: 6 }, (_, i) => ({
        id: `pl_mi_${i}`,
        name: `Town ${i + 1}, Michigan`,
        full_name: `Town ${i + 1}, Michigan`,
        place_type: 'town',
        lat: 42.5 + i * 0.35,
        lng: -85.8 + i * 0.35,
      })) as Place[]),
      // 20 additional North American stops (total 26 > 24 triggers rankByFreq on primary)
      ...(Array.from({ length: 20 }, (_, i) => ({
        id: `pl_na_${i}`,
        name: `Settlement ${i + 1}, Ohio`,
        full_name: `Settlement ${i + 1}, Ohio`,
        place_type: 'town',
        lat: 38.0 + (i % 5) * 1.1,
        lng: -98.0 + i * 1.2,
      })) as Place[]),
    ];

    const atlasEvents: ArchiveEvent[] = atlasPlaces.map((pl, idx) => ({
      id: `aev_${idx}`,
      title: `Residence at ${pl.name}`,
      category: 'residence',
      year: 1755 + idx * 4,
      place_id: pl.id,
      participants: [{ person_id: idx % 2 === 0 ? 'mp_1' : 'mp_2', role: 'subject' }],
    })) as ArchiveEvent[];

    const archive = {
      edition: 'public',
      excludedLivingPeopleCount: 0,
      people: atlasPeople,
      events: atlasEvents,
      places: atlasPlaces,
      kinship: [],
      sources: [],
      media: [],
      narratives: [],
    } as unknown as RedactedBookArchive;

    const siteConfig = {
      site: { title: 'Alder Archive' },
      lineageSections: [],
    } as unknown as KinloomSiteConfig;

    for (const trimPreset of [
      'quarto-8.5x11',
      'trade-6x9',
      'us-letter-landscape',
      'small-9x7-landscape',
    ] as const) {
      const res = renderBookMigrationAtlasSvg(archive, atlasPeople, siteConfig, { trimPreset });
      expect(res.svg).toContain('<svg');
    }
  });
});

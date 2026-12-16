import type {
  ArchiveBundle,
  ArchiveEvent,
  KinloomSiteConfig,
  KinshipEdge,
  MediaItem,
  Narrative,
  Person,
  Place,
  SourceRecord,
} from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  type GazetteerPlaceInput,
  type PhotoPlatePackInput,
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
  type AhnentafelSlot,
  type BranchLegendEntry,
  paginateBiographyContinuationPages,
  paginateEndnotesByLineBudget,
  type SelectedInlineProofExhibit,
  simulateContinuationVerticalPt,
} from './bookDataModel.js';
import {
  cleanArchivalCaptionText,
  cleanArchivalProvenance,
  compressPageRanges,
  formatArchivalDate,
  formatBindingProse,
  formatInlineProofCaption,
  formatLongProseDate,
  formatPaperStockProse,
  formatUniquePlateMeta,
  renderMarkdownBlocksWithProofs,
  restoreNordicPlaceDiacritics,
  splitPlateTitleAndContext,
  stripMarkdownLinksAndImages,
  stripMarkdownToPlain,
} from './bookFormatting.js';
import {
  computeCompactPedigreeContour,
  packPedigreeChartsIntoPlates,
  renderAhnentafelPedigreeChartSvg,
  renderAhnentafelPedigreePlateSvg,
} from './bookPedigreeLayout.js';
import { renderBookMigrationAtlasSvg } from './bookPlates.js';
import { renderBookTimelineSvg, resolveOverviewMilestoneCount } from './bookTimelineSvg.js';
import { compileArchivalBook } from './compiler.js';
import { computeInteriorGeometry } from './geometry.js';
import { inspectPdfPrepress, stampPdfPrepressBoxes } from './pdfEngine.js';
import type { RedactedBookArchive } from './privacyGate.js';
import { mapLuluStatusToBookPrintJobStatus } from './publishers.js';
import {
  BOOK_TRIM_PRESET_IDS,
  type BookCompileOptions,
  type BookIndexEntry,
  type BookTrimPresetId,
} from './types.js';
import {
  buildChronologicalChapters,
  buildChronologicalSortYears,
  doesPersonMatchLineageSection,
  filterBundleForBookVolume,
  planArchivalBookVolumes,
  sortPeopleOldestToYoungest,
} from './volumePlanner.js';

function makeGeom(trimPreset: BookTrimPresetId, interiorPageCount = 340) {
  return computeInteriorGeometry({
    trimPreset,
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    interiorPageCount,
  });
}

function makeSiteConfig(overrides?: Partial<KinloomSiteConfig>): KinloomSiteConfig {
  const base = parseKinloomConfig({
    site: {
      title: 'West Michigan & Colonial Family Archive',
      familyName: 'Garland',
      gedcomSourceName: 'ARCHIVE_TEST',
    },
    branches: [
      {
        id: 'garland',
        label: 'Garland Colonial Line (1540–1940)',
        surnames: ['Garland', 'Gilman'],
        lineageGroups: ['ancestor', 'shared_kin'],
      },
      {
        id: 'folsom',
        label: 'Folsom Allied Line (1580–1920)',
        surnames: ['Folsom'],
        lineageGroups: ['shared_kin', 'allied'],
      },
    ],
    lineageSections: [
      {
        id: 'sec_garland',
        title: 'Garland Ancestors',
        branchId: 'garland',
        lineageGroups: ['ancestor', 'shared_kin'],
      },
      {
        id: 'sec_folsom',
        title: 'Folsom Allied Kin',
        branchId: 'folsom',
        lineageGroups: ['shared_kin', 'allied'],
      },
      {
        id: 'sec_branch_only',
        title: 'Branch-Scoped Supplement',
        branchId: 'folsom',
        lineageGroups: [],
      },
    ],
  });
  return { ...base, ...overrides };
}

function makePerson(id: string, overrides: Partial<Person> = {}): Person {
  return {
    id,
    slug: id.replaceAll('_', '-'),
    gedcom_xref: `@${id.toUpperCase()}@`,
    full_name: `Person ${id}`,
    given_name: 'Person',
    surname: id,
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    branch: 'garland',
    birth_edtf: '1820',
    death_edtf: '1888',
    portrait_url: null,
    has_primary_source: true,
    birth_year: 1820,
    death_year: 1888,
    event_count: 2,
    media_count: 0,
    primary_place_id: 'plc_exeter',
    ...overrides,
  };
}

describe('Archival caption, provenance, and inline proof formatting invariants', () => {
  it('splits plate titles and contexts cleanly across punctuation tiers, abbreviations, balanced parentheses, and long tokens', () => {
    expect(splitPlateTitleAndContext(undefined)).toEqual({ title: '', context: '' });
    expect(splitPlateTitleAndContext('Concise Homestead Daguerreotype (LCCN 2012593341)')).toEqual({
      title: 'Concise Homestead Daguerreotype',
      context: '',
    });

    // Colon, em-dash, en-dash, and semicolon clause splits
    const colon = splitPlateTitleAndContext(
      'Rockingham County Probate File No. 429 (Portsmouth, New Hampshire): Original estate inventory and widow attestation signed before Judge Richard Waldron'
    );
    expect(colon.title).toContain('Probate File No.');
    expect(colon.context).toContain('Original estate inventory');

    const emDash = splitPlateTitleAndContext(
      'First Parish Meetinghouse of Exeter, Rockingham County — Exterior stereograph taken looking northeast across Great Bridge toward Water Street'
    );
    expect(emDash.title).toBe('First Parish Meetinghouse of Exeter, Rockingham County');
    expect(emDash.context).toContain('Exterior stereograph');

    const enDash = splitPlateTitleAndContext(
      'Survey Plan of Centerville South Hill Lots 14 to 22 – Manuscript plat showing homesteads of Daniel Gilman and Joseph Crowell',
      70
    );
    expect(enDash.title).toContain('Survey Plan of Centerville');
    expect(enDash.context).toContain('Manuscript plat');

    const semi = splitPlateTitleAndContext(
      'Deed Poll of Edward Gilman Senior of Caston in County Norfolk; witnessed by parish churchwardens and enrolled in Norwich archdeaconry registers',
      82
    );
    expect(semi.title).toBe('Deed Poll of Edward Gilman Senior of Caston in County Norfolk');
    expect(semi.context).toContain('witnessed by parish churchwardens');

    // Period split skips abbreviations (St., Co., c., pp.) and skips periods inside unclosed parentheses
    const abbrevAndParens = splitPlateTitleAndContext(
      'St. Mary Parish Register, Co. Norfolk (Vol. 4. fol. 19), c. 1614. Original baptismal entry of Edward Gilman with godparents recorded in Latin.',
      84
    );
    expect(abbrevAndParens.title).toContain('St. Mary Parish Register');
    expect(abbrevAndParens.title).toContain('c.\u00A01614');
    expect(abbrevAndParens.context).toContain('Original baptismal entry');

    // Comma split respects balanced parentheses
    const commaBalanced = splitPlateTitleAndContext(
      'Map of Ogden Township (showing Lots 18, 19, and 20 along Spencerport Road), Monroe County, New York, surveyed for county land proprietors in 1858',
      92
    );
    expect(commaBalanced.title.length).toBeLessThanOrEqual(92);
    expect(commaBalanced.title).toContain('(showing Lots 18, 19, and 20 along Spencerport Road)');
    expect(commaBalanced.context).toContain('surveyed for county land proprietors');

    // Word-boundary fallback when no punctuation occurs before maxTitleChars
    const wordFallback = splitPlateTitleAndContext(
      'Panoramic albumen photograph showing extended family homestead timber barn orchard and stone boundary wall along Spencerport Road',
      60
    );
    expect(wordFallback.title.length).toBeLessThanOrEqual(60);
    expect(wordFallback.context.length).toBeGreaterThan(20);

    // Unspaced compound token fallback
    const unspaced = splitPlateTitleAndContext('A'.repeat(64), 24);
    expect(unspaced.title).toHaveLength(24);
    expect(unspaced.context).toHaveLength(40);

    // Extended balanced clause window keeps complete parenthetical phrase intact when comma falls past maxTitleChars
    const parenPastLimit = splitPlateTitleAndContext(
      'Eyewitness 1865 lithograph of the historic warehouses (Buildings No. 1 through No. 4) in Riverbend, Virginia, drawn by Thomas Mercer in May 1865.'
    );
    expect(parenPastLimit.title).toBe(
      'Eyewitness 1865 lithograph of the historic warehouses (Buildings No.\u00A01 through No.\u00A04) in Riverbend, Virginia'
    );
    expect(parenPastLimit.context).toBe('drawn by Thomas Mercer in May 1865.');

    // Space-split fallback walks backward before an unclosed opening parenthesis instead of splitting inside it
    const parenNoPunct = splitPlateTitleAndContext(
      'Eyewitness 1865 lithograph of the historic timber warehouses (Buildings No. 1 through No. 4 along the upper Riverbend wharf and canal basin) sketched by Thomas Mercer',
      92
    );
    expect(parenNoPunct.title).toBe('Eyewitness 1865 lithograph of the historic timber warehouses');
    expect(parenNoPunct.context).toMatch(/^\(Buildings No\./);

    // Leading parenthetical spanning past maxTitleChars splits after its closing parenthesis when balanced
    const leadingParen = splitPlateTitleAndContext(
      '(Eyewitness 1865 lithograph of the historic timber warehouses along the upper Riverbend wharf and canal) drawn by Thomas Mercer',
      92
    );
    expect(leadingParen.title).toBe(
      '(Eyewitness 1865 lithograph of the historic timber warehouses along the upper Riverbend wharf and canal)'
    );
    expect(leadingParen.context).toBe('drawn by Thomas Mercer');
  });

  it('trims inline proof captions at complete sentence or clause boundaries while preserving NARA ED codes and stripping production boilerplate', () => {
    expect(
      formatInlineProofCaption(
        'Stitched header from two exposures. Unrelated neighbor rows omitted. Living children redacted.'
      )
    ).toBe('');

    const naraShort = formatInlineProofCaption(
      '1930 U.S. Federal Census, Kent County, Michigan, ED 41-59, sheet 12-14, lines 21-25; FEB 25 1924 - AUG 24 2005; all subjects confirmed deceased (Find a Grave Memorial 987654).'
    );
    expect(naraShort).toContain('ED 41-59');
    expect(naraShort).toContain('12–14');
    expect(naraShort).toContain('21–25');
    expect(naraShort).not.toContain('all subjects confirmed deceased');
    expect(naraShort).not.toContain('Find a Grave Memorial');

    // Complete sentence cut skipping abbreviations (Vol., pp.) and unclosed parentheses
    const multiSentence = formatInlineProofCaption(
      'Rockingham County Deeds, Vol. 112, pp. 44–46 (recorded at Exeter; cf. Vol. 110. p. 9), warranty conveyance of eighty acres. Subsequent mortgage discharge marginalia entered on reverse folio by county register in October 1789.',
      155
    );
    expect(multiSentence).toMatch(/eighty acres\.$/);
    expect(multiSentence).not.toContain('Subsequent mortgage');

    // Semicolon clause fallback when sentence exceeds maxChars without an earlier period
    const semiFallback = formatInlineProofCaption(
      'Original manuscript marriage bond of Daniel Gilman and Hannah Folsom filed in Rockingham County Superior Court registry at Portsmouth; surety posted by tavernkeeper Josiah Adams of Exeter on 14 November 1798',
      145
    );
    expect(semiFallback).toMatch(/at Portsmouth\.$/);

    // Short maxChars <= 130 fast return when cleaned length <= 130
    const compactComplete = formatInlineProofCaption(
      'Certified civil marriage extract from municipality of Zeeland confirming ages and occupations of bride and groom',
      85
    );
    expect(compactComplete).toMatch(/bride and groom\.$/);

    // Comma and word-boundary ellipsis fallback on single unbroken clause > 160 chars
    const commaEllipsis = formatInlineProofCaption(
      'Panoramic county land ownership survey showing family parcels bordering the millpond in eastern Centerville Township, together with adjoining timber lots and schoolhouse reserve tracts surveyed across Allegany County',
      140
    );
    expect(commaEllipsis.endsWith('…')).toBe(true);
    expect(commaEllipsis.length).toBeLessThanOrEqual(141);

    const spaceEllipsis = formatInlineProofCaption(
      'Panoramic county land ownership survey showing family parcels bordering the millpond in eastern Centerville Township together with adjoining timber lots and schoolhouse reserve tracts surveyed across Allegany County',
      140
    );
    expect(spaceEllipsis.endsWith('…')).toBe(true);
  });

  it('deduplicates repeated dates, photographer credits, and studio echoes in plate metadata and cleans archival provenance', () => {
    expect(
      formatUniquePlateMeta(
        'Portrait of Abraham Lincoln by Alexander Gardner, November 1863',
        '1863-11-08',
        'Alexander Gardner, Library of Congress Prints and Photographs Division'
      )
    ).toBe('Library of Congress Prints and Photographs Division');

    expect(
      formatUniquePlateMeta(
        'Cabinet portrait from the 1880s by Sarony Studio in Manhattan',
        '1884',
        'Find a Grave Memorial 445566, Sarony Gallery, New York City'
      )
    ).toBe('Find a Grave Memorial 445566');

    expect(
      formatUniquePlateMeta(
        'Homestead barn in Ottawa County',
        '../1875-06',
        'Find a Grave Memorial 445566, Reckard Studio, Grand Rapids'
      )
    ).toContain('Before June 1875');

    expect(formatArchivalDate('1842-05/1845-09')).toBe('May 1842–September 1845');
    expect(formatArchivalDate('1776?/..')).toBe('After 1776?');
    expect(formatArchivalDate('1638-08?')).toBe('August 1638 (uncertain)');
    expect(formatLongProseDate('2026-12-08T12:00:00Z')).toBe('December 8, 2026');
    expect(formatLongProseDate('1865')).toBe('1865');
    expect(formatBindingProse('hardcover-casewrap-glossy')).toContain('Glossy');
    expect(formatPaperStockProse('60lb-uncoated-white-color')).toContain('60\u00A0lb.');

    const cleanedProv = cleanArchivalProvenance(
      'National Archives -> Roll 42 (src_census_1880) (med_scan_12). Companion to med_other_9. via Wikimedia Commons (Public Domain — PD-US), image scan_01.jpg; approved public-obituary portrait | https://example.org/file'
    );
    expect(cleanedProv).toBe('National Archives — Roll 42');
    expect(cleanArchivalCaptionText("Portrait ('Aunt Hannah'); all subjects confirmed deceased...")).toBe(
      'Portrait (“Aunt Hannah”)'
    );
    expect(
      restoreNordicPlaceDiacritics('Alvsborgs lan, Orebro lan, Hosjo Parish, Terjarv, Osterbotten')
    ).toContain('Älvsborgs län, Örebro län, Hösjö Parish, Terjärv, Österbotten');
    expect(compressPageRanges([], new Set([1]), true)).toBe('');
    expect(compressPageRanges([4, 10, 11, 12], new Set([10]), true)).toBe(
      '4, <strong class="idx-principal">10–12</strong>'
    );
    expect(
      stripMarkdownLinksAndImages('Plain [unclosed and ![alt](img.png) plus [label](https://x.org)')
    ).toContain('alt plus label');
    expect(stripMarkdownToPlain('# Heading\n\n> Quoted *italic* text[^src_1]')).toContain(
      'Quoted italic text'
    );
  });
});

describe('Volume planner: lineage matching, undated generational inference, century bucketing, and boundary smoothing', () => {
  it('disambiguates shared lineageGroups across branches and matches branch-only sections', () => {
    const config = makeSiteConfig();
    const secGarland = config.lineageSections[0]!;
    const secFolsom = config.lineageSections[1]!;
    const secBranchOnly = config.lineageSections[2]!;

    // `shared_kin` appears in both garland and folsom sections -> disambiguates via person.branch
    const folsomKin = { lineage_group: 'shared_kin', branch: 'folsom' };
    expect(doesPersonMatchLineageSection(folsomKin, secGarland, config.lineageSections)).toBe(false);
    expect(doesPersonMatchLineageSection(folsomKin, secFolsom, config.lineageSections)).toBe(true);

    // `sec_branch_only` has empty lineageGroups -> matches strictly on branchId
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'unlisted', branch: 'folsom' },
        secBranchOnly,
        config.lineageSections
      )
    ).toBe(true);
    expect(
      doesPersonMatchLineageSection(
        { lineage_group: 'unlisted', branch: 'garland' },
        secBranchOnly,
        config.lineageSections
      )
    ).toBe(false);
  });

  it('infers chronological sort years across spouses, parents, children, events, death dates, and undated buckets across 14th–21st centuries', () => {
    expect(buildChronologicalChapters([], [], [])).toEqual([]);

    // Single undated person produces fallback chronicle title & generic subtitle
    const loneUndated = makePerson('p_lone', {
      full_name: 'Melchior Garland',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    const loneChapters = buildChronologicalChapters([loneUndated], [], []);
    expect(loneChapters).toHaveLength(1);
    expect(loneChapters[0]?.title).toBe('Documented Family Chronicle');
    expect(loneChapters[0]?.subtitle).toBe('Chronological biographical dossiers and archival records');

    // Full inference chain: dated anchor + undated spouse, undated child (parent+28), undated parent (child-28),
    // undated event-only witness, undated death-only relative (death-55), and completely undated isolated kin
    const anchor1750 = makePerson('p_anchor', {
      full_name: 'Daniel Garland',
      birth_edtf: '1750-03-10',
      birth_year: 1750,
    });
    const sameYearTie = makePerson('p_anchor_tie', {
      full_name: 'Aaron Garland',
      birth_edtf: '1750-03-10',
      birth_year: null,
    });
    const undatedSpouse = makePerson('p_spouse', {
      full_name: 'Hannah Folsom',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    const undatedChild = makePerson('p_child_from_parent', {
      full_name: 'Child FromParent',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    const datedChild1840 = makePerson('p_dated_child', {
      full_name: 'Dated Child',
      birth_edtf: '1840',
      birth_year: 1840,
    });
    const undatedParentFromChild = makePerson('p_parent_from_child', {
      full_name: 'Parent FromChild',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    const eventOnlyPerson = makePerson('p_event_only', {
      full_name: 'Witness EventOnly',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '',
      death_year: null,
    });
    const deathOnlyPerson = makePerson('p_death_only', {
      full_name: 'Elder DeathOnly',
      birth_edtf: '',
      birth_year: null,
      death_edtf: '1695-11-02',
      death_year: null,
    });

    const kinship: KinshipEdge[] = [
      { from: 'p_anchor', to: 'p_spouse', relation: 'spouse' },
      { from: 'p_anchor', to: 'p_child_from_parent', relation: 'parent' },
      { from: 'p_parent_from_child', to: 'p_dated_child', relation: 'parent' },
    ];
    const events: ArchiveEvent[] = [
      {
        id: 'evt_land_1792',
        title: 'Witnessed deed',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '1792-05-14',
        alternate_dates: [],
        place_id: null,
        place_precision: 'city',
        summary: 'Witnessed deed.',
        severity_rank: 1,
        participants: [{ person_id: 'p_event_only', role: 'witness' }],
        sources: [],
        has_primary_source: true,
        display_date: '1792',
        year: null,
        time_min: null,
        time_max: null,
        place_ancestors: [],
      },
    ];

    const inferenceCohort = [
      undatedSpouse,
      undatedChild,
      undatedParentFromChild,
      datedChild1840,
      eventOnlyPerson,
      deathOnlyPerson,
      anchor1750,
      sameYearTie,
    ];
    const sortYears = buildChronologicalSortYears(inferenceCohort, kinship, events);
    expect(sortYears.get('p_spouse')).toBe(1750);
    expect(sortYears.get('p_child_from_parent')).toBe(1778);
    expect(sortYears.get('p_parent_from_child')).toBe(1812);
    expect(sortYears.get('p_event_only')).toBe(1792);
    expect(sortYears.get('p_death_only')).toBe(1640);

    const { sorted } = sortPeopleOldestToYoungest(inferenceCohort, kinship, events);
    expect(sorted[0]?.id).toBe('p_death_only');
    expect(sorted.indexOf(sameYearTie)).toBeLessThan(sorted.indexOf(anchor1750));

    // Century ordinal chapters: 1-person 1390 head merges into 1400s; 3+ per century through 2000s + 3 undated (9900)
    const centuryYears = [
      1395, // < 3 head bucket -> merges with 1400s -> spansMultipleCenturies ('Generations of 1395–1470')
      1420,
      1445,
      1470,
      1515,
      1540,
      1565,
      1615,
      1640,
      1675,
      1710,
      1740,
      1775,
      1815,
      1850,
      1885,
      1915,
      1945,
      1975,
      2001,
      2005,
      2010,
    ];
    const multiCenturyPeople: Person[] = [
      ...centuryYears.map((yr, i) =>
        makePerson(`p_c_${yr}_${i}`, {
          full_name: `Ancestor ${yr}`,
          birth_edtf: `${yr}`,
          birth_year: yr,
          death_edtf: `${yr + 60}`,
          death_year: yr + 60,
        })
      ),
      ...Array.from({ length: 3 }, (_, u) =>
        makePerson(`p_undated_${u}`, {
          full_name: `Undated Relative ${u + 1}`,
          birth_edtf: '',
          birth_year: null,
          death_edtf: '',
          death_year: null,
        })
      ),
    ];

    const chapters = buildChronologicalChapters(multiCenturyPeople, [], []);
    const titles = chapters.map((c) => c.title);
    expect(titles.some((t) => t.startsWith('Generations of 1395'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Sixteenth-Century Origins'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Seventeenth-Century Generations'))).toBe(true);
    expect(titles.some((t) => t.startsWith('Twenty-First-Century Generations'))).toBe(true);
    expect(titles.at(-1)).toBe('Additional Documented Relatives');

    // Also exercise 14th-Century default ordinal & Fifteenth-Century Origins directly without head merge
    const earlyBuckets = buildChronologicalChapters(
      [1320, 1340, 1360, 1415, 1440, 1465, 2008].map((yr, i) =>
        makePerson(`p_early_${i}`, {
          full_name: `Early ${yr}`,
          birth_edtf: `${yr}`,
          birth_year: yr,
          death_edtf: `${yr + 55}`,
          death_year: yr + 55,
        })
      ),
      [],
      []
    );
    expect(earlyBuckets[0]?.title).toContain('14th-Century Generations');
  });

  it('handles empty archives, branch/private-living filters, boundary smoothing, spouse-pair cut nudging, and polymorphic source refs', () => {
    const siteConfig = makeSiteConfig();
    const emptyBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-08T12:00:00Z',
        counts: {
          people: 0,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
          media: 0,
          narratives: 0,
        },
      },
      people: [],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
      media: [],
      narratives: [],
    };

    const emptyPlan = planArchivalBookVolumes({ bundle: emptyBundle, siteConfig });
    expect(emptyPlan.isMultiVolume).toBe(false);
    expect(emptyPlan.totalVolumes).toBe(1);
    expect(emptyPlan.totalPeopleCount).toBe(0);
    expect(emptyPlan.volumes).toEqual([]);

    // Build a 24-person archive with asymmetric narrative weights (heavy tail vs light head) + spouse pair at cut + living private member
    const places: Place[] = [
      {
        id: 'plc_country',
        slug: 'united-states',
        name: 'United States',
        full_name: 'United States',
        place_type: 'country',
        parent_id: null,
        lat: 39.8,
        lng: -98.5,
        summary: 'Country root.',
      },
      {
        id: 'plc_exeter',
        slug: 'exeter-nh',
        name: 'Exeter',
        full_name: 'Exeter, New Hampshire, United States',
        place_type: 'town',
        parent_id: 'plc_country',
        lat: 42.98,
        lng: -70.94,
        summary: 'Colonial town.',
      },
    ];

    const people: Person[] = Array.from({ length: 24 }, (_, idx) => {
      const yr = 1700 + idx * 5;
      return makePerson(`per_asym_${idx + 1}`, {
        full_name: `Asymmetric Member ${idx + 1}`,
        branch: idx < 18 ? 'garland' : 'folsom',
        lineage_group: idx < 18 ? 'ancestor' : 'allied',
        birth_edtf: `${yr}`,
        birth_year: yr,
        death_edtf: idx === 23 ? '' : `${yr + 65}`,
        death_year: idx === 23 ? null : yr + 65,
        is_living: idx === 23,
      });
    });

    const sources: SourceRecord[] = Array.from({ length: 30 }, (_, idx) => ({
      id: `src_asym_${idx + 1}`,
      citation: `Rockingham County Probate & Deed Register Vol. ${idx + 1}, Folio ${idx * 4 + 1}.`,
      author: 'County Register',
      publisher: null,
      source_type: 'deed',
      repository: 'State Archives',
      url: null,
      has_primary_source: true,
    }));

    // Link adjacent couples so cut boundaries encounter married pairs and nudge them together
    const kinship: KinshipEdge[] = [];
    for (let i = 0; i + 1 < 23; i += 2) {
      kinship.push({
        from: `per_asym_${i + 1}`,
        to: `per_asym_${i + 2}`,
        relation: 'spouse',
      });
    }

    const events: ArchiveEvent[] = people.map((p, idx) => ({
      id: `evt_asym_${idx + 1}`,
      title: `Homestead record of ${p.full_name}`,
      scope: 'personal',
      event_kind: 'point_event',
      category: 'residence',
      edtf_date: `${1725 + idx * 5}`,
      alternate_dates: [],
      place_id: 'plc_exeter',
      place_precision: 'city',
      summary: 'Recorded in township ledger.',
      severity_rank: 1,
      participants: [{ person_id: p.id, role: 'primary' }],
      sources: [{ source_id: `src_asym_${(idx % 28) + 1}`, confidence: 'high' }],
      has_primary_source: true,
      display_date: `${1725 + idx * 5}`,
      year: 1725 + idx * 5,
      time_min: 1725 + idx * 5,
      time_max: 1725 + idx * 5,
      place_ancestors: ['plc_country'],
    }));

    const narratives: Narrative[] = people.map((p, idx) => ({
      id: `nar_asym_${idx + 1}`,
      slug: `bio-${p.slug}`,
      kind: 'biography',
      subject_person_id: p.id,
      title: `Dossier of ${p.full_name}`,
      summary: 'Biographical summary.',
      // Heavy narratives on second half trigger boundary smoothing
      body_md:
        idx >= 12
          ? `## Section One\n\n${'Detailed archival prose with inline link [Deed Book](https://example.org) and citation.[^src_asym_29] '.repeat(45)}\n\n## Section Two\n\n${'Estate inventory and family distribution notes.[^src_asym_30] '.repeat(35)}`
          : 'Brief parish record summary.[^src_asym_1]',
      date_edtf: p.birth_edtf,
      person_ids: [p.id],
      place_ids: ['plc_exeter'],
      event_ids: [`evt_asym_${idx + 1}`],
      source_ids: [`src_asym_${(idx % 28) + 1}`],
      updated_at: '2026-12-08T12:00:00Z',
      has_primary_source: true,
    }));

    const media: MediaItem[] = [
      {
        id: 'med_asym_1',
        kind: 'portrait',
        person_id: 'per_asym_1',
        source_id: 'src_asym_1',
        file: 'data:image/png;base64,iVBORw0KGgo=',
        caption: 'Portrait 1',
      },
    ];

    const asymBundle: ArchiveBundle = {
      ...emptyBundle,
      people,
      places,
      place_ancestors: { plc_exeter: ['plc_country'] },
      kinship,
      sources,
      events,
      narratives,
      media,
      meta: {
        ...emptyBundle.meta,
        counts: {
          ...emptyBundle.meta.counts,
          people: people.length,
          living_redacted: 1,
          places: places.length,
          sources: sources.length,
          events: events.length,
          narratives: narratives.length,
          media: media.length,
        },
      },
    };

    // 1. Branch-scoped public plan excludes living and other branches
    const branchPlan = planArchivalBookVolumes({
      bundle: asymBundle,
      siteConfig,
      options: { branchId: 'folsom', edition: 'public' },
    });
    expect(branchPlan.volumes.flatMap((v) => v.personIds)).toHaveLength(5);

    // 2. Private edition with includeLiving=true includes living person #24
    const privatePlan = planArchivalBookVolumes({
      bundle: asymBundle,
      siteConfig,
      options: { edition: 'private', includeLiving: true, trimPreset: 'trade-6x9' },
      targetVolumePages: 42,
      maxVolumePages: 56,
    });
    expect(privatePlan.isMultiVolume).toBe(true);
    expect(privatePlan.volumes.flatMap((v) => v.personIds)).toContain('per_asym_24');

    // 3. Volume slicing retains ancestor places (`plc_country`) and polymorphic event source refs
    const sliced = filterBundleForBookVolume(asymBundle, ['per_asym_2']);
    expect(sliced.places.map((pl) => pl.id)).toContain('plc_country');
    expect(sliced.sources.map((s) => s.id)).toContain('src_asym_2');
  });
});

describe('Pedigree plate packing, compact mini-headers, callout wrapping, and synoptic timeline profiles', () => {
  const LONG_LEGEND: readonly BranchLegendEntry[] = [
    {
      id: 'dutch',
      label: 'Extraordinarily Verbose Provincial Zuid-Holland & Westphalian Pioneers (1590–1920)',
      color: '#1B2A4A',
    },
    { id: 'unclosed', label: 'Colonial New Hampshire Sawyers (1638–1850', color: '#8C4A32' },
  ];

  function buildCustomEdgeChart(params: {
    readonly chartCode: string;
    readonly rootName: string;
    readonly subtitle: string;
    readonly ahnNums: readonly number[];
    readonly backRef?: string | undefined;
    readonly companionChartRef?: string | undefined;
    readonly spouseChartRef?: string | undefined;
  }): AhnentafelPedigreeChart {
    const slots: AhnentafelSlot[] = params.ahnNums.map((num) => {
      const col = (num <= 1 ? 0 : num <= 3 ? 1 : num <= 7 ? 2 : 3) as 0 | 1 | 2 | 3;
      return {
        ahnentafelNum: num,
        col,
        rowInCol: num - (1 << col),
        personId: `p-${params.chartCode}-${num}`,
        name:
          num === 1
            ? params.rootName
            : num === 2
              ? 'Constantinopolitaniensis-Schimmelpenninck'
              : 'Wilhelmina Frederika Margaretha Van Der Berg-Schimmelpenninck',
        lifespan: '1795–1868',
        vitalPlaces: 'Noordwijk-Binnen, Zuid-Holland → Hudsonville, Ottawa, MI',
        branchColor: '#1B2A4A',
        isRedactedLiving: false,
        parentageKind: col > 0 ? 'biological' : undefined,
        companionChartRef: num === 1 ? params.companionChartRef : undefined,
        spouseChartRef: num === 1 ? params.spouseChartRef : undefined,
      };
    });
    const numSet = new Set(params.ahnNums);
    const connectors = slots
      .filter((s) => s.ahnentafelNum > 1 && numSet.has(Math.floor(s.ahnentafelNum / 2)))
      .map((s) => ({
        childAhnentafel: Math.floor(s.ahnentafelNum / 2),
        parentAhnentafel: s.ahnentafelNum,
        kind: 'biological' as const,
      }));
    return {
      chartId: `id-${params.chartCode}`,
      chartCode: params.chartCode,
      title: `${params.chartCode}: ${params.rootName}`,
      subtitle: params.subtitle,
      maxDepth: 3,
      parentChartCode: params.backRef ? 'Chart 1' : undefined,
      backRef: params.backRef,
      rootPersonId: `p-${params.chartCode}-1`,
      slots,
      connectors,
    };
  }

  it('wraps Column-0 top callouts, multi-middle-name spouses, mononyms, and narrow trade-6x9 stacked-3up mini-header subtitles cleanly', () => {
    const chA = buildCustomEdgeChart({
      chartCode: 'Chart 1A',
      rootName: 'Bartholomeus Van Der Waals',
      subtitle: 'Four-Generation Ancestor Pedigree · 5 documented ancestors · Generations I–IV',
      ahnNums: [1, 2, 3, 4],
      companionChartRef: 'Biological Lineage Continuation → Chart 1B ({{CHART_PG:Chart 1B}})',
      spouseChartRef: 'm. Wilhelmina Frederika Margaretha Schimmelpenninck · Chart 14 (p. xii)',
    });
    const chB = buildCustomEdgeChart({
      chartCode: 'Chart 1B',
      rootName: 'Constantinopolitaniensis',
      subtitle: 'Three-Generation Continuation · 3 documented ancestors · Generations II–IV',
      ahnNums: [1, 2, 3],
      backRef: '← Adoptive Lineage Record · Chart 1A ({{CHART_PG:Chart 1A}})',
      spouseChartRef: 'm. Hendrikus Johannes Cornelius Van Der Berg-rutgers',
    });
    const chC = buildCustomEdgeChart({
      chartCode: 'Chart 2',
      rootName: 'Johanna Margaretha Bakker',
      subtitle: 'Two-Generation Continuation · 3 documented ancestors',
      ahnNums: [1, 2, 3],
      backRef: '← Continued from Earlier Pedigree Chart 1A, #4 (p. viii)',
    });
    const chD = buildCustomEdgeChart({
      chartCode: 'Chart 3',
      rootName: 'Gerrit Lindqvist',
      subtitle: 'Four-Generation Continuation · 3 documented ancestors',
      ahnNums: [1, 2, 3],
      backRef: '← From Chart 12, #14 ({{CHART_PG:Chart 12}})',
    });

    for (const trimPreset of ['trade-6x9', 'small-9x7-landscape', 'quarto-8.5x11'] as const) {
      const plates = packPedigreeChartsIntoPlates([chA, chB, chC, chD], {
        trimPreset,
        interiorPageCount: 380,
      });
      expect(plates.length).toBeGreaterThanOrEqual(1);
      for (const plate of plates) {
        const svg = renderAhnentafelPedigreePlateSvg(plate, LONG_LEGEND, {
          trimPreset,
          interiorPageCount: 380,
        });
        expect(svg).toContain('<svg ');
        // Unresolved CHART_PG tokens must never be sliced mid-token
        for (const match of svg.matchAll(/\{\{CHART_PG:[^}]*\}\}/g)) {
          expect(match[0]).toMatch(/^\{\{CHART_PG:Chart (?:1A|1B|12)\}\}$/);
        }
      }
    }
  });

  it('resolves trim-adaptive milestone counts and renders synoptic timeline SVGs with European nobiliary particles across all 6 trims', () => {
    expect(resolveOverviewMilestoneCount('quarto-8.5x11')).toBe(12);
    expect(resolveOverviewMilestoneCount('trade-6x9')).toBe(8);
    expect(resolveOverviewMilestoneCount('small-9x7-landscape')).toBe(6);
    expect(resolveOverviewMilestoneCount('us-letter-landscape')).toBe(9);

    const siteConfig = makeSiteConfig();
    const cohort: Person[] = Array.from({ length: 22 }, (_, i) =>
      makePerson(`p_tl_${i + 1}`, {
        full_name:
          i % 3 === 0
            ? `Willemina van der Laan ${i + 1}`
            : i % 3 === 1
              ? `Carl Erik Sjogren Andersson ${i + 1}`
              : `Bartholomeus Theodorus Johannes Garland ${i + 1}`,
        branch: i % 2 === 0 ? 'garland' : 'folsom',
        birth_edtf: `${1620 + i * 16}`,
        birth_year: 1620 + i * 16,
        death_edtf: `${1685 + i * 16}`,
        death_year: 1685 + i * 16,
      })
    );

    for (const trimPreset of BOOK_TRIM_PRESET_IDS) {
      const svg = renderBookTimelineSvg(cohort, siteConfig, { trimPreset });
      expect(svg).toContain('<svg ');
      expect(svg).toContain('van der Laan');
      expect(svg).toContain('Carl Erik Sjögren');
    }
  });
});

describe('Back-matter edge cases: caption splitting, single-page/oversized gazetteer, HTML-safe citation splitting, and single-category/multi-page index coalescing', () => {
  it('handles empty, fallback, em-dash, semicolon, period, word-boundary, and unspaced captions plus non-opener photo plates', () => {
    expect(splitArchivalPlateCaption('', '')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('', 'Fallback Homestead Plate')).toEqual({
      title: 'Fallback Homestead Plate',
      context: '',
    });

    const dashSplit = splitArchivalPlateCaption(
      'Homestead of Deacon John Folsom at Exeter, New Hampshire — Built near the First Falls of Squamscott River prior to 1675 and sketched from county survey notes'
    );
    expect(dashSplit.title).toContain('Homestead of Deacon John Folsom');
    expect(dashSplit.context).toContain('Built near the First Falls');

    const semiSplit = splitArchivalPlateCaption(
      'Last Will and Testament of Edward Gilman of Exeter in Old Norfolk County; proved before county magistrates and recorded in probate folio 48'
    );
    expect(semiSplit.title).toContain('Last Will and Testament');
    expect(semiSplit.context).toContain('Proved before county magistrates');

    const periodSplit = splitArchivalPlateCaption(
      'St. Andrew Parish Churchyard in Hingham, Co. Norfolk, c. 1635. Exterior stone nave where Robert Lincoln and Edward Gilman families worshipped before emigration.'
    );
    expect(periodSplit.title).toContain('St. Andrew Parish Churchyard');
    expect(periodSplit.context).toContain('Exterior stone nave');

    const wordSplit = splitArchivalPlateCaption(
      'Panoramic nineteenth century albumen view showing homestead farmhouse timber threshing barn orchard pasture and stone wall in Ogden Township'
    );
    expect(wordSplit.title.length).toBeLessThanOrEqual(88);
    expect(wordSplit.context.length).toBeGreaterThan(20);

    const hardSplit = splitArchivalPlateCaption('M'.repeat(115));
    expect(hardSplit.title).toHaveLength(88);
    expect(hardSplit.context).toHaveLength(27);

    const plates: PhotoPlatePackInput[] = [
      { caption: 'Plate One Homestead', provenance: 'Family Collection' },
      { caption: 'Plate Two Barn', date_edtf: '1885' },
      { caption: 'Plate Three Millpond', date_edtf: '1892' },
    ];
    const continuationChunks = packPhotoPlateChunks(plates, makeGeom('quarto-8.5x11', 280), {
      firstPageIsSectionOpener: false,
    });
    expect(continuationChunks).toHaveLength(2);
    expect(continuationChunks[0]?.layout).toBe('multi-2up');
    expect(continuationChunks[1]?.layout).toBe('hero-1up');
  });

  it('handles single-page gazetteer fast path, predicate thumbnails, oversized single-card rows, and 1-card tail donation', () => {
    const concisePlaces: Array<GazetteerPlaceInput & { readonly photo_url?: string }> = [
      {
        id: 'p1',
        name: 'Exeter',
        full_name: 'Exeter, New Hampshire',
        place_type: 'town',
        lat: 42.98,
        lng: -70.94,
        summary: 'Town.',
        photo_url: 'https://example.org/exeter.jpg',
      },
      {
        id: 'p2',
        name: 'Hingham',
        full_name: 'Hingham, Massachusetts',
        place_type: 'town',
        lat: 42.24,
        lng: -70.89,
        summary: 'Town.',
      },
    ];
    const singleFast = paginateGazetteerByRowHeight(concisePlaces, makeGeom('quarto-8.5x11', 200), {
      hasThumbnail: (pl) => Boolean(pl.photo_url),
    });
    expect(singleFast).toHaveLength(1);
    expect(singleFast[0]?.startNum).toBe(1);
    expect(singleFast[0]?.endNum).toBe(2);

    // Oversized single row (massive summary exceeding single page budget) still paginates cleanly without dropping items
    const extremePlaces: Array<GazetteerPlaceInput & { readonly photo_url?: string }> = [
      {
        id: 'p_huge',
        name: 'Mega Locality 1',
        full_name: 'Mega Locality 1, Rockingham County, New Hampshire',
        place_type: 'township',
        lat: 42.99,
        lng: -70.95,
        summary: 'Detailed deed abstract and boundary metes-and-bounds survey. '.repeat(85),
        photo_url: 'https://example.org/huge.jpg',
      },
      ...Array.from({ length: 6 }, (_, idx) => ({
        id: `p_tail_${idx + 2}`,
        name: `Locality ${idx + 2}`,
        full_name: `Historic Parish ${idx + 2}, County Norfolk, England`,
        place_type: 'parish',
        lat: 52.58,
        lng: 0.99,
        summary:
          'Extended archival parish jurisdiction documented across manor court rolls, tithe schedules, and probate inventories. '.repeat(
            3
          ),
        photo_url: 'https://example.org/thumb.jpg',
      })),
    ];
    const compactGeom = makeGeom('trade-6x9', 260);
    const paged = paginateGazetteerByRowHeight(extremePlaces, compactGeom, {
      hasThumbnail: (pl) => Boolean(pl.photo_url),
    });
    expect(paged.flatMap((p) => p.items)).toHaveLength(extremePlaces.length);
    expect(paged.at(-1)?.items.length).toBeGreaterThanOrEqual(2);
  });

  it('splits mega-citations outside HTML tags, inside parenthesized clauses, and via word boundaries without breaking markup', () => {
    expect(splitCitationHtmlAtClauseBoundary('   ', '1. ', 48, 12)).toBeNull();
    expect(splitCitationHtmlAtClauseBoundary('UnbrokenToken'.repeat(30), '1. ', 48, 12)).toBeNull();

    // Citation with long <em>...</em> span and parenthesized semicolon list
    const parenHtml = `<em>Collections of the New Hampshire Historical Society</em> (${Array.from(
      { length: 18 },
      (_, i) => `folio ${i + 1} recording town grant lot ${40 + i} in Exeter`
    ).join('; ')}).`;
    const parenSplit = splitCitationHtmlAtClauseBoundary(parenHtml, '8. ', 46, 11, 2.2);
    expect(parenSplit).not.toBeNull();
    expect((parenSplit?.part1Html.match(/<em>/g) ?? []).length).toBe(
      (parenSplit?.part1Html.match(/<\/em>/g) ?? []).length
    );
    expect((parenSplit?.part2Html.match(/<em>/g) ?? []).length).toBe(
      (parenSplit?.part2Html.match(/<\/em>/g) ?? []).length
    );

    // Pure punctuation-free space-separated mega-clause exercises priority 5/6 word-boundary split
    const spaceMegaHtml = Array.from({ length: 140 }, (_, i) => `archivalword${i + 1}`).join(' ');
    const wordSplit = splitCitationHtmlAtClauseBoundary(spaceMegaHtml, '9. ', 44, 12, 2.2);
    expect(wordSplit).not.toBeNull();
    expect(`${wordSplit?.part1Plain} ${wordSplit?.part2Plain}`).toBe(spaceMegaHtml);

    // Full endnote paginator on narrow single-column trade-6x9 with mega-citation splitting
    const sources: SourceRecord[] = Array.from({ length: 8 }, (_, idx) => ({
      id: `src_mega_${idx + 1}`,
      citation: `Rockingham County Probate Registry File ${idx + 100}: ${Array.from(
        { length: 24 },
        (__, k) => `itemized inventory parcel ${k + 1} surveyed along Squamscott River`
      ).join('; ')}.`,
      source_type: 'probate',
      repository: 'New Hampshire State Archives',
    }));
    const endnotePages = paginateScholarlyEndnotes(sources, makeGeom('trade-6x9', 320));
    expect(endnotePages.pages.length).toBeGreaterThanOrEqual(2);
    expect(endnotePages.pages.some((p) => p.htmlContent.includes('(continued)'))).toBe(true);
  });

  it('paginates places-only, people-only, and multi-page person-to-place coalesced indexes cleanly', () => {
    expect(resolveIndexCollationKey("''")).toEqual({ displayTerm: '’’', letter: '#', sortKey: '' });
    const geom = makeGeom('quarto-8.5x11', 300);

    const onlyPlaces: BookIndexEntry[] = Array.from({ length: 10 }, (_, idx) => ({
      term: `Exeter District ${idx + 1}, New Hampshire`,
      category: 'place',
      pages: [4 + idx, 18 + idx],
    }));
    const placesRes = paginateIndexSectionsBalanced(onlyPlaces, geom);
    expect(placesRes.personEntries).toHaveLength(0);
    expect(placesRes.placeEntries).toHaveLength(10);
    expect(placesRes.pages[0]?.heading).toBe('Surname & Place Index');
    expect(placesRes.pages[0]?.htmlContent).toContain('Index of Historic Places');

    const onlyPeople: BookIndexEntry[] = Array.from({ length: 10 }, (_, idx) => ({
      term: `Gilman, Ancestor ${idx + 1} (1700–1770)`,
      category: 'person',
      pages: [2 + idx],
    }));
    const peopleRes = paginateIndexSectionsBalanced(onlyPeople, geom);
    expect(peopleRes.placeEntries).toHaveLength(0);
    expect(peopleRes.pages[0]?.htmlContent).toContain('Index of Personal Names');
    expect(peopleRes.pages[0]?.htmlContent).not.toContain('Index of Historic Places');

    // Multi-page Personal Names (78 people across A-Z -> 2 pages) + 6 places -> coalesces onto Page 2!
    const alphabet = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
    const multiPageCoalesce: BookIndexEntry[] = [
      ...Array.from({ length: 78 }, (_, idx) => {
        const ch = alphabet[idx % 26] ?? 'G';
        return {
          term: `${ch}ilman, Generation Member ${String(idx + 1).padStart(2, '0')} (1650–1720)`,
          category: 'person' as const,
          pages: [10 + idx, 40 + idx, 85 + idx],
        };
      }),
      ...Array.from({ length: 6 }, (_, idx) => ({
        term: `Exeter Locality ${idx + 1}, New Hampshire`,
        category: 'place' as const,
        pages: [15 + idx],
      })),
    ];
    const multiRes = paginateIndexSectionsBalanced(multiPageCoalesce, geom);
    expect(multiRes.pages.length).toBeGreaterThanOrEqual(2);
    const dualPage = multiRes.pages.find((p) => !p.isFirstIndexPage && p.sections.length === 2);
    expect(dualPage).toBeDefined();
    expect(dualPage?.subtitle).toContain('personal names ·');
    expect(dualPage?.subtitle).toContain('historic places');
  });
});

describe('Data model continuation pagination and endnote line-budget tail rebalancing', () => {
  it('rebalances runt final endnote buckets backward and handles empty citation lists', () => {
    expect(paginateEndnotesByLineBudget([], (x: string) => x)).toEqual([]);

    // 16 medium citations fill Page 1 (16 items = maxItemsPerPage) leaving 1 short citation on Page 2 (< 45% of 52 lines)
    const citations = Array.from(
      { length: 17 },
      (_, idx) =>
        `Rockingham County Deeds, Liber ${idx + 10}, Folio ${idx * 3 + 1}, warranty conveyance in Exeter and Hampton surveyed by town selectmen.`
    );
    const buckets = paginateEndnotesByLineBudget(citations, (c, i) => `${i + 1}. ${c}`, {
      charsPerLine: 46,
      maxLinesPerPage: 56,
      maxItemsPerPage: 16,
    });
    expect(buckets).toHaveLength(2);
    expect(buckets.flatMap((b) => b.items)).toHaveLength(17);
    expect(buckets[1]?.items.length).toBeGreaterThan(1);
    expect(buckets[1]?.startNum).toBe((buckets[0]?.items.length ?? 0) + 1);
  });

  it('paginates 1-column and 2-column biography continuations with inline proof exhibits, standalone event DP, and maxPages caps', () => {
    expect(
      simulateContinuationVerticalPt([], {
        colCount: 2,
        charsPerColLine: 56,
        contentWidthPt: 500,
        colWidthPt: 237,
        isCompactHeight: false,
        isNarrowPortrait: false,
      })
    ).toBe(0);

    const blocks = renderMarkdownBlocksWithProofs(
      [
        '## Early Landholdings',
        'Daniel Gilman acquired eighty acres along the Squamscott River by warranty deed recorded in county registry volumes.[^s1|m1] '.repeat(
          4
        ),
        '',
        '> "To have and to hold the said sawmill privilege and upland pasture forever."[^s2|m2]',
        '',
        '## Later Estate & Distribution',
        'Subsequent probate inventories enumerate farming implements, joinery tools, orchard tracts, and household pewter distributed among surviving heirs.[^s3|m3] '.repeat(
          5
        ),
      ].join('\n\n'),
      { resolveFootnote: (id) => Number(id.replace('s', '')) }
    );

    const makeExhibit = (
      id: string,
      figNum: number,
      layout: SelectedInlineProofExhibit['layout'],
      aspectRatio: number,
      afterBlockIndex: number
    ): SelectedInlineProofExhibit => ({
      media: {
        id,
        kind: 'record_scan',
        file: `https://example.org/${id}.png`,
        caption: `Archival facsimile ${id} documenting Exeter township land allotment and probate inventory.`,
        date_edtf: '1798-11-14',
        provenance: 'Rockingham County Registry of Deeds, Exeter, New Hampshire',
      },
      figNum,
      footnoteNums: [figNum],
      layout,
      aspectRatio,
      placement: 'continuation-inline',
      afterBlockIndex,
    });

    const exhibits: SelectedInlineProofExhibit[] = [
      makeExhibit('m1', 1, 'portrait-card', 0.68, 1),
      makeExhibit('m2', 2, 'panoramic-strip', 3.4, 2),
      makeExhibit('m3', 3, 'landscape-card', 1.45, 4),
    ];

    // 1. Single-column narrow portrait (trade-6x9) with 26 overflow events -> balanced standalone event split
    const tradePlans = paginateBiographyContinuationPages({
      continuationBlocks: blocks,
      blockIndexOffset: 0,
      continuationExhibits: exhibits,
      overflowEventCount: 26,
      colCount: 1,
      charsPerColLine: 62,
      maxColPt: 465,
      overflowEventRowHeightsPt: Array.from({ length: 26 }, (_, i) => (i % 4 === 0 ? 34 : 22)),
    });
    expect(tradePlans.length).toBeGreaterThanOrEqual(3);
    const totalEventsTrade = tradePlans.reduce((acc, pl) => acc + (pl.eventCount ?? 0), 0);
    expect(totalEventsTrade).toBe(26);

    // 2. Two-column mode with explicit maxPages=1 forces all overflow events onto the final prose page
    const cappedOne = paginateBiographyContinuationPages({
      continuationBlocks: blocks,
      blockIndexOffset: 0,
      continuationExhibits: exhibits.slice(0, 1),
      overflowEventCount: 8,
      colCount: 2,
      maxPages: 1,
    });
    expect(cappedOne).toHaveLength(1);
    expect(cappedOne[0]?.includeOverflowEvents).toBe(true);
    expect(cappedOne[0]?.eventCount).toBe(8);

    // 3. Two-column mode with maxPages=2 and 34 overflow events merges standalone slices into allowedStandalone
    const cappedTwo = paginateBiographyContinuationPages({
      continuationBlocks: blocks.slice(0, 2),
      blockIndexOffset: 0,
      continuationExhibits: [],
      overflowEventCount: 34,
      colCount: 2,
      maxPages: 2,
    });
    expect(cappedTwo).toHaveLength(2);
    expect(cappedTwo.reduce((acc, pl) => acc + (pl.eventCount ?? 0), 0)).toBe(34);
  });
});

describe('Migration Atlas multi-trim viewport topologies and compiler inline proof exhibit layouts', () => {
  it('renders Trans-Atlantic + Michigan dual-inset, North-America Michigan-only inset, and single-region portrait Migration Atlas plates across trims', () => {
    const siteConfig = makeSiteConfig();
    const person = makePerson('p_atlas_1', {
      full_name: 'Edward Garland',
      birth_edtf: '1740',
      birth_year: 1740,
      death_edtf: '1815',
      death_year: 1815,
    });

    const euroPlaces: Place[] = Array.from({ length: 7 }, (_, i) => ({
      id: `plc_eu_${i + 1}`,
      slug: `eu-${i + 1}`,
      name: `Norfolk Parish ${i + 1}`,
      full_name: `Norfolk Parish ${i + 1}, Norfolk, England`,
      place_type: 'town',
      parent_id: null,
      lat: 52.5 + i * 0.08,
      lng: 0.8 + i * 0.1,
      summary: 'East Anglian parish.',
    }));

    const michiganPlaces: Place[] = Array.from({ length: 9 }, (_, i) => ({
      id: `plc_mi_${i + 1}`,
      slug: `mi-${i + 1}`,
      name: `Michigan Town ${i + 1}`,
      full_name: `Michigan Town ${i + 1}, Ottawa County, Michigan, United States`,
      place_type: 'town',
      parent_id: null,
      lat: 42.78 + i * 0.09,
      lng: -86.1 + i * 0.11,
      summary: 'West Michigan settlement.',
    }));

    const eastCoastPlaces: Place[] = [
      {
        id: 'plc_ec_1',
        slug: 'exeter-nh',
        name: 'Exeter',
        full_name: 'Exeter, Rockingham County, New Hampshire, United States',
        place_type: 'town',
        parent_id: null,
        lat: 42.98,
        lng: -70.94,
        summary: 'New Hampshire town.',
      },
      {
        id: 'plc_ec_2',
        slug: 'ogden-ny',
        name: 'Ogden',
        full_name: 'Ogden, Monroe County, New York, United States',
        place_type: 'town',
        parent_id: null,
        lat: 43.15,
        lng: -77.8,
        summary: 'New York town.',
      },
      {
        id: 'plc_sub_cem',
        slug: 'rogers-cemetery',
        name: 'Rogers Cemetery',
        full_name: 'Rogers Cemetery, Allegany County, New York',
        place_type: 'homestead',
        parent_id: null,
        lat: 42.48,
        lng: -78.24,
        summary: 'Sub-municipal cemetery excluded from numbered hubs.',
        extensions: { place_type: 'cemetery' },
      },
      {
        id: 'plc_sub_ext',
        slug: 'old-church-site',
        name: 'First Parish Building',
        full_name: 'First Parish Building, Exeter, New Hampshire',
        place_type: 'town',
        parent_id: null,
        lat: 42.981,
        lng: -70.942,
        summary: 'Sub-municipal site via extensions.',
        extensions: { site_kind: 'church' },
      },
    ];

    const makeEventsForPlaces = (pls: readonly Place[]): ArchiveEvent[] =>
      pls.map((pl, idx) => ({
        id: `evt_atlas_${pl.id}`,
        title: `Migration stop at ${pl.name}`,
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: `${1745 + idx * 5}`,
        alternate_dates: [],
        place_id: pl.id,
        place_precision: 'city',
        summary: `Documented residence at ${pl.full_name}.`,
        severity_rank: 1,
        participants: [{ person_id: person.id, role: 'primary' }],
        sources: [],
        has_primary_source: true,
        display_date: `${1745 + idx * 5}`,
        year: 1745 + idx * 5,
        time_min: 1745 + idx * 5,
        time_max: 1745 + idx * 5,
        place_ancestors: [],
      }));

    const baseRedacted = (places: Place[], events: ArchiveEvent[]): RedactedBookArchive => ({
      edition: 'public',
      colophonNotice: 'Public Edition.',
      people: [person],
      events,
      residenceSpans: [],
      places,
      kinship: [],
      sources: [],
      media: [],
      narratives: [],
      dedication: '',
      excludedLivingPeopleCount: 0,
      excludedLivingMediaCount: 0,
      reviewFlags: [],
      reviewFlagsAcknowledged: false,
    });

    for (const trimPreset of [
      'quarto-8.5x11',
      'trade-6x9',
      'small-9x7-landscape',
      'us-letter-landscape',
    ] as const) {
      // A. Trans-Atlantic + Lower Michigan dual detail deck
      const allPlaces = [...euroPlaces, ...michiganPlaces, ...eastCoastPlaces];
      const dualRes = renderBookMigrationAtlasSvg(
        baseRedacted(allPlaces, makeEventsForPlaces(allPlaces)),
        [person],
        siteConfig,
        { trimPreset }
      );
      expect(dualRes.stopCount).toBeGreaterThanOrEqual(9);
      expect(dualRes.svg).toContain('<svg ');
      expect(dualRes.svg).not.toContain('Rogers Cemetery');

      // B. North America with Lower Michigan inset ONLY (no European stops)
      const naPlaces = [...michiganPlaces, ...eastCoastPlaces];
      const miOnlyRes = renderBookMigrationAtlasSvg(
        baseRedacted(naPlaces, makeEventsForPlaces(naPlaces)),
        [person],
        siteConfig,
        { trimPreset }
      );
      expect(miOnlyRes.stopCount).toBeGreaterThanOrEqual(5);
      expect(miOnlyRes.svg).toContain('<svg ');

      // C. Single-region portrait without detail deck (East Coast only)
      const ecOnlyRes = renderBookMigrationAtlasSvg(
        baseRedacted(eastCoastPlaces, makeEventsForPlaces(eastCoastPlaces)),
        [person],
        siteConfig,
        { trimPreset }
      );
      expect(ecOnlyRes.stopCount).toBe(2);
      expect(ecOnlyRes.svg).toContain('<svg ');
    }
  });

  it('compiles multi-trim books with portrait-card, panoramic-strip, and landscape-card inline proof exhibits, oversized opening paragraphs, and fullArchivePeople options', () => {
    const siteConfig = makeSiteConfig();
    const elderParent = makePerson('per_elder_parent', {
      full_name: 'Edward Garland Senior',
      birth_edtf: '1690',
      birth_year: 1690,
      death_edtf: '1758',
      death_year: 1758,
    });
    const subject = makePerson('per_proof_subject', {
      full_name: 'Daniel Garland',
      birth_edtf: '1725-04-12',
      birth_year: 1725,
      death_edtf: '1799-10-08',
      death_year: 1799,
      portrait_url: 'https://example.org/portrait_daniel.png',
    });

    const sources: SourceRecord[] = [
      {
        id: 'src_p1',
        citation: 'Rockingham County Registry of Deeds, Liber 44, Folio 18 (1762).',
        author: 'County Register',
        publisher: null,
        source_type: 'deed',
        repository: 'New Hampshire State Archives',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_p2',
        citation: 'Exeter Town Proprietors Sawmill & Bridge Survey Roll, Sheet 3 (1771).',
        author: 'Town Clerk',
        publisher: null,
        source_type: 'survey',
        repository: 'Exeter Historical Society',
        url: null,
        has_primary_source: true,
      },
      {
        id: 'src_p3',
        citation: 'Rockingham County Probate Estate File No. 1429, Inventory & Will (1799).',
        author: 'Probate Court',
        publisher: null,
        source_type: 'probate',
        repository: 'New Hampshire State Archives',
        url: null,
        has_primary_source: true,
      },
    ];

    const media: MediaItem[] = [
      {
        id: 'med_cameo',
        kind: 'portrait',
        person_id: subject.id,
        source_id: 'src_p1',
        file: 'https://example.org/portrait_daniel.png',
        caption: 'Miniature *portrait* of Daniel Garland | https://example.org/raw_link',
        provenance:
          'Garland Family Collection (https://example.org/prov), IO_0123456789abcdef0123456789abcdef -> Exeter',
      },
      {
        id: 'med_tall_proof',
        kind: 'record_scan',
        person_id: subject.id,
        source_id: 'src_p1',
        file: 'https://example.org/tall_deed.png',
        caption: 'Narrow vertical probate bond and seal attestation of Daniel Garland filed at Portsmouth.',
        date_edtf: '1762-06-14',
        provenance: 'New Hampshire State Archives',
      },
      {
        id: 'med_wide_panoramic',
        kind: 'record_scan',
        person_id: subject.id,
        source_id: 'src_p2',
        file: 'https://example.org/wide_ledger.png',
        caption:
          'Double-page panoramic township proprietors allotment schedule spanning Squamscott River lots.',
        date_edtf: '1771',
        provenance: 'Exeter Historical Society',
      },
      {
        id: 'med_stub_scan',
        kind: 'document_scan',
        person_id: 'per_stub_relative',
        source_id: 'src_p3',
        file: 'https://example.org/card_inventory.png',
        caption: 'Original widow dower receipt signed by Abigail Folsom before Rockingham probate register.',
        date_edtf: '1799-11-05',
        provenance: 'Rockingham Probate Registry',
      },
      {
        id: 'med_card_scan',
        kind: 'document_scan',
        person_id: subject.id,
        source_id: 'src_p3',
        file: 'https://example.org/card_inventory.png',
        caption: 'Estate appraisal summary of homestead buildings, orchard, and sawmill shares.',
        date_edtf: '1799-11-02',
        provenance: 'Rockingham Probate Registry',
      },
    ];

    // Oversized opening paragraph (> 1,600 chars) + single-newline >=160-char paragraphs + inline proof citations
    const oversizedOpener = Array.from(
      { length: 14 },
      (_, idx) =>
        `Sentence ${idx + 1} documents Daniel Garland’s continuous proprietorship of sawmill shares, timber lots, and town meeting offices in Exeter (recorded in Liber 44, Folio ${18 + idx}).`
    ).join(' ');

    const singleNewlinePair = [
      `${'First single-newline archival paragraph recording decennial parish rates, highway surveyor appointments, and bridge timber contracts across Rockingham County.'.repeat(2)}[^src_p2|med_wide_panoramic]`,
      `${'Second single-newline archival paragraph recording testamentary bequests, widow dower set-offs, and surviving grandchildren witnessed before county magistrates.'.repeat(2)}[^src_p3|med_card_scan]`,
    ].join('\n');

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-08T12:00:00Z',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 1,
          residence_spans: 0,
          places: 1,
          sources: sources.length,
          media: media.length,
          narratives: 1,
        },
      },
      people: [
        subject,
        makePerson('per_stub_relative', {
          full_name: 'Abigail Folsom',
          sex: 'F',
          birth_edtf: '1728',
          birth_year: 1728,
          death_edtf: '1801',
          death_year: 1801,
        }),
        makePerson('per_absorbed_bio', {
          full_name: 'Josiah Garland',
          birth_edtf: '1752',
          birth_year: 1752,
          death_edtf: '1822',
          death_year: 1822,
        }),
        makePerson('per_antiorphan_bio', {
          full_name: 'Nicholas Garland',
          birth_edtf: '1755',
          birth_year: 1755,
          death_edtf: '1830',
          death_year: 1830,
        }),
      ],
      events: [
        {
          id: 'evt_stub_1',
          title: 'Dower attestation of Abigail Folsom',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'probate',
          edtf_date: '1799-11-05',
          alternate_dates: [],
          place_id: 'plc_exeter',
          place_precision: 'city',
          summary: 'Widow dower release recorded at Portsmouth probate court.',
          severity_rank: 1,
          participants: [{ person_id: 'per_stub_relative', role: 'primary' }],
          sources: [
            { source_id: 'src_p1', confidence: 'high' },
            { source_id: 'src_p3', confidence: 'high' },
          ],
          has_primary_source: true,
          display_date: '5 November 1799',
          year: 1799,
          time_min: 1799,
          time_max: 1799,
          place_ancestors: [],
        },
        {
          id: 'evt_daniel_1',
          title: 'Birth of Daniel Garland',
          scope: 'personal',
          event_kind: 'point_event',
          category: 'birth',
          edtf_date: '1725-04-12',
          alternate_dates: [],
          place_id: 'plc_exeter',
          place_precision: 'city',
          summary: 'Born in Exeter.',
          severity_rank: 1,
          participants: [{ person_id: subject.id, role: 'primary' }],
          sources: [{ source_id: 'src_p1', confidence: 'high' }],
          has_primary_source: true,
          display_date: '12 April 1725',
          year: 1725,
          time_min: 1725,
          time_max: 1725,
          place_ancestors: [],
        },
      ],
      residence_spans: [],
      places: [
        {
          id: 'plc_exeter',
          slug: 'exeter-nh',
          name: 'Exeter',
          full_name: 'Exeter, Rockingham County, New Hampshire',
          place_type: 'town',
          parent_id: null,
          lat: 42.98,
          lng: -70.94,
          summary: 'Historic town on the Squamscott River.',
        },
      ],
      place_ancestors: {},
      kinship: [
        { from: subject.id, to: 'per_stub_relative', relation: 'spouse' },
        { from: subject.id, to: 'per_absorbed_bio', relation: 'parent' },
        { from: 'per_stub_relative', to: 'per_absorbed_bio', relation: 'parent' },
      ],
      sources,
      media,
      narratives: [
        {
          id: 'nar_daniel',
          slug: 'daniel-garland',
          kind: 'biography',
          subject_person_id: subject.id,
          title: 'Daniel Garland (1725–1799)',
          summary: 'Sawmill proprietor of Exeter.',
          body_md: `${oversizedOpener}[^src_p1|med_tall_proof]\n\n## Sawmill & Probate Records\n\n${singleNewlinePair}`,
          date_edtf: '1725',
          person_ids: [subject.id],
          place_ids: ['plc_exeter'],
          event_ids: ['evt_daniel_1'],
          source_ids: ['src_p1', 'src_p2', 'src_p3'],
          updated_at: '2026-12-08T12:00:00Z',
          has_primary_source: true,
        },
        {
          id: 'nar_absorbed',
          slug: 'josiah-garland',
          kind: 'biography',
          subject_person_id: 'per_absorbed_bio',
          title: 'Sawmill Stewardship on the Squamscott',
          summary: 'Concise two-paragraph biography absorbed wholly onto opener.',
          body_md:
            'Josiah Garland maintained the family fulling mill and river landing in Exeter throughout the 1780s.\n\nTown selectmen accounts confirm his service as surveyor of lumber and parish tithingman.',
          date_edtf: '1752',
          person_ids: ['per_absorbed_bio'],
          place_ids: ['plc_exeter'],
          event_ids: [],
          source_ids: ['src_p2'],
          updated_at: '2026-12-08T12:00:00Z',
          has_primary_source: true,
        },
        {
          id: 'nar_antiorphan',
          slug: 'nicholas-garland',
          kind: 'biography',
          subject_person_id: 'per_antiorphan_bio',
          title: 'Nicholas Garland (1755–1830)',
          summary: '',
          body_md: [
            'First medium archival paragraph detailing early apprenticeship and provincial militia service in Rockingham County during the 1770s. '.repeat(
              3
            ),
            'Second medium archival paragraph detailing post-war merchant ledger accounts, ship timber contracts, and town meetingmoderator duties. '.repeat(
              3
            ),
            'Third medium archival paragraph detailing county deeds, orchard boundaries, and pew proprietorship in the Exeter meetinghouse. '.repeat(
              3
            ),
            'Short concluding fourth paragraph summarizing final codicil witnesses in 1830.',
          ].join('\n\n'),
          date_edtf: '1755',
          person_ids: ['per_antiorphan_bio'],
          place_ids: ['plc_exeter'],
          event_ids: [],
          source_ids: ['src_p1'],
          updated_at: '2026-12-08T12:00:00Z',
          has_primary_source: true,
        },
      ],
    };

    const imageDimensionsByFile = {
      'https://example.org/portrait_daniel.png': { widthPx: 900, heightPx: 1200 },
      'https://example.org/tall_deed.png': { widthPx: 600, heightPx: 1100 },
      'https://example.org/wide_ledger.png': { widthPx: 2100, heightPx: 480 },
      'https://example.org/card_inventory.png': { widthPx: 1400, heightPx: 980 },
    } as const;

    for (const trimPreset of ['quarto-8.5x11', 'trade-6x9', 'small-9x7-landscape'] as const) {
      const compiled = compileArchivalBook({
        bundle,
        siteConfig,
        options: {
          trimPreset,
          edition: 'public',
          imageDimensionsByFile,
          fullArchivePeople: [elderParent, subject],
          fullArchiveKinship: [{ from: elderParent.id, to: subject.id, relation: 'parent' }],
        },
      });
      expect(compiled.pages.length % 2).toBe(0);
      expect(compiled.interiorHtml).toContain('proof-exhibit');
      const bioPage = compiled.pages.find((pg) => pg.kind === 'biography');
      expect(bioPage?.htmlContent).not.toContain('https://example.org/raw_link');
      expect(bioPage?.htmlContent).not.toContain('IO_0123456789abcdef0123456789abcdef');
      // Full-archive parent link passed via options resolves Edward Garland Senior on Daniel's pedigree!
      expect(compiled.interiorHtml).toContain('Edward Garland Senior');
    }
  });
});

describe('Additional multi-trim layout invariants: linear/disconnected pedigrees, left-heavy volume smoothing, and index/endnote polymorphism', () => {
  it('renders linear single-ancestor chains, disconnected ancestor slots, pruned continuation codes, and dense 15-slot compact landscape plates', () => {
    // 1. Linear 4-gen chain [1, 2, 4, 8] has 1 card per column -> minSameColDeltaU is Infinity & spanU === 0
    const makeChartWithNums = (
      chartCode: string,
      nums: readonly number[],
      continuationOn8?: string
    ): AhnentafelPedigreeChart => {
      const slots: AhnentafelSlot[] = nums.map((n) => {
        const col = (n <= 1 ? 0 : n <= 3 ? 1 : n <= 7 ? 2 : 3) as 0 | 1 | 2 | 3;
        return {
          ahnentafelNum: n,
          col,
          rowInCol: n - (1 << col),
          personId: n === 3 ? null : `p-${chartCode}-${n}`,
          name: n === 3 ? 'Living — Private' : `Ancestor ${n} Garland`,
          lifespan: n === 3 ? '' : '1740–1808',
          branchColor: '#1B2A4A',
          isRedactedLiving: n === 3,
          continuationChartCode: n === 8 ? continuationOn8 : undefined,
        };
      });
      const set = new Set(nums);
      const connectors = slots
        .filter((s) => s.ahnentafelNum > 1 && set.has(Math.floor(s.ahnentafelNum / 2)))
        .map((s) => ({
          childAhnentafel: Math.floor(s.ahnentafelNum / 2),
          parentAhnentafel: s.ahnentafelNum,
          kind: 'biological' as const,
        }));
      return {
        chartId: `id-${chartCode}`,
        chartCode,
        title: `Custom Root ${chartCode}`,
        subtitle: 'Four-Generation Ancestor Pedigree · 4 documented ancestors · Generations I–IV',
        maxDepth: 4,
        rootPersonId: `p-${chartCode}-1`,
        slots,
        connectors,
      };
    };

    const linearChain = makeChartWithNums('Chart 1', [1, 2, 4, 8], 'Chart 2');
    const prunedStub = makeChartWithNums('Chart 2', [1]);
    const packedLinear = packPedigreeChartsIntoPlates([linearChain, prunedStub], {
      trimPreset: 'quarto-8.5x11',
    });
    expect(packedLinear).toHaveLength(1);
    // Pruned Chart 2 continuation badge is stripped from #8!
    expect(
      packedLinear[0]?.charts[0]?.slots.find((s) => s.ahnentafelNum === 8)?.continuationChartCode
    ).toBeUndefined();
    const linearSvg = renderAhnentafelPedigreeChartSvg(packedLinear[0]!.charts[0]!, [], {
      trimPreset: 'trade-6x9',
    });
    expect(linearSvg).toContain('<svg ');

    // 2. Disconnected ancestor slot (#12 without #6) gets clean fallback contour coordinates
    const disconnected = makeChartWithNums('Chart 3', [1, 2, 3, 12]);
    const contour = computeCompactPedigreeContour(disconnected);
    expect(contour.uByAhnentafel.has(12)).toBe(true);

    // 3. Dense full 15-slot chart across compact trims exercises closed-form cardH/pitch refinement
    const full15 = makeChartWithNums('Chart 4', [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14, 15]);
    for (const trimPreset of ['small-9x7-landscape', 'trade-6x9', 'photo-10x8-landscape'] as const) {
      const svg15 = renderAhnentafelPedigreeChartSvg(full15, [], { trimPreset, interiorPageCount: 520 });
      expect(svg15).toContain('#15');
      expect(svg15).toContain('15 Garland');
    }
  });

  it('smooths left-heavy multi-volume boundaries, handles large exhibition photo galleries, and weights prose-free event-heavy dossiers', () => {
    const siteConfig = makeSiteConfig();
    const people: Person[] = Array.from({ length: 22 }, (_, idx) => {
      const yr = 1710 + idx * 4;
      return makePerson(`per_lh_${idx + 1}`, {
        full_name: `LeftHeavy Ancestor ${idx + 1}`,
        birth_edtf: `${yr}`,
        birth_year: yr,
        death_edtf: `${yr + 62}`,
        death_year: yr + 62,
        event_count: idx >= 10 ? 14 : 2,
      });
    });

    const kinship: KinshipEdge[] = [];
    for (let i = 0; i + 1 < people.length; i += 2) {
      kinship.push({ from: `per_lh_${i + 1}`, to: `per_lh_${i + 2}`, relation: 'spouse' });
    }

    const sources: SourceRecord[] = Array.from({ length: 16 }, (_, idx) => ({
      id: `src_lh_${idx + 1}`,
      citation: `County Land & Probate Register Liber ${idx + 1}, Folio ${idx * 7 + 3}.`,
      author: 'Clerk',
      publisher: null,
      source_type: 'deed',
      repository: 'County Archives',
      url: null,
      has_primary_source: true,
    }));

    // 22 exhibition family photos (>= 20 threshold) + 4 record scans + 1 non-renderable media URI
    const media: MediaItem[] = [
      ...Array.from({ length: 22 }, (_, idx) => ({
        id: `med_exh_${idx + 1}`,
        kind: 'family_photo' as const,
        person_id: `per_lh_${(idx % 6) + 1}`,
        source_id: `src_lh_${(idx % 16) + 1}`,
        file: `https://example.org/family_${idx + 1}.jpg`,
        caption: `Exhibition family group plate ${idx + 1}`,
      })),
      ...Array.from({ length: 4 }, (_, idx) => ({
        id: `med_prf_${idx + 1}`,
        kind: 'headstone' as const,
        person_id: `per_lh_${idx + 1}`,
        source_id: `src_lh_${idx + 1}`,
        file: `https://example.org/headstone_${idx + 1}.jpg`,
        caption: `Headstone ${idx + 1}`,
      })),
      {
        id: 'med_unrenderable',
        kind: 'document_scan',
        person_id: 'per_lh_1',
        file: 'not-an-image-uri',
        caption: 'Unrenderable note',
      },
    ];

    // Heavy narratives ONLY on first 8 people (left-heavy) while people 9..22 have 0 prose and 14 events each!
    const narratives: Narrative[] = people.slice(0, 8).map((p, idx) => ({
      id: `nar_lh_${idx + 1}`,
      slug: `lh-${p.slug}`,
      kind: 'biography',
      subject_person_id: p.id,
      title: `Dossier of ${p.full_name}`,
      summary: 'Extensive early biography.',
      body_md: `## Early Homestead\n\n${'Extensive colonial land deed and probate narrative prose. '.repeat(90)}[^src_lh_1]`,
      date_edtf: p.birth_edtf,
      person_ids: [p.id],
      place_ids: [],
      event_ids: [],
      source_ids: ['src_lh_1'],
      updated_at: '2026-12-08T12:00:00Z',
      has_primary_source: true,
    }));

    const bundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-08T12:00:00Z',
        counts: {
          people: people.length,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: sources.length,
          media: media.length,
          narratives: narratives.length,
        },
      },
      people,
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship,
      sources,
      media,
      narratives,
    };

    const plan = planArchivalBookVolumes({
      bundle,
      siteConfig,
      options: { trimPreset: 'trade-6x9' },
      targetVolumePages: 48,
      maxVolumePages: 64,
    });
    expect(plan.isMultiVolume).toBe(true);
    expect(plan.volumes.every((v) => v.estimatedPages <= 64 && v.estimatedPages % 2 === 0)).toBe(true);
  });

  it('formats string and citation-only endnote items and deduplicates case-insensitive ordinal and numeric index terms', () => {
    const geom = makeGeom('quarto-8.5x11', 260);

    // 1. Plain string endnotes and { citation } objects without id
    const stringNotes = paginateScholarlyEndnotes(
      ['First plain string archival citation.', 'Second plain string archival citation.'],
      geom
    );
    expect(stringNotes.pages).toHaveLength(1);
    expect(stringNotes.pages[0]?.htmlContent).toContain('First plain string archival citation.');

    const objNotes = paginateScholarlyEndnotes(
      [{ citation: 'Manuscript family Bible entry -- recorded 1842.' }, { citation: 12345 }],
      geom
    );
    expect(objNotes.pages).toHaveLength(1);
    expect(objNotes.pages[0]?.htmlContent).toContain('Manuscript family Bible entry');

    // 2. Ordinal ('1st'), street number ('1132 Alpine'), pure year ('1850'), empty term, and case-insensitive duplicate merge
    expect(resolveIndexCollationKey('1st Parish Meetinghouse, Exeter', 'place').letter).toBe('F');
    expect(resolveIndexCollationKey('1132 Alpine Ave NW, Grand Rapids', 'place').letter).toBe('G');
    expect(resolveIndexCollationKey('1132 Alpine Ave', 'place').letter).toBe('A');
    expect(resolveIndexCollationKey('1850', 'place').letter).toBe('#');

    const mergedIndex = paginateIndexSectionsBalanced(
      [
        { term: '   ', category: 'place', pages: [1] },
        { term: '1st Parish Meetinghouse, Exeter', category: 'place', pages: [10, 12], principalPages: [10] },
        { term: '1st parish meetinghouse, exeter', category: 'place', pages: [12, 18], principalPages: [18] },
      ],
      geom
    );
    expect(mergedIndex.placeEntries).toHaveLength(1);
    expect(mergedIndex.placeEntries[0]?.pages).toEqual([10, 12, 18]);
    expect(mergedIndex.placeEntries[0]?.principalPages).toEqual([10, 18]);
  });

  it('resolves legacy fullPeople/fullKinship ancestralContext shapes, chronological chapter grouping, dedication/proofMarks options, and Lulu job statuses', () => {
    expect(mapLuluStatusToBookPrintJobStatus('UNPAID')).toBe('created');
    expect(mapLuluStatusToBookPrintJobStatus('PAYMENT_IN_PROGRESS')).toBe('created');
    expect(mapLuluStatusToBookPrintJobStatus('NORMALIZING')).toBe('validating');
    expect(mapLuluStatusToBookPrintJobStatus('PRODUCTION_DELAYED')).toBe('ready_for_production');
    expect(mapLuluStatusToBookPrintJobStatus('IN_PRODUCTION')).toBe('in_production');
    expect(mapLuluStatusToBookPrintJobStatus('SHIPPED')).toBe('shipped');
    expect(mapLuluStatusToBookPrintJobStatus('ERROR')).toBe('rejected');
    expect(mapLuluStatusToBookPrintJobStatus('CANCELLED')).toBe('canceled');
    expect(mapLuluStatusToBookPrintJobStatus('UNRECOGNIZED')).toBe('created');

    const siteConfig = makeSiteConfig();
    const gp = makePerson('per_ctx_gp', {
      full_name: 'Hendrik Garland',
      birth_edtf: '1660',
      birth_year: 1660,
      death_edtf: '1730',
      death_year: 1730,
    });
    const parent = makePerson('per_ctx_parent', {
      full_name: 'Pieter Garland',
      birth_edtf: '1695',
      birth_year: 1695,
      death_edtf: '1768',
      death_year: 1768,
    });
    const child = makePerson('per_ctx_child', {
      full_name: 'Cornelis Garland',
      birth_edtf: '1732',
      birth_year: 1732,
      death_edtf: '1804',
      death_year: 1804,
    });
    const fullPeople = [gp, parent, child];
    const fullKinship: KinshipEdge[] = [
      { from: gp.id, to: parent.id, relation: 'parent' },
      { from: parent.id, to: child.id, relation: 'parent' },
    ];

    const baseBundle: ArchiveBundle = {
      meta: {
        build_mode: 'public',
        generated_at: '2026-12-08T12:00:00Z',
        counts: {
          people: 1,
          living_redacted: 0,
          events: 0,
          residence_spans: 0,
          places: 0,
          sources: 0,
          media: 0,
          narratives: 0,
        },
      },
      people: [child],
      events: [],
      residence_spans: [],
      places: [],
      place_ancestors: {},
      kinship: [],
      sources: [],
      media: [],
      narratives: [],
    };

    // 1. Bundle carrying `{ fullPeople, fullKinship }` ancestralContext + chronological grouping + dedication + proofMarks
    const legacyCtxBundle: ArchiveBundle & {
      readonly ancestralContext: {
        readonly fullPeople: readonly Person[];
        readonly fullKinship: readonly KinshipEdge[];
      };
    } = {
      ...baseBundle,
      ancestralContext: { fullPeople, fullKinship },
    };
    const bookFromBundleCtx = compileArchivalBook({
      bundle: legacyCtxBundle,
      siteConfig,
      options: {
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-matte',
        paperStock: '60lb-uncoated-white-color',
        chapterGrouping: 'chronological',
        dedication: 'For the rising generations of West Michigan.',
        proofMarks: true,
      },
    });
    expect(bookFromBundleCtx.interiorHtml).toContain('Hendrik Garland');
    expect(bookFromBundleCtx.interiorHtml).toContain('For the rising generations of West Michigan.');

    // 2. Options carrying `ancestralContext: { people, kinship }` and `{ fullPeople, fullKinship }`
    const optsWithPeopleCtx: BookCompileOptions & {
      readonly ancestralContext: {
        readonly people: readonly Person[];
        readonly kinship: readonly KinshipEdge[];
      };
    } = {
      trimPreset: 'photo-10x8-landscape',
      ancestralContext: { people: fullPeople, kinship: fullKinship },
    };
    const bookFromOptsPeople = compileArchivalBook({
      bundle: baseBundle,
      siteConfig,
      options: optsWithPeopleCtx,
    });
    expect(bookFromOptsPeople.interiorHtml).toContain('Hendrik Garland');

    const optsWithFullPeopleCtx: BookCompileOptions & {
      readonly ancestralContext: {
        readonly fullPeople: readonly Person[];
        readonly fullKinship: readonly KinshipEdge[];
      };
    } = {
      trimPreset: 'us-letter-landscape',
      ancestralContext: { fullPeople, fullKinship },
    };
    const bookFromOptsFull = compileArchivalBook({
      bundle: baseBundle,
      siteConfig,
      options: optsWithFullPeopleCtx,
    });
    expect(bookFromOptsFull.interiorHtml).toContain('Hendrik Garland');
  });

  it('stamps /BleedBox and /TrimBox across multi-chunk (>220 KiB) PDFs with binary image streams and supports in-place ArrayBuffer.transfer', () => {
    const encoder = new TextEncoder();
    const decoder = new TextDecoder('latin1');
    const binaryChunk = new Uint8Array(75_000);
    for (let i = 0; i < binaryChunk.byteLength; i += 1) {
      binaryChunk[i] = (i * 37 + 129) & 0xff;
    }
    const binaryLatin1 = decoder.decode(binaryChunk);

    // Construct a valid multi-object PDF > 220 KiB where /Type /Page objects straddle 64 KiB windows
    // and sit adjacent to large binary XObject image streams.
    const objects: Array<{ readonly id: number; readonly body: string }> = [
      { id: 1, body: '<< /Type /Catalog /Pages 2 0 R >>' },
      { id: 2, body: '<< /Type /Pages /Kids [4 0 R 6 0 R 8 0 R] /Count 3 >>' },
      {
        id: 3,
        body: `<< /Type /XObject /Subtype /Image /Length ${binaryChunk.byteLength} >>\nstream\n${binaryLatin1}\nendstream`,
      },
      { id: 4, body: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 630 810] /Contents 5 0 R >>' },
      {
        id: 5,
        body: `<< /Length ${binaryChunk.byteLength} >>\nstream\n${binaryLatin1}\nendstream`,
      },
      { id: 6, body: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 630 810] /Contents 7 0 R >>' },
      {
        id: 7,
        body: `<< /Length ${binaryChunk.byteLength} >>\nstream\n${binaryLatin1}\nendstream`,
      },
      { id: 8, body: '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 630 810] >>' },
    ];

    const parts: string[] = ['%PDF-1.4\n'];
    let offset = parts[0]!.length;
    const offsets = new Map<number, number>();
    for (const obj of objects) {
      offsets.set(obj.id, offset);
      const entry = `${obj.id} 0 obj\n${obj.body}\nendobj\n`;
      parts.push(entry);
      offset += entry.length;
    }
    const xrefStart = offset;
    parts.push(`xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`);
    for (const obj of objects) {
      parts.push(`${String(offsets.get(obj.id) ?? 0).padStart(10, '0')} 00000 n \n`);
    }
    parts.push(`trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`);

    const rawLatin1 = parts.join('');
    const rawPdf = new Uint8Array(rawLatin1.length);
    for (let i = 0; i < rawLatin1.length; i += 1) {
      rawPdf[i] = rawLatin1.charCodeAt(i) & 0xff;
    }
    expect(rawPdf.byteLength).toBeGreaterThan(220_000);

    const bleedBox = { x0: 0, y0: 0, x1: 630, y1: 810 };
    const trimBox = { x0: 9, y0: 9, x1: 621, y1: 801 };

    // Guard short/non-PDF input pass-through
    const tinyBytes = encoder.encode('short');
    expect(stampPdfPrepressBoxes(tinyBytes, bleedBox, trimBox)).toBe(tinyBytes);

    const copiedStamped = stampPdfPrepressBoxes(rawPdf, bleedBox, trimBox);
    // Input buffer remains intact when allowTransferInputBuffer is omitted
    expect(rawPdf.byteLength).toBeGreaterThan(220_000);

    const transferableCopy = new Uint8Array(rawPdf.byteLength);
    transferableCopy.set(rawPdf, 0);
    const transferredStamped = stampPdfPrepressBoxes(transferableCopy, bleedBox, trimBox, {
      allowTransferInputBuffer: true,
    });

    expect(transferredStamped).toEqual(copiedStamped);
    const inspected = inspectPdfPrepress(transferredStamped);
    expect(inspected.validHeader).toBe(true);
    expect(inspected.validEof).toBe(true);
    expect(inspected.bleedBoxPt).toEqual(bleedBox);
    expect(inspected.trimBoxPt).toEqual(trimBox);
    // All 3 /Page objects receive incremental /TrimBox updates
    const trimMatches = inspected.rawText.match(/\/TrimBox\s*\[9 9 621 801\]/g) ?? [];
    expect(trimMatches).toHaveLength(3);
  });
});

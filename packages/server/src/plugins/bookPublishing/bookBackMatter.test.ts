import type { SourceRecord } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import {
  computeBackMatterBoxMetrics,
  estimateWrappedLines,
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
import { computeInteriorGeometry } from './geometry.js';
import { BOOK_TRIM_PRESET_IDS, type BookIndexEntry, type BookTrimPresetId } from './types.js';

function makeGeom(trimPreset: BookTrimPresetId, interiorPageCount = 360) {
  return computeInteriorGeometry({
    trimPreset,
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    interiorPageCount,
  });
}

describe('computeBackMatterBoxMetrics', () => {
  it('computes synchronized live dimensions and column counts across all 6 trim presets', () => {
    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const geom = makeGeom(preset, 590);
      const metrics = computeBackMatterBoxMetrics(geom);

      expect(metrics.liveWidthPt).toBeGreaterThan(250);
      expect(metrics.contContentHeightPt).toBeGreaterThan(metrics.openerContentHeightPt);
      expect(metrics.openerContentHeightPt).toBeGreaterThan(240);

      if (preset === 'trade-6x9') {
        expect(metrics.isNarrowPortrait).toBe(true);
        expect(metrics.endnoteCols).toBe(1);
        expect(metrics.gazetteerCols).toBe(2);
        expect(metrics.indexCols).toBe(2);
        expect(metrics.liveWidthPt).toBeCloseTo(320.4, 1);
      } else if (preset === 'quarto-8.5x11') {
        expect(metrics.isTallPortrait).toBe(true);
        expect(metrics.gazetteerCols).toBe(2);
        expect(metrics.endnoteCols).toBe(2);
        expect(metrics.indexCols).toBe(2);
      } else if (preset === 'small-9x7-landscape') {
        expect(metrics.isCompactHeight).toBe(true);
        expect(metrics.gazetteerCols).toBe(2);
        expect(metrics.endnoteCols).toBe(2);
        expect(metrics.indexCols).toBe(3);
      } else {
        expect(metrics.gazetteerCols).toBe(3);
        expect(metrics.endnoteCols).toBe(2);
        expect(metrics.indexCols).toBe(3);
      }
    }
  });

  it('estimates wrapped lines accurately for long unbroken URLs and archival prose', () => {
    const urlText =
      'FamilySearch digital film https://www.familysearch.org/ark:/61903/3:1:3QS7-89MR-C4K2-981234567890 accessed 2026.';
    expect(estimateWrappedLines(urlText, 38)).toBeGreaterThanOrEqual(3);
    expect(estimateWrappedLines('', 40)).toBe(0);
  });
});

describe('Photo Plates: splitArchivalPlateCaption & packPhotoPlateChunks', () => {
  it('keeps concise <= 90-char captions intact and splits verbose captions at natural clause boundaries preserving 100% of text', () => {
    const shortCap = 'Portrait of Hannah Folsom at Exeter, New Hampshire, c. 1848';
    const shortRes = splitArchivalPlateCaption(shortCap);
    expect(shortRes.title).toContain('Portrait of Hannah Folsom');
    expect(shortRes.context).toBe('');

    const verboseColon =
      "NH Provincial Probate Estate File No. 429 (10 April 1726, Portsmouth): Original probate court attestation recording that 'Abigail Foulsham Widdow Relict of Deacon John Foulsham deceased' appeared before Probate Judge Richard Waldron.";
    const colonRes = splitArchivalPlateCaption(verboseColon);
    expect(colonRes.title).toBe('NH Provincial Probate Estate File No.\u00A0429 (10 April 1726, Portsmouth)');
    expect(colonRes.context).toContain('Original probate court attestation recording');
    expect(colonRes.context).toContain('Probate Judge Richard Waldron.');

    const verboseComma =
      '1858 Gillette’s Map of Monroe County, New York (Library of Congress), showing Ogden where Daniel and Hannah Gilman lived from 1815 to 1829 alongside brother-in-law Edward Covell.';
    const commaRes = splitArchivalPlateCaption(verboseComma);
    expect(commaRes.title.length).toBeLessThanOrEqual(96);
    expect(commaRes.title).toContain('Monroe County, New York');
    expect(commaRes.context).toContain('showing Ogden where Daniel and Hannah Gilman lived');
  });

  it('promotes verbose plates to 1-up hero pages on compact trims (small-9x7-landscape & trade-6x9) while pairing concise plates 2-up across all 6 trims', () => {
    const verbosePlates: PhotoPlatePackInput[] = [
      {
        caption:
          '1856 Matthews & Co. map of Centerville, Allegany County, New York (Library of Congress), showing South Hill during Hannah Folsom Gilman’s final decade there, including the homesteads of Luther Gilman, George Gilman, Joseph Crowell, and the graveyard beside J. Rogers (Rogers Cemetery).',
        date_edtf: '1856',
        provenance: 'Library of Congress Geography and Map Division, LCCN 2012593341, Washington, D.C.',
      },
      {
        caption:
          'NH Provincial Probate Estate File No. 429 (10 April 1726, Portsmouth): Original manuscript inventory of Deacon John Folsom Late of Exeter deceased totaling £1,053 16s. 0d. (house, barn, 9-acre home lot, pasture, 40 acres of land, fresh meadow, part of sawmill, carpenter, joiner, and wheelwright tools).',
        date_edtf: '1726-04-10',
        provenance: 'Rockingham County Probate Records, Vol. 10, pp. 311–316, New Hampshire State Archives.',
      },
    ];

    const concisePlates: PhotoPlatePackInput[] = [
      { caption: 'Homestead of Daniel Gilman in Ogden, New York', date_edtf: '1872' },
      { caption: 'First Parish Meetinghouse, Exeter, New Hampshire', date_edtf: '1890' },
    ];

    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const geom = makeGeom(preset, 590);
      expect(packPhotoPlateChunks([], geom)).toEqual([]);

      const packedVerbose = packPhotoPlateChunks(verbosePlates, geom, { firstPageIsSectionOpener: true });
      const packedConcise = packPhotoPlateChunks(concisePlates, geom, { firstPageIsSectionOpener: true });

      for (const chunk of [...packedVerbose, ...packedConcise]) {
        expect(chunk.estimatedHeightPt).toBeLessThanOrEqual(chunk.budgetHeightPt);
      }
      expect(packedConcise).toHaveLength(1);
      expect(packedConcise[0]?.layout).toBe('multi-2up');

      if (preset === 'small-9x7-landscape' || preset === 'trade-6x9') {
        expect(packedVerbose).toHaveLength(2);
        expect(packedVerbose.every((c) => c.layout === 'hero-1up')).toBe(true);
      }
    }
  });
});

describe('Gazetteer: paginateGazetteerByRowHeight (Uniform K-Page Row DP)', () => {
  function buildSamplePlaces(count: number): GazetteerPlaceInput[] {
    return Array.from({ length: count }, (_, idx) => {
      const n = idx + 1;
      const isLong = n % 3 === 0;
      return {
        id: `pla_${n}`,
        name: `Locality ${n}`,
        full_name: `Historic Township ${n}, Rockingham County, New Hampshire`,
        place_type: idx % 3 === 0 ? 'township' : 'parish',
        lat: 42.98 + idx * 0.01,
        lng: -70.94 - idx * 0.01,
        summary: isLong
          ? 'Principal colonial sawmill settlement, parish meetinghouse jurisdiction, and river landing documented across seventeen original land deeds, probate inventories, and town proprietor allotments between 1638 and 1775.'
          : 'Documented ancestral residence and parish locality recorded in vital registers and land deeds.',
      };
    });
  }

  it('partitions alternating tall thumbnail rows and short county rows uniformly across K pages without sparse openers or 1-card tail runts across all 6 trims', () => {
    const samplePlaces = buildSamplePlaces(37);
    const thumbIds = new Set<string>(['pla_3', 'pla_6', 'pla_12', 'pla_18', 'pla_24', 'pla_30']);

    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const geom = makeGeom(preset, 590);
      expect(paginateGazetteerByRowHeight([], geom)).toEqual([]);

      const pages = paginateGazetteerByRowHeight(samplePlaces, geom, {
        hasThumbnail: thumbIds,
        getRefsLabel: (pl) => `See pp. 12, 44–48 (${pl.id})`,
      });

      expect(pages.length).toBeGreaterThanOrEqual(2);
      const flattened = pages.flatMap((p) => p.items);
      expect(flattened).toHaveLength(samplePlaces.length);
      expect(pages[0]?.startNum).toBe(1);
      expect(pages[pages.length - 1]?.endNum).toBe(samplePlaces.length);

      for (const pg of pages) {
        expect(pg.estimatedHeightPt).toBeLessThanOrEqual(pg.budgetHeightPt);
        expect(pg.estimatedHeightPt / pg.budgetHeightPt).toBeGreaterThanOrEqual(0.48);
      }

      const lastPage = pages[pages.length - 1];
      expect(lastPage?.items.length).toBeGreaterThan(1);
    }
  });
});

describe('Scholarly Endnotes: paginateScholarlyEndnotes', () => {
  it('formats SourceRecord items automatically and handles empty input', () => {
    const geom = makeGeom('quarto-8.5x11', 240);
    expect(paginateScholarlyEndnotes([], geom).pages).toEqual([]);

    const sourceRecords: SourceRecord[] = [
      {
        id: 'src_1',
        citation:
          'Vital Records of Hingham, Massachusetts (Boston: New England Historic Genealogical Society, 1911), p. 14.',
        source_type: 'vital_register',
        repository: 'New England Historic Genealogical Society',
      },
    ];
    const out = paginateScholarlyEndnotes(sourceRecords, geom);
    expect(out.pages).toHaveLength(1);
    expect(out.pages[0]?.htmlContent).toContain('<em>Vital Records of Hingham</em>');
  });

  it('uses top-level comma-clause fallback when a mega-clause exceeds 8 lines without semicolons or periods instead of flushing early', () => {
    const commaClausesHtml = Array.from(
      { length: 22 },
      (_, idx) =>
        `conveying parcel ${idx + 1} of <em>Old Norfolk County Deeds</em> bounded north by Exeter River and west by highway lot ${100 + idx}`
    ).join(', ');
    const fullHtml = `Rockingham Land Office Abstract; ${commaClausesHtml}.`;

    const split = splitCitationHtmlAtClauseBoundary(fullHtml, '14. ', 52, 20, 2.6);
    expect(split).not.toBeNull();
    const p1Wrapped = estimateWrappedLines(`14. ${split?.part1Plain ?? ''}`, 52);
    expect(p1Wrapped).toBeGreaterThanOrEqual(12);
    expect(p1Wrapped).toBeLessThanOrEqual(20);
    expect((split?.part1Html.match(/<em\b/g) ?? []).length).toBe(
      (split?.part1Html.match(/<\/em>/g) ?? []).length
    );
    expect((split?.part2Html.match(/<em\b/g) ?? []).length).toBe(
      (split?.part2Html.match(/<\/em>/g) ?? []).length
    );
  });

  it('splits mega-citations cleanly outside HTML tags, fills <72%-full mid-stream pages via comma/clause splits, and rebalances trailing 3–4 pages across all 6 trims', () => {
    const items: Array<{ readonly text: string; readonly html: string }> = [];

    for (let i = 1; i <= 9; i += 1) {
      const text = `Rockingham County Probate Records, Vol. ${i}, pp. 110–118, Estate of Edward Gilman (${1650 + i}), New Hampshire State Archives, Concord, recording homestead parcels, sawmill shares, and household inventory items.`;
      items.push({
        text,
        html: `<em>Rockingham County Probate Records</em>, Vol. ${i}, pp. 110–118, Estate of Edward Gilman (${1650 + i}), New Hampshire State Archives, Concord, recording homestead parcels, sawmill shares, and household inventory items.`,
      });
    }

    // Mega-citation #10 with semicolon clauses (> single-page capacity on every trim)
    const clausesPlain: string[] = [];
    const clausesHtml: string[] = [];
    for (let c = 1; c <= 28; c += 1) {
      clausesPlain.push(
        `Old Norfolk County Deeds, Book ${c}, fol. ${c * 12}, recorded 14 October ${1652 + c}, conveying forty acres of upland and marsh along Exeter River bounded by Moses Gilman and John Folsom (FamilySearch FHL Film 00813456${c}, image ${200 + c})`
      );
      clausesHtml.push(
        `<em>Old Norfolk County Deeds</em>, Book ${c}, fol. ${c * 12}, recorded 14 October ${1652 + c}, conveying forty acres of upland and marsh along Exeter River bounded by Moses Gilman and John Folsom (<em>FamilySearch</em> FHL Film 00813456${c}, image ${200 + c})`
      );
    }
    items.push({
      text: `${clausesPlain.join('; ')}.`,
      html: `${clausesHtml.join('; ')}.`,
    });

    // Mega-citation #11 with ONLY comma-separated clauses (no semicolons or periods mid-citation!)
    const commaOnlyPlain = Array.from(
      { length: 44 },
      (_, k) =>
        `household member ${k + 1} enumerated in 1850 U.S. Federal Census Allegany County New York Centerville dwelling ${40 + k}`
    ).join(', ');
    const commaOnlyHtml = Array.from(
      { length: 44 },
      (_, k) =>
        `household member ${k + 1} enumerated in <em>1850 U.S. Federal Census</em> Allegany County New York Centerville dwelling ${40 + k}`
    ).join(', ');
    items.push({
      text: `${commaOnlyPlain}.`,
      html: `${commaOnlyHtml}.`,
    });

    for (let i = 12; i <= 32; i += 1) {
      const text = `1860 U.S. Federal Census, Clinton County, Michigan, population schedule, Dallas Township, p. ${i * 5}, dwelling ${i * 3}, family ${i * 3}, Luther Gilman household; NARA microfilm M653, roll 540, National Archives, Washington.`;
      items.push({
        text,
        html: `1860 U.S. Federal Census, Clinton County, Michigan, population schedule, Dallas Township, p. ${i * 5}, dwelling ${i * 3}, family ${i * 3}, Luther Gilman household; <em>NARA</em> microfilm M653, roll 540, National Archives, Washington.`,
      });
    }

    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const geom = makeGeom(preset, 590);
      const result = paginateScholarlyEndnotes(items, geom, (it) => it);

      expect(result.pages.length).toBeGreaterThanOrEqual(3);

      const seenNums = new Set<number>();
      for (const pg of result.pages) {
        expect(pg.totalEstimatedLines).toBeLessThanOrEqual(pg.maxLinesBudget);
        const openEm = (pg.htmlContent.match(/<em\b/g) ?? []).length;
        const closeEm = (pg.htmlContent.match(/<\/em>/g) ?? []).length;
        expect(openEm).toBe(closeEm);

        for (const seg of pg.segments) {
          seenNums.add(seg.citationNum);
        }
      }
      expect(seenNums.size).toBe(items.length);

      const cit10Segs = result.pages.flatMap((p) => p.segments.filter((s) => s.citationNum === 10));
      expect(cit10Segs.length).toBeGreaterThanOrEqual(2);
      expect(cit10Segs[0]?.isContinuation).toBe(false);
      expect(cit10Segs[0]?.continuesToNextPage).toBe(true);
      expect(cit10Segs[1]?.isContinuation).toBe(true);

      const cit11Segs = result.pages.flatMap((p) => p.segments.filter((s) => s.citationNum === 11));
      expect(cit11Segs.length).toBeGreaterThanOrEqual(2);
      expect(cit11Segs[0]?.continuesToNextPage).toBe(true);
      expect(cit11Segs[1]?.isContinuation).toBe(true);

      expect(result.pages.some((p) => p.subtitle.includes('(cont.)'))).toBe(true);

      for (const pg of result.pages) {
        expect(pg.totalEstimatedLines / pg.maxLinesBudget).toBeGreaterThanOrEqual(0.54);
      }
    }
  });
});

describe('Index Collation & Uniform K-Page Balanced Partitioner', () => {
  it('collates Dutch leading-apostrophe toponyms and street-numbered addresses under A–Z instead of #', () => {
    const gravenhage = resolveIndexCollationKey("'s-Gravenhage, South Holland, Netherlands", 'place');
    expect(gravenhage.letter).toBe('G');
    expect(gravenhage.letter).not.toBe('#');
    expect(gravenhage.displayTerm).toBe('’s-Gravenhage, South Holland, Netherlands');

    const heerArends = resolveIndexCollationKey('‘s-Heer Arendskerke, Zeeland, Netherlands', 'place');
    expect(heerArends.letter).toBe('H');
    expect(heerArends.displayTerm).toBe('’s-Heer Arendskerke, Zeeland, Netherlands');

    const heerenhoek = resolveIndexCollationKey('’s-Heerenhoek, Borsele, Zeeland', 'place');
    expect(heerenhoek.letter).toBe('H');
    expect(heerenhoek.displayTerm).toBe('’s-Heerenhoek, Borsele, Zeeland');

    const tZandt = resolveIndexCollationKey("'t Zandt, Groningen, Netherlands", 'place');
    expect(tZandt.letter).toBe('Z');
    expect(tZandt.displayTerm).toBe('’t Zandt, Groningen, Netherlands');

    const fullAddr = resolveIndexCollationKey(
      '1132 Alpine Ave NW, Grand Rapids, Michigan, United States',
      'place'
    );
    expect(fullAddr.displayTerm).toBe('Grand Rapids, Michigan — 1132 Alpine Ave NW');
    expect(fullAddr.letter).toBe('G');

    const streetOnly = resolveIndexCollationKey('1132 Alpine Ave NW', 'place');
    expect(streetOnly.displayTerm).toBe('Alpine Ave NW — 1132');
    expect(streetOnly.letter).toBe('A');

    const ordinalStreet = resolveIndexCollationKey('420 4th Street NW', 'place');
    expect(ordinalStreet.letter).toBe('F');
  });

  it('coalesces small dual-section indexes onto a single page and coalesces sparse branch Personal Names with opening Historic Places', () => {
    const smallEntries: BookIndexEntry[] = [
      { term: 'Gilman, Edward (1617–1653)', category: 'person', pages: [2, 3, 4], principalPages: [2] },
      { term: 'Fostrom, Anders', category: 'person', pages: [12] },
      { term: 'Fostrum, Erik', category: 'person', pages: [15] },
      { term: "'s-Heerenhoek, Zeeland", category: 'place', pages: [8, 22], principalPages: [22] },
      { term: '1132 Alpine Ave NW, Grand Rapids, Michigan', category: 'place', pages: [19] },
    ];

    const geom = makeGeom('quarto-8.5x11', 120);
    expect(paginateIndexSectionsBalanced([], geom).pages).toEqual([]);

    const res = paginateIndexSectionsBalanced(smallEntries, geom);
    expect(res.pages).toHaveLength(1);
    expect(res.pages[0]?.sections).toHaveLength(2);
    expect(res.pages[0]?.htmlContent).toContain('Index of Personal Names');
    expect(res.pages[0]?.htmlContent).toContain('Index of Historic Places');
    expect(res.pages[0]?.htmlContent).toContain('See also');
    expect(res.pages[0]?.htmlContent).not.toContain('>#<');

    // Branch volume scenario: 15 people + 120 places should coalesce the opening places chunk onto Page 1!
    const branchEntries: BookIndexEntry[] = [
      ...Array.from({ length: 15 }, (_, idx) => ({
        term: `Maat, Ancestor ${idx + 1} (${1840 + idx}–${1910 + idx})`,
        category: 'person' as const,
        pages: [10 + idx, 24 + idx],
        principalPages: [10 + idx],
      })),
      ...Array.from({ length: 120 }, (_, idx) => ({
        term: `Grand Rapids Locality ${idx + 1}, Kent County, Michigan`,
        category: 'place' as const,
        pages: [12 + idx, 48 + idx, 96 + idx, 144 + idx],
        principalPages: [144 + idx],
      })),
    ];

    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const branchGeom = makeGeom(preset, 520);
      const branchRes = paginateIndexSectionsBalanced(branchEntries, branchGeom);
      expect(branchRes.pages.length).toBeGreaterThanOrEqual(2);
      expect(branchRes.pages[0]?.sections).toHaveLength(2);
      for (const pg of branchRes.pages) {
        expect(pg.estimatedHeightPt).toBeLessThanOrEqual(pg.budgetHeightPt);
        expect(pg.estimatedHeightPt / pg.budgetHeightPt).toBeGreaterThanOrEqual(0.5);
      }
    }
  });

  it('eliminates trailing index runts and locator overflows across all 6 trim presets via Uniform K-Page Partitioning', () => {
    const entries: BookIndexEntry[] = [];
    const surnames = [
      'Burton',
      'Clark',
      'Eno',
      'Folsom',
      'Gilman',
      'Haines',
      'Maverick',
      'Rysse',
      'Smith',
      'Thing',
    ];
    for (let i = 0; i < 52; i += 1) {
      const surname = surnames[i % surnames.length] ?? 'Gilman';
      entries.push({
        term: `${surname}, Ancestor ${i + 1} (${1580 + i}–${1645 + i})`,
        category: 'person',
        pages: [2 + i, 14 + i, 28 + i, 55 + i, 102 + i],
        principalPages: [14 + i],
      });
    }

    const placePrefixes = [
      "'s-Gravenhage, Netherlands",
      '1132 Alpine Ave NW, Grand Rapids, Michigan',
      'Allegany County, New York',
      'Boston, Suffolk County, Massachusetts',
      'Caston, Norfolk, England',
      'Centerville, Allegany County, New York',
      'Dallas Township, Clinton County, Michigan',
      'Exeter, Rockingham County, New Hampshire',
      'Hingham, Plymouth County, Massachusetts',
      'Ipswich, Essex County, Massachusetts',
      'Kensington, Rockingham County, New Hampshire',
      'Monroe County, New York',
      'New Durham, Strafford County, New Hampshire',
      'Ogden, Monroe County, New York',
      'Portsmouth, Rockingham County, New Hampshire',
      'Rockingham County, New Hampshire',
      'Saham Toney, Norfolk, England',
      'Walden, Caledonia County, Vermont',
      'York County, Maine',
    ];
    for (let i = 0; i < 84; i += 1) {
      const base = placePrefixes[i % placePrefixes.length] ?? 'Exeter, New Hampshire';
      const pages = Array.from({ length: 14 }, (_, k) => 5 + i * 2 + k * 19);
      entries.push({
        term: `${base} (District ${i + 1})`,
        category: 'place',
        pages,
        principalPages: [pages[pages.length - 1] ?? 5],
      });
    }

    for (const preset of BOOK_TRIM_PRESET_IDS) {
      const geom = makeGeom(preset, 610);
      const res = paginateIndexSectionsBalanced(entries, geom);

      expect(res.personEntries).toHaveLength(52);
      expect(res.placeEntries).toHaveLength(84);
      expect(res.pages.length).toBeGreaterThanOrEqual(3);

      for (const pg of res.pages) {
        expect(pg.estimatedHeightPt).toBeLessThanOrEqual(pg.budgetHeightPt);
        expect(pg.estimatedHeightPt / pg.budgetHeightPt).toBeGreaterThanOrEqual(0.48);
        expect(pg.htmlContent).not.toContain('<div class="index-letter">#');
      }
    }
  });

  it('covers splitArchivalPlateCaption, splitCitationHtmlAtClauseBoundary, resolveIndexCollationKey, and duplicate index merging edge cases', () => {
    // splitArchivalPlateCaption edge cases
    expect(splitArchivalPlateCaption('', '')).toEqual({ title: '', context: '' });
    expect(splitArchivalPlateCaption('', 'Fallback Title')).toEqual({ title: 'Fallback Title', context: '' });
    const semiCap = splitArchivalPlateCaption(
      'County courthouse ledger from 1872; transcribed directly from microfilm reel four preserved in the state historical archives.'
    );
    expect(semiCap.title).toBe('County courthouse ledger from 1872');
    expect(semiCap.context).toContain('transcribed directly');

    const periodCap = splitArchivalPlateCaption(
      'Survey of St. Clair Parish registers in 1872. Detailed marginalia recorded by the county clerk across three volumes.'
    );
    expect(periodCap.title).toBe('Survey of St. Clair Parish registers in 1872');

    const commaCap = splitArchivalPlateCaption(
      'Homestead barn near Springfield, Sangamon County, Illinois, photographed immediately following the spring thaw of 1889'
    );
    expect(commaCap.title).toContain('Sangamon County');
    expect(commaCap.context.length).toBeGreaterThan(0);

    const noPunctSpace = splitArchivalPlateCaption(
      'Unpunctuated archival plate description spanning many words without any clause separators anywhere in this long caption text'
    );
    expect(noPunctSpace.title.length).toBeLessThanOrEqual(88);
    expect(noPunctSpace.context.length).toBeGreaterThan(0);

    const noPunctNoSpace = splitArchivalPlateCaption('X'.repeat(120));
    expect(noPunctNoSpace.title).toHaveLength(88);
    expect(noPunctNoSpace.context).toHaveLength(32);

    // splitCitationHtmlAtClauseBoundary edge cases: empty, no candidates, self-closing tag, parens, Pass 2 fallback
    expect(splitCitationHtmlAtClauseBoundary('   ', '1. ', 40, 10, 2)).toBeNull();
    expect(splitCitationHtmlAtClauseBoundary('UnbrokenTokenWithoutSpaces', '1. ', 40, 10, 2)).toBeNull();

    const htmlWithParenAndTag =
      'County probate docket (volume twelve; note inside parens. second inside parens, third inside parens)<br/> ' +
      '<em>Long italic volume title that spans multiple lines without breaking inside the emphasis element</em> ' +
      'additional archival repository provenance words extending past the single page line limit.';
    const splitRes = splitCitationHtmlAtClauseBoundary(htmlWithParenAndTag, '12. ', 32, 6, 1.5);
    expect(splitRes).not.toBeNull();
    expect(splitRes?.part1Plain.length).toBeGreaterThan(0);
    expect(splitRes?.part2Plain.length).toBeGreaterThan(0);

    // Tight maxLinesAllowed where Pass 1 fails and Pass 2 succeeds or returns null
    const pass2Html = `Lead clause; <em>${'unbreakable italic segment '.repeat(14)}</em> trailing provenance words for continuation.`;
    const pass2Res = splitCitationHtmlAtClauseBoundary(pass2Html, '14. ', 32, 12, 1);
    expect(pass2Res).not.toBeNull();

    // resolveIndexCollationKey edge cases
    expect(resolveIndexCollationKey('   ', 'place')).toEqual({ displayTerm: '', letter: 'A', sortKey: '' });
    expect(resolveIndexCollationKey('Unknown, Maja', 'person').displayTerm).toBe('Maja (1747–1815)');
    expect(resolveIndexCollationKey('UNK, Eleanor', 'person').displayTerm).toBe('Eleanor (—)');
    expect(resolveIndexCollationKey('42 Oak Street', 'place').displayTerm).toBe('Oak Street — 42');
    expect(resolveIndexCollationKey('4th Street NW', 'place').letter).toBe('F');
    expect(resolveIndexCollationKey('999 Main Street', 'place').letter).toBe('M');
    expect(resolveIndexCollationKey('1880', 'place').letter).toBe('#');
    expect(resolveIndexCollationKey("'t Harde, Gelderland", 'place').letter).toBe('H');

    // Duplicate merging + empty term skipping in paginateIndexSectionsBalanced
    const geom = makeGeom('trade-6x9', 200);
    const mergedRes = paginateIndexSectionsBalanced(
      [
        { term: '   ', category: 'person', pages: [1] },
        { term: 'Alder, Elena', category: 'person', pages: [5, 12], principalPages: [5] },
        { term: 'alder, elena', category: 'person', pages: [12, 20], principalPages: [20] },
        { term: 'Cedar Valley, Illinois, USA', category: 'place', pages: [5] },
      ],
      geom
    );
    expect(mergedRes.personEntries).toHaveLength(1);
    expect(mergedRes.personEntries[0]?.pages).toEqual([5, 12, 20]);
    expect(mergedRes.personEntries[0]?.principalPages).toEqual([5, 20]);
  });

  it('covers paginateGazetteerByRowHeight empty, single-page, compact-height thumbnail, oversized row, and orphan donation branches', () => {
    const tradeGeom = makeGeom('trade-6x9', 220);
    const compactLandscapeGeom = makeGeom('small-9x7-landscape', 220);

    expect(paginateGazetteerByRowHeight([], tradeGeom)).toEqual([]);

    const singlePlace: GazetteerPlaceInput[] = [
      {
        id: 'pl-1',
        name: 'Cedar Valley',
        full_name: 'Cedar Valley, Sangamon County, Illinois',
        place_type: 'township',
        lat: 39.8,
        lng: -89.65,
      },
    ];
    const singlePage = paginateGazetteerByRowHeight(singlePlace, tradeGeom, {
      hasThumbnail: new Set(['pl-1']),
      getRefsLabel: () => 'pp. 12, 44',
    });
    expect(singlePage).toHaveLength(1);
    expect(singlePage[0]?.items).toHaveLength(1);

    // Multi-page gazetteer on compact landscape with function hasThumbnail and an oversized long-description locality
    const places: GazetteerPlaceInput[] = Array.from({ length: 19 }, (_, idx) => ({
      id: `pl-gz-${idx + 1}`,
      name: `Township ${idx + 1}`,
      full_name:
        idx === 0
          ? `Oversized Historic Parish ${'With Extended Archival Gazetteer Provenance Notes '.repeat(14)}`
          : `Township ${idx + 1}, Osceola County, Michigan`,
      place_type: 'township',
      lat: 43.9 + idx * 0.02,
      lng: -85.3 - idx * 0.02,
    }));
    const compactPages = paginateGazetteerByRowHeight(places, compactLandscapeGeom, {
      hasThumbnail: (pl) => pl.id.endsWith('1') || pl.id.endsWith('3') || pl.id.endsWith('5'),
      getRefsLabel: (pl) => `pp. ${pl.id.slice(-1)}, 88, 102`,
    });
    expect(compactPages.length).toBeGreaterThanOrEqual(2);
    expect(compactPages.reduce((sum, p) => sum + p.items.length, 0)).toBe(places.length);
  });

  it('handles gazetteer orphan-card donation, oversized single row, and Pass-2 endnote splitting across long italic spans', () => {
    // 1. Gazetteer pagination with an oversized single card row and odd card count triggering orphan donation
    const oversizedPlaces: GazetteerPlaceInput[] = [
      {
        id: 'plc_mega',
        name: 'Riverbend Mega Township',
        full_name: 'Riverbend Mega Township, Kent County, Michigan, United States',
        place_type: 'town',
        lat: 42.9,
        lng: -85.6,
        summary: 'Extended historical gazetteer survey covering land patents and township records. '.repeat(
          28
        ),
      },
      ...Array.from({ length: 11 }, (_, idx) => ({
        id: `plc_g_${idx}`,
        name: `Township ${idx + 1}`,
        full_name: `Township ${idx + 1}, Kent County, Michigan`,
        place_type: 'town',
        lat: 42.8 + idx * 0.01,
        lng: -85.5,
        summary: `Historical locality summary ${idx + 1} for Sidney Jones and Alex Garcia records.`,
      })),
    ];
    const gazPages = paginateGazetteerByRowHeight(oversizedPlaces, makeGeom('trade-6x9', 220));
    expect(gazPages.length).toBeGreaterThanOrEqual(2);
    expect(gazPages.flatMap((p) => p.items)).toHaveLength(12);

    // 2. splitCitationHtmlAtClauseBoundary Pass 2 fallback: long unbreakable <em>...</em> spanning the tail window
    const longEmTail = `<em>${'UnbreakableItalicArchivalTitleSegment '.repeat(35)}</em>`;
    const splitRes = splitCitationHtmlAtClauseBoundary(
      `Lead archival citation clause for Sidney Jones; ${longEmTail} trailing note.`,
      '1. ',
      42,
      14,
      1
    );
    expect(splitRes).not.toBeNull();
    expect(splitRes?.part1Html).toContain('Lead archival citation');
    expect(splitRes?.part2Html).toContain('<em>');

    // 3. Single massive endnote spanning >2 pages triggers single-citation continuation subtitle (`Citations 1–1 (cont.) of 1`)
    const megaSource: SourceRecord = {
      id: 'src_mega',
      source_type: 'original',
      citation: Array.from(
        { length: 45 },
        (_, idx) =>
          `Kent County Deed Liber ${idx + 1}, folio ${100 + idx}, Sidney Jones grant in Riverbend Township`
      ).join('; '),
      repository: 'State Archives of Michigan',
    };
    const endnoteOut = paginateScholarlyEndnotes([megaSource], makeGeom('trade-6x9', 120));
    expect(endnoteOut.pages.length).toBeGreaterThanOrEqual(2);
    expect(endnoteOut.pages[1]?.subtitle).toContain('1–1 (cont.)');

    // 4. splitArchivalPlateCaption across all delimiter tiers (colon, dash, semicolon, period, comma, word-fallback, unbroken-fallback)
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph: taken from the south meadow facing the timber barn and orchard in late autumn 1894'
      ).title
    ).toBe('Riverbend Township Homestead Photograph');
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph — taken from the south meadow facing the timber barn and orchard in late autumn 1894'
      ).title
    ).toBe('Riverbend Township Homestead Photograph');
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph; taken from the south meadow facing the timber barn and orchard in late autumn 1894'
      ).title
    ).toBe('Riverbend Township Homestead Photograph');
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph. Taken from the south meadow facing the timber barn and orchard in late autumn 1894'
      ).title
    ).toBe('Riverbend Township Homestead Photograph');
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph, Kent County, Michigan, taken from the south meadow facing the timber barn in 1894'
      ).context
    ).toContain('1894');
    expect(
      splitArchivalPlateCaption(
        'Riverbend Township Homestead Photograph taken from the south meadow facing the timber barn and orchard during late autumn harvest 1894'
      ).context.length
    ).toBeGreaterThan(10);
    expect(splitArchivalPlateCaption('A'.repeat(110)).title.length).toBe(88);

    // 5. defaultFormatter fallback for plain { citation } object & raw string items + resolveIndexCollationKey ordinals & numeric fallback
    const mixedEndnotes = paginateScholarlyEndnotes(
      [
        { citation: 'Plain citation object for Sidney Jones' },
        'Bare archival string citation',
      ] as unknown as SourceRecord[],
      makeGeom('trade-6x9', 120)
    );
    expect(mixedEndnotes.pages[0]?.htmlContent).toContain('Plain citation object');
    expect(mixedEndnotes.pages[0]?.htmlContent).toContain('Bare archival string citation');
    expect(resolveIndexCollationKey('4th Street NW', 'place').letter).toBe('F');
    expect(resolveIndexCollationKey('1945', 'place').letter).toBe('#');
    expect(resolveIndexCollationKey('"Quoted Place"', 'place').letter).toBe('Q');
  });
});

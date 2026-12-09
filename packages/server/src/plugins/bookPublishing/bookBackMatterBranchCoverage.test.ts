import { describe, expect, it } from 'vitest';
import {
  paginateGazetteerByRowHeight,
  paginateIndexSectionsBalanced,
  paginateScholarlyEndnotes,
  resolveIndexCollationKey,
  splitCitationHtmlAtClauseBoundary,
} from './bookBackMatter.js';
import { computeInteriorGeometry } from './geometry.js';
import type { BookIndexEntry } from './types.js';

function makeGeom(trimPreset: 'trade-6x9' | 'quarto-8.5x11' | 'small-9x7-landscape' = 'trade-6x9') {
  return computeInteriorGeometry({
    trimPreset,
    binding: 'hardcover-casewrap-glossy',
    paperStock: '80lb-coated-white-color',
    interiorPageCount: 240,
  });
}

describe('bookBackMatter branch coverage', () => {
  it('covers defaultFormatter fallbacks, forced multi-page citation splits, and Stage 2 tail repacking', () => {
    const geom = makeGeom('trade-6x9');

    // Empty items
    expect(paginateScholarlyEndnotes([], geom).pages).toEqual([]);

    // Plain string items and citation-object items exercising defaultFormatter branches
    const mixedItems: unknown[] = [
      { citation: 'County Probate Register, Liber 4, Folio 12, Springfield, Illinois.' },
      'Plain archival note entry without SourceRecord shape.',
    ];
    const mixedRes = paginateScholarlyEndnotes(mixedItems, geom);
    expect(mixedRes.pages.length).toBe(1);
    expect(mixedRes.pages[0]?.segments[0]?.plainText).toContain('County Probate Register');
    expect(mixedRes.pages[0]?.segments[1]?.plainText).toContain('Plain archival note');

    // Huge single citation that exceeds an entire page alone (triggers forcedSplit & unsplit fallback)
    const hugeUnbreakable = `ArchivalRoll${'X'.repeat(3500)}`;
    const hugeClause = Array.from(
      { length: 90 },
      (_, idx) => `Clause ${idx + 1} recorded in County Deed Book ${idx + 10}, folio ${idx + 20}`
    ).join('; ');
    const hugeRes = paginateScholarlyEndnotes([hugeClause, hugeUnbreakable], geom);
    expect(hugeRes.pages.length).toBeGreaterThanOrEqual(2);

    // Stage 2 tail re-packing: craft items whose natural split leaves a short trailing page below minTailFillRatio
    const stage2Items = Array.from({ length: 18 }, (_, idx) => ({
      citation: `County Land Grant Volume ${idx + 1}, Section ${(idx % 6) + 1}, Township ${idx + 2}, recorded 18${40 + idx} with metes and bounds survey notes and witness signatures.`,
    }));
    const stage2Res = paginateScholarlyEndnotes(stage2Items, geom, undefined, {
      minTailFillRatio: 0.78,
      midStreamRuntThresholdRatio: 0.72,
    });
    expect(stage2Res.pages.length).toBeGreaterThanOrEqual(2);
  });

  it('covers splitCitationHtmlAtClauseBoundary edge cases and resolveIndexCollationKey edge cases', () => {
    expect(splitCitationHtmlAtClauseBoundary('', '1. ', 40, 10, 2)).toBeNull();
    expect(splitCitationHtmlAtClauseBoundary('Short note.', '1. ', 40, 10, 2)).toBeNull();

    // Citation with inline <em> tags and URLs requiring tag balance across split
    const taggedHtml =
      'County Clerk, <em>History of the Settlement, Volume One</em>, pp. 10–45; ' +
      'additional transcript preserved in County Deed Book 4, folio 19, verified 1885; ' +
      'microfilm reference at https://archive.example.com/deeds/1850-1860.';
    const split = splitCitationHtmlAtClauseBoundary(taggedHtml, '12. ', 28, 8, 2);
    expect(split).not.toBeNull();

    // Index collation keys for diacritics, punctuation, numeric prefixes, and empty strings
    expect(resolveIndexCollationKey('Älvsborgs län').letter).toBe('A');
    expect(resolveIndexCollationKey('Örebro').letter).toBe('O');
    expect(resolveIndexCollationKey('1850 Census').letter).toBe('C');
    expect(resolveIndexCollationKey('1850').letter).toBe('#');
    expect(resolveIndexCollationKey('   ').letter).toBe('A');
    expect(resolveIndexCollationKey('“Quoted” Name').letter).toBe('Q');
  });

  it('covers gazetteer and index pagination edge cases across compact landscape and portrait trims', () => {
    const geom = makeGeom('small-9x7-landscape');

    expect(paginateGazetteerByRowHeight([], geom)).toEqual([]);
    const places = Array.from({ length: 24 }, (_, idx) => ({
      id: `plc_${idx}`,
      name: `Township ${idx}`,
      full_name: `Township ${idx}, County ${idx % 4}, Illinois, United States`,
      place_type: 'town',
      lat: 40 + idx * 0.05,
      lng: -89 - idx * 0.05,
      summary:
        `Historical archival summary for Township ${idx} describing settlement patterns and parish records. `.repeat(
          idx % 3 === 0 ? 4 : 1
        ),
      eventCount: idx + 1,
      personCount: (idx % 5) + 1,
      linkedPeopleNames: Array.from({ length: (idx % 5) + 1 }, (_, j) => `Sidney Jones ${j + 1}`),
      dateSpan: `18${20 + idx}–18${60 + idx}`,
    }));
    const gazPages = paginateGazetteerByRowHeight(places, geom);
    expect(gazPages.length).toBeGreaterThanOrEqual(2);

    expect(paginateIndexSectionsBalanced([], geom).pages).toEqual([]);
    const entries: BookIndexEntry[] = Array.from({ length: 120 }, (_, idx) => {
      const letter = String.fromCharCode(65 + (idx % 26));
      return {
        term: `${letter}ncestor, Sidney ${idx + 1}`,
        category: idx % 4 === 0 ? 'place' : 'person',
        pages: [10 + idx, 11 + idx, 50 + idx],
        principalPages: [10 + idx],
      };
    });
    const idxResult = paginateIndexSectionsBalanced(entries, geom);
    expect(idxResult.pages.length).toBeGreaterThanOrEqual(2);
  });
});

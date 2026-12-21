import type { ArchiveBundle, KinloomSiteConfig, MediaItem, Person } from '@kinloom/core';
import * as fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { compileBookIr } from './bookIrCompiler.js';
import { createMentionMatcher } from './bookMentionMatcher.js';

function escapeRegex(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function buildReferencePlaceRegex(surfaces: readonly string[]): RegExp | null {
  const seen = new Set<string>();
  const escaped: string[] = [];
  for (const s of surfaces) {
    if (!s) continue;
    const low = s.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    escaped.push(escapeRegex(s));
  }
  if (escaped.length === 0) return null;
  escaped.sort((a, b) => b.length - a.length);
  return new RegExp(`(?<![“"'])\\b(?:${escaped.join('|')})(?![”"']\\s+[A-Z])(?=$|[^A-Za-z0-9])`, 'gi');
}

function buildReferencePersonRegex(surfaces: readonly string[]): RegExp | null {
  const seen = new Set<string>();
  const escaped: string[] = [];
  for (const s of surfaces) {
    if (!s) continue;
    const low = s.toLowerCase();
    if (seen.has(low)) continue;
    seen.add(low);
    escaped.push(escapeRegex(s));
  }
  if (escaped.length === 0) return null;
  escaped.sort((a, b) => b.length - a.length);
  return new RegExp(`\\b(?:${escaped.join('|')})(?=$|[^A-Za-z0-9])`, 'gi');
}

function collectRegexMatches(
  re: RegExp | null,
  text: string
): Array<{ readonly start: number; readonly end: number; readonly key: string }> {
  if (!re) return [];
  const out: Array<{ readonly start: number; readonly end: number; readonly key: string }> = [];
  for (const m of text.matchAll(re)) {
    const raw = m[0] ?? '';
    const start = m.index ?? 0;
    out.push({ start, end: start + raw.length, key: raw.toLowerCase() });
  }
  return out;
}

describe('bookMentionMatcher (Aho-Corasick parity with reference regexes)', () => {
  it('returns null for empty surface lists and empty results for empty text', () => {
    expect(createMentionMatcher([])).toBeNull();
    expect(createMentionMatcher(['', ''])).toBeNull();

    const matcher = createMentionMatcher(['Springfield']);
    expect(matcher).not.toBeNull();
    expect(matcher!.patternCount).toBe(1);
    expect(matcher!.findMatches('')).toEqual([]);
  });

  it('deduplicates case-variant surfaces and resolves overlapping prefixes leftmost-longest', () => {
    const surfaces = [
      'New York',
      'new york',
      'New York City',
      'York City',
      'Springfield',
      'Springfield Township',
      'Hingham',
      'Hingham (Norfolk)',
      'Hingham, Norfolk',
    ];
    const matcher = createMentionMatcher(surfaces, { rejectQuotedNicknames: true })!;
    const refRe = buildReferencePlaceRegex(surfaces);

    const text =
      'Born in New York City, moved to New York, visited York City, settled in Springfield Township near Springfield and Hingham (Norfolk), also written Hingham, Norfolk.';
    expect(matcher.findMatches(text)).toEqual(collectRegexMatches(refRe, text));
    expect(matcher.findMatches(text).map((m) => text.slice(m.start, m.end))).toEqual([
      'New York City',
      'New York',
      'York City',
      'Springfield Township',
      'Springfield',
      'Hingham (Norfolk)',
      'Hingham, Norfolk',
    ]);
  });

  it('replicates exact place-mention quote guards for quoted nicknames', () => {
    const surfaces = ['Virginia', 'Springfield', 'Kentucky', 'Lincoln'];
    const matcher = createMentionMatcher(surfaces, { rejectQuotedNicknames: true })!;
    const refRe = buildReferencePlaceRegex(surfaces);

    const samples = [
      'Known as “Virginia” John in parish rolls, he lived in Virginia.',
      'They called him "Springfield" Smith, though he resided in Springfield.',
      "Uncle 'Kentucky' Bill traveled across Kentucky in 1852.",
      'Quoted at end of sentence: "Springfield".',
      'Followed by closing quote and digit: "Springfield" 1860 vs "Springfield"   lower.',
      'Leading quote only: “Virginia remained his home.',
      'Trailing quote only: Virginia” Hall and Virginia” 1840.',
      'Curly closing quote followed by tab and letter: Virginia”\tJones.',
      'Curly closing quote followed by NBSP and letter: Virginia”\u00a0Jones.',
    ];

    for (const sample of samples) {
      expect(matcher.findMatches(sample)).toEqual(collectRegexMatches(refRe, sample));
    }
  });

  it('replicates exact person-mention matching across overlapping names and quoted nicknames', () => {
    const surfaces = [
      'Sidney Jones',
      'Sidney “Sid” Jones',
      'Sidney Jones Jr.',
      'Alex Garcia',
      'Alex “Al” Garcia',
      'Zhang Wei',
      'Mary Ann Alder',
      'Mary Alder',
    ];
    const matcher = createMentionMatcher(surfaces)!;
    const refRe = buildReferencePersonRegex(surfaces);

    const text =
      'Sidney “Sid” Jones met Sidney Jones Jr. and Sidney Jones in 1882, alongside Alex “Al” Garcia, Alex Garcia, Zhang Wei, Mary Ann Alder, and Mary Alder.';
    expect(matcher.findMatches(text)).toEqual(collectRegexMatches(refRe, text));
  });

  it('matches exact ASCII word and alphanumeric boundaries including underscores and punctuation', () => {
    const surfaces = ['Springfield', 'St. Clair', 'O’Connor', 'Alder-Smith', 'Oak_Ridge'];
    const placeMatcher = createMentionMatcher(surfaces, { rejectQuotedNicknames: true })!;
    const placeRef = buildReferencePlaceRegex(surfaces);
    const personMatcher = createMentionMatcher(surfaces)!;
    const personRef = buildReferencePersonRegex(surfaces);

    const samples = [
      'Springfield_1880 and _Springfield and Springfield123 and 9Springfield',
      'Springfield_ and Springfield-North and (Springfield) and Springfield.',
      "St. Clair's parish, O’Connor, Alder-Smith, and Oak_Ridge_West vs Oak_Ridge!",
      'SPRINGFIELD',
    ];

    for (const sample of samples) {
      expect(placeMatcher.findMatches(sample)).toEqual(collectRegexMatches(placeRef, sample));
      expect(personMatcher.findMatches(sample)).toEqual(collectRegexMatches(personRef, sample));
    }
  });

  it('preserves 1:1 UTF-16 code-unit case folding and diacritic parity with non-/u RegExp', () => {
    const surfaces = [
      'Örebro',
      'Södermanland',
      'Malmö',
      'Åland',
      'José María',
      'Straße',
      'München',
      'İstanbul',
    ];
    const matcher = createMentionMatcher(surfaces, { rejectQuotedNicknames: true })!;
    const refRe = buildReferencePlaceRegex(surfaces);

    const samples = [
      'Migrated from ÖREBRO and SÖDERMANLAND via MALMÖ to München and José María.',
      'xÅland vs Åland (non-ASCII leading char boundary parity).',
      'Straße vs STRASSE and İstanbul vs istanbul.',
      'Mixed diacritics: malmö, örebro, södermanland, josé maría, münchen.',
    ];

    for (const sample of samples) {
      expect(matcher.findMatches(sample)).toEqual(collectRegexMatches(refRe, sample));
    }
  });

  it('matches reference place and person regexes on arbitrary generated inputs (property-based)', async () => {
    const tokenArb = fc.stringMatching(/^[A-Za-z0-9 .,'()-]{4,14}$/);
    const dictArb = fc.array(tokenArb, { minLength: 1, maxLength: 15 });
    const textChunkArb = fc.oneof(
      tokenArb,
      fc.constantFrom(' ', ', ', '. ', ' “', '” ', '"', "'", '_', '-', '\n', '\t', '1860')
    );
    const textArb = fc.array(textChunkArb, { minLength: 1, maxLength: 24 }).map((parts) => parts.join(''));

    await fc.assert(
      fc.property(dictArb, textArb, (dict, text) => {
        const placeMatcher = createMentionMatcher(dict, { rejectQuotedNicknames: true });
        const placeRef = buildReferencePlaceRegex(dict);
        expect(placeMatcher?.findMatches(text) ?? []).toEqual(collectRegexMatches(placeRef, text));

        const personMatcher = createMentionMatcher(dict);
        const personRef = buildReferencePersonRegex(dict);
        expect(personMatcher?.findMatches(text) ?? []).toEqual(collectRegexMatches(personRef, text));
      }),
      { numRuns: 150 }
    );
  });
});

describe('compileBookIr regression: indexed cameo deduplication and linear mention scaling', () => {
  function makeSyntheticSiteConfig(): KinloomSiteConfig {
    return {
      site: {
        title: 'Alder Synthetic Archive',
        subtitle: 'Regression Test Chronicle',
        description: 'Synthetic test archive',
        base_url: 'https://archive.example.com',
        mode: 'public',
      },
      branches: [{ id: 'main', label: 'Main Lineage' }],
    } as unknown as KinloomSiteConfig;
  }

  it('deduplicates cameo media sharing the same file path via mediaIdsByFile lookup', async () => {
    const sharedPortraitFile = '/media/shared-portrait-sidney.jpg';
    const distinctGalleryFile = '/media/family-homestead-1890.jpg';

    const person: Person = {
      id: 'p-sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1850-04-10',
      death_edtf: '1922-08-19',
      is_living: false,
      lineage_group: 'main',
      primary_place_id: null,
    } as unknown as Person;

    const media: MediaItem[] = [
      {
        id: 'med-cameo-primary',
        file: sharedPortraitFile,
        kind: 'portrait',
        person_id: 'p-sidney',
        person_ids: ['p-sidney'],
        caption: 'Studio portrait of Sidney Jones, circa 1885',
        date_edtf: '1885',
      } as unknown as MediaItem,
      {
        id: 'med-duplicate-file-copy',
        file: sharedPortraitFile,
        kind: 'family_photo',
        caption: 'Duplicate archive scan of Sidney Jones portrait',
        date_edtf: '1885',
      } as unknown as MediaItem,
      {
        id: 'med-homestead-gallery',
        file: distinctGalleryFile,
        kind: 'family_photo',
        caption: 'Homestead gathering of Sidney Jones in 1890',
        date_edtf: '1890',
      } as unknown as MediaItem,
    ];

    const bundle: ArchiveBundle = {
      schemaVersion: 1,
      generatedAt: '2026-11-24T00:00:00.000Z',
      siteConfig: makeSyntheticSiteConfig(),
      people: [person],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      residence_spans: [],
      media,
      narratives: [],
      stats: {
        people: 1,
        events: 0,
        places: 0,
        sources: 0,
        media: media.length,
        narratives: 0,
      },
    } as unknown as ArchiveBundle;

    const ir = await compileBookIr({
      bundle,
      siteConfig: makeSyntheticSiteConfig(),
      options: {
        edition: 'public',
        includeLiving: false,
        generatedAtIso: '2026-11-24T00:00:00.000Z',
        referenceYear: 2026,
      },
    });

    const galleryIds = ir.volumes.flatMap((v) => v.galleryPlates ?? []).map((p) => p.mediaId);
    // Both the cameo portrait and its duplicate-file copy must be excluded from gallery plates.
    expect(galleryIds).not.toContain('med-cameo-primary');
    expect(galleryIds).not.toContain('med-duplicate-file-copy');
    // The distinct homestead photo remains in the gallery.
    expect(galleryIds).toContain('med-homestead-gallery');
  });

  it('preserves exact deterministic match parity and leftmost-longest resolution as the dictionary grows from 150 to 1,200 patterns', () => {
    const buildDict = (size: number): string[] =>
      Array.from({ length: size }, (_, i) => `Ancestor ${String(i + 1).padStart(4, '0')} Alder`);

    const smallMatcher = createMentionMatcher(buildDict(150))!;
    const largeMatcher = createMentionMatcher([
      ...buildDict(1200),
      'Ancestor 0001 Alder Jr.',
      'Ancestor 0001',
    ])!;

    expect(smallMatcher.patternCount).toBe(150);
    expect(largeMatcher.patternCount).toBe(1202);

    const prose = Array.from(
      { length: 200 },
      (_, i) =>
        `In ${1800 + (i % 100)}, Ancestor ${String((i % 140) + 1).padStart(4, '0')} Alder recorded a deed in the county register alongside neighbors and witnesses.`
    ).join(' ');

    const smallMatches = smallMatcher.findMatches(prose);
    const largeMatches = largeMatcher.findMatches(prose);

    expect(smallMatches).toHaveLength(200);
    // Exact parity on shared patterns: extra 1,050 patterns and shorter prefixes do not perturb offsets or keys.
    expect(largeMatches).toEqual(smallMatches);

    // High-index patterns and longer overlapping suffixes resolve deterministically.
    const extendedProse =
      'Ancestor 1199 Alder met Ancestor 0001 Alder Jr. and Ancestor 0001 at the courthouse.';
    expect(largeMatcher.findMatches(extendedProse).map((m) => m.key)).toEqual([
      'ancestor 1199 alder',
      'ancestor 0001 alder jr.',
      'ancestor 0001',
    ]);
  });
});

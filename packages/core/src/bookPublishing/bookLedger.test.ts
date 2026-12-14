import { describe, expect, it } from 'vitest';
import { KinloomSiteConfigSchema } from '../schemas/config.js';
import {
  assertLedgerEditionMatches,
  BOOK_LEDGER_SCHEMA_VERSION,
  BookLedgerEditionMismatchError,
  BookLedgerV2Schema,
  createEmptyBookLedgerV2,
  detectPrintedFactsErrata,
  formatContinuationCitation,
  formatOmittedSiblingRegisterNumber,
  formatPreProgenitorLetter,
  formatPreProgenitorRegisterNumber,
  formatVolumeRoman,
  nextSpouseSuffix,
  normalizeTrackPrefix,
  parseBookLedgerV2,
  resolveCanonicalPersonId,
} from './bookLedger.js';

function makeValidPrivateLedger() {
  return {
    schemaVersion: BOOK_LEDGER_SCHEMA_VERSION,
    editionTier: 'private' as const,
    numberingSystem: 'ngsq-modified-register' as const,
    sequences: {
      '': 12,
      'A-': 5,
      'B-': 4,
      'U-': 2,
    },
    frozenVolumes: [
      {
        volumeNumber: 1,
        editionYear: 2026,
        sections: ['ancestral-alder', 'ancestral-oakwood'],
        entryCount: 8,
      },
      {
        volumeNumber: 2,
        editionYear: 2026,
        sections: ['ancestral-garland', 'descendant-series'],
        entryCount: 14,
      },
    ],
    people: {
      'p-anchor-1': {
        registerNumber: '1',
        highestSpouseSuffix: 'a',
        appearances: [
          {
            volumeNumber: 2,
            editionYear: 2026,
            sectionId: 'descendant-series',
            generation: 1,
            statusAtPrint: 'full_dossier' as const,
          },
        ],
        statusAtPrint: 'full_dossier' as const,
        printedFacts: {
          displayName: 'Arthur Alder',
          birthYear: 1922,
          deathYear: 2004,
        },
      },
      'p-anchor-1a': {
        registerNumber: '1a',
        highestSpouseSuffix: null,
        appearances: [
          {
            volumeNumber: 2,
            editionYear: 2026,
            sectionId: 'descendant-series',
            generation: 1,
            statusAtPrint: 'full_dossier' as const,
          },
        ],
        statusAtPrint: 'full_dossier' as const,
        printedFacts: {
          displayName: 'Clara Oakwood',
          birthYear: 1925,
          deathYear: 2010,
        },
      },
      'p-living-5': {
        registerNumber: '5',
        highestSpouseSuffix: 'a',
        appearances: [
          {
            volumeNumber: 2,
            editionYear: 2026,
            sectionId: 'descendant-series',
            generation: 2,
            statusAtPrint: 'living_minimal' as const,
          },
        ],
        statusAtPrint: 'living_minimal' as const,
        printedFacts: {
          displayName: 'Evelyn Alder',
          birthYear: 1954,
          deathYear: null,
        },
      },
      'p-living-spouse-5a': {
        registerNumber: '5a',
        highestSpouseSuffix: null,
        appearances: [
          {
            volumeNumber: 2,
            editionYear: 2026,
            sectionId: 'descendant-series',
            generation: 2,
            statusAtPrint: 'living_spouse_listed' as const,
          },
        ],
        statusAtPrint: 'living_spouse_listed' as const,
        printedFacts: {
          displayName: 'Martin Mercer',
          birthYear: 1952,
          deathYear: null,
        },
      },
      'p-living-child': {
        registerNumber: null,
        listedUnderRegisterNumber: '5',
        highestSpouseSuffix: null,
        appearances: [
          {
            volumeNumber: 2,
            editionYear: 2026,
            sectionId: 'descendant-series',
            generation: 3,
            statusAtPrint: 'living_child_listed' as const,
          },
        ],
        statusAtPrint: 'living_child_listed' as const,
        printedFacts: {
          displayName: 'Nora Mercer',
          birthYear: 1986,
          deathYear: null,
        },
      },
    },
    aliases: {
      'p-old-arthur': 'p-anchor-1',
      'p-legacy-arthur': 'p-old-arthur',
    },
  };
}

describe('book-ledger.json v2 schema & NGSQ continuation helpers', () => {
  it('parses a valid v2 private ledger with hybrid frozenVolumes sections[], living_spouse_listed, and aliases', () => {
    const parsed = parseBookLedgerV2(makeValidPrivateLedger());
    expect(parsed.schemaVersion).toBe(2);
    expect(parsed.editionTier).toBe('private');
    expect(parsed.numberingSystem).toBe('ngsq-modified-register');
    expect(parsed.frozenVolumes[1]?.sections).toEqual(['ancestral-garland', 'descendant-series']);
    expect(parsed.people['p-living-spouse-5a']?.statusAtPrint).toBe('living_spouse_listed');
    expect(parsed.people['p-living-child']?.listedUnderRegisterNumber).toBe('5');
  });

  it('rejects format-coupled scalar page integers on appearances and person entries', () => {
    const withAppearancePage = makeValidPrivateLedger();
    (withAppearancePage.people['p-anchor-1'].appearances[0] as Record<string, unknown>)['page'] = 42;
    expect(() => parseBookLedgerV2(withAppearancePage)).toThrow();

    const withPersonPage = makeValidPrivateLedger();
    (withPersonPage.people['p-anchor-1'] as Record<string, unknown>)['page'] = 42;
    expect(() => parseBookLedgerV2(withPersonPage)).toThrow();
  });

  it('rejects single-track frozenVolumes lock in favor of ordered sections[]', () => {
    const withSingleTrack = makeValidPrivateLedger();
    (withSingleTrack.frozenVolumes[0] as Record<string, unknown>)['track'] = 'A-';
    expect(() => parseBookLedgerV2(withSingleTrack)).toThrow();
  });

  it('enforces Tier 1 public isolation: rejects living statuses in public ledgers and edition mismatches', () => {
    const publicWithLiving = {
      ...makeValidPrivateLedger(),
      editionTier: 'public' as const,
    };
    expect(() => parseBookLedgerV2(publicWithLiving)).toThrow(/Tier 1 public ledger/);

    const publicEmpty = createEmptyBookLedgerV2('public');
    expect(BookLedgerV2Schema.parse(publicEmpty).editionTier).toBe('public');
    expect(() => assertLedgerEditionMatches(publicEmpty, 'private')).toThrow(BookLedgerEditionMismatchError);
    expect(() => assertLedgerEditionMatches(publicEmpty, 'public')).not.toThrow();

    const publicWithLivingAppearance = {
      ...createEmptyBookLedgerV2('public'),
      people: {
        'p-1': {
          registerNumber: '1',
          highestSpouseSuffix: null,
          appearances: [
            {
              volumeNumber: 1,
              editionYear: 2026,
              sectionId: 'descendant-series',
              generation: 1,
              statusAtPrint: 'living_minimal' as const,
            },
          ],
          statusAtPrint: 'full_dossier' as const,
          printedFacts: { displayName: 'Arthur Alder', birthYear: 1922, deathYear: 2004 },
        },
      },
    };
    expect(() => parseBookLedgerV2(publicWithLivingAppearance)).toThrow(/living appearance/);
  });

  it('rejects duplicate register numbers, duplicate frozen volumes, self-aliases, and missing child parent links', () => {
    const dupReg = makeValidPrivateLedger();
    dupReg.people['p-anchor-1a'].registerNumber = '1';
    expect(() => parseBookLedgerV2(dupReg)).toThrow(/Duplicate registerNumber/);

    const dupVol = makeValidPrivateLedger();
    if (dupVol.frozenVolumes[1]) {
      dupVol.frozenVolumes[1].volumeNumber = 1;
    }
    expect(() => parseBookLedgerV2(dupVol)).toThrow(/Duplicate frozen volume/);

    const selfAlias = {
      ...makeValidPrivateLedger(),
      aliases: {
        ...makeValidPrivateLedger().aliases,
        'p-anchor-1': 'p-anchor-1',
      },
    };
    expect(() => parseBookLedgerV2(selfAlias)).toThrow(/cannot point to itself/);

    const nullDossier = makeValidPrivateLedger();
    (nullDossier.people['p-anchor-1'] as { registerNumber: string | null }).registerNumber = null;
    expect(() => parseBookLedgerV2(nullDossier)).toThrow(/non-null registerNumber/);

    const unlinkedChild = makeValidPrivateLedger();
    delete (unlinkedChild.people['p-living-child'] as { listedUnderRegisterNumber?: string })
      .listedUnderRegisterNumber;
    expect(() => parseBookLedgerV2(unlinkedChild)).toThrow(/listedUnderRegisterNumber/);
  });

  it('resolves transitive aliases safely including cyclic maps', () => {
    const aliases = {
      'p-legacy-arthur': 'p-old-arthur',
      'p-old-arthur': 'p-anchor-1',
      'p-cycle-a': 'p-cycle-b',
      'p-cycle-b': 'p-cycle-a',
    };
    expect(resolveCanonicalPersonId(aliases, 'p-legacy-arthur')).toBe('p-anchor-1');
    expect(resolveCanonicalPersonId(aliases, 'p-anchor-1')).toBe('p-anchor-1');
    expect(resolveCanonicalPersonId(aliases, 'p-cycle-a')).toBe('p-cycle-a');
  });

  it('formats NGSQ register numbers, spouse suffixes, pre-progenitors, omitted siblings, and volume citations', () => {
    expect(normalizeTrackPrefix()).toBe('');
    expect(normalizeTrackPrefix(null)).toBe('');
    expect(normalizeTrackPrefix('')).toBe('');
    expect(normalizeTrackPrefix('a')).toBe('A-');
    expect(normalizeTrackPrefix('B-')).toBe('B-');

    expect(nextSpouseSuffix(null)).toBe('a');
    expect(nextSpouseSuffix('a')).toBe('b');
    expect(nextSpouseSuffix('z')).toBe('aa');
    expect(nextSpouseSuffix('az')).toBe('ba');

    expect(formatPreProgenitorLetter(1)).toBe('A');
    expect(formatPreProgenitorLetter(2)).toBe('B');
    expect(formatPreProgenitorLetter(27)).toBe('AA');
    expect(() => formatPreProgenitorLetter(0)).toThrow(RangeError);

    expect(formatPreProgenitorRegisterNumber('', 1)).toBe('A1');
    expect(formatPreProgenitorRegisterNumber('R-', 1, 1)).toBe('R-A1');
    expect(formatPreProgenitorRegisterNumber('R', 2, 1, 'a')).toBe('R-B1a');
    expect(() => formatPreProgenitorRegisterNumber('R-', 1, 0)).toThrow(RangeError);

    expect(formatOmittedSiblingRegisterNumber('45', 1)).toBe('45.1');
    expect(formatOmittedSiblingRegisterNumber('45a', 2)).toBe('45.2');
    expect(formatOmittedSiblingRegisterNumber('A-12.1', 2, 'a')).toBe('A-12.2a');
    expect(() => formatOmittedSiblingRegisterNumber('45', 0)).toThrow(RangeError);

    expect(formatVolumeRoman(1)).toBe('I');
    expect(formatVolumeRoman(2)).toBe('II');
    expect(formatVolumeRoman(4)).toBe('IV');
    expect(formatVolumeRoman(0)).toBe('0');
    expect(formatContinuationCitation(2, '33')).toBe('Continued from Vol. II, no. 33');
    expect(formatContinuationCitation(1, '5a')).toBe('Continued from Vol. I, no. 5a');
  });

  it('detects printedFacts errata while optionally ignoring expected living-to-deceased transitions', () => {
    const errataAll = detectPrintedFactsErrata(
      { displayName: 'Arthur Alder', birthYear: 1922, deathYear: null },
      { displayName: 'Arthur H. Alder', birthYear: 1921, deathYear: 2030 }
    );
    expect(errataAll.map((c) => c.field)).toEqual(['displayName', 'birthYear', 'deathYear']);

    const errataCompletion = detectPrintedFactsErrata(
      { displayName: 'Evelyn Alder', birthYear: 1954, deathYear: null },
      { displayName: 'Evelyn Alder', birthYear: 1953, deathYear: 2048 },
      { ignoreLivingToDeceased: true }
    );
    expect(errataCompletion).toHaveLength(1);
    expect(errataCompletion[0]?.field).toBe('birthYear');
    expect(errataCompletion[0]?.summary).toContain('1954');
    expect(errataCompletion[0]?.summary).toContain('1953');

    const errataNulls = detectPrintedFactsErrata(
      { displayName: 'Evelyn Alder', birthYear: null, deathYear: 2048 },
      { displayName: 'Evelyn Alder', birthYear: 1954, deathYear: null }
    );
    expect(errataNulls.map((c) => c.summary)).toEqual([
      'Birth year corrected from unknown to 1954',
      'Death year corrected from 2048 to unknown',
    ]);

    const errataBirthCleared = detectPrintedFactsErrata(
      { displayName: 'Evelyn Alder', birthYear: 1954, deathYear: 2048 },
      { displayName: 'Evelyn Alder', birthYear: null, deathYear: 2049 }
    );
    expect(errataBirthCleared.map((c) => c.summary)).toEqual([
      'Birth year corrected from 1954 to unknown',
      'Death year corrected from 2048 to 2049',
    ]);
  });

  it('validates optional book config in KinloomSiteConfigSchema while keeping legacy configs compatible', () => {
    const legacy = KinloomSiteConfigSchema.parse({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_ARCHIVE' },
    });
    expect(legacy.book).toBeUndefined();

    const modern = KinloomSiteConfigSchema.parse({
      site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_ARCHIVE' },
      book: {
        strategy: 'hourglass',
        numbering: 'ngsq-modified-register',
        ledgerPath: 'data/book-ledger.private.json',
        anchor: { primaryPersonId: 'p-arthur', partnerPersonId: 'p-clara' },
        modernQuickFinderPersonId: 'p-arthur',
        alliedLines: {
          mode: 'explicit',
          tracks: [
            { id: 'track-alder', prefix: 'A-', label: 'Alder Ancestors', branchId: 'alder' },
            { id: 'track-oakwood', prefix: 'B-', label: 'Oakwood Ancestors', branchId: 'oakwood' },
          ],
        },
        volumes: {
          targetPagesPortrait: 320,
          maxPagesPortrait: 400,
          targetPagesLandscape: 260,
          maxPagesLandscape: 320,
          minContinuationPages: 80,
        },
      },
    });
    expect(modern.book?.strategy).toBe('hourglass');
    expect(modern.book?.numbering).toBe('ngsq-modified-register');
    expect(modern.book?.alliedLines?.tracks).toHaveLength(2);
  });
});

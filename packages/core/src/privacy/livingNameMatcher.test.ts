import { describe, expect, it } from 'vitest';
import {
  collectLivingNameHitsWithMatcher,
  compileLivingNameMatcher,
  extractEarliestEdtfYear,
  extractLatestEdtfYear,
  mayMatchLivingNameMatcher,
} from '../privacy.js';

describe('Unicode year-aware living-name matcher', () => {
  it('matches Swedish and Finnish living names with diacritics (Å, Ä, Ö) and enforces Unicode word boundaries', () => {
    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Åsa Linnea Öström',
          given_name: 'Åsa Linnea',
          surname: 'Öström',
          birth_edtf: '1988-05-14',
        },
        {
          full_name: 'Väinö Eelis Äyräpää',
          given_name: 'Väinö Eelis',
          surname: 'Äyräpää',
          alt_names: ['Väinö Mäkinen'],
          birth_edtf: '1992',
        },
      ],
      [],
      { referenceYear: 2026 }
    );

    const hits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:bio:body',
        text: 'Recorded with Åsa Öström and väinö äyräpää in 2010; also mentions Väinö Mäkinen.',
        maxYear: 2010,
      },
      {
        location: 'narrative:boundary:safe',
        text: 'Historical text mentioning Båsa Öströmsson and Ovainö Äyräpäänen should not match.',
        maxYear: 2010,
      },
    ]);

    expect(hits).toEqual([
      { location: 'narrative:bio:body', match: 'Väinö Mäkinen' },
      { location: 'narrative:bio:body', match: 'Åsa Öström' },
      { location: 'narrative:bio:body', match: 'väinö äyräpää' },
    ]);
  });

  it('uses edtfToBounds for intervals, decades, and approximate dates while respecting minYear', () => {
    expect(extractEarliestEdtfYear('198X')).toBe(1980);
    expect(extractLatestEdtfYear('198X')).toBe(1989);
    expect(extractEarliestEdtfYear('1895/1902')).toBe(1895);
    expect(extractLatestEdtfYear('1895/1902')).toBe(1902);

    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Östen Henrik Åkerman',
          given_name: 'Östen Henrik',
          surname: 'Åkerman',
          birth_edtf: '198X',
        },
      ],
      [],
      { referenceYear: 2026 }
    );

    const historicalHits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'event:1890:summary',
        text: 'Parish register lists Östen Åkerman as a witness.',
        maxYear: 1890,
      },
    ]);
    expect(historicalHits).toEqual([]);

    const modernHits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'event:2004:summary',
        text: 'Reunion photo taken by Östen Åkerman.',
        maxYear: 2004,
      },
    ]);
    expect(modernHits).toEqual([{ location: 'event:2004:summary', match: 'Östen Åkerman' }]);
  });

  it('suppresses derived first-plus-surname homonym collisions with deceased relatives while catching exact living full and alt names', () => {
    const emptyMatcher = compileLivingNameMatcher([], [], { referenceYear: 2026 });
    expect(mayMatchLivingNameMatcher(emptyMatcher, 'Arthur Alder in Riverdale')).toBe(false);

    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Arthur James Alder',
          given_name: 'Arthur James',
          surname: 'Alder',
          alt_names: ['Artie Bramwell'],
          birth_edtf: '1990',
        },
      ],
      [
        {
          full_name: 'Arthur Henry Alder',
          given_name: 'Arthur Henry',
          surname: 'Alder',
          alt_names: ['Thomas Mercer'],
        },
      ],
      { referenceYear: 2026 }
    );

    expect(mayMatchLivingNameMatcher(matcher, '')).toBe(false);
    expect(mayMatchLivingNameMatcher(matcher, 'Completely unrelated town chronicle of 1885.')).toBe(false);
    expect(mayMatchLivingNameMatcher(matcher, 'Attended with Arthur James Alder and Artie Bramwell.')).toBe(
      true
    );

    const hits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:homonym:body',
        text: 'Deceased grandfather Arthur Alder is suppressed, whereas living Arthur James Alder and Artie Bramwell are flagged.',
        maxYear: 2015,
      },
    ]);
    expect(hits).toEqual([
      { location: 'narrative:homonym:body', match: 'Arthur James Alder' },
      { location: 'narrative:homonym:body', match: 'Artie Bramwell' },
    ]);
  });

  it('enforces the 50-hit cap across exact and derived patterns and ignores empty or non-matching targets', async () => {
    const { collectLivingNameHits, compileLivingNamePattern } = await import('../privacy.js');
    expect(collectLivingNameHits(null, [{ location: 'x', text: 'Devon Alder' }])).toEqual([]);

    const pattern = compileLivingNamePattern(['Devon Alder']);
    const repeatedExact = Array.from({ length: 55 }, () => 'Devon Alder').join(', ');
    const exactCapHits = collectLivingNameHits(pattern, [
      { location: 'empty', text: '' },
      { location: 'miss', text: 'Arthur Mercer in 1880' },
      { location: 'capped', text: repeatedExact },
    ]);
    expect(exactCapHits).toHaveLength(50);

    const emptyMatcher = compileLivingNameMatcher([], [], { referenceYear: 2026 });
    expect(collectLivingNameHitsWithMatcher(emptyMatcher, [{ location: 'x', text: 'Devon Alder' }])).toEqual(
      []
    );

    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Devon Caleb Alder',
          given_name: 'Devon Caleb',
          surname: 'Alder',
          birth_edtf: '1990',
        },
      ],
      [],
      { referenceYear: 2026 }
    );

    const exactMatcherCap = collectLivingNameHitsWithMatcher(matcher, [
      { location: 'empty', text: '' },
      { location: 'miss', text: 'Clara Mercer in 1890' },
      {
        location: 'exact55',
        text: Array.from({ length: 55 }, () => 'Devon Caleb Alder').join('; '),
        maxYear: 2020,
      },
    ]);
    expect(exactMatcherCap).toHaveLength(50);

    const derivedMatcherCap = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'derived55',
        text: Array.from({ length: 55 }, () => 'Devon Alder').join('; '),
        maxYear: 2020,
      },
    ]);
    expect(derivedMatcherCap).toHaveLength(50);
  });

  it('preserves exact Unicode word boundaries without regex lookbehind across start, end, punctuation, consecutive matches, and accented letters', async () => {
    const { compileLivingNamePattern, scrubLivingNames } = await import('../privacy.js');
    const { buildLivingTextGuard } = await import('../digest/compileWeeklyDigest.js');
    const { renderOgCardSvg } = await import('../brandkitSvg.js');

    const pattern = compileLivingNamePattern(['Émile van der Meer', 'Böhm', 'Jan']);
    expect(pattern).not.toBeNull();
    expect(pattern?.source).not.toMatch(/\(\?<[=!]/);

    expect(scrubLivingNames('Jan visited today.', pattern)).toBe('Living visited today.');
    expect(scrubLivingNames('Visited today: Jan', pattern)).toBe('Visited today: Living');
    expect(scrubLivingNames('Jan Jan and Jan,Jan (Jan) Jan-Jan', pattern)).toBe(
      'Living Living and Living,Living (Living) Living-Living'
    );
    expect(scrubLivingNames("Jan's letter to Émile van der Meer and Böhm.", pattern)).toBe(
      "Living's letter to Living and Living."
    );
    expect(scrubLivingNames('Trojan Jan_Smith Smith_Jan ÉJan Jané Böhmen', pattern)).toBe(
      'Trojan Jan_Smith Smith_Jan ÉJan Jané Böhmen'
    );
    expect(scrubLivingNames('Note for Jan and Böhm', pattern, '[REDACTED]')).toBe(
      'Note for [REDACTED] and [REDACTED]'
    );

    const caseInsensitive = pattern ? new RegExp(pattern.source, 'giu') : null;
    expect(caseInsensitive?.test('trojan')).toBe(false);
    expect(caseInsensitive?.test('jan-smith')).toBe(true);
    expect(scrubLivingNames('hello jan and BÖHM', caseInsensitive)).toBe('hello Living and Living');

    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Émile van der Meer',
          given_name: 'Émile',
          surname: 'van der Meer',
          birth_edtf: '1992',
        },
        {
          full_name: 'Böhm Family',
          given_name: 'Böhm',
          surname: 'Family',
          birth_edtf: '1995',
        },
      ],
      [],
      { referenceYear: 2026 }
    );
    expect(matcher.exactPattern?.source).not.toMatch(/\(\?<[=!]/);
    const hits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'unicode',
        text: 'Émile van der Meer met Émile van der Meer and Böhm Family (not Böhm Familyx).',
        maxYear: 2025,
      },
    ]);
    expect(hits).toEqual([
      { location: 'unicode', match: 'Émile van der Meer' },
      { location: 'unicode', match: 'Émile van der Meer' },
      { location: 'unicode', match: 'Böhm Family' },
    ]);

    const guard = buildLivingTextGuard({
      rawPeople: [
        {
          id: 'p_living_jan',
          slug: 'jan-bohm',
          full_name: 'Jan Böhm',
          given_name: 'Jan',
          surname: 'Böhm',
          alt_names: [],
          sex: 'M',
          lineage_group: 'paternal',
          portrait_url: null,
          birth_edtf: '1990',
          death_edtf: '',
          is_living: true,
        },
        {
          id: 'p_dec_jan',
          slug: 'jan-elder',
          full_name: 'Jan Elder',
          given_name: 'Jan',
          surname: 'Elder',
          alt_names: [],
          sex: 'M',
          lineage_group: 'paternal',
          portrait_url: null,
          birth_edtf: '1850',
          death_edtf: '1920',
          is_living: false,
        },
      ],
      referenceYear: 2026,
    });
    expect(
      guard.matches('Jan Elder and Jan Elder visited', { touchedDeceasedPersonIds: new Set(['p_dec_jan']) })
    ).toBe(false);
    expect(guard.matches('Jan Elder met Jan', { touchedDeceasedPersonIds: new Set(['p_dec_jan']) })).toBe(
      true
    );

    const svg = renderOgCardSvg({
      title: 'Supercalifragilistic-expialidocious-hyphenated-archive-title',
      subtitle: 'Archive',
    });
    expect(svg).toContain('Supercalifragilistic-');
  });

  it('exempts living-name matches strictly inside deceased full or alt name spans while still flagging standalone occurrences and exact homonyms', () => {
    const matcher = compileLivingNameMatcher(
      [
        {
          full_name: 'Abraham Caleb Mercer',
          given_name: 'Abraham Caleb',
          surname: 'Mercer',
          birth_edtf: '1988',
        },
        {
          full_name: 'John Mercer',
          given_name: 'John',
          surname: 'Mercer',
          birth_edtf: '1992',
        },
        {
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
          birth_edtf: '1995',
        },
        {
          full_name: 'John Paul Alder',
          given_name: 'John Paul',
          surname: 'Alder',
          birth_edtf: '1991',
        },
        {
          full_name: 'Paul Alder',
          given_name: 'Paul',
          surname: 'Alder',
          birth_edtf: '1993',
        },
        {
          full_name: 'Åke Öström',
          given_name: 'Åke',
          surname: 'Öström',
          birth_edtf: '1994',
        },
      ],
      [
        {
          full_name: 'Daniel Abraham Mercer',
          given_name: 'Daniel Abraham',
          surname: 'Mercer',
          alt_names: ['Dan Abraham Mercer'],
        },
        {
          full_name: 'Matthew John Mercer',
          given_name: 'Matthew John',
          surname: 'Mercer',
        },
        {
          full_name: 'Sidney Jones',
          given_name: 'Sidney',
          surname: 'Jones',
        },
        {
          full_name: 'John Paul Alder',
          given_name: 'John Paul',
          surname: 'Alder',
        },
        {
          full_name: 'Daniel Åke Öström',
          given_name: 'Daniel Åke',
          surname: 'Öström',
        },
      ],
      { referenceYear: 2026 }
    );

    expect(matcher.exactPattern?.source).not.toMatch(/\(\?<[=!]/);
    for (const rule of matcher.derivedRules) {
      expect(rule.pattern.source).not.toMatch(/\(\?<[=!]/);
    }
    expect(matcher.deceasedSupersetPattern).not.toBeNull();
    expect(matcher.deceasedSupersetPattern?.source).not.toMatch(/\(\?<[=!]/);

    const deceasedOnlyHits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:deceased_only:body',
        text: "Daniel Abraham Mercer's homestead passed to Dan Abraham Mercer and Matthew John Mercer beside Daniel Åke Öström.",
        maxYear: 2020,
      },
    ]);
    expect(deceasedOnlyHits).toEqual([]);

    const mixedHits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:mixed_after:body',
        text: 'Daniel Abraham Mercer mentored Abraham Mercer, and Matthew John Mercer wrote to John Mercer.',
        maxYear: 2020,
      },
      {
        location: 'narrative:mixed_before:body',
        text: 'Abraham Mercer visited Daniel Abraham Mercer,Abraham Mercer later.',
        maxYear: 2020,
      },
    ]);
    expect(mixedHits).toEqual([
      { location: 'narrative:mixed_after:body', match: 'John Mercer' },
      { location: 'narrative:mixed_after:body', match: 'Abraham Mercer' },
      { location: 'narrative:mixed_before:body', match: 'Abraham Mercer' },
      { location: 'narrative:mixed_before:body', match: 'Abraham Mercer' },
    ]);

    const exactHomonymHits = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:homonym:body',
        text: 'Sidney Jones met John Paul Alder in town.',
        maxYear: 2020,
      },
    ]);
    expect(exactHomonymHits).toEqual([
      { location: 'narrative:homonym:body', match: 'Sidney Jones' },
      { location: 'narrative:homonym:body', match: 'John Paul Alder' },
    ]);

    const repeatedDeceased = Array.from({ length: 60 }, () => 'Daniel Abraham Mercer').join('; ');
    const uncappedRealHit = collectLivingNameHitsWithMatcher(matcher, [
      {
        location: 'narrative:cap_probe:body',
        text: `${repeatedDeceased}; followed by standalone Abraham Mercer.`,
        maxYear: 2020,
      },
    ]);
    expect(uncappedRealHit).toEqual([{ location: 'narrative:cap_probe:body', match: 'Abraham Mercer' }]);
  });
});

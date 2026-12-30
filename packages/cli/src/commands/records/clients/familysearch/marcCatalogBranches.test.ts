import { describe, expect, it } from 'vitest';
import {
  extractCatalogOnlineUrls,
  extractMarcTitleAuthor,
  normalizeCatalogItemResponse,
  normalizeCatalogResponse,
  parseCatalogIdTarget,
  resolveFilmNoteOnlineAvailability,
  stripLeadingCatalogArticle,
  suggestPluralCatalogKeyword,
} from './marcCatalog.js';
import { FamilySearchError } from './types.js';

describe('marcCatalog branch coverage', () => {
  it('extracts MARC title authors across role prefixes, brackets, trailing periods, and non-author rejections', () => {
    expect(extractMarcTitleAuthor('Plain Title Without Slash')).toBeNull();
    expect(extractMarcTitleAuthor('Double slash // ignored')).toBeNull();
    expect(extractMarcTitleAuthor('Title /   ')).toBeNull();
    expect(extractMarcTitleAuthor('NoSpace/Author')).toBeNull();
    expect(
      extractMarcTitleAuthor('History of Cedar County / compiled and edited by [Sidney Jones, Jr.]')
    ).toBe('Sidney Jones, Jr.');
    expect(extractMarcTitleAuthor('Parish Register / by Zhang Wei.')).toBe('Zhang Wei');
    expect(extractMarcTitleAuthor('Township Map / Alex Garcia;')).toBe('Alex Garcia');
    expect(extractMarcTitleAuthor('Deeds / Vol. 3')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds / 1840-1890')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds / by 12345')).toBeNull();
    expect(extractMarcTitleAuthor('Deeds / ---')).toBeNull();
  });

  it('handles catalog keyword pluralization, leading article stripping, online URL extraction, availability, and ID parsing', () => {
    expect(suggestPluralCatalogKeyword(undefined)).toBeNull();
    expect(suggestPluralCatalogKeyword('unchanged term')).toBeNull();
    expect(suggestPluralCatalogKeyword('family genealogy')).toContain('genealogies');

    expect(stripLeadingCatalogArticle(undefined)).toBeNull();
    expect(stripLeadingCatalogArticle('Cedar County Deeds')).toBeNull();
    expect(stripLeadingCatalogArticle('The Cedar County Deeds')).toBe('Cedar County Deeds');
    expect(stripLeadingCatalogArticle('An Archival Survey')).toBe('Archival Survey');

    expect(
      extractCatalogOnlineUrls({
        electronic_location: 'https://www.familysearch.org/ark:/61903/3:1:3QSQ-G9',
        links: [{ href: 'https://www.familysearch.org/library/books/idviewer/12345' }],
      }).length
    ).toBeGreaterThanOrEqual(1);

    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: true,
        itemExplicitAvailableOnline: false,
        dgsNumber: null,
        filmNumber: null,
      })
    ).toBe(true);
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: false,
        dgsNumber: '007123456',
        filmNumber: null,
      })
    ).toBeNull();
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: null,
        dgsNumber: '007123456',
        filmNumber: null,
      })
    ).toBe(true);
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: null,
        dgsNumber: null,
        filmNumber: '123456',
      })
    ).toBe(false);
    expect(
      resolveFilmNoteOnlineAvailability({
        filmExplicit: null,
        itemExplicitAvailableOnline: true,
        dgsNumber: null,
        filmNumber: null,
      })
    ).toBe(true);

    expect(parseCatalogIdTarget('513294')).toBe('513294');
    expect(parseCatalogIdTarget('koha:513294')).toBe('513294');
    expect(parseCatalogIdTarget('olib:998877')).toBe('998877');
    expect(parseCatalogIdTarget('https://www.familysearch.org/en/search/catalog/513294')).toBe('513294');
    expect(() => parseCatalogIdTarget('   ')).toThrow(FamilySearchError);
    expect(() => parseCatalogIdTarget('not-a-valid-id')).toThrow(FamilySearchError);
    expect(() => parseCatalogIdTarget('https://www.familysearch.org/search/record/123')).toThrow(
      FamilySearchError
    );
  });

  it('normalizes catalog item and search payloads across creator variants, formal dates, film notes, and availability rules', () => {
    const itemRes = normalizeCatalogItemResponse(
      {
        title: 'Cedar County Probate Records / compiled by Sidney Jones',
        authors: [
          { givenName: 'Sidney', surname: 'Jones' },
          { surname: 'Mercer' },
          { contributor: [{ lang: 'en', value: 'Zhang Wei' }] },
        ],
        coverage: [
          { temporal: { formal: '+1840/+1890' } },
          { dates: { formal: '+1855-06-12' } },
          { date: { formal: '+1860-01-01/+1870-12-31' } },
          { inclusive_dates: { startYear: 1880, endYear: 1880 } },
          { inclusiveDates: { from: 1891, to: 1895 } },
        ],
        digital_film_nos: ['7123456'],
        film_nos: ['889900'],
        film_notes: [
          {
            digital_film_no: '007123456',
            filmno: '889900',
            text: '<p>Probate Vol. A</p>',
            items: 'Item 1',
            volume: 'Vol. 1',
            inclusive_dates: '1840-1890',
            copy_location: 'FamilySearch Library',
          },
        ],
      },
      '513294',
      'production',
      'public'
    );
    expect(itemRes.id).toBe('513294');
    expect(itemRes.author).toContain('Sidney Jones');
    expect(itemRes.dgs_numbers).toContain('007123456');
    expect(itemRes.films).toHaveLength(1);

    const searchRes = normalizeCatalogResponse(
      {
        totalHits: 2,
        searchHits: [
          {
            id: 'koha:111',
            metadata: {
              title: 'The Cedar County Will Book',
              creator: { display_text: 'Cedar County Clerk' },
              publication_date: 1875,
              available_online: false,
              digitalFilmNumbers: ['005555555'],
            },
          },
          {
            id: 'koha:222',
            metadata: {
              title: 'Physical Microfilm Only Ledger',
              filmNumbers: ['445566'],
              format: 'Microfilm',
              notes: ['Available only at the FamilySearch Library'],
            },
          },
        ],
      },
      { query: 'deed', wiki: false, limit: 10, offset: 0 },
      'production',
      'public'
    );
    expect(searchRes.items).toHaveLength(2);
    expect(searchRes.items[0]?.available_online).toBeNull();
    expect(searchRes.items[1]?.available_online).toBe(false);
  });
});

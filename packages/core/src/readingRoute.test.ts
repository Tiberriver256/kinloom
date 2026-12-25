import { describe, expect, it } from 'vitest';
import {
  buildReadingDocumentPath,
  parseReadingDocumentPathSegment,
  parseReadingDocumentQuery,
  parseReadingDocumentRoute,
  sanitizeReadingHighlightQuery,
  sanitizeReadingPage,
  sanitizeReadingSourceId,
} from './readingRoute.js';

describe('readingRoute contract', () => {
  it('validates and normalizes reading source IDs, pages, and highlight queries', () => {
    expect(sanitizeReadingSourceId('  src_census_1850  ')).toBe('src_census_1850');
    expect(sanitizeReadingSourceId('src:census-1850.sheet_1')).toBe('src:census-1850.sheet_1');
    expect(sanitizeReadingSourceId('src\u0000_1')).toBe('src_1');
    expect(sanitizeReadingSourceId('')).toBeUndefined();
    expect(sanitizeReadingSourceId(null)).toBeUndefined();
    expect(sanitizeReadingSourceId('-leading-dash')).toBeUndefined();
    expect(sanitizeReadingSourceId('.leading-dot')).toBeUndefined();
    expect(sanitizeReadingSourceId('../etc/passwd')).toBeUndefined();
    expect(sanitizeReadingSourceId('has/slash')).toBeUndefined();
    expect(sanitizeReadingSourceId('has space')).toBeUndefined();
    expect(sanitizeReadingSourceId(`s${'a'.repeat(128)}`)).toBeUndefined();

    expect(sanitizeReadingPage(1)).toBe(1);
    expect(sanitizeReadingPage(9999)).toBe(9999);
    expect(sanitizeReadingPage('42')).toBe(42);
    expect(sanitizeReadingPage(0)).toBeUndefined();
    expect(sanitizeReadingPage(10000)).toBeUndefined();
    expect(sanitizeReadingPage('0')).toBeUndefined();
    expect(sanitizeReadingPage('abc')).toBeUndefined();
    expect(sanitizeReadingPage(1.5)).toBeUndefined();

    expect(sanitizeReadingHighlightQuery('  Springfield  ')).toBe('Springfield');
    expect(sanitizeReadingHighlightQuery('   ')).toBeUndefined();
    expect(sanitizeReadingHighlightQuery('a'.repeat(250))?.length).toBe(200);
  });

  it('builds canonical /evidence/<encodedSourceId> paths with optional page and q', () => {
    expect(buildReadingDocumentPath({ sourceId: 'src_census_1850' })).toBe('/evidence/src_census_1850');
    expect(
      buildReadingDocumentPath({
        sourceId: 'src_census_1850',
        page: 2,
        highlightQuery: 'Springfield',
      })
    ).toBe('/evidence/src_census_1850?page=2&q=Springfield');
    expect(
      buildReadingDocumentPath({
        sourceId: 'src:census:1850',
        page: 3,
      })
    ).toBe('/evidence/src%3Acensus%3A1850?page=3');
    expect(buildReadingDocumentPath({ sourceId: '../bad' })).toBe('/evidence');
    expect(buildReadingDocumentPath({ sourceId: '' })).toBe('/evidence');
  });

  it('parses path-based reading routes including encoded IDs and rejects invalid segments', () => {
    expect(parseReadingDocumentPathSegment('/evidence/src_census_1850')).toBe('src_census_1850');
    expect(parseReadingDocumentPathSegment('/evidence/src_census_1850/')).toBe('src_census_1850');
    expect(parseReadingDocumentPathSegment('/evidence/src_census_1850///')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence//src_census_1850')).toBeNull();
    expect(parseReadingDocumentPathSegment('//evidence/src_census_1850')).toBeNull();
    expect(parseReadingDocumentPathSegment('evidence/src_census_1850')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence\\src_census_1850')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence/src%3Acensus%3A1850')).toBe('src:census:1850');
    expect(parseReadingDocumentPathSegment('/')).toBeNull();
    expect(parseReadingDocumentPathSegment('///')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence/')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence/%E0%A4%A')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence/has%20space')).toBeNull();
    expect(parseReadingDocumentPathSegment('/evidence/a/b')).toBeNull();
    expect(parseReadingDocumentPathSegment('/person/alex-garcia')).toBeNull();
    expect(parseReadingDocumentPathSegment(`${'/'.repeat(50_000)}a`)).toBeNull();
  });

  it('parses both path-based and legacy/overlay ?read= URLs while ignoring ?source=', () => {
    expect(parseReadingDocumentQuery('?tab=citations&source=src_census_1850')).toBeNull();
    expect(parseReadingDocumentQuery('?read=src_census_1850&page=2&q=Springfield')).toEqual({
      sourceId: 'src_census_1850',
      page: 2,
      highlightQuery: 'Springfield',
    });

    expect(parseReadingDocumentRoute('/evidence/src%3Acensus%3A1850', '?page=2&q=Springfield')).toEqual({
      sourceId: 'src:census:1850',
      page: 2,
      highlightQuery: 'Springfield',
      source: 'path',
    });
    // Path segment takes precedence over ?read=
    expect(parseReadingDocumentRoute('/evidence/src_path', '?read=src_query&page=4')).toEqual({
      sourceId: 'src_path',
      page: 4,
      source: 'path',
    });
    // Legacy /evidence?read=
    expect(parseReadingDocumentRoute('/evidence', '?read=src_census_1850&page=1')).toEqual({
      sourceId: 'src_census_1850',
      page: 1,
      source: 'query',
    });
    // Overlay on non-evidence route
    expect(parseReadingDocumentRoute('/person/alex-garcia', '?read=src_census_1850&q=Carpenter')).toEqual({
      sourceId: 'src_census_1850',
      highlightQuery: 'Carpenter',
      source: 'query',
    });
    expect(parseReadingDocumentRoute('/evidence', '?tab=sources&source=src_census_1850')).toBeNull();
  });
});

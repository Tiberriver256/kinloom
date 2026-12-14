import { describe, expect, it } from 'vitest';
import { parseKinloomConfig } from './schemas/config.js';
import type { Place, RawPerson } from './schemas/entities.js';
import {
  buildCanonicalRouteUrl,
  buildPersonJsonLd,
  buildPlaceJsonLd,
  buildRouteJsonLd,
  buildSitemapXml,
  buildWebSiteJsonLd,
  isPersonPubliclyIndexable,
  normalizeSeoBaseUrl,
  renderCanonicalLinkTag,
  renderJsonLdScriptTag,
  resolveSeoCanonicalOrigin,
  serializeJsonLd,
} from './seo.js';

function makeSiteConfig(canonicalUrl?: string) {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Five generations of the Alder family.',
      ...(canonicalUrl ? { canonicalUrl } : {}),
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

function makePerson(overrides: Partial<RawPerson> = {}): RawPerson {
  return {
    id: 'per_arthur_alder',
    slug: 'arthur-alder',
    full_name: 'Arthur Alder',
    given_name: 'Arthur',
    surname: 'Alder',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1842-03-14',
    death_edtf: '1918-11-02',
    portrait_url: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'plc_harbor_ohio',
    slug: 'harbor-ohio',
    name: 'Harbor',
    full_name: 'Harbor, Ohio',
    place_type: 'town',
    parent_id: null,
    lat: 41.5,
    lng: -81.7,
    summary: 'Historic lakefront settlement.',
    ...overrides,
  };
}

describe('SEO URL normalization and canonical helpers', () => {
  it('normalizes valid http(s) base URLs and rejects invalid or non-http schemes', () => {
    expect(normalizeSeoBaseUrl('https://archive.example.com/')).toBe('https://archive.example.com');
    expect(normalizeSeoBaseUrl('https://archive.example.com/kinloom/')).toBe(
      'https://archive.example.com/kinloom'
    );
    expect(normalizeSeoBaseUrl('http://localhost:8787')).toBe('http://localhost:8787');
    expect(normalizeSeoBaseUrl('javascript:alert(1)')).toBeNull();
    expect(normalizeSeoBaseUrl('ftp://archive.example.com')).toBeNull();
    expect(normalizeSeoBaseUrl('not-a-url')).toBeNull();
    expect(normalizeSeoBaseUrl('')).toBeNull();
    expect(normalizeSeoBaseUrl(null)).toBeNull();
  });

  it('resolves canonical origin preferring site canonicalUrl over fallback origin', () => {
    expect(resolveSeoCanonicalOrigin('https://custom.example.org/', 'https://fallback.example.test')).toBe(
      'https://custom.example.org'
    );
    expect(resolveSeoCanonicalOrigin(null, 'https://fallback.example.test/')).toBe(
      'https://fallback.example.test'
    );
    expect(resolveSeoCanonicalOrigin('invalid', 'also-invalid')).toBeNull();
  });

  it('builds canonical route URLs and canonical link tags with XML escaping', () => {
    expect(buildCanonicalRouteUrl('https://archive.example.com/', '/')).toBe('https://archive.example.com/');
    expect(buildCanonicalRouteUrl('https://archive.example.com/kinloom/', '/person/p_1')).toBe(
      'https://archive.example.com/kinloom/person/p_1'
    );
    expect(() => buildCanonicalRouteUrl('javascript:alert(1)', '/')).toThrow(RangeError);
    expect(renderCanonicalLinkTag('https://archive.example.com/person/a&b')).toBe(
      '<link rel="canonical" href="https://archive.example.com/person/a&amp;b" />'
    );
    expect(() => renderCanonicalLinkTag('ftp://archive.example.com/')).toThrow(RangeError);
    expect(() => renderCanonicalLinkTag('not a url')).toThrow(RangeError);
  });
});

describe('fail-closed living privacy for SEO outputs', () => {
  it('excludes explicitly living, recent birth without death, and undated people without death records', () => {
    const deceased = makePerson();
    const explicitLiving = makePerson({ id: 'per_living', is_living: true, death_edtf: '' });
    const recentUndied = makePerson({
      id: 'per_recent',
      is_living: false,
      birth_edtf: '1980',
      death_edtf: '',
    });
    const undated = makePerson({ id: 'per_undated', is_living: false, birth_edtf: '', death_edtf: '' });
    const historicalNoDeath = makePerson({
      id: 'per_1800',
      is_living: false,
      birth_edtf: '1800',
      death_edtf: '',
    });

    expect(isPersonPubliclyIndexable(deceased, { referenceYear: 2026 })).toBe(true);
    expect(isPersonPubliclyIndexable(explicitLiving, { referenceYear: 2026 })).toBe(false);
    expect(isPersonPubliclyIndexable(recentUndied, { referenceYear: 2026 })).toBe(false);
    expect(isPersonPubliclyIndexable(undated, { referenceYear: 2026 })).toBe(false);
    expect(isPersonPubliclyIndexable(historicalNoDeath, { referenceYear: 2026 })).toBe(true);
    // Without referenceYear, fail-closed referenceYear=0 excludes people without a death record
    expect(isPersonPubliclyIndexable(historicalNoDeath)).toBe(false);
    expect(isPersonPubliclyIndexable(deceased)).toBe(true);
  });
});

describe('buildSitemapXml', () => {
  it('emits valid UTF-8 XML with index routes, deceased people, and places while excluding living and undated people', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const xml = buildSitemapXml({
      siteConfig,
      canonicalOrigin: 'https://archive.example.com',
      people: [
        makePerson({ id: 'per_b', full_name: 'Beatrice Alder', death_edtf: '1920' }),
        makePerson({ id: 'per_a', full_name: 'Arthur Alder', death_edtf: '1918' }),
        makePerson({ id: 'per_living', full_name: 'Sidney Jones', is_living: true, death_edtf: '' }),
        makePerson({
          id: 'per_undated',
          full_name: 'Undated Person',
          is_living: false,
          birth_edtf: '',
          death_edtf: '',
        }),
      ],
      places: [makePlace({ id: 'plc_z' }), makePlace({ id: 'plc_a&b' })],
      lastmod: '2026-11-24',
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<url><loc>https://archive.example.com/</loc><lastmod>2026-11-24</lastmod></url>');
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/places</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/person/per_a</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/person/per_b</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/place/plc_a%26b</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/place/plc_z</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).not.toContain('per_living');
    expect(xml).not.toContain('per_undated');
    // Deterministic sorting
    expect(xml.indexOf('/person/per_a')).toBeLessThan(xml.indexOf('/person/per_b'));
    expect(xml.indexOf('/place/plc_a%26b')).toBeLessThan(xml.indexOf('/place/plc_z'));
  });

  it('rejects invalid canonicalOrigin values', () => {
    expect(() =>
      buildSitemapXml({
        canonicalOrigin: 'javascript:alert(1)',
      })
    ).toThrow(RangeError);
  });
});

describe('XSS-safe JSON-LD serialization and Schema.org builders', () => {
  it('escapes <, >, and & as Unicode escapes and round-trips identically through JSON.parse', () => {
    const xssPayload = '</script><script>alert(1)</script><!-- & -->';
    const data = buildPersonJsonLd({
      person: makePerson({
        full_name: xssPayload,
        given_name: 'Alex & <script>',
        surname: 'Garcia',
        alt_names: ['"Quoted" </script>'],
      }),
      canonicalUrl: 'https://archive.example.com/person/per_arthur_alder',
      referenceYear: 2026,
    });
    expect(data).not.toBeNull();
    const serialized = serializeJsonLd(data as Record<string, unknown>);
    expect(serialized).not.toContain('<');
    expect(serialized).not.toContain('>');
    expect(serialized).not.toContain('&');
    expect(serialized).toContain('\\u003c/script\\u003e\\u003cscript\\u003ealert(1)\\u003c/script\\u003e');
    expect(serialized).toContain('\\u0026');

    const parsed = JSON.parse(serialized) as Record<string, unknown>;
    expect(parsed['@type']).toBe('Person');
    expect(parsed['name']).toBe(xssPayload);
    expect(parsed['givenName']).toBe('Alex & <script>');
    expect(parsed['alternateName']).toEqual(['"Quoted" </script>']);

    const scriptTag = renderJsonLdScriptTag(data as Record<string, unknown>);
    expect(scriptTag.startsWith('<script type="application/ld+json">')).toBe(true);
    expect(scriptTag.endsWith('</script>')).toBe(true);
    expect(scriptTag.match(/<\/script>/g)).toHaveLength(1);
  });

  it('returns null for living or undated people in buildPersonJsonLd and falls back to WebSite in buildRouteJsonLd', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const living = makePerson({
      id: 'per_living',
      full_name: 'Sidney Jones',
      is_living: true,
      death_edtf: '',
    });
    const undated = makePerson({
      id: 'per_undated',
      full_name: 'Zhang Wei',
      is_living: false,
      birth_edtf: '',
      death_edtf: '',
    });

    expect(
      buildPersonJsonLd({
        person: living,
        canonicalUrl: 'https://archive.example.com/person/per_living',
        siteConfig,
      })
    ).toBeNull();
    expect(
      buildPersonJsonLd({
        person: undated,
        canonicalUrl: 'https://archive.example.com/person/per_undated',
        siteConfig,
      })
    ).toBeNull();

    const fallbackLiving = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: living.id },
      canonicalUrl: 'https://archive.example.com/person/per_living',
      person: living,
    });
    expect(fallbackLiving['@type']).toBe('WebSite');
    expect(JSON.stringify(fallbackLiving)).not.toContain('Sidney Jones');

    const fallbackUndated = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: undated.id },
      canonicalUrl: 'https://archive.example.com/person/per_undated',
      person: undated,
    });
    expect(fallbackUndated['@type']).toBe('WebSite');
    expect(JSON.stringify(fallbackUndated)).not.toContain('Zhang Wei');
  });

  it('builds Place and WebSite JSON-LD with coordinates and descriptions', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const placeLd = buildPlaceJsonLd({
      place: makePlace({ summary: 'Settlement & <harbor>' }),
      canonicalUrl: 'https://archive.example.com/place/plc_harbor_ohio',
      imageUrl: 'https://archive.example.com/og/place/plc_harbor_ohio.png',
    });
    expect(placeLd['@context']).toBe('https://schema.org');
    expect(placeLd['@type']).toBe('Place');
    expect(placeLd['name']).toBe('Harbor, Ohio');
    expect(placeLd['description']).toBe('Settlement & <harbor>');
    expect(placeLd['geo']).toEqual({
      '@type': 'GeoCoordinates',
      latitude: 41.5,
      longitude: -81.7,
    });

    const siteLd = buildWebSiteJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/',
      imageUrl: 'https://archive.example.com/og-default.png',
    });
    expect(siteLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Alder Family Archive',
      url: 'https://archive.example.com/',
      description: 'Five generations of the Alder family.',
      image: 'https://archive.example.com/og-default.png',
    });

    // Edge cases: minimal/default fallbacks, approximate EDTF dates, route dispatch, deduplicated routes
    const approxPersonLd = buildPersonJsonLd({
      person: makePerson({
        full_name: '   ',
        given_name: '',
        surname: '',
        alt_names: ['  '],
        birth_edtf: '1842~',
        death_edtf: 'circa 1918',
      }),
      canonicalUrl: 'https://archive.example.com/person/per_approx',
      referenceYear: 2026,
    });
    expect(approxPersonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: 'Historical Person',
      url: 'https://archive.example.com/person/per_approx',
      birthDate: '1842',
      deathDate: '1918',
    });

    const minimalPlaceLd = buildPlaceJsonLd({
      place: makePlace({ full_name: ' ', name: ' ', summary: null, lat: Number.NaN, lng: Number.NaN }),
      canonicalUrl: 'https://archive.example.com/place/plc_min',
    });
    expect(minimalPlaceLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Place',
      name: 'Historical Place',
      url: 'https://archive.example.com/place/plc_min',
    });

    const defaultSiteLd = buildWebSiteJsonLd({
      siteConfig: null,
      canonicalUrl: 'https://archive.example.com/',
    });
    expect(defaultSiteLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'WebSite',
      name: 'Kinloom',
      url: 'https://archive.example.com/',
    });

    const routePlaceLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'place', id: 'plc_harbor_ohio' },
      canonicalUrl: 'https://archive.example.com/place/plc_harbor_ohio',
      place: makePlace(),
    });
    expect(routePlaceLd['@type']).toBe('Place');

    const routeSiteLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'tree' },
      canonicalUrl: 'https://archive.example.com/tree',
    });
    expect(routeSiteLd['@type']).toBe('WebSite');

    const dedupSitemap = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com/',
      publicRoutes: ['/', '', 'tree', '/tree'],
    });
    expect(dedupSitemap.match(/<url>/g)).toHaveLength(2);
    expect(dedupSitemap).not.toContain('<lastmod>');
    expect(buildCanonicalRouteUrl('https://archive.example.com', 'places')).toBe(
      'https://archive.example.com/places'
    );
  });
});

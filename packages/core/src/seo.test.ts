import { describe, expect, it } from 'vitest';
import type { BookPublishedManifest } from './bookPublishing/contracts.js';
import { buildBookOgAndJsonLdFromManifest } from './bookPublishing/ogMetadata.js';
import { compileLivingNamePattern } from './privacy.js';
import { parseKinloomConfig } from './schemas/config.js';
import type { Narrative, Place, RawEvent, RawPerson } from './schemas/entities.js';
import {
  buildArticleJsonLd,
  buildBookJsonLd,
  buildCanonicalRouteUrl,
  buildPersonJsonLd,
  buildPlaceJsonLd,
  buildReadingDocumentJsonLd,
  buildRecipeJsonLd,
  buildRouteJsonLd,
  buildSitemapXml,
  buildWebSiteJsonLd,
  filterPublicIndexablePlaces,
  isPersonPubliclyIndexable,
  normalizeSeoBaseUrl,
  renderCanonicalLinkTag,
  renderJsonLdScriptTag,
  resolveSeoCanonicalOrigin,
  serializeJsonLd,
} from './seo.js';

function makeSiteConfig(canonicalUrl?: string, extra?: Record<string, unknown>) {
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
    ...extra,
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
    expect(buildCanonicalRouteUrl('https://archive.example.com/kinloom/', '/person/arthur-alder')).toBe(
      'https://archive.example.com/kinloom/person/arthur-alder'
    );
    expect(buildCanonicalRouteUrl('https://archive.example.com/kinloom/', '//person//arthur-alder')).toBe(
      'https://archive.example.com/kinloom/person/arthur-alder'
    );
    expect(() => buildCanonicalRouteUrl('https://archive.example.com', '/person/../secret')).toThrow(
      RangeError
    );
    expect(() => buildCanonicalRouteUrl('https://archive.example.com', '/person/%2e%2e/secret')).toThrow(
      RangeError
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

  it('filters living-only places and living-named places while preserving historical and shared places', () => {
    const arthur = makePerson({ id: 'per_arthur', slug: 'arthur-alder' });
    const sidney = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
    });

    const ohio = makePlace({
      id: 'plc_ohio',
      slug: 'ohio',
      name: 'Ohio',
      full_name: 'Ohio',
      place_type: 'state',
    });
    const harbor = makePlace({
      id: 'plc_harbor',
      slug: 'harbor-ohio',
      name: 'Harbor',
      full_name: 'Harbor, Ohio',
      parent_id: 'plc_ohio',
    });
    const livingSuburb = makePlace({
      id: 'plc_living_suburb',
      slug: 'maple-suburb',
      name: 'Maple Suburb',
      full_name: 'Maple Suburb, Oregon',
      parent_id: null,
    });
    const livingHome = makePlace({
      id: 'plc_living_home',
      slug: 'oak-lane-home',
      name: 'Oak Lane',
      full_name: '123 Oak Lane, Maple Suburb',
      parent_id: 'plc_living_suburb',
    });
    const livingNamedPlace = makePlace({
      id: 'plc_living_named',
      slug: 'sidney-ranch',
      name: 'Sidney Jones Ranch',
      full_name: 'Sidney Jones Ranch, Texas',
      parent_id: null,
    });
    const standaloneGazetteer = makePlace({
      id: 'plc_standalone',
      slug: 'old-port',
      name: 'Old Port',
      full_name: 'Old Port, Maine',
      parent_id: null,
    });

    const events: RawEvent[] = [
      {
        id: 'ev_arthur_birth',
        title: 'Birth of Arthur Alder',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1842',
        place_id: harbor.id,
        summary: 'Born in Harbor',
        participants: [{ person_id: arthur.id, role: 'subject' }],
        sources: [],
      },
      {
        id: 'ev_sidney_residence',
        title: 'Modern residence',
        scope: 'personal',
        event_kind: 'residence_anchor',
        category: 'residence',
        edtf_date: '2020',
        place_id: livingHome.id,
        summary: 'Modern residence',
        participants: [{ person_id: sidney.id, role: 'subject' }],
        sources: [],
      },
      {
        id: 'ev_sidney_ohio',
        title: 'Birth in Ohio',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'birth',
        edtf_date: '1992',
        place_id: ohio.id,
        summary: 'Born in Ohio',
        participants: [{ person_id: sidney.id, role: 'subject' }],
        sources: [],
      },
    ];
    const narratives: Narrative[] = [];

    const filtered = filterPublicIndexablePlaces({
      places: [ohio, harbor, livingSuburb, livingHome, livingNamedPlace, standaloneGazetteer],
      people: [arthur, sidney],
      events,
      narratives,
      referenceYear: 2026,
    });
    const ids = filtered.map((p) => p.id);
    expect(ids).toContain('plc_ohio');
    expect(ids).toContain('plc_harbor');
    expect(ids).toContain('plc_standalone');
    expect(ids).not.toContain('plc_living_home');
    expect(ids).not.toContain('plc_living_suburb');
    expect(ids).not.toContain('plc_living_named');
  });
});

describe('buildSitemapXml', () => {
  it('emits valid UTF-8 XML with canonical person/place slugs, optional /books route, and living-person/living-place exclusions', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com', {
      book: { strategy: 'progenitor' },
    });
    const arthur = makePerson({
      id: 'per_a',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      death_edtf: '1918',
    });
    const beatrice = makePerson({
      id: 'per_b',
      slug: 'beatrice-alder',
      full_name: 'Beatrice Alder',
      death_edtf: '1920',
    });
    const sidney = makePerson({
      id: 'per_living',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      is_living: true,
      death_edtf: '',
    });
    const undated = makePerson({
      id: 'per_undated',
      slug: 'undated-person',
      full_name: 'Undated Person',
      is_living: false,
      birth_edtf: '',
      death_edtf: '',
    });
    const placeZ = makePlace({ id: 'plc_z', slug: 'zanesville-ohio' });
    const placeAmp = makePlace({ id: 'plc_a&b', slug: 'alder&creek' });
    const livingOnlyPlace = makePlace({ id: 'plc_modern', slug: 'modern-apartment' });

    const xml = buildSitemapXml({
      siteConfig,
      canonicalOrigin: 'https://archive.example.com',
      people: [beatrice, arthur, sidney, undated],
      places: [placeZ, placeAmp, livingOnlyPlace],
      events: [
        {
          id: 'ev_living_res',
          title: 'Current home',
          scope: 'personal',
          event_kind: 'residence_anchor',
          category: 'residence',
          edtf_date: '2024',
          place_id: livingOnlyPlace.id,
          summary: 'Current home',
          participants: [{ person_id: sidney.id, role: 'subject' }],
          sources: [],
        },
      ],
      lastmod: '2026-11-24',
    });

    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain('<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">');
    expect(xml).toContain('<url><loc>https://archive.example.com/</loc><lastmod>2026-11-24</lastmod></url>');
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/places</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/books</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/person/arthur-alder</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/person/beatrice-alder</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/place/alder%26creek</loc><lastmod>2026-11-24</lastmod></url>'
    );
    expect(xml).toContain(
      '<url><loc>https://archive.example.com/place/zanesville-ohio</loc><lastmod>2026-11-24</lastmod></url>'
    );
    // Raw IDs are not used when canonical slugs exist
    expect(xml).not.toContain('/person/per_a');
    expect(xml).not.toContain('/place/plc_z');
    // Living people, undated people, and living-only places are excluded
    expect(xml).not.toContain('sidney-jones');
    expect(xml).not.toContain('per_living');
    expect(xml).not.toContain('undated-person');
    expect(xml).not.toContain('modern-apartment');
    // Deterministic sorting by canonical slug
    expect(xml.indexOf('/person/arthur-alder')).toBeLessThan(xml.indexOf('/person/beatrice-alder'));
    expect(xml.indexOf('/place/alder%26creek')).toBeLessThan(xml.indexOf('/place/zanesville-ohio'));
    // /podcast is omitted by default
    expect(xml).not.toContain('https://archive.example.com/podcast');
  });

  it('conditionally appends /podcast without duplicates when includePodcastRoute is true', () => {
    const withDefaultRoutes = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      includePodcastRoute: true,
    });
    expect(withDefaultRoutes).toContain('<url><loc>https://archive.example.com/podcast</loc></url>');
    expect(withDefaultRoutes.split('https://archive.example.com/podcast').length - 1).toBe(1);

    const withCustomRoutes = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      publicRoutes: ['/', '/stories'],
      includePodcastRoute: true,
    });
    expect(withCustomRoutes).toContain('<url><loc>https://archive.example.com/podcast</loc></url>');
    expect(withCustomRoutes.split('https://archive.example.com/podcast').length - 1).toBe(1);

    const withDuplicateRoute = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      publicRoutes: ['/', '/podcast', '/stories'],
      includePodcastRoute: true,
    });
    expect(withDuplicateRoute.split('https://archive.example.com/podcast').length - 1).toBe(1);

    const withDisabledFlag = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      includePodcastRoute: false,
    });
    expect(withDisabledFlag).not.toContain('https://archive.example.com/podcast');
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
      canonicalUrl: 'https://archive.example.com/person/arthur-alder',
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
        canonicalUrl: 'https://archive.example.com/person/sidney-jones',
        siteConfig,
      })
    ).toBeNull();
    expect(
      buildPersonJsonLd({
        person: undated,
        canonicalUrl: 'https://archive.example.com/person/undated',
        siteConfig,
      })
    ).toBeNull();

    const fallbackLiving = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: living.id },
      canonicalUrl: 'https://archive.example.com/person/sidney-jones',
      person: living,
    });
    expect(fallbackLiving['@type']).toBe('WebSite');
    expect(JSON.stringify(fallbackLiving)).not.toContain('Sidney Jones');

    const fallbackUndated = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: undated.id },
      canonicalUrl: 'https://archive.example.com/person/undated',
      person: undated,
    });
    expect(fallbackUndated['@type']).toBe('WebSite');
    expect(JSON.stringify(fallbackUndated)).not.toContain('Zhang Wei');
  });

  it('builds Place and WebSite JSON-LD with coordinates and descriptions', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const placeLd = buildPlaceJsonLd({
      place: makePlace({ summary: 'Settlement & <harbor>' }),
      canonicalUrl: 'https://archive.example.com/place/harbor-ohio',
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
      route: { kind: 'place', id: 'harbor-ohio' },
      canonicalUrl: 'https://archive.example.com/place/harbor-ohio',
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

  it('evaluates living-person indexability once per person during buildSitemapXml with places', () => {
    let deceasedLivingFlagReads = 0;
    const baseDeceased = makePerson({ id: 'per_arthur', slug: 'arthur-alder' });
    const trackedDeceased: RawPerson = {
      ...baseDeceased,
      get is_living(): boolean {
        deceasedLivingFlagReads += 1;
        return false;
      },
    };
    const living = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
    });
    const publicPlace = makePlace({ id: 'plc_harbor', slug: 'harbor-ohio' });
    const livingOnlyPlace = makePlace({
      id: 'plc_living_home',
      slug: 'oak-lane',
      name: 'Oak Lane',
      full_name: 'Oak Lane',
    });

    const xml = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      people: [trackedDeceased, living],
      places: [publicPlace, livingOnlyPlace],
      events: [
        {
          id: 'ev_living_res',
          title: 'Residence',
          scope: 'personal',
          event_kind: 'residence_anchor',
          category: 'residence',
          edtf_date: '2020',
          place_id: livingOnlyPlace.id,
          summary: 'Modern residence',
          participants: [{ person_id: living.id, role: 'subject' }],
          sources: [],
        },
      ],
      narratives: [],
      referenceYear: 2026,
    });

    expect(deceasedLivingFlagReads).toBe(1);
    expect(xml).toContain('/person/arthur-alder');
    expect(xml).toContain('/place/harbor-ohio');
    expect(xml).not.toContain('sidney-jones');
    expect(xml).not.toContain('oak-lane');
  });
});

describe('Schema.org Recipe JSON-LD builders', () => {
  it('emits valid Schema.org Recipe JSON-LD with ISO 8601 durations, HowToStep instructions, ingredients, category, keywords, and deceased author', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const deceased = makePerson({
      id: 'per_clara_alder',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      birth_edtf: '1875',
      death_edtf: '1952',
    });

    const jsonLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'recipe', slug: 'heirloom-apple-pie' },
      canonicalUrl: 'https://archive.example.com/recipes/heirloom-apple-pie',
      imageUrl: 'https://archive.example.com/og/recipe/heirloom-apple-pie.png',
      referenceYear: 2026,
      recipe: {
        title: 'Heirloom Apple Pie',
        description: 'Flaky lattice pie baked every autumn.',
        ingredients: [
          { quantity: '6', unit: 'cups', item: 'tart apples', note: 'peeled and sliced' },
          { quantity: '1', unit: 'tsp', item: 'cinnamon' },
          '2 tbsp cold butter',
          { item: '   ' },
        ],
        steps: [
          { instruction: 'Toss sliced apples with cinnamon and sugar.', note: 'Use tart orchard apples' },
          'Bake at 400F until golden and bubbling.',
          { instruction: '   ' },
        ],
        prepMinutes: 30,
        cookMinutes: 60,
        servings: '8 slices',
        course: 'dessert',
        tags: ['heirloom', 'pie', 'Heirloom', 'autumn', '  '],
        authorPerson: deceased,
      },
    });

    expect(jsonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Recipe',
      name: 'Heirloom Apple Pie',
      url: 'https://archive.example.com/recipes/heirloom-apple-pie',
      description: 'Flaky lattice pie baked every autumn.',
      image: 'https://archive.example.com/og/recipe/heirloom-apple-pie.png',
      author: {
        '@type': 'Person',
        name: 'Clara Alder',
      },
      prepTime: 'PT30M',
      cookTime: 'PT1H',
      totalTime: 'PT1H30M',
      recipeYield: '8 slices',
      recipeCategory: 'Dessert',
      keywords: 'heirloom, pie, autumn',
      recipeIngredient: ['6 cups tart apples, peeled and sliced', '1 tsp cinnamon', '2 tbsp cold butter'],
      recipeInstructions: [
        {
          '@type': 'HowToStep',
          text: 'Toss sliced apples with cinnamon and sugar. (Use tart orchard apples)',
        },
        { '@type': 'HowToStep', text: 'Bake at 400F until golden and bubbling.' },
      ],
    });
    expect(jsonLd['nutrition']).toBeUndefined();
    expect(jsonLd['aggregateRating']).toBeUndefined();
  });

  it('omits author fail-closed for living, undated, or redacted attributions and falls back cleanly on blank titles', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const living = makePerson({
      id: 'per_sidney',
      full_name: 'Sidney Jones',
      is_living: true,
      birth_edtf: '1988',
      death_edtf: '',
    });
    const undated = makePerson({
      id: 'per_undated',
      full_name: 'Alex Garcia',
      is_living: false,
      birth_edtf: '',
      death_edtf: '',
    });

    const livingRecipeLd = buildRecipeJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/recipes/sunday-bread',
      referenceYear: 2026,
      recipe: {
        title: 'Sunday Bread',
        prepMinutes: 15,
        cookMinutes: 0,
        course: 'other',
        authorPerson: living,
        authorName: 'Sidney Jones',
      },
    });
    expect(livingRecipeLd).not.toBeNull();
    expect(livingRecipeLd?.['author']).toBeUndefined();
    expect(livingRecipeLd?.['prepTime']).toBe('PT15M');
    expect(livingRecipeLd?.['cookTime']).toBeUndefined();
    expect(livingRecipeLd?.['totalTime']).toBe('PT15M');
    expect(livingRecipeLd?.['recipeCategory']).toBeUndefined();

    const undatedRecipeLd = buildRecipeJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/recipes/soup',
      referenceYear: 2026,
      recipe: {
        title: 'Winter Soup',
        authorPerson: undated,
      },
    });
    expect(undatedRecipeLd?.['author']).toBeUndefined();

    const redactedFlagLd = buildRecipeJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/recipes/cake',
      recipe: {
        title: 'Spice Cake',
        authorName: 'Should Be Omitted',
        authorRedacted: true,
      },
    });
    expect(redactedFlagLd?.['author']).toBeUndefined();

    // Unverified authorName without a verified deceased authorPerson must fail closed and omit author.
    const unverifiedAuthorLd = buildRecipeJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/recipes/unverified-cake',
      referenceYear: 2026,
      recipe: {
        title: 'Unverified Cake',
        authorName: 'Jordan Alder',
      },
    });
    expect(unverifiedAuthorLd?.['author']).toBeUndefined();

    // Redacted 'Living' full_name on a person must also omit author.
    const livingPlaceholderPerson = makePerson({
      id: 'per_placeholder',
      full_name: 'Living',
      is_living: false,
      birth_edtf: '1880',
      death_edtf: '1950',
    });
    const placeholderAuthorLd = buildRecipeJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/recipes/placeholder-cake',
      referenceYear: 2026,
      recipe: {
        title: 'Placeholder Cake',
        authorPerson: livingPlaceholderPerson,
      },
    });
    expect(placeholderAuthorLd?.['author']).toBeUndefined();

    const blankTitleFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'recipe', slug: 'blank' },
      canonicalUrl: 'https://archive.example.com/recipes/blank',
      recipe: { title: '   ' },
    });
    expect(blankTitleFallback['@type']).toBe('WebSite');
  });

  it('escapes script-terminating characters in recipe ingredients and steps via renderJsonLdScriptTag', () => {
    const ld = buildRecipeJsonLd({
      canonicalUrl: 'https://archive.example.com/recipes/xss-tart',
      recipe: {
        title: 'Tart </script><img src=x>',
        ingredients: [{ quantity: '1', unit: 'cup', item: 'sugar & </script> spice' }],
        steps: [{ instruction: 'Stir well\u2028 </script> before baking.' }],
      },
    });
    expect(ld).not.toBeNull();
    const tag = renderJsonLdScriptTag(ld ?? {});
    expect(tag).not.toContain('</script><img');
    expect(tag).toContain('\\u003c/script\\u003e');
    expect(tag).toContain('\\u0026');
    expect(tag).toContain('\\u2028');
    const jsonMatch = tag.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const parsed = JSON.parse(jsonMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(parsed['@type']).toBe('Recipe');
    expect(parsed['name']).toBe('Tart </script><img src=x>');
  });
});

describe('Schema.org Article JSON-LD builders', () => {
  it('emits valid Schema.org Article JSON-LD for public stories with deceased subject, author, datePublished, and image', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const deceased = makePerson({
      id: 'per_arthur',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      birth_edtf: '1850',
      death_edtf: '1922',
    });

    const jsonLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'story', slug: 'harbor-crossing' },
      canonicalUrl: 'https://archive.example.com/stories/harbor-crossing',
      imageUrl: 'https://archive.example.com/og/story/harbor-crossing.png',
      referenceYear: 2026,
      story: {
        title: 'Harbor Crossing',
        description: 'Arthur Alder crossed Lake Erie in 1874.',
        publishedAt: '2026-03-15T12:00:00Z',
        author: 'Clara Alder',
        subjectPerson: deceased,
      },
    });

    expect(jsonLd).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: 'Harbor Crossing',
      url: 'https://archive.example.com/stories/harbor-crossing',
      description: 'Arthur Alder crossed Lake Erie in 1874.',
      image: 'https://archive.example.com/og/story/harbor-crossing.png',
      datePublished: '2026-03-15T12:00:00Z',
      author: { '@type': 'Person', name: 'Clara Alder' },
      about: { '@type': 'Person', name: 'Arthur Alder' },
    });
  });

  it('scrubs living names, omits living authors and subjects, and falls back to WebSite when redacted or missing', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const living = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
    });
    const livingPattern = compileLivingNamePattern(['Sidney Jones']);

    const scrubbedLd = buildArticleJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/stories/harbor-notes',
      referenceYear: 2026,
      story: {
        title: 'Harbor Notes with Sidney Jones',
        description: 'Collected by Sidney Jones in 2025.',
        publishedAt: '2026-03-15',
        author: 'Sidney Jones',
        subjectPerson: living,
        livingNamePattern: livingPattern,
      },
    });

    expect(scrubbedLd).not.toBeNull();
    expect(scrubbedLd?.['@type']).toBe('Article');
    expect(scrubbedLd?.['headline']).toBe('Harbor Notes with Living');
    expect(scrubbedLd?.['description']).toBe('Collected by Living in 2025.');
    expect(scrubbedLd?.['author']).toBeUndefined();
    expect(scrubbedLd?.['about']).toBeUndefined();
    expect(JSON.stringify(scrubbedLd)).not.toContain('Sidney Jones');

    const redactedFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'story', slug: 'redacted-story' },
      canonicalUrl: 'https://archive.example.com/stories/redacted-story',
      story: {
        title: 'Private Story',
        redacted: true,
      },
    });
    expect(redactedFallback['@type']).toBe('WebSite');
    expect(JSON.stringify(redactedFallback)).not.toContain('Private Story');

    const missingFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'story', slug: 'missing-story' },
      canonicalUrl: 'https://archive.example.com/stories/missing-story',
    });
    expect(missingFallback['@type']).toBe('WebSite');
  });

  it('handles empty headlines, authorPerson fallback/redaction, and omitted optional fields in buildArticleJsonLd', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const deceasedAuthor = makePerson({
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      birth_edtf: '1855',
      death_edtf: '1930',
    });
    const livingAuthor = makePerson({
      id: 'per_living_author',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1990',
      death_edtf: '',
    });
    const livingPattern = compileLivingNamePattern(['Alex Garcia']);

    // Empty / whitespace headline returns null
    expect(
      buildArticleJsonLd({
        siteConfig,
        canonicalUrl: 'https://archive.example.com/stories/empty',
        story: { title: '   ' },
      })
    ).toBeNull();

    // Minimal story with deceased authorPerson and no description/image/datePublished
    const minimalWithAuthorPerson = buildArticleJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/stories/minimal',
      story: {
        title: 'Minimal Story',
        authorPerson: deceasedAuthor,
      },
    });
    expect(minimalWithAuthorPerson).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Article',
      headline: 'Minimal Story',
      url: 'https://archive.example.com/stories/minimal',
      author: { '@type': 'Person', name: 'Clara Alder' },
    });

    // Deceased authorPerson with blank full_name falls back to story.author
    const fallbackAuthorLd = buildArticleJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/stories/fallback-author',
      story: {
        title: 'Fallback Author Story',
        author: 'Clara Alder',
        authorPerson: { ...deceasedAuthor, full_name: '   ' },
        livingNamePattern: livingPattern,
      },
    });
    expect(fallbackAuthorLd?.['author']).toEqual({ '@type': 'Person', name: 'Clara Alder' });

    // Deceased authorPerson whose name matches livingNamePattern or 'Living' is omitted; living authorPerson is omitted
    const scrubbedAuthorPersonLd = buildArticleJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/stories/scrubbed-author',
      story: {
        title: 'Scrubbed Author Story',
        authorPerson: { ...deceasedAuthor, full_name: 'Alex Garcia' },
        subjectPerson: { ...deceasedAuthor, full_name: 'Alex Garcia' },
        livingNamePattern: livingPattern,
      },
    });
    expect(scrubbedAuthorPersonLd?.['author']).toBeUndefined();
    expect(scrubbedAuthorPersonLd?.['about']).toBeUndefined();

    const livingAuthorPersonLd = buildArticleJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/stories/living-author',
      story: {
        title: 'Living Author Story',
        authorPerson: livingAuthor,
      },
    });
    expect(livingAuthorPersonLd?.['author']).toBeUndefined();
  });

  it('escapes script-terminating characters and line separators in Article JSON-LD via renderJsonLdScriptTag', () => {
    const ld = buildArticleJsonLd({
      canonicalUrl: 'https://archive.example.com/stories/xss-story',
      story: {
        title: 'Crossing </script><img src=x> & Notes',
        description: 'Line\u2028Break\u2029</script>',
        author: 'Clara <script> Alder',
      },
    });
    expect(ld).not.toBeNull();
    const tag = renderJsonLdScriptTag(ld ?? {});
    expect(tag).not.toContain('</script><img');
    expect(tag).toContain('\\u003c/script\\u003e');
    expect(tag).toContain('\\u0026');
    expect(tag).toContain('\\u2028');
    expect(tag).toContain('\\u2029');
    const jsonMatch = tag.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    const parsed = JSON.parse(jsonMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(parsed['@type']).toBe('Article');
    expect(parsed['headline']).toBe('Crossing </script><img src=x> & Notes');
  });

  it('emits schema.org/Book JSON-LD with workExample, page counts, and datePublished for /books and suppresses private manifests', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const manifest: BookPublishedManifest = {
      contentHash: 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
      engineVersion: 'typst-0.15.1',
      irSchemaVersion: '1.0.0',
      edition: 'public',
      publishedAt: '2026-12-10T12:00:00Z',
      publishedBy: 'github-actions',
      backendKind: 'github-actions',
      totalPeople: 42,
      totalVolumes: 2,
      epubTotalVolumes: 1,
      artifacts: [
        {
          artifactId: 'portrait-v1-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 1,
          totalVolumes: 2,
          volumeTitle: 'Volume I: Early Generations',
          filename: 'alder-portrait-v1.pdf',
          contentType: 'application/pdf',
          byteLength: 8_000_000,
          pageCount: 120,
          coverPreviewUrl: '/books/cover-v1.png',
          sha256: 'sha256:aaaa',
          r2Key: 'books/v1.pdf',
        },
        {
          artifactId: 'portrait-v2-interior',
          format: 'portrait-pdf',
          kind: 'interior',
          volumeNumber: 2,
          totalVolumes: 2,
          volumeTitle: 'Volume II: Later Generations',
          filename: 'alder-portrait-v2.pdf',
          contentType: 'application/pdf',
          byteLength: 7_500_000,
          pageCount: 110,
          coverPreviewUrl: '/books/cover-v2.png',
          sha256: 'sha256:bbbb',
          r2Key: 'books/v2.pdf',
        },
        {
          artifactId: 'epub-v1',
          format: 'epub',
          kind: 'epub',
          volumeNumber: 1,
          totalVolumes: 1,
          volumeTitle: 'Complete Family Chronicle (EPUB)',
          filename: 'alder-book.epub',
          contentType: 'application/epub+zip',
          byteLength: 4_200_000,
          sha256: 'sha256:cccc',
          r2Key: 'books/book.epub',
        },
      ],
    };

    const derived = buildBookOgAndJsonLdFromManifest({
      manifest,
      siteTitle: 'Alder Family Archive',
      canonicalBooksUrl: 'https://archive.example.com/books',
    });
    expect(derived).not.toBeNull();
    expect(derived?.coverPreviewUrl).toBe('/books/cover-v1.png');

    const jsonLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'books' },
      canonicalUrl: 'https://archive.example.com/books',
      imageUrl: 'https://archive.example.com/og/books.png',
      book: derived?.bookJsonLd,
    });
    expect(jsonLd['@context']).toBe('https://schema.org');
    expect(jsonLd['@type']).toBe('Book');
    expect(jsonLd['name']).toBe('Alder Family Archive — Family Book');
    expect(jsonLd['url']).toBe('https://archive.example.com/books');
    expect(jsonLd['image']).toBe('https://archive.example.com/og/books.png');
    expect(jsonLd['datePublished']).toBe('2026-12-10T12:00:00Z');
    expect(jsonLd['numberOfPages']).toBe(230);
    expect(jsonLd['bookFormat']).toBe('https://schema.org/EBook');
    expect(jsonLd['workExample']).toEqual([
      {
        '@type': 'Book',
        name: 'Alder Family Archive — Portrait Print PDF',
        url: 'https://archive.example.com/books?format=portrait-pdf',
        bookFormat: 'https://schema.org/Paperback',
        encodingFormat: 'application/pdf',
        numberOfPages: 230,
      },
      {
        '@type': 'Book',
        name: 'Alder Family Archive — Kindle / E-Reader (EPUB)',
        url: 'https://archive.example.com/books?format=epub',
        bookFormat: 'https://schema.org/EBook',
        encodingFormat: 'application/epub+zip',
      },
    ]);

    // Unpublished fallback still emits valid baseline schema.org/Book JSON-LD
    const baselineLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'books' },
      canonicalUrl: 'https://archive.example.com/books',
      imageUrl: 'https://archive.example.com/og/books.png',
    });
    expect(baselineLd['@type']).toBe('Book');
    expect(baselineLd['datePublished']).toBeUndefined();
    expect(baselineLd['workExample']).toBeUndefined();

    // Private manifest fails closed
    expect(
      buildBookOgAndJsonLdFromManifest({
        manifest: { ...manifest, edition: 'private' },
        siteTitle: 'Alder Family Archive',
      })
    ).toBeNull();
    const defensivePrivateLd = buildBookJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/books',
      book: {
        edition: 'private',
        name: 'Secret Private Living Edition',
        datePublished: '2026-12-10T12:00:00Z',
        numberOfPages: 500,
      },
    });
    expect(defensivePrivateLd['@type']).toBe('Book');
    expect(defensivePrivateLd['name']).not.toContain('Secret');
    expect(defensivePrivateLd['datePublished']).toBeUndefined();
    expect(defensivePrivateLd['numberOfPages']).toBeUndefined();
  });

  it('emits PodcastSeries JSON-LD for public /podcast routes with eligible episodes and strips tokenized webFeed URLs', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const jsonLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      imageUrl: 'https://archive.example.com/og/podcast.png',
      podcastWebFeedUrl: 'https://archive.example.com/api/podcast/feed.xml',
      podcastEpisodes: [
        {
          title: 'Life of Clara Alder',
          description: 'Narrated biography of Clara Alder.',
          canonicalPath: '/person/clara-alder',
          durationSeconds: 135,
          pubDateIso: '2026-03-15T12:00:00Z',
          author: 'Clara Alder',
        },
      ],
    });

    expect(jsonLd['@type']).toBe('PodcastSeries');
    expect(jsonLd['name']).toBe('Alder Family Archive Podcast');
    expect(jsonLd['url']).toBe('https://archive.example.com/podcast');
    expect(jsonLd['image']).toBe('https://archive.example.com/og/podcast.png');
    expect(jsonLd['webFeed']).toBe('https://archive.example.com/api/podcast/feed.xml');
    const episodes = jsonLd['episode'] as Array<Record<string, unknown>>;
    expect(episodes).toHaveLength(1);
    expect(episodes[0]).toMatchObject({
      '@type': 'PodcastEpisode',
      name: 'Life of Clara Alder',
      url: 'https://archive.example.com/person/clara-alder',
      timeRequired: 'PT2M15S',
      datePublished: '2026-03-15T12:00:00Z',
    });

    // Rejects tokenized webFeed URLs so personal tokens never leak into JSON-LD
    const tokenizedLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      podcastWebFeedUrl: 'https://archive.example.com/api/podcast/feed.xml?token=secret-tok',
      podcastEpisodes: [
        {
          title: 'Life of Clara Alder',
          canonicalPath: '/person/clara-alder',
        },
      ],
    });
    expect(tokenizedLd['@type']).toBe('PodcastSeries');
    expect(tokenizedLd['webFeed']).toBeUndefined();
    expect(JSON.stringify(tokenizedLd)).not.toContain('secret-tok');

    // Empty episodes list falls back to WebSite JSON-LD
    const emptyFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      podcastEpisodes: [],
    });
    expect(emptyFallback['@type']).toBe('WebSite');
  });

  it('rejects protocol-relative episode canonicalPaths in buildPodcastSeriesJsonLd and undefined editions in buildBookJsonLd', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const podcastLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      podcastEpisodes: [
        {
          title: 'Protocol-relative attempt',
          canonicalPath: '//evil.example/phish',
        },
        {
          title: 'Valid episode',
          canonicalPath: '/person/clara-alder',
        },
      ],
    });
    const episodes = podcastLd['episode'] as Array<Record<string, unknown>>;
    expect(episodes).toHaveLength(2);
    expect(episodes[0]?.['url']).toBeUndefined();
    expect(episodes[1]?.['url']).toBe('https://archive.example.com/person/clara-alder');

    const undefEditionLd = buildBookJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/books',
      book: {
        name: 'Unmarked Edition Leak',
        datePublished: '2026-12-10T12:00:00Z',
        numberOfPages: 400,
      },
    });
    expect(undefEditionLd['name']).not.toContain('Unmarked Edition Leak');
    expect(undefEditionLd['datePublished']).toBeUndefined();
    expect(undefEditionLd['numberOfPages']).toBeUndefined();
  });

  it('emits DigitalDocument JSON-LD for public reading documents and falls back to WebSite when redacted', () => {
    const siteConfig = makeSiteConfig('https://archive.example.com');
    const livingPattern = compileLivingNamePattern(['Sidney Jones']);

    const docLd = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'evidence', read: 'src_census_1850', page: 1 },
      canonicalUrl: 'https://archive.example.com/evidence/src_census_1850',
      imageUrl: 'https://archive.example.com/og/evidence-src_census_1850.png',
      readingDocument: {
        sourceId: 'src_census_1850',
        title: '1850 U.S. Federal Census — Springfield',
        description: 'Dwelling 375: Alex Garcia, Age 41, Carpenter.',
        author: 'U.S. Bureau of the Census',
        provenance: 'NARA M432, Roll 127',
        page: 1,
        totalPages: 2,
      },
    });
    expect(docLd['@type']).toBe('DigitalDocument');
    expect(docLd['name']).toBe('1850 U.S. Federal Census — Springfield');
    expect(docLd['identifier']).toBe('src_census_1850');
    expect(docLd['url']).toBe('https://archive.example.com/evidence/src_census_1850');
    expect(docLd['description']).toBe('Dwelling 375: Alex Garcia, Age 41, Carpenter.');
    expect(docLd['image']).toBe('https://archive.example.com/og/evidence-src_census_1850.png');
    expect(docLd['author']).toEqual({ '@type': 'Person', name: 'U.S. Bureau of the Census' });
    expect(docLd['isPartOf']).toEqual({ '@type': 'WebSite', name: 'Alder Family Archive' });

    // Living-name scrubbing and omitting Living author
    const scrubbed = buildReadingDocumentJsonLd({
      siteConfig,
      canonicalUrl: 'https://archive.example.com/evidence/src_notes',
      readingDocument: {
        sourceId: 'src_notes',
        title: 'Notes mentioning Sidney Jones',
        description: 'Recorded by Sidney Jones',
        author: 'Sidney Jones',
        livingNamePattern: livingPattern,
      },
    });
    expect(scrubbed).not.toBeNull();
    expect(scrubbed?.['name']).not.toContain('Sidney Jones');
    expect(scrubbed?.['description']).not.toContain('Sidney Jones');
    expect(scrubbed?.['author']).toBeUndefined();

    // Redacted reading document falls back to WebSite JSON-LD
    const redactedFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'evidence', read: 'src_living_linked' },
      canonicalUrl: 'https://archive.example.com/evidence',
      readingDocument: {
        sourceId: 'src_living_linked',
        title: 'Private Vital Record',
        redacted: true,
      },
    });
    expect(redactedFallback['@type']).toBe('WebSite');
    expect(JSON.stringify(redactedFallback)).not.toContain('Private Vital Record');

    // Missing readingDocument falls back to WebSite JSON-LD
    const missingFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'evidence', read: 'src_missing' },
      canonicalUrl: 'https://archive.example.com/evidence',
    });
    expect(missingFallback['@type']).toBe('WebSite');
  });
});

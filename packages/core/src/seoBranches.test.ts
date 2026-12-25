import { describe, expect, it } from 'vitest';
import { compileLivingNamePattern } from './privacy.js';
import { parseKinloomConfig } from './schemas/config.js';
import type { Narrative, Place, RawEvent, RawPerson } from './schemas/entities.js';
import {
  buildArticleJsonLd,
  buildBookJsonLd,
  buildCanonicalRouteUrl,
  buildPersonJsonLd,
  buildPodcastSeriesJsonLd,
  buildRecipeJsonLd,
  buildRouteJsonLd,
  buildSitemapXml,
  filterPublicIndexablePlaces,
} from './seo.js';

function makeSiteConfig(extra?: Record<string, unknown>) {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Example Family Archive',
      familyName: 'Jones',
      gedcomSourceName: 'EXAMPLE_ARCHIVE',
      description: 'Synthetic test archive.',
      canonicalUrl: 'https://archive.example.com',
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
    id: 'per_zhang_wei',
    slug: 'zhang-wei',
    full_name: 'Zhang Wei',
    given_name: 'Zhang',
    surname: 'Wei',
    alt_names: [],
    sex: 'M',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1880-04-12',
    death_edtf: '1952-09-01',
    portrait_url: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'plc_river_town',
    slug: 'river-town',
    name: 'River Town',
    full_name: 'River Town, Oregon',
    place_type: 'town',
    parent_id: null,
    lat: 45.5,
    lng: -122.6,
    summary: 'Historic river crossing.',
    ...overrides,
  };
}

describe('seo.ts URL and place filtering edge branches', () => {
  it('normalizes multi-slash route paths to the canonical root URL', () => {
    expect(buildCanonicalRouteUrl('https://archive.example.com/family/', '///')).toBe(
      'https://archive.example.com/family/'
    );
  });

  it('handles empty places, missing people, and blank slug/id fallbacks', () => {
    expect(filterPublicIndexablePlaces({ places: [] })).toEqual([]);

    const withSlug = makePlace({ id: 'plc_1', slug: 'oak-ridge' });
    const idFallback = makePlace({ id: 'plc_2', slug: '   ' });
    const blankBoth = makePlace({ id: '   ', slug: '   ' });

    const noLiving = filterPublicIndexablePlaces({
      places: [withSlug, idFallback, blankBoth],
    });
    expect(noLiving.map((p) => p.id)).toEqual(['plc_1', 'plc_2']);

    // Blank living person name disables livingPattern while still skipping blank slug+id
    const unnamedLiving = makePerson({
      id: 'per_unnamed',
      slug: 'unnamed',
      full_name: '   ',
      given_name: '',
      surname: '',
      is_living: true,
      death_edtf: '',
    });
    const withUnnamedLiving = filterPublicIndexablePlaces({
      places: [withSlug, idFallback, blankBoth],
      people: [unnamedLiving],
      referenceYear: 2026,
    });
    expect(withUnnamedLiving.map((p) => p.id)).toEqual(['plc_1', 'plc_2']);
  });

  it('filters living alternate_places and living-referenced narratives while keeping shared places', () => {
    const zhang = makePerson({ id: 'per_zhang', slug: 'zhang-wei' });
    const sidney = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      is_living: true,
      birth_edtf: '1994',
      death_edtf: '',
    });

    const countyA = makePlace({
      id: 'plc_county_a',
      slug: 'county-a',
      name: 'County A',
      full_name: 'County A',
      parent_id: 'plc_county_b',
    });
    const countyB = makePlace({
      id: 'plc_county_b',
      slug: 'county-b',
      name: 'County B',
      full_name: 'County B',
      parent_id: 'plc_county_a',
    });
    const livingAlt = makePlace({
      id: 'plc_living_alt',
      slug: 'pine-lane',
      name: 'Pine Lane',
      full_name: 'Pine Lane',
    });
    const sharedAlt = makePlace({
      id: 'plc_shared_alt',
      slug: 'cedar-port',
      name: 'Cedar Port',
      full_name: 'Cedar Port',
    });
    const subjectOnlyPlace = makePlace({
      id: 'plc_subject_only',
      slug: 'birch-hall',
      name: 'Birch Hall',
      full_name: 'Birch Hall',
    });
    const livingOnlyNarrPlace = makePlace({
      id: 'plc_narr_living',
      slug: 'elm-flat',
      name: 'Elm Flat',
      full_name: 'Elm Flat',
    });
    const mixedNarrPlace = makePlace({
      id: 'plc_narr_mixed',
      slug: 'maple-pier',
      name: 'Maple Pier',
      full_name: 'Maple Pier',
    });
    const publicNarrPlace = makePlace({
      id: 'plc_narr_public',
      slug: 'harbor-gate',
      name: 'Harbor Gate',
      full_name: 'Harbor Gate',
    });

    const events: RawEvent[] = [
      {
        id: 'ev_living_alt',
        title: 'Residence note',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'residence',
        edtf_date: '2020',
        place_id: null,
        alternate_places: [
          { place_name: 'Pine Lane', place_id: livingAlt.id, source_id: 'src_1', note: '' },
          { place_name: 'Cedar Port', place_id: sharedAlt.id, source_id: 'src_1', note: '' },
          { place_name: 'Unlinked', place_id: null, source_id: 'src_1', note: '' },
        ],
        summary: '',
        participants: [{ person_id: sidney.id, role: 'subject' }],
        sources: [],
      },
      {
        id: 'ev_public_alt',
        title: 'Historical record',
        scope: 'personal',
        event_kind: 'point_event',
        category: 'census',
        edtf_date: '1900',
        place_id: countyA.id,
        alternate_places: [
          { place_name: 'Cedar Port', place_id: sharedAlt.id, source_id: 'src_2', note: '' },
        ],
        summary: '',
        participants: [{ person_id: zhang.id, role: 'subject' }],
        sources: [],
      },
    ];

    const narratives: Narrative[] = [
      {
        id: 'nar_subject',
        slug: 'subject-living',
        title: 'Subject Living',
        body_md: 'Private bio.',
        subject_person_id: sidney.id,
        person_ids: [],
        place_ids: [subjectOnlyPlace.id],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_living_only',
        slug: 'living-only',
        title: 'Living Only',
        body_md: 'Private note.',
        person_ids: [sidney.id],
        place_ids: [livingOnlyNarrPlace.id],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_mixed',
        slug: 'mixed-people',
        title: 'Mixed Note',
        body_md: 'Mentions both.',
        subject_person_id: zhang.id,
        person_ids: [zhang.id, sidney.id],
        place_ids: [mixedNarrPlace.id],
        event_ids: [],
        source_ids: [],
      },
      {
        id: 'nar_public',
        slug: 'public-note',
        title: 'Public Note',
        body_md: 'Historical note.',
        subject_person_id: zhang.id,
        person_ids: [zhang.id],
        place_ids: [publicNarrPlace.id],
        event_ids: [],
        source_ids: [],
      },
    ];

    const filtered = filterPublicIndexablePlaces({
      places: [
        countyA,
        countyB,
        livingAlt,
        sharedAlt,
        subjectOnlyPlace,
        livingOnlyNarrPlace,
        mixedNarrPlace,
        publicNarrPlace,
      ],
      people: [zhang, sidney],
      events,
      narratives,
      referenceYear: 2026,
    });

    expect(filtered.map((p) => p.id)).toEqual([
      'plc_county_a',
      'plc_county_b',
      'plc_shared_alt',
      'plc_narr_public',
    ]);
  });
});

describe('seo.ts sitemap and Person JSON-LD edge branches', () => {
  it('uses id fallback, skips empty segments, and breaks slug ties by id in buildSitemapXml', () => {
    const xml = buildSitemapXml({
      canonicalOrigin: 'https://archive.example.com',
      publicRoutes: ['/', '   ', '/'],
      people: [
        makePerson({ id: 'per_b', slug: 'same-slug' }),
        makePerson({ id: 'per_a', slug: 'same-slug' }),
        makePerson({ id: 'per_id_only', slug: '   ' }),
        makePerson({ id: '   ', slug: '   ' }),
      ],
      places: [
        makePlace({ id: 'plc_b', slug: 'dup-place' }),
        makePlace({ id: 'plc_a', slug: 'dup-place' }),
        makePlace({ id: 'plc_id_only', slug: '   ' }),
        makePlace({ id: '   ', slug: '   ' }),
      ],
      referenceYear: 2026,
    });

    const locs = [...xml.matchAll(/<loc>(.*?)<\/loc>/g)].map((m) => m[1]);
    expect(locs).toEqual([
      'https://archive.example.com/',
      'https://archive.example.com/person/per_id_only',
      'https://archive.example.com/person/same-slug',
      'https://archive.example.com/place/dup-place',
      'https://archive.example.com/place/plc_id_only',
    ]);
  });

  it('handles approximate EDTF years, unparseable death dates, and optional Person fields', () => {
    const minimal = buildPersonJsonLd({
      person: makePerson({
        birth_edtf: '   ',
        death_edtf: 'unknown',
        alt_names: ['  '],
      }),
      canonicalUrl: 'https://archive.example.com/person/zhang-wei',
      referenceYear: 2026,
    });
    expect(minimal).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Person',
      name: 'Zhang Wei',
      url: 'https://archive.example.com/person/zhang-wei',
      givenName: 'Zhang',
      familyName: 'Wei',
    });

    const approx = buildPersonJsonLd({
      person: makePerson({
        birth_edtf: 'abt 1882',
        death_edtf: '1952-09',
      }),
      canonicalUrl: 'https://archive.example.com/person/zhang-wei',
      imageUrl: 'https://archive.example.com/images/zhang-wei.jpg',
      referenceYear: 2026,
    });
    expect(approx?.['birthDate']).toBe('1882');
    expect(approx?.['deathDate']).toBe('1952-09');
    expect(approx?.['image']).toBe('https://archive.example.com/images/zhang-wei.jpg');
  });
});

describe('seo.ts Recipe and Article JSON-LD edge branches', () => {
  it('handles duration bounds, blank/minimal ingredients and steps, course fallbacks, and author fallbacks', () => {
    const recipe = buildRecipeJsonLd({
      recipe: {
        title: 'Heirloom Oat Bread',
        prepMinutes: Number.NaN,
        cookMinutes: 120,
        course: 'Heirloom Baking',
        ingredients: [
          '   ',
          '2 cups oats',
          { item: '   ' },
          { item: 'Salt' },
          { quantity: '1', unit: 'tsp', item: 'Honey', note: 'warmed' },
        ],
        steps: [
          '   ',
          'Stir oats.',
          { instruction: '   ' },
          { instruction: 'Bake until golden.', note: '350F' },
        ],
        authorPerson: makePerson({
          id: 'per_taylor',
          full_name: '   ',
          is_living: false,
          death_edtf: '1965',
        }),
        authorName: 'Taylor Brown',
      },
      canonicalUrl: 'https://archive.example.com/recipes/oat-bread',
      referenceYear: 2026,
    });

    expect(recipe).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Recipe',
      name: 'Heirloom Oat Bread',
      url: 'https://archive.example.com/recipes/oat-bread',
      author: { '@type': 'Person', name: 'Taylor Brown' },
      cookTime: 'PT2H',
      totalTime: 'PT2H',
      recipeCategory: 'Heirloom Baking',
      recipeIngredient: ['2 cups oats', 'Salt', '1 tsp Honey, warmed'],
      recipeInstructions: [
        { '@type': 'HowToStep', text: 'Stir oats.' },
        { '@type': 'HowToStep', text: 'Bake until golden. (350F)' },
      ],
    });

    const otherCourse = buildRecipeJsonLd({
      recipe: {
        title: 'Simple Broth',
        prepMinutes: 0.4,
        cookMinutes: -10,
        course: 'other',
        authorPerson: makePerson({
          id: 'per_no_name',
          full_name: '   ',
          is_living: false,
          death_edtf: '1960',
        }),
      },
      canonicalUrl: 'https://archive.example.com/recipes/broth',
      referenceYear: 2026,
    });

    expect(otherCourse).not.toHaveProperty('recipeCategory');
    expect(otherCourse).not.toHaveProperty('prepTime');
    expect(otherCourse).not.toHaveProperty('cookTime');
    expect(otherCourse).not.toHaveProperty('author');
  });

  it('handles Article authorPerson fallbacks, standalone author filtering, and living-name scrubbing', () => {
    const livingPattern = compileLivingNamePattern(['Sidney Jones']);

    const fromAuthorFallback = buildArticleJsonLd({
      story: {
        title: 'Letters from River Town',
        authorPerson: makePerson({
          id: 'per_morgan',
          full_name: '   ',
          is_living: false,
          death_edtf: '1970',
        }),
        author: 'Morgan Lee',
        livingNamePattern: livingPattern,
      },
      canonicalUrl: 'https://archive.example.com/stories/letters',
      referenceYear: 2026,
    });
    expect(fromAuthorFallback?.['author']).toEqual({ '@type': 'Person', name: 'Morgan Lee' });

    const livingLiteralAuthor = buildArticleJsonLd({
      story: {
        title: 'Harbor Crossing',
        authorPerson: makePerson({
          id: 'per_lit',
          full_name: 'Living',
          is_living: false,
          death_edtf: '1970',
        }),
      },
      canonicalUrl: 'https://archive.example.com/stories/harbor',
      referenceYear: 2026,
    });
    expect(livingLiteralAuthor).not.toHaveProperty('author');

    const blankAuthorPerson = buildArticleJsonLd({
      story: {
        title: 'Old Bridge',
        authorPerson: makePerson({
          id: 'per_blank',
          full_name: '   ',
          is_living: false,
          death_edtf: '1970',
        }),
      },
      canonicalUrl: 'https://archive.example.com/stories/bridge',
      referenceYear: 2026,
    });
    expect(blankAuthorPerson).not.toHaveProperty('author');

    const standaloneSafe = buildArticleJsonLd({
      story: {
        title: 'Winter Mill',
        author: 'Alex Garcia',
        livingNamePattern: livingPattern,
      },
      canonicalUrl: 'https://archive.example.com/stories/mill',
    });
    expect(standaloneSafe?.['author']).toEqual({ '@type': 'Person', name: 'Alex Garcia' });

    const standaloneLiving = buildArticleJsonLd({
      story: {
        title: 'Winter Mill',
        author: 'Sidney Jones',
        livingNamePattern: livingPattern,
      },
      canonicalUrl: 'https://archive.example.com/stories/mill',
    });
    expect(standaloneLiving).not.toHaveProperty('author');
  });
});

describe('seo.ts PodcastSeries, Book, and buildRouteJsonLd edge branches', () => {
  it('returns null for empty or blank-titled podcast episodes and normalizes URLs, durations, and dates', () => {
    expect(
      buildPodcastSeriesJsonLd({
        episodes: [],
        canonicalUrl: 'https://archive.example.com/podcast',
      })
    ).toBeNull();

    expect(
      buildPodcastSeriesJsonLd({
        episodes: [{ title: '   ', canonicalPath: '/stories/empty' }],
        canonicalUrl: 'https://archive.example.com/podcast',
      })
    ).toBeNull();

    const series = buildPodcastSeriesJsonLd({
      canonicalUrl: 'https://archive.example.com/podcast',
      webFeedUrl: 'ftp://archive.example.com/feed.xml',
      episodes: [
        { title: '   ', canonicalPath: '/stories/skipped' },
        {
          title: 'Episode One',
          canonicalPath: 'stories/ep-1',
          durationSeconds: 3665,
          pubDateIso: '2024-06-15',
        },
        {
          title: 'Episode Two',
          canonicalPath: '/stories/ep-2',
          durationSeconds: 3600,
          pubDateIso: '2024-06-16T08:30:00Z',
        },
        {
          title: 'Episode Three',
          canonicalPath: '//other.example.net/ep-3',
          durationSeconds: 120,
          pubDateIso: 'not-a-date',
        },
        {
          title: 'Episode Four',
          canonicalPath: '',
          durationSeconds: 45,
        },
      ],
    });

    expect(series).toEqual({
      '@context': 'https://schema.org',
      '@type': 'PodcastSeries',
      name: 'Family Archive Podcast',
      description: 'Listen to narrated biographies and family stories from Family Archive.',
      url: 'https://archive.example.com/podcast',
      episode: [
        {
          '@type': 'PodcastEpisode',
          name: 'Episode One',
          url: 'https://archive.example.com/stories/ep-1',
          datePublished: '2024-06-15',
          timeRequired: 'PT1H1M5S',
        },
        {
          '@type': 'PodcastEpisode',
          name: 'Episode Two',
          url: 'https://archive.example.com/stories/ep-2',
          datePublished: '2024-06-16T08:30:00Z',
          timeRequired: 'PT1H',
        },
        {
          '@type': 'PodcastEpisode',
          name: 'Episode Three',
          timeRequired: 'PT2M',
        },
        {
          '@type': 'PodcastEpisode',
          name: 'Episode Four',
          timeRequired: 'PT45S',
        },
      ],
    });

    // Invalid canonicalUrl omits episode URLs cleanly without throwing
    const noOrigin = buildPodcastSeriesJsonLd({
      canonicalUrl: 'not-a-valid-url',
      webFeedUrl: 'https://archive.example.com/feed.xml',
      episodes: [{ title: 'Standalone', canonicalPath: '/stories/standalone', durationSeconds: 0 }],
    });
    expect(noOrigin?.['webFeed']).toBe('https://archive.example.com/feed.xml');
    expect(noOrigin?.['episode']).toEqual([{ '@type': 'PodcastEpisode', name: 'Standalone' }]);
  });

  it('handles Book JSON-LD defaults, missing encodingFormat, and private edition suppression', () => {
    const defaultBook = buildBookJsonLd({
      canonicalUrl: 'https://archive.example.com/books',
    });
    expect(defaultBook).toEqual({
      '@context': 'https://schema.org',
      '@type': 'Book',
      name: 'Family Archive — Family Book',
      url: 'https://archive.example.com/books',
      description: 'Archival family book editions for Family Archive.',
      bookFormat: 'https://schema.org/EBook',
    });

    const publicBook = buildBookJsonLd({
      siteConfig: makeSiteConfig({ brand: { title: 'Jones Heritage' } }),
      canonicalUrl: 'https://archive.example.com/books',
      book: {
        edition: 'public',
        description: '  ',
        imageUrl: 'https://archive.example.com/book-cover.png',
        workExample: [
          {
            format: 'epub',
            name: 'EPUB Edition',
            url: 'https://archive.example.com/books/public.epub',
            bookFormat: 'https://schema.org/EBook',
          },
          {
            format: 'portrait-pdf',
            name: 'Portrait PDF',
            url: 'https://archive.example.com/books/portrait.pdf',
            bookFormat: 'https://schema.org/EBook',
            encodingFormat: 'application/pdf',
            numberOfPages: 120,
          },
        ],
      },
    });
    expect(publicBook['name']).toBe('Jones Heritage — Family Book');
    expect(publicBook['description']).toBe('Archival family book editions for Jones Heritage.');
    expect(publicBook['image']).toBe('https://archive.example.com/book-cover.png');
    expect(publicBook['workExample']).toEqual([
      {
        '@type': 'Book',
        name: 'EPUB Edition',
        url: 'https://archive.example.com/books/public.epub',
        bookFormat: 'https://schema.org/EBook',
      },
      {
        '@type': 'Book',
        name: 'Portrait PDF',
        url: 'https://archive.example.com/books/portrait.pdf',
        bookFormat: 'https://schema.org/EBook',
        encodingFormat: 'application/pdf',
        numberOfPages: 120,
      },
    ]);
  });

  it('dispatches Person and PodcastSeries routes and falls back to WebSite when filtered out', () => {
    const siteConfig = makeSiteConfig();

    const personResult = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: 'per_zhang_wei' },
      canonicalUrl: 'https://archive.example.com/person/zhang-wei',
      person: makePerson(),
      referenceYear: 2026,
    });
    expect(personResult['@type']).toBe('Person');

    const livingFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'person', id: 'per_sidney' },
      canonicalUrl: 'https://archive.example.com/person/sidney-jones',
      person: makePerson({ id: 'per_sidney', is_living: true, death_edtf: '' }),
      referenceYear: 2026,
    });
    expect(livingFallback['@type']).toBe('WebSite');

    const podcastResult = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      podcastEpisodes: [{ title: 'Episode One', canonicalPath: '/stories/ep-1' }],
    });
    expect(podcastResult['@type']).toBe('PodcastSeries');

    const podcastFallback = buildRouteJsonLd({
      siteConfig,
      route: { kind: 'podcast' },
      canonicalUrl: 'https://archive.example.com/podcast',
      podcastEpisodes: [{ title: '   ', canonicalPath: '/stories/empty' }],
    });
    expect(podcastFallback['@type']).toBe('WebSite');
  });
});

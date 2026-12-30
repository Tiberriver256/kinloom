import { describe, expect, it } from 'vitest';
import {
  buildOgCardImagePathForDescriptor,
  isAudioEpisodeOgRoutePath,
  isOgPreviewableRoutePath,
  parseOgRouteTarget,
  resolveOgCardImagePathFromRoute,
  sanitizeOgRouteEvidenceTab,
  sanitizeOgRouteYearValue,
  stripOgBasePrefixFromPathname,
} from './ogRouteContract.js';
import { parseKinloomConfig } from './schemas/config.js';

const TEST_SITE_CONFIG = parseKinloomConfig({
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder Family',
    gedcomSourceName: 'OG_ROUTE_TEST',
  },
  branches: [
    {
      id: 'alder',
      label: 'Alder Branch',
      color: '#5a3e2b',
    },
  ],
  migrationEras: [
    {
      id: '1900s',
      label: '1900s',
      startYear: 1900,
      endYear: 1919,
    },
  ],
});

describe('ogRouteContract', () => {
  it('parses static routes, entity prefixes, canonical evidence documents, and audio episode routes', () => {
    expect(parseOgRouteTarget('/')?.descriptor).toEqual({ kind: 'site' });
    expect(parseOgRouteTarget('/tree?view=fan&anchor=arthur-alder&branch=alder&utm=1')?.descriptor).toEqual({
      kind: 'tree',
      surface: 'fan',
      anchor: 'arthur-alder',
      branch: 'alder',
    });
    expect(
      parseOgRouteTarget('/map?era=1900s&person=arthur-alder&place=portland&year=1912', undefined, {
        siteConfig: TEST_SITE_CONFIG,
      })?.descriptor
    ).toEqual({
      kind: 'map',
      era: '1900s',
      person: 'arthur-alder',
      place: 'portland',
      year: '1912',
    });
    expect(parseOgRouteTarget('/evidence/src_census_1850?page=2&q=alder&utm=1')?.descriptor).toEqual({
      kind: 'evidence',
      read: 'src_census_1850',
      page: 2,
    });
    expect(parseOgRouteTarget('/evidence/src%3Acensus%3A1850/?page=3')?.descriptor).toEqual({
      kind: 'evidence',
      read: 'src:census:1850',
      page: 3,
    });
    expect(parseOgRouteTarget('/podcast?audio=clara-alder-biography&t=134')?.descriptor).toEqual({
      kind: 'podcast',
      audio: 'clara-alder-biography',
      t: 134,
    });
    expect(parseOgRouteTarget('/person/clara-alder?audio=clara-alder-biography&t=134')?.descriptor).toEqual({
      kind: 'person',
      id: 'clara-alder',
      audio: 'clara-alder-biography',
      t: 134,
    });
    expect(parseOgRouteTarget('/stories/harbor-crossing?audio=harbor-crossing-ep&t=42')?.descriptor).toEqual({
      kind: 'story',
      slug: 'harbor-crossing',
      audio: 'harbor-crossing-ep',
      t: 42,
    });
  });

  it('rejects traversal segments, control characters, encoded separators, and unallowlisted routes in strict mode', () => {
    const invalidPaths = [
      '/admin',
      '/unknown',
      '/person/a/b',
      '/evidence/a/b',
      '//person/arthur-alder',
      '/person//arthur-alder',
      '/person/..',
      '/person/.',
      '/tree/../person/arthur-alder',
      '/person/a\\b',
      '/person/bad%2fseg',
      '/person/bad%5cseg',
      '/person/bad%00seg',
      '/person/%E0%A4%A',
      '/person/%20',
      '/person/%20arthur',
      '/person/arthur%20',
      '/person/arthur%3Ffoo=1',
      '/person/arthur%23frag',
      '/evidence/..',
      '/evidence/has%20space',
      'https://evil.example/person/arthur-alder',
    ];
    for (const candidate of invalidPaths) {
      expect(parseOgRouteTarget(candidate), candidate).toBeNull();
    }
    expect(parseOgRouteTarget('/tree?branch=a%07b')?.descriptor).toEqual({ kind: 'tree' });
    expect(parseOgRouteTarget('/podcast?t=134')?.descriptor).toEqual({ kind: 'podcast' });
    expect(parseOgRouteTarget('/podcast?audio=ep1&t=0')?.descriptor).toEqual({
      kind: 'podcast',
      audio: 'ep1',
    });
    expect(parseOgRouteTarget('/media/med_123?callout=c1')?.descriptor).toEqual({
      kind: 'media',
      id: 'med_123',
      callout: 'c1',
    });
    expect(
      parseOgRouteTarget('/media/med_123?callout=c1', undefined, { allowMediaPrefix: false })
    ).toBeNull();
  });

  it('maps audio shares and canonical evidence reading routes across dynamic and static delivery modes', () => {
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/podcast?audio=clara-alder-biography&t=134&utm=share',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/person/clara-alder?audio=clara-alder-biography&t=134',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/stories/harbor-crossing?audio=harbor-crossing-ep&t=65',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=harbor-crossing-ep&t=65');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2&q=alder',
        dynamicOg: true,
      })
    ).toBe('/og/evidence.png?read=src_census_1850&page=2');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2&q=alder',
        dynamicOg: false,
        prerenderedStaticOg: true,
      })
    ).toBe('/og/evidence-src_census_1850.png');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/kinloom/evidence/src%3Acensus%3A1850?page=4',
        baseUrl: '/kinloom/',
        prerenderedStaticOg: true,
      })
    ).toBe('/kinloom/og/evidence-src%3Acensus%3A1850.png');

    expect(
      buildOgCardImagePathForDescriptor(
        { kind: 'evidence', read: 'src_census_1850', page: 2 },
        { delivery: 'static' }
      )
    ).toBe('/og/evidence-src_census_1850.png');
  });

  it('falls back to prerendered parent cards in static delivery and prefers dynamic delivery when both flags are set', () => {
    // Static delivery never emits /og/media/*.png or ?audio=&t= query params
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/person/arthur-alder?item=med_123&callout=c1',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/person/arthur-alder.png');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/recipes/cardamom-rolls?item=med_123',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/recipe/cardamom-rolls.png');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence?item=med_123&callout=c1',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/evidence.png');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/media/med_123?callout=c1',
        prerenderedStaticOg: true,
      })
    ).toBeNull();
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/podcast?audio=clara-alder-biography&t=134',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/podcast.png');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/person/clara-alder?audio=clara-alder-biography&t=134',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/person/clara-alder.png');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/stories/harbor-crossing?audio=harbor-crossing-ep&t=42',
        prerenderedStaticOg: true,
      })
    ).toBe('/og/story/harbor-crossing.png');

    // Dynamic delivery takes precedence when both dynamicOg and prerenderedStaticOg are true
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/tree?surface=fan&anchor=arthur-alder',
        dynamicOg: true,
        prerenderedStaticOg: true,
      })
    ).toBe('/og/tree.png?surface=fan&anchor=arthur-alder');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/podcast?audio=clara-alder-biography&t=134',
        dynamicOg: true,
        prerenderedStaticOg: true,
      })
    ).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2',
        dynamicOg: true,
        prerenderedStaticOg: true,
      })
    ).toBe('/og/evidence.png?read=src_census_1850&page=2');
  });

  it('enforces fail-closed living redaction and returns null when neither dynamicOg nor prerenderedStaticOg is active', () => {
    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/person/sidney-jones?audio=sidney-story&t=45',
        dynamicOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2',
        prerenderedStaticOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');

    expect(
      resolveOgCardImagePathFromRoute({
        mode: 'page',
        targetPath: '/evidence/src_census_1850',
        dynamicOg: false,
        prerenderedStaticOg: false,
      })
    ).toBeNull();
  });

  it('classifies previewable routes and audio episode routes consistently', () => {
    expect(isOgPreviewableRoutePath('/evidence/src_census_1850?page=2')).toBe(true);
    expect(isOgPreviewableRoutePath('/kinloom/person/arthur-alder', '/kinloom/')).toBe(true);
    expect(isOgPreviewableRoutePath('/person/clara-alder?audio=ep1&t=12')).toBe(true);
    expect(isOgPreviewableRoutePath('/podcast?audio=ep1&t=12')).toBe(true);
    expect(isOgPreviewableRoutePath('/')).toBe(false);
    expect(isOgPreviewableRoutePath('/media/m-1')).toBe(false);
    expect(isOgPreviewableRoutePath('/story/harbor-crossing')).toBe(false);

    expect(isAudioEpisodeOgRoutePath('/podcast?audio=ep1&t=12')).toBe(true);
    expect(isAudioEpisodeOgRoutePath('/person/clara-alder?audio=ep1&t=12')).toBe(true);
    expect(isAudioEpisodeOgRoutePath('/stories/harbor-crossing?audio=ep1')).toBe(true);
    expect(isAudioEpisodeOgRoutePath('/person/clara-alder?item=m-1&audio=ep1')).toBe(false);
    expect(isAudioEpisodeOgRoutePath('/podcast')).toBe(false);
    expect(isAudioEpisodeOgRoutePath('/evidence/src_census_1850')).toBe(false);
    expect(isAudioEpisodeOgRoutePath(undefined)).toBe(false);
    expect(isAudioEpisodeOgRoutePath('//bad')).toBe(false);
    expect(isOgPreviewableRoutePath(undefined)).toBe(false);
    expect(isOgPreviewableRoutePath('//bad')).toBe(false);
  });

  it('covers year/tab sanitizers, base-prefix stripping, lenient mode, explicit searchParams, and all route kinds', () => {
    expect(sanitizeOgRouteYearValue('1912')).toBe('1912');
    expect(sanitizeOgRouteYearValue('0')).toBeUndefined();
    expect(sanitizeOgRouteYearValue('3000')).toBeUndefined();
    expect(sanitizeOgRouteYearValue('abcd')).toBeUndefined();
    expect(sanitizeOgRouteYearValue(null)).toBeUndefined();

    expect(sanitizeOgRouteEvidenceTab('Sources')).toBe('sources');
    expect(sanitizeOgRouteEvidenceTab('conflicts')).toBe('conflicts');
    expect(sanitizeOgRouteEvidenceTab('unknown-tab')).toBeUndefined();
    expect(sanitizeOgRouteEvidenceTab('')).toBeUndefined();

    expect(stripOgBasePrefixFromPathname('/kinloom', 'kinloom/')).toBe('/');
    expect(stripOgBasePrefixFromPathname('/kinloom/', 'kinloom')).toBe('/');
    expect(stripOgBasePrefixFromPathname('/other/page', '/kinloom')).toBe('/other/page');
    expect(stripOgBasePrefixFromPathname('/tree', '///')).toBe('/tree');
    expect(stripOgBasePrefixFromPathname('/tree', '/')).toBe('/tree');

    // Explicit URLSearchParams in strict and lenient modes
    expect(
      parseOgRouteTarget('/tree/', new URLSearchParams('surface=fan&focus=per_1&branch=alder'), {
        siteConfig: TEST_SITE_CONFIG,
      })?.descriptor
    ).toEqual({ kind: 'tree', surface: 'fan', focus: 'per_1', branch: 'alder' });
    expect(
      parseOgRouteTarget('/tree', new URLSearchParams('branch=unknown-branch'), {
        siteConfig: TEST_SITE_CONFIG,
      })?.descriptor
    ).toEqual({ kind: 'tree' });
    expect(parseOgRouteTarget('//invalid', new URLSearchParams())).toBeNull();
    expect(parseOgRouteTarget('/kinloom/tree/', undefined, { baseUrl: '/kinloom' })?.pathname).toBe('/tree');

    // Lenient mode: collapses trailing slashes and passes malformed percent-encoding through
    expect(parseOgRouteTarget('/tree///', undefined, { strict: false })?.pathname).toBe('/tree');
    expect(parseOgRouteTarget('/', undefined, { strict: false })?.pathname).toBe('/');
    expect(parseOgRouteTarget('/person/%E0%A4%A', undefined, { strict: false })?.descriptor).toEqual({
      kind: 'person',
      id: '%E0%A4%A',
    });
    expect(parseOgRouteTarget('/unknown/seg')).toBeNull();
    expect(
      parseOgRouteTarget('/story/harbor-crossing', undefined, { allowLegacyStoryPrefix: false })
    ).toBeNull();
    expect(parseOgRouteTarget('/evidence/bad%2fseg')).toBeNull();

    // All static route kinds with and without query parameters
    expect(parseOgRouteTarget('/map')?.descriptor).toEqual({ kind: 'map' });
    expect(parseOgRouteTarget('/map?era=1900s')?.descriptor).toEqual({ kind: 'map', era: '1900s' });
    expect(
      parseOgRouteTarget('/map?era=unknown', undefined, { siteConfig: TEST_SITE_CONFIG })?.descriptor
    ).toEqual({
      kind: 'map',
    });
    expect(parseOgRouteTarget('/kinship')?.descriptor).toEqual({ kind: 'kinship' });
    expect(parseOgRouteTarget('/kinship?from=p1&to=p2')?.descriptor).toEqual({
      kind: 'kinship',
      from: 'p1',
      to: 'p2',
    });
    expect(parseOgRouteTarget('/time')?.descriptor).toEqual({ kind: 'time' });
    expect(parseOgRouteTarget('/time?year=1880&era=1900s')?.descriptor).toEqual({
      kind: 'time',
      year: '1880',
      era: '1900s',
    });
    expect(
      parseOgRouteTarget('/time?era=1900s', undefined, { siteConfig: TEST_SITE_CONFIG })?.descriptor
    ).toEqual({
      kind: 'time',
      era: '1900s',
    });
    expect(
      parseOgRouteTarget('/time?era=bad', undefined, { siteConfig: TEST_SITE_CONFIG })?.descriptor
    ).toEqual({
      kind: 'time',
    });
    expect(
      parseOgRouteTarget('/evidence?tab=sources&item=med_1&callout=c1&read=src_1&page=3')?.descriptor
    ).toEqual({
      kind: 'evidence',
      tab: 'sources',
      item: 'med_1',
      callout: 'c1',
      read: 'src_1',
      page: 3,
    });
    expect(parseOgRouteTarget('/evidence?callout=orphan&page=3')?.descriptor).toEqual({
      kind: 'evidence',
    });
    expect(parseOgRouteTarget('/books')?.descriptor).toEqual({ kind: 'books' });
    expect(parseOgRouteTarget('/books?format=epub&volume=2')?.descriptor).toEqual({
      kind: 'books',
      format: 'epub',
      volume: 2,
    });
    expect(parseOgRouteTarget('/places')?.descriptor).toEqual({ kind: 'places' });
    expect(parseOgRouteTarget('/stories')?.descriptor).toEqual({ kind: 'stories' });
    expect(parseOgRouteTarget('/recipes')?.descriptor).toEqual({ kind: 'recipes' });

    // Entity route descriptors with/without optional query params
    expect(parseOgRouteTarget('/place/oak-county')?.descriptor).toEqual({ kind: 'place', id: 'oak-county' });
    expect(parseOgRouteTarget('/person/clara-alder?item=med_1&callout=c1')?.descriptor).toEqual({
      kind: 'person',
      id: 'clara-alder',
      item: 'med_1',
      callout: 'c1',
    });
    expect(parseOgRouteTarget('/stories/harbor-crossing')?.descriptor).toEqual({
      kind: 'story',
      slug: 'harbor-crossing',
    });
    expect(parseOgRouteTarget('/recipes/oat-bread?item=med_2&callout=c2')?.descriptor).toEqual({
      kind: 'recipe',
      slug: 'oat-bread',
      item: 'med_2',
      callout: 'c2',
    });
    expect(parseOgRouteTarget('/recipes/oat-bread')?.descriptor).toEqual({
      kind: 'recipe',
      slug: 'oat-bread',
    });
    expect(parseOgRouteTarget('/media/med_9')?.descriptor).toEqual({ kind: 'media', id: 'med_9' });
  });

  it('maps every OgRouteDescriptor variant across dynamic and static delivery modes and invalid-ID null guards', () => {
    // Default options (dynamic) and explicit static for all static kinds
    expect(buildOgCardImagePathForDescriptor({ kind: 'site' })).toBe('/og/site.png');
    expect(buildOgCardImagePathForDescriptor({ kind: 'places' })).toBe('/og/places.png');
    expect(buildOgCardImagePathForDescriptor({ kind: 'stories' })).toBe('/og/stories.png');
    expect(buildOgCardImagePathForDescriptor({ kind: 'recipes' })).toBe('/og/recipes.png');

    expect(
      buildOgCardImagePathForDescriptor({
        kind: 'tree',
        surface: 'fan',
        anchor: 'p1',
        branch: 'alder',
        focus: 'p2',
      })
    ).toBe('/og/tree.png?surface=fan&anchor=p1&branch=alder&focus=p2');
    expect(
      buildOgCardImagePathForDescriptor(
        { kind: 'tree', surface: 'fan', anchor: 'p1' },
        { delivery: 'static' }
      )
    ).toBe('/og/tree.png');

    expect(
      buildOgCardImagePathForDescriptor({
        kind: 'map',
        era: '1900s',
        person: 'p1',
        place: 'pl1',
        year: '1910',
      })
    ).toBe('/og/map.png?era=1900s&person=p1&place=pl1&year=1910');
    expect(buildOgCardImagePathForDescriptor({ kind: 'map' }, { delivery: 'static' })).toBe('/og/map.png');

    expect(buildOgCardImagePathForDescriptor({ kind: 'kinship', from: 'p1', to: 'p2' })).toBe(
      '/og/kinship.png?from=p1&to=p2'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'kinship' }, { delivery: 'static' })).toBe(
      '/og/kinship.png'
    );

    expect(buildOgCardImagePathForDescriptor({ kind: 'time', era: '1900s', year: '1910' })).toBe(
      '/og/time.png?era=1900s&year=1910'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'time' }, { delivery: 'static' })).toBe('/og/time.png');

    expect(buildOgCardImagePathForDescriptor({ kind: 'books', format: 'epub', volume: 1 })).toBe(
      '/og/books.png?format=epub&volume=1'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'books' }, { delivery: 'static' })).toBe(
      '/og/books.png'
    );

    expect(buildOgCardImagePathForDescriptor({ kind: 'podcast', audio: 'ep-1' })).toBe(
      '/og/podcast.png?audio=ep-1'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'podcast' })).toBe('/og/podcast.png');

    // Evidence variants
    expect(buildOgCardImagePathForDescriptor({ kind: 'evidence', item: 'med_1', callout: 'c1' })).toBe(
      '/og/media/med_1.png?callout=c1'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'evidence', item: '../bad' })).toBeNull();
    expect(buildOgCardImagePathForDescriptor({ kind: 'evidence', read: 'src_1', tab: 'sources' })).toBe(
      '/og/evidence.png?read=src_1&tab=sources'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'evidence', read: 'bad source id' })).toBeNull();
    expect(buildOgCardImagePathForDescriptor({ kind: 'evidence', tab: 'conflicts' })).toBe(
      '/og/evidence.png?tab=conflicts'
    );
    expect(
      buildOgCardImagePathForDescriptor({ kind: 'evidence', tab: 'conflicts' }, { delivery: 'static' })
    ).toBe('/og/evidence.png');

    // Entity variants & empty-id/slug guards
    expect(buildOgCardImagePathForDescriptor({ kind: 'person', id: 'clara', item: 'med_1' })).toBe(
      '/og/media/med_1.png'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'person', id: '' })).toBeNull();
    expect(buildOgCardImagePathForDescriptor({ kind: 'place', id: 'oak-county' })).toBe(
      '/og/place/oak-county.png'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'place', id: '' })).toBeNull();
    expect(buildOgCardImagePathForDescriptor({ kind: 'story', slug: '' })).toBeNull();
    expect(
      buildOgCardImagePathForDescriptor({ kind: 'recipe', slug: 'rolls', item: 'med_2', callout: 'c2' })
    ).toBe('/og/media/med_2.png?callout=c2');
    expect(buildOgCardImagePathForDescriptor({ kind: 'recipe', slug: '' })).toBeNull();
    expect(buildOgCardImagePathForDescriptor({ kind: 'media', id: 'med_1', callout: 'c1' })).toBe(
      '/og/media/med_1.png?callout=c1'
    );
    expect(buildOgCardImagePathForDescriptor({ kind: 'media', id: '' })).toBeNull();

    // resolveOgCardImagePathFromRoute archive mode, omitted targetPath, and invalid path
    expect(resolveOgCardImagePathFromRoute({ mode: 'archive', dynamicOg: true })).toBe('/og/site.png');
    expect(resolveOgCardImagePathFromRoute({ mode: 'page', dynamicOg: true })).toBe('/og/site.png');
    expect(
      resolveOgCardImagePathFromRoute({ mode: 'page', targetPath: '//invalid', dynamicOg: true })
    ).toBeNull();
  });
});

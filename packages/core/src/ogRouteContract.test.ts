import { describe, expect, it } from 'vitest';
import {
  buildOgCardImagePathForDescriptor,
  isAudioEpisodeOgRoutePath,
  isOgPreviewableRoutePath,
  parseOgRouteTarget,
  resolveOgCardImagePathFromRoute,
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
  });
});

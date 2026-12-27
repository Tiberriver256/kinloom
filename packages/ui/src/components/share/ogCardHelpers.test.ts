import { describe, expect, it } from 'vitest';
import { hasPrerenderedStaticOgSignal, resolveOgCardImagePath } from './ogCardHelpers.js';

describe('resolveOgCardImagePath tree and Ancestor Fan Chart params', () => {
  it('forwards surface=fan, anchor, and branch for deceased Fan Chart links', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?surface=fan&anchor=arthur-alder&branch=alder&utm=1',
        dynamicOg: true,
        isLiving: false,
      })
    ).toBe('/og/tree.png?surface=fan&anchor=arthur-alder&branch=alder');
  });

  it('normalizes legacy view=fan to surface=fan and forwards anchor', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?view=fan&anchor=arthur-alder',
        dynamicOg: true,
        isLiving: false,
      })
    ).toBe('/og/tree.png?surface=fan&anchor=arthur-alder');
  });

  it('omits non-fan surface values while preserving branch and focus', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?surface=diagram&branch=alder&focus=arthur-alder',
        dynamicOg: true,
        isLiving: false,
      })
    ).toBe('/og/tree.png?branch=alder&focus=arthur-alder');
  });

  it('falls back to /og/site.png and strips anchor and surface when isLiving is true', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?surface=fan&anchor=sidney-jones&branch=alder',
        dynamicOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/tree?view=fan&anchor=sidney-jones',
        dynamicOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');
  });

  it('respects non-root baseUrl for Fan Chart OG card preview paths', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/kinloom/tree?surface=fan&anchor=arthur-alder',
        baseUrl: '/kinloom/',
        dynamicOg: true,
        isLiving: false,
      })
    ).toBe('/kinloom/og/tree.png?surface=fan&anchor=arthur-alder');
  });

  it('resolves ?audio=&t= episode cards across /podcast, /person/:slug, and /stories/:slug with living redaction', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/podcast?audio=clara-alder-biography&t=134&utm=1',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/person/clara-alder?audio=clara-alder-biography&t=134',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/stories/harbor-crossing?audio=harbor-crossing-ep',
        dynamicOg: true,
      })
    ).toBe('/og/podcast.png?audio=harbor-crossing-ep');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/person/sidney-jones?audio=sidney-story&t=45',
        dynamicOg: true,
        isLiving: true,
      })
    ).toBe('/og/site.png');
  });

  it('resolves canonical /evidence/:sourceId?page=N in both dynamic and static prerendered modes', () => {
    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2&q=alder',
        dynamicOg: true,
      })
    ).toBe('/og/evidence.png?read=src_census_1850&page=2');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2&q=alder',
        dynamicOg: false,
        prerenderedStaticOg: true,
      })
    ).toBe('/og/evidence-src_census_1850.png');

    expect(
      resolveOgCardImagePath({
        mode: 'page',
        targetPath: '/evidence/src_census_1850?page=2',
        dynamicOg: false,
        prerenderedStaticOg: false,
      })
    ).toBeNull();
  });

  it('detects the prerendered static OG head meta tag safely', () => {
    expect(hasPrerenderedStaticOgSignal(null)).toBe(false);
    const makeDoc = (content: string | null) =>
      ({
        querySelector: () => (content === null ? null : { getAttribute: () => content }),
      }) as unknown as Document;
    expect(hasPrerenderedStaticOgSignal(makeDoc(null))).toBe(false);
    expect(hasPrerenderedStaticOgSignal(makeDoc('static'))).toBe(true);
    expect(hasPrerenderedStaticOgSignal(makeDoc('true'))).toBe(true);
    expect(hasPrerenderedStaticOgSignal(makeDoc('false'))).toBe(false);
  });
});

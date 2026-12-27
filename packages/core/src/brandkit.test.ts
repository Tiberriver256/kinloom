import { describe, expect, it } from 'vitest';
import {
  buildWebManifest,
  contrastRatio,
  deriveDarkModeFaviconAccent,
  formatOgAudioTimestamp,
  KINLOOM_BRAND_PALETTE,
  KINLOOM_OG_DIMENSIONS,
  relativeLuminance,
  renderBrandkitHeadTags,
  renderDarkFaviconSvg,
  renderFaviconSvg,
  renderIconSvg,
  renderLightFaviconSvg,
  renderOgCardSvg,
  renderPodcastArtworkSvg,
  renderThemeInitScript,
  renderThemeInitScriptSource,
  resolveBrandSpec,
  resolveRouteOgMetadata,
  sanitizeOgAudioTimestamp,
} from './brandkit.js';
import { parseKinloomConfig } from './schemas/config.js';
import type { RawPerson } from './schemas/entities.js';

function parseFaviconThemeColors(svg: string): {
  light: { bgFill: string; bgStroke: string; warp: string; accent: string };
  dark: { bgFill: string; bgStroke: string; warp: string; accent: string };
} {
  const [lightCss = '', darkCss = ''] = svg.split('@media (prefers-color-scheme: dark)');
  const extract = (css: string) => {
    const bgMatch = /\.kl-bg\s*\{\s*fill:\s*(#[0-9A-Fa-f]{6});\s*stroke:\s*(#[0-9A-Fa-f]{6});/.exec(css);
    const warpMatch = /\.kl-warp\s*\{\s*stroke:\s*(#[0-9A-Fa-f]{6});/.exec(css);
    const accentMatch = /\.kl-accent\s*\{\s*stroke:\s*(#[0-9A-Fa-f]{6});/.exec(css);
    if (!bgMatch?.[1] || !bgMatch[2] || !warpMatch?.[1] || !accentMatch?.[1]) {
      throw new Error(`Missing favicon CSS rules in block:\n${css}`);
    }
    return {
      bgFill: bgMatch[1],
      bgStroke: bgMatch[2],
      warp: warpMatch[1],
      accent: accentMatch[1],
    };
  };
  return { light: extract(lightCss), dark: extract(darkCss) };
}

function makeSampleConfig(brandOverrides?: Record<string, unknown>) {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Five generations of the Alder family across Ohio and Oregon.',
      footerCredit: 'Built with Kinloom',
    },
    theme: {
      accent: '#2F5245',
    },
    brand: brandOverrides,
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

describe('brandkit core primitives', () => {
  it('resolves zero-config Kinloom defaults when no site config is provided and omits default OG footer credit', () => {
    const spec = resolveBrandSpec(null);
    expect(spec.title).toBe('Kinloom');
    expect(spec.subtitle).toBe('Archival Family History Explorer');
    expect(spec.accent).toBe('#7A4612');
    expect(spec.surface).toBe('parchment');
    expect(spec.footerCredit).toBeNull();
    expect(spec.ogImagePath).toBe('/og-default.png');
    expect(spec.dynamicOg).toBe(false);
  });

  it('parses brand config overrides and inherits theme.accent when brand.accent is omitted', () => {
    const config = makeSampleConfig({
      subtitle: 'Five Generations · 1812–1968',
      surface: 'navy',
      dynamicOg: true,
    });
    const spec = resolveBrandSpec(config);
    expect(spec.title).toBe('Alder Family Archive');
    expect(spec.subtitle).toBe('Five Generations · 1812–1968');
    expect(spec.accent).toBe('#2F5245');
    expect(spec.surface).toBe('navy');
    expect(spec.dynamicOg).toBe(true);
  });

  it('renders light/dark adaptive favicon SVG with prefers-color-scheme media query', () => {
    const svg = renderFaviconSvg({ accent: '#2F5245', label: 'Alder & Co' });
    expect(svg).toContain('@media (prefers-color-scheme: dark)');
    expect(svg).toContain('#2F5245');
    expect(svg).toContain('aria-label="Alder &amp; Co"');
  });

  it('renders explicit light-only and dark-only favicon SVG variants for Android Chrome', () => {
    const lightSvg = renderLightFaviconSvg({ accent: '#2F5245', label: 'Alder Light' });
    expect(lightSvg).not.toContain('@media (prefers-color-scheme: dark)');
    expect(lightSvg).toContain(`fill: ${KINLOOM_BRAND_PALETTE.parchment}`);
    expect(lightSvg).toContain('stroke: #2F5245;');
    expect(lightSvg).toContain('aria-label="Alder Light"');

    const darkSvg = renderDarkFaviconSvg({ accent: '#2F5245', label: 'Alder Dark' });
    expect(darkSvg).not.toContain('@media (prefers-color-scheme: dark)');
    expect(darkSvg).toContain(`fill: ${KINLOOM_BRAND_PALETTE.navyElevated}`);
    expect(darkSvg).toContain(`stroke: ${KINLOOM_BRAND_PALETTE.ivory}`);
    expect(darkSvg).not.toContain('stroke: #2F5245;');
    expect(darkSvg).toContain('aria-label="Alder Dark"');

    const customDarkAccentSvg = renderFaviconSvg({
      accent: '#2F5245',
      accentDark: '#7CC2A6',
      mode: 'dark',
    });
    expect(customDarkAccentSvg).toContain('stroke: #7CC2A6;');
  });

  it('meets WCAG contrast thresholds in both light and dark favicon themes across dark accents', () => {
    const darkChromeHex = '#181818';
    const accents = ['#7A4612', '#2F5245', '#1B2A41', '#8A2B2B'] as const;

    for (const accent of accents) {
      const svg = renderFaviconSvg({ accent });
      const { light, dark } = parseFaviconThemeColors(svg);

      expect(light.accent).toBe(accent);
      expect(contrastRatio(light.accent, light.bgFill)).toBeGreaterThanOrEqual(4.5);
      expect(contrastRatio(light.warp, light.bgFill)).toBeGreaterThanOrEqual(7.0);

      expect(dark.accent).not.toBe(accent);
      expect(contrastRatio(dark.accent, dark.bgFill)).toBeGreaterThanOrEqual(5.0);
      expect(contrastRatio(dark.warp, dark.bgFill)).toBeGreaterThanOrEqual(7.0);
      expect(contrastRatio(dark.bgStroke, darkChromeHex)).toBeGreaterThanOrEqual(3.0);
    }
  });

  it('derives dark-mode favicon accents across hue sectors, achromatic colors, already-bright colors, and fallbacks', () => {
    expect(relativeLuminance('#000000')).toBe(0);
    expect(relativeLuminance('#FFFFFF')).toBe(1);
    expect(contrastRatio('#000000', '#FFFFFF')).toBe(21);

    const ochreDark = deriveDarkModeFaviconAccent('#7A4612');
    expect(ochreDark).toBe('#E7A35E');
    expect(contrastRatio(ochreDark, KINLOOM_BRAND_PALETTE.navyElevated)).toBeGreaterThanOrEqual(6.0);

    const alreadyBright = deriveDarkModeFaviconAccent('#E8AD63', KINLOOM_BRAND_PALETTE.navyElevated, 5.0);
    expect(alreadyBright).toBe('#E8AD63');

    const achromatic = deriveDarkModeFaviconAccent('#000000', KINLOOM_BRAND_PALETTE.navyElevated, 5.0);
    expect(contrastRatio(achromatic, KINLOOM_BRAND_PALETTE.navyElevated)).toBeGreaterThanOrEqual(5.0);

    const magentaDark = deriveDarkModeFaviconAccent('#701A4E', KINLOOM_BRAND_PALETTE.navyElevated, 5.0);
    expect(contrastRatio(magentaDark, KINLOOM_BRAND_PALETTE.navyElevated)).toBeGreaterThanOrEqual(5.0);

    const pastelNeedBoost = deriveDarkModeFaviconAccent('#9A8B7A', KINLOOM_BRAND_PALETTE.navyElevated, 6.0);
    expect(contrastRatio(pastelNeedBoost, KINLOOM_BRAND_PALETTE.navyElevated)).toBeGreaterThanOrEqual(6.0);

    const fallbackHex = deriveDarkModeFaviconAccent('not-a-color', 'also-invalid', 5.0);
    expect(contrastRatio(fallbackHex, KINLOOM_BRAND_PALETTE.navyElevated)).toBeGreaterThanOrEqual(5.0);

    const clamped = deriveDarkModeFaviconAccent('#7A4612', '#FFFFFF', 21);
    expect(clamped).toBe('#FFFFFF');
  });

  it('renders opaque apple-touch and maskable icon SVGs with safe-zone scaling', () => {
    const apple = renderIconSvg({ size: 180, variant: 'apple', surface: 'parchment' });
    expect(apple).toContain('viewBox="0 0 180 180"');
    expect(apple).toContain('<rect x="0" y="0" width="180" height="180" fill="#F5EFE2"/>');

    const maskable = renderIconSvg({ size: 512, variant: 'maskable', surface: 'navy', accent: '#2F5245' });
    expect(maskable).toContain('viewBox="0 0 512 512"');
    expect(maskable).toContain('fill="#1B2A41"');
    expect(maskable).toContain('translate(122.88, 122.88)');

    const transparentAny = renderIconSvg({
      size: 192,
      variant: 'any',
      transparentBackground: true,
    });
    expect(transparentAny).not.toContain('<rect');
    expect(transparentAny).toContain('translate(19.20, 19.20)');
  });

  it('renders 1200x630 centered and split-vignette OG SVGs with XML escaping', () => {
    const centered = renderOgCardSvg({
      title: 'Alder & Oak <Archive>',
      subtitle: '1812–1968',
      metadataLine: 'OHIO & OREGON',
      accent: '#2F5245',
    });
    expect(centered).toContain(
      `viewBox="0 0 ${KINLOOM_OG_DIMENSIONS.width} ${KINLOOM_OG_DIMENSIONS.height}"`
    );
    expect(centered).toContain('Alder &amp; Oak');
    expect(centered).toContain('&lt;Archive&gt;');
    expect(centered).toContain('OHIO &amp; OREGON');

    const threeWordWrap = renderOgCardSvg({
      title: 'Alder Family Historical Records Archive',
      subtitle: 'Five Generations Across Four States',
      surface: 'navy',
      footerCredit: 'Built with Kinloom',
    });
    expect(threeWordWrap).toContain('Alder Family Historical');
    expect(threeWordWrap).toContain('Records Archive');
    expect(threeWordWrap).toContain('BUILT WITH KINLOOM');

    const split = renderOgCardSvg({
      title: 'Alder Family Archive',
      subtitle: 'Five Generations · 1812–1968',
      vignetteDataUri: 'data:image/jpeg;base64,AAAA',
    });
    expect(split).toContain('clipPath id="kl-vignette-clip"');
    expect(split).toContain('href="data:image/jpeg;base64,AAAA"');
    expect(split).toContain('preserveAspectRatio="xMidYMin slice"');
    expect(split).not.toContain('BUILT WITH KINLOOM');
  });

  it('builds a complete web manifest with standalone metadata, subpath baseUrl, and any + maskable icons', () => {
    const config = makeSampleConfig();
    const manifest = buildWebManifest(config);
    expect(manifest.id).toBe('/');
    expect(manifest.name).toBe('Alder Family Archive');
    expect(manifest.start_url).toBe('/');
    expect(manifest.scope).toBe('/');
    expect(manifest.display).toBe('standalone');
    expect(manifest.orientation).toBe('any');
    expect(manifest.theme_color).toBe('#F5EFE2');
    expect(manifest.background_color).toBe('#F5EFE2');
    expect(manifest.icons.map((i) => `${i.src}:${i.sizes}:${i.purpose}`)).toEqual([
      '/icon-192.png:192x192:any',
      '/icon-512.png:512x512:any',
      '/icon-maskable-512.png:512x512:maskable',
    ]);

    const subpathManifest = buildWebManifest(config, { baseUrl: '/kinloom' });
    expect(subpathManifest.id).toBe('/kinloom/');
    expect(subpathManifest.start_url).toBe('/kinloom/');
    expect(subpathManifest.scope).toBe('/kinloom/');
    expect(subpathManifest.icons.map((i) => i.src)).toEqual([
      '/kinloom/icon-192.png',
      '/kinloom/icon-512.png',
      '/kinloom/icon-maskable-512.png',
    ]);

    expect(manifest.share_target).toEqual({
      action: '/share-target',
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          {
            name: 'media',
            accept: [
              'image/jpeg',
              'image/png',
              'image/webp',
              'application/pdf',
              'video/mp4',
              'video/webm',
              'audio/mpeg',
              'audio/mp4',
              'audio/ogg',
              'audio/wav',
            ],
          },
        ],
      },
    });
    expect(manifest.shortcuts.map((s) => `${s.name}:${s.url}`)).toEqual([
      'Family Tree:/tree',
      'Family Map:/map',
      'Evidence:/evidence',
      'Recipes:/recipes',
    ]);

    expect(subpathManifest.share_target.action).toBe('/kinloom/share-target');
    expect(subpathManifest.shortcuts.map((s) => `${s.name}:${s.url}`)).toEqual([
      'Family Tree:/kinloom/tree',
      'Family Map:/kinloom/map',
      'Evidence:/kinloom/evidence',
      'Recipes:/kinloom/recipes',
    ]);
  });

  it('renders complete head tags with standalone PWA meta tags, color-scheme, pre-paint init, light/dark favicons, OG tags, and manifest', () => {
    const tags = renderBrandkitHeadTags(makeSampleConfig());
    expect(tags).toContain('<meta name="color-scheme" content="light dark" />');
    expect(tags).toContain(renderThemeInitScript());
    expect(renderThemeInitScript()).toBe('<script src="/theme-init.js"></script>');
    expect(renderThemeInitScript('/kinloom/')).toBe('<script src="/kinloom/theme-init.js"></script>');
    expect(renderThemeInitScriptSource()).toContain("localStorage.getItem('kinloom-theme')");
    expect(renderThemeInitScriptSource()).toContain('meta[name="theme-color"]');
    expect(tags.indexOf('name="theme-color"')).toBeLessThan(tags.indexOf('/theme-init.js'));
    expect(tags.match(/<script\b/g)).toHaveLength(1);
    expect(tags).toContain('name="theme-color" content="#171614" media="(prefers-color-scheme: dark)"');
    expect(tags).toContain('<meta name="mobile-web-app-capable" content="yes" />');
    expect(tags).toContain('<meta name="apple-mobile-web-app-capable" content="yes" />');
    expect(tags).toContain('<meta name="apple-mobile-web-app-status-bar-style" content="default" />');
    expect(tags).toContain('<meta name="apple-mobile-web-app-title" content="Alder Family" />');
    expect(tags).toContain(
      '<link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: light)" href="/favicon-light.svg" />'
    );
    expect(tags).toContain(
      '<link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: dark)" href="/favicon-dark.svg" />'
    );
    expect(tags).toContain('property="og:site_name" content="Alder Family Archive"');
    expect(tags).toContain('name="twitter:card" content="summary_large_image"');
    expect(tags).toContain('property="og:image:width" content="1200"');
    expect(tags).toContain('property="og:image:height" content="630"');
    expect(tags).toContain('rel="apple-touch-icon" sizes="180x180" href="/apple-touch-icon.png"');
    expect(tags).toContain('rel="manifest" href="/site.webmanifest"');

    const subpathTags = renderBrandkitHeadTags(makeSampleConfig(), { baseUrl: '/kinloom/' });
    expect(subpathTags).toContain('<script src="/kinloom/theme-init.js"></script>');
    expect(subpathTags).toContain('property="og:image" content="/kinloom/og-default.png"');
    expect(subpathTags).toContain('name="twitter:image" content="/kinloom/og-default.png"');
    expect(subpathTags).toContain(
      'rel="apple-touch-icon" sizes="180x180" href="/kinloom/apple-touch-icon.png"'
    );
    expect(subpathTags).toContain('rel="manifest" href="/kinloom/site.webmanifest"');
  });

  it('validates site.canonicalUrl HTTP(S) schemes and resolves absolute OG and Twitter image URLs', () => {
    const configWithOrigin = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        canonicalUrl: 'https://archive.example.com',
      },
    });
    expect(configWithOrigin.site.canonicalUrl).toBe('https://archive.example.com');

    const rootCanonicalTags = renderBrandkitHeadTags(configWithOrigin);
    expect(rootCanonicalTags).toContain(
      '<meta property="og:image" content="https://archive.example.com/og-default.png" />'
    );
    expect(rootCanonicalTags).toContain(
      '<meta name="twitter:image" content="https://archive.example.com/og-default.png" />'
    );

    const subpathCanonicalTags = renderBrandkitHeadTags(configWithOrigin, { baseUrl: '/kinloom/' });
    expect(subpathCanonicalTags).toContain(
      '<meta property="og:image" content="https://archive.example.com/kinloom/og-default.png" />'
    );
    expect(subpathCanonicalTags).toContain(
      '<meta name="twitter:image" content="https://archive.example.com/kinloom/og-default.png" />'
    );

    const canonicalWithSubpathTags = renderBrandkitHeadTags(makeSampleConfig(), {
      canonicalUrl: 'https://archive.example.com/kinloom/',
    });
    expect(canonicalWithSubpathTags).toContain(
      '<meta property="og:image" content="https://archive.example.com/kinloom/og-default.png" />'
    );

    const noDoubleSubpathTags = renderBrandkitHeadTags(makeSampleConfig(), {
      canonicalUrl: 'https://archive.example.com/kinloom/',
      baseUrl: '/kinloom/',
      ogImagePath: '/kinloom/og-default.png',
    });
    expect(noDoubleSubpathTags).toContain(
      '<meta property="og:image" content="https://archive.example.com/kinloom/og-default.png" />'
    );

    const alreadyPrefixedRelativeTags = renderBrandkitHeadTags(makeSampleConfig(), {
      baseUrl: '/kinloom/',
      ogImagePath: '/kinloom/custom-og.png',
    });
    expect(alreadyPrefixedRelativeTags).toContain(
      '<meta property="og:image" content="/kinloom/custom-og.png" />'
    );

    const externalOgTags = renderBrandkitHeadTags(configWithOrigin, {
      ogImagePath: 'https://cdn.example.org/social/card.png',
      baseUrl: '/kinloom/',
    });
    expect(externalOgTags).toContain(
      '<meta property="og:image" content="https://cdn.example.org/social/card.png" />'
    );

    const invalidOverrideTags = renderBrandkitHeadTags(makeSampleConfig(), {
      canonicalUrl: 'javascript:alert(1)',
      baseUrl: '/kinloom/',
    });
    expect(invalidOverrideTags).toContain('<meta property="og:image" content="/kinloom/og-default.png" />');
    expect(invalidOverrideTags).not.toContain('javascript:');

    for (const badUrl of [
      'javascript:alert(1)',
      'data:text/html,<script>alert(1)</script>',
      'ftp://archive.example.com',
      'not-a-url',
      '//archive.example.com',
    ]) {
      expect(() =>
        parseKinloomConfig({
          schemaVersion: 1,
          site: {
            title: 'Alder Family Archive',
            familyName: 'Alder',
            gedcomSourceName: 'ALDER_ARCHIVE',
            canonicalUrl: badUrl,
          },
        })
      ).toThrow();
    }
  });

  it('strictly redacts living people in resolveRouteOgMetadata while allowing deceased ancestors', () => {
    const config = makeSampleConfig({ dynamicOg: true });
    const livingPerson: RawPerson = {
      id: 'per_living_alder',
      slug: 'jordan-alder',
      full_name: 'Jordan Alder',
      given_name: 'Jordan',
      surname: 'Alder',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1988-04-12',
      death_edtf: '',
      is_living: true,
      lineage_group: 'descendant',
      branch: 'alder',
      has_primary_source: false,
      portrait_url: null,
      thumb_url: null,
    };
    const livingOg = resolveRouteOgMetadata({ siteConfig: config, person: livingPerson });
    expect(livingOg.redacted).toBe(true);
    expect(livingOg.title).toBe('Alder Family Archive');
    expect(livingOg.title).not.toContain('Jordan');
    expect(livingOg.description).not.toContain('Jordan');
    expect(livingOg.imagePath).toBe('/og/site.png');

    const deceasedPerson: RawPerson = {
      id: 'per_arthur_alder',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1842',
      death_edtf: '1918',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    };
    const deceasedOg = resolveRouteOgMetadata({ siteConfig: config, person: deceasedPerson });
    expect(deceasedOg.redacted).toBe(false);
    expect(deceasedOg.ogType).toBe('profile');
    expect(deceasedOg.title).toBe('Arthur Alder (1842–1918) | Alder Family Archive');
    expect(deceasedOg.imagePath).toBe('/og/person/per_arthur_alder.png');

    const placeOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'place', id: 'plc_harbor' },
      place: {
        id: 'plc_harbor',
        slug: 'harbor-ohio',
        name: 'Harbor',
        full_name: 'Harbor, Ohio',
        place_type: 'town',
        parent_id: null,
        lat: 41.5,
        lng: -81.7,
        summary: 'Historic lakefront settlement of the Alder family.',
      },
    });
    expect(placeOg.ogType).toBe('website');
    expect(placeOg.title).toBe('Harbor, Ohio | Alder Family Archive');
    expect(placeOg.description).toBe('Historic lakefront settlement of the Alder family.');
    expect(placeOg.imagePath).toBe('/og/place/plc_harbor.png');

    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'tree' }).imagePath).toBe('/og/tree.png');
    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'map' }).imagePath).toBe('/og/map.png');
    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'kinship' }).imagePath).toBe(
      '/og/kinship.png'
    );
    const booksOg = resolveRouteOgMetadata({ siteConfig: config, route: 'books' });
    expect(booksOg).toEqual({
      title: 'Family Book | Alder Family Archive',
      description: 'Read or download archival family book editions for Alder Family Archive.',
      imagePath: '/og/books.png',
      imageAlt: 'Family Book — Alder Family Archive',
      ogType: 'book',
      redacted: false,
    });
    const publishedBookOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'books', format: 'portrait-pdf', volume: 2 },
      book: {
        edition: 'public',
        totalPeople: 42,
        totalVolumes: 2,
        pageCount: 280,
        formats: [
          { format: 'portrait-pdf', label: 'Portrait Print PDF', totalVolumes: 2, pageCount: 280 },
          { format: 'epub', label: 'Kindle / E-Reader (EPUB)', totalVolumes: 1 },
        ],
        selectedVolumePageCount: 140,
        selectedFormatTotalVolumes: 2,
      },
    });
    expect(publishedBookOg).toEqual({
      title: 'Volume 2 — Portrait Print PDF — Family Book | Alder Family Archive',
      description:
        'Read or download Volume 2 in Portrait Print PDF (140 pages, 42 ancestors) from the Alder Family Archive Family Book.',
      imagePath: '/og/books.png?format=portrait-pdf&volume=2',
      imageAlt: 'Volume 2 — Portrait Print PDF — Family Book — Alder Family Archive',
      ogType: 'book',
      redacted: false,
    });

    // Out-of-bounds volume is dropped when book bounds are known, and private edition metadata is suppressed
    const outOfBoundsBookOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'books', format: 'epub', volume: 9 },
      book: {
        edition: 'public',
        totalPeople: 42,
        totalVolumes: 2,
        epubTotalVolumes: 1,
        formats: [{ format: 'epub', label: 'Kindle / E-Reader (EPUB)', totalVolumes: 1 }],
      },
    });
    expect(outOfBoundsBookOg.imagePath).toBe('/og/books.png?format=epub');
    expect(outOfBoundsBookOg.title).toBe('Kindle / E-Reader (EPUB) — Family Book | Alder Family Archive');
    expect(outOfBoundsBookOg.ogType).toBe('book');

    const privateBookOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'books' },
      book: {
        edition: 'private',
        totalPeople: 99,
        totalVolumes: 4,
        pageCount: 512,
      },
    });
    expect(privateBookOg.description).toBe(
      'Read or download archival family book editions for Alder Family Archive.'
    );
    expect(privateBookOg.description).not.toContain('99');
    expect(privateBookOg.ogType).toBe('book');
    expect(resolveRouteOgMetadata({ siteConfig: config, route: { kind: 'books' } }).imagePath).toBe(
      '/og/books.png'
    );
    const podcastOg = resolveRouteOgMetadata({ siteConfig: config, route: 'podcast' });
    expect(podcastOg).toEqual({
      title: 'Family Podcast | Alder Family Archive',
      description: 'Listen to narrated biographies and family stories from Alder Family Archive.',
      imagePath: '/og/podcast.png',
      imageAlt: 'Family Podcast — Alder Family Archive',
      ogType: 'website',
      redacted: false,
    });
    expect(resolveRouteOgMetadata({ siteConfig: config, route: { kind: 'podcast' } }).imagePath).toBe(
      '/og/podcast.png'
    );
    expect(resolveRouteOgMetadata({ siteConfig: config, route: { kind: 'site' } }).imagePath).toBe(
      '/og/site.png'
    );

    const staticConfig = makeSampleConfig({ dynamicOg: false });
    expect(resolveRouteOgMetadata({ siteConfig: staticConfig, route: 'tree' }).imagePath).toBe(
      '/og-default.png'
    );
    expect(resolveRouteOgMetadata({ siteConfig: staticConfig, route: 'books' }).imagePath).toBe(
      '/og-default.png'
    );
    expect(resolveRouteOgMetadata({ siteConfig: staticConfig, route: 'podcast' }).imagePath).toBe(
      '/og-default.png'
    );
    expect(resolveRouteOgMetadata({ siteConfig: staticConfig, person: livingPerson }).imagePath).toBe(
      '/og-default.png'
    );
  });

  it('resolves OG metadata for stories, recipes, time, evidence, places, and allowlisted explorer views with living-person redaction', () => {
    const config = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Five generations of the Alder family across Ohio and Oregon.',
        footerCredit: 'Built with Kinloom',
      },
      theme: { accent: '#2F5245' },
      brand: { dynamicOg: true },
      branches: [{ id: 'alder', label: 'Alder' }],
      privacy: { livingCutoffYears: 101 },
    });
    const arthur: RawPerson = {
      id: 'per_arthur_alder',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1842',
      death_edtf: '1918',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      has_primary_source: true,
      portrait_url: null,
      thumb_url: null,
    };
    const martha: RawPerson = {
      ...arthur,
      id: 'per_martha_alder',
      slug: 'martha-alder',
      full_name: 'Martha Alder',
      given_name: 'Martha',
      sex: 'F',
      birth_edtf: '1846',
      death_edtf: '1924',
    };
    const livingPerson: RawPerson = {
      ...arthur,
      id: 'per_jordan_alder',
      slug: 'jordan-alder',
      full_name: 'Jordan Alder',
      given_name: 'Jordan',
      birth_edtf: '1990',
      death_edtf: '',
      is_living: true,
    };
    const livingPlaceholder: RawPerson = {
      ...arthur,
      id: 'per_placeholder',
      slug: 'living-placeholder',
      full_name: 'Living',
      birth_edtf: '1840',
      death_edtf: '1910',
      is_living: false,
    };

    // Stories & Story
    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'stories' }).imagePath).toBe(
      '/og/stories.png'
    );
    const storyMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'story', slug: 'harbor-crossing' },
      story: {
        slug: 'harbor-crossing',
        title: 'The Harbor Crossing',
        summary: 'How Arthur Alder arrived in Ohio.',
        personId: arthur.id,
        person: arthur,
      },
      referenceYear: 2026,
    });
    expect(storyMeta.redacted).toBe(false);
    expect(storyMeta.ogType).toBe('article');
    expect(storyMeta.title).toBe('The Harbor Crossing | Alder Family Archive');
    expect(storyMeta.description).toBe('How Arthur Alder arrived in Ohio.');
    expect(storyMeta.imagePath).toBe('/og/story/harbor-crossing.png');

    const livingStoryMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'story', slug: 'jordan-story' },
      story: {
        slug: 'jordan-story',
        title: 'Jordan Today',
        summary: 'Living person story',
        personId: livingPerson.id,
        person: livingPerson,
      },
      referenceYear: 2026,
    });
    expect(livingStoryMeta.redacted).toBe(true);
    expect(livingStoryMeta.imagePath).toBe('/og/site.png');
    expect(livingStoryMeta.title).toBe('Alder Family Archive');

    // Recipes & Recipe
    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'recipes' }).imagePath).toBe(
      '/og/recipes.png'
    );
    const recipeMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'recipe', slug: 'cardamom-rolls' },
      recipe: {
        slug: 'cardamom-rolls',
        title: 'Cardamom Farmhouse Rolls',
        summary: 'Sweet yeast rolls baked for winter holidays.',
        attributedPersonName: martha.full_name,
        attributedPerson: martha,
      },
      referenceYear: 2026,
    });
    expect(recipeMeta.redacted).toBe(false);
    expect(recipeMeta.ogType).toBe('article');
    expect(recipeMeta.title).toBe('Cardamom Farmhouse Rolls | Alder Family Archive');
    expect(recipeMeta.description).toContain('Martha Alder');
    expect(recipeMeta.imagePath).toBe('/og/recipe/cardamom-rolls.png');

    const redactedRecipeMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'recipe', slug: 'secret-chili' },
      recipe: {
        slug: 'secret-chili',
        title: 'Jordan Chili',
        summary: 'Living attribution test',
        attributedPersonRedacted: true,
      },
      referenceYear: 2026,
    });
    expect(redactedRecipeMeta.redacted).toBe(true);
    expect(redactedRecipeMeta.title).toBe('Family Recipes | Alder Family Archive');
    expect(redactedRecipeMeta.imagePath).toBe('/og/recipes.png');

    // Time, Evidence, Places
    const timeYearMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'time', year: '1920' },
    });
    expect(timeYearMeta.title).toBe('Historical Snapshot 1920 | Alder Family Archive');
    expect(timeYearMeta.imagePath).toBe('/og/time.png?year=1920');

    const timeValidEraMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'time', era: 'western' },
    });
    expect(timeValidEraMeta.title).toBe('Historical Snapshot — Pacific West | Alder Family Archive');
    expect(timeValidEraMeta.imagePath).toBe('/og/time.png?era=western');

    // Unrecognized era is stripped to prevent card spoofing
    const timeSpoofedEraMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'time', era: 'Arbitrary Spoofed Headline' },
    });
    expect(timeSpoofedEraMeta.title).toBe('Historical Snapshot | Alder Family Archive');
    expect(timeSpoofedEraMeta.imagePath).toBe('/og/time.png');
    expect(timeSpoofedEraMeta.title).not.toContain('Spoofed');

    const evidenceTabMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'evidence', tab: 'sources' },
    });
    expect(evidenceTabMeta.title).toBe('Evidence Registry — Sources | Alder Family Archive');
    expect(evidenceTabMeta.imagePath).toBe('/og/evidence.png?tab=sources');

    expect(resolveRouteOgMetadata({ siteConfig: config, route: 'places' }).imagePath).toBe('/og/places.png');

    // Kinship pair (deceased vs living/placeholder)
    const kinshipMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: 'arthur-alder', to: 'martha-alder' },
      fromPerson: arthur,
      toPerson: martha,
      referenceYear: 2026,
    });
    expect(kinshipMeta.redacted).toBe(false);
    expect(kinshipMeta.title).toBe('Arthur Alder & Martha Alder — Kinship | Alder Family Archive');
    expect(kinshipMeta.imagePath).toBe('/og/kinship.png?from=arthur-alder&to=martha-alder');

    const livingKinshipMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: 'arthur-alder', to: 'living-placeholder' },
      fromPerson: arthur,
      toPerson: livingPlaceholder,
      referenceYear: 2026,
    });
    expect(livingKinshipMeta.redacted).toBe(true);
    expect(livingKinshipMeta.title).toBe('Kinship Finder | Alder Family Archive');
    expect(livingKinshipMeta.imagePath).toBe('/og/kinship.png');

    // Tree focus & allowlisted branch vs spoofed branch
    const treeFocusMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', focus: 'arthur-alder', branch: 'alder' },
      focusPerson: arthur,
      referenceYear: 2026,
    });
    expect(treeFocusMeta.title).toBe('Arthur Alder — Family Tree | Alder Family Archive');
    expect(treeFocusMeta.imagePath).toBe('/og/tree.png?focus=arthur-alder&branch=alder');

    const spoofedBranchTreeMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', branch: 'Spoofed Phishing Banner' },
    });
    expect(spoofedBranchTreeMeta.title).toBe('Family Tree | Alder Family Archive');
    expect(spoofedBranchTreeMeta.imagePath).toBe('/og/tree.png');
    expect(spoofedBranchTreeMeta.title).not.toContain('Spoofed');

    const livingTreeMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', focus: 'jordan-alder' },
      focusPerson: livingPerson,
      referenceYear: 2026,
    });
    expect(livingTreeMeta.redacted).toBe(true);
    expect(livingTreeMeta.imagePath).toBe('/og/tree.png');

    const mapPersonMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'map', person: 'arthur-alder', year: '1880' },
      person: arthur,
      referenceYear: 2026,
    });
    expect(mapPersonMeta.title).toBe('Arthur Alder (1880) — Migration Map | Alder Family Archive');
    expect(mapPersonMeta.imagePath).toBe('/og/map.png?person=arthur-alder&year=1880');

    const livingMapMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'map', person: 'jordan-alder' },
      person: livingPerson,
      referenceYear: 2026,
    });
    expect(livingMapMeta.redacted).toBe(true);
    expect(livingMapMeta.imagePath).toBe('/og/map.png');
  });

  it('emits canonical link and WebSite JSON-LD in renderBrandkitHeadTags when canonicalUrl is set', () => {
    const withoutCanonical = renderBrandkitHeadTags(makeSampleConfig());
    expect(withoutCanonical).not.toContain('rel="canonical"');
    expect(withoutCanonical).not.toContain('application/ld+json');

    const withCanonical = renderBrandkitHeadTags(makeSampleConfig(), {
      canonicalUrl: 'https://archive.example.com/family/',
    });
    expect(withCanonical).toContain('<link rel="canonical" href="https://archive.example.com/family/" />');
    const jsonLdMatch = /<script type="application\/ld\+json">([^<]+)<\/script>/.exec(withCanonical);
    expect(jsonLdMatch).not.toBeNull();
    const parsed = JSON.parse(jsonLdMatch?.[1] ?? '{}') as Record<string, unknown>;
    expect(parsed['@context']).toBe('https://schema.org');
    expect(parsed['@type']).toBe('WebSite');
    expect(parsed['name']).toBe('Alder Family Archive');
    expect(parsed['url']).toBe('https://archive.example.com/family/');
    expect(parsed['image']).toBe('https://archive.example.com/family/og-default.png');
  });

  it('covers static and dynamic OG route metadata fallbacks across all routes and redaction states', () => {
    const staticConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      brand: { dynamicOg: false },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
      branches: [{ id: 'western', label: 'Western Branch', description: 'Western settlers' }],
      migrationEras: [
        { id: 'pioneer', label: 'Pioneer Era', startYear: 1850, endYear: 1900, description: 'Settlers' },
      ],
    });
    const dynamicConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      brand: { dynamicOg: true },
      privacy: { livingCutoffYear: 1920, referenceYear: 2026 },
      branches: [{ id: 'western', label: 'Western Branch', description: 'Western settlers' }],
      migrationEras: [
        { id: 'pioneer', label: 'Pioneer Era', startYear: 1850, endYear: 1900, description: 'Settlers' },
      ],
    });

    const deceased = {
      id: 'p-1',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      is_living: false,
      birth_edtf: '1875',
      death_edtf: '1945',
      lineage_group: 'core',
      alt_names: [],
      sex: 'U' as const,
      portrait_url: null,
    };
    const living = {
      ...deceased,
      id: 'p-2',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
    };
    const place = {
      id: 'pl-1',
      slug: 'springfield',
      name: 'Springfield',
      full_name: 'Springfield, Illinois',
      place_type: 'town' as const,
      parent_id: null,
      lat: 39.78,
      lng: -89.65,
    };

    for (const siteConfig of [staticConfig, dynamicConfig]) {
      expect(resolveRouteOgMetadata({ siteConfig, route: 'site' }).ogType).toBe('website');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'places' }).title).toContain('Places');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'books' }).title).toContain('Family Book');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'stories' }).title).toContain('Family Stories');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'recipes' }).title).toContain('Family Recipes');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'story' }).title).toContain('Family Stories');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'recipe' }).title).toContain('Family Recipes');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'place' }).title).toBe('Alder Family Archive');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'person' }).title).toBe('Alder Family Archive');

      // Tree route variants
      expect(resolveRouteOgMetadata({ siteConfig, route: 'tree' }).title).toContain('Family Tree');
      expect(
        resolveRouteOgMetadata({ siteConfig, route: { kind: 'tree', branch: 'western' } }).title
      ).toContain('Western');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          route: { kind: 'tree', focus: 'sidney-jones', branch: 'western' },
          focusPerson: deceased,
        }).title
      ).toContain('Sidney Jones');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          route: { kind: 'tree', branch: 'western' },
          focusPerson: living,
        }).redacted
      ).toBe(true);

      // Map route variants
      expect(resolveRouteOgMetadata({ siteConfig, route: 'map' }).title).toContain('Migration Map');
      expect(
        resolveRouteOgMetadata({ siteConfig, route: { kind: 'map', year: '1880', era: 'pioneer' } }).title
      ).toContain('1880');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'map', place }).title).toContain('Springfield');
      expect(
        resolveRouteOgMetadata({ siteConfig, route: { kind: 'map', era: 'pioneer' }, person: deceased }).title
      ).toContain('Sidney Jones');
      expect(resolveRouteOgMetadata({ siteConfig, route: 'map', person: living }).redacted).toBe(true);

      // Kinship route variants
      expect(resolveRouteOgMetadata({ siteConfig, route: 'kinship' }).title).toContain('Kinship Finder');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          route: { kind: 'kinship', from: 'p-1', to: 'p-1' },
          fromPerson: deceased,
          toPerson: deceased,
        }).title
      ).toContain('Sidney Jones');
      expect(
        resolveRouteOgMetadata({ siteConfig, route: 'kinship', fromPerson: living, toPerson: deceased })
          .redacted
      ).toBe(true);

      // Time, evidence, story, recipe, place, person variants
      expect(resolveRouteOgMetadata({ siteConfig, route: 'time' }).title).toContain('Historical Snapshot');
      expect(resolveRouteOgMetadata({ siteConfig, route: { kind: 'time', year: '1890' } }).title).toContain(
        '1890'
      );
      expect(resolveRouteOgMetadata({ siteConfig, route: { kind: 'time', era: 'pioneer' } }).title).toContain(
        'Pioneer Era'
      );
      expect(resolveRouteOgMetadata({ siteConfig, route: 'evidence' }).title).toContain('Evidence Registry');
      expect(
        resolveRouteOgMetadata({ siteConfig, route: { kind: 'evidence', tab: 'sources' } }).title
      ).toContain('Evidence Registry');

      expect(
        resolveRouteOgMetadata({
          siteConfig,
          story: { slug: 'homestead', title: 'Homestead', summary: '', person: deceased },
        }).ogType
      ).toBe('article');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          recipe: { slug: 'pie', title: 'Apple Pie', summary: null, attributedPersonName: null },
        }).description
      ).toContain('Apple Pie');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          recipe: { slug: 'pie', title: 'Apple Pie', summary: 'Warm pie', attributedPersonName: null },
        }).description
      ).toBe('Warm pie');
      expect(
        resolveRouteOgMetadata({
          siteConfig,
          recipe: { slug: 'pie', title: 'Apple Pie', summary: null, attributedPerson: deceased },
        }).description
      ).toContain('Sidney Jones');
      expect(resolveRouteOgMetadata({ siteConfig, place }).title).toContain('Springfield');
    }
  });

  it('wraps, fits, and truncates OG card titles, subtitles, kickers, metadata, diacritics, CJK, and custom marks across edge cases', () => {
    // 1. Empty title and subtitle fall back safely without throwing or emitting dangling text elements
    const emptySvg = renderOgCardSvg({
      title: '',
      subtitle: '',
      kicker: '',
      metadataLine: '   ',
      customMarkInnerSvg: '<circle cx="12" cy="12" r="8" fill="#7A4612"/>',
      vignetteDataUri: 'data:image/jpeg;base64,BBBB',
      vignetteAlign: 'center',
    });
    expect(emptySvg).toContain('<circle cx="12" cy="12" r="8" fill="#7A4612"/>');
    expect(emptySvg).toContain('>FAMILY ARCHIVE</text>');
    expect(emptySvg).toContain('preserveAspectRatio="xMidYMid slice"');

    // 2. Diacritics (NFD fallback), non-ASCII CJK (>= 0x1100), and unknown ASCII symbols (< 0x1100)
    const unicodeSvg = renderOgCardSvg({
      title: 'José Álvarez & 張偉 [Archive]',
      subtitle: 'François Müller @ 1840–1912',
      metadataLine: 'MONTERREY · BEIJING',
    });
    expect(unicodeSvg).toContain('José Álvarez &amp; 張偉');
    expect(unicodeSvg).toContain('[Archive]');
    expect(unicodeSvg).toContain('François Müller @ 1840–1912');

    // 3. Dangling short preposition at the end of line 1 in a 2-line serif-bold heading gets pulled to line 2
    const danglingSvg = renderOgCardSvg({
      title: 'Arthur B. Alder of Springfield',
      subtitle: '1850–1940',
    });
    expect(danglingSvg).toContain('>Arthur B. Alder</text>');
    expect(danglingSvg).toContain('>of Springfield</text>');

    // 4. Hyphenated mega-word exceeding line width splits on hyphens; unhyphenated mega-words truncate with ellipsis
    const megaWordsSvg = renderOgCardSvg({
      title: 'Supercalifragilistic-Expialidocious-Historical-Chronicle',
      subtitle:
        'Prefix MegaUnbreakableHistoricalArchivalIdentifierTokenExceedingLineWidth ' +
        'SecondMegaUnbreakableHistoricalArchivalIdentifierTokenExceedingLineWidth ' +
        'ThirdMegaUnbreakableHistoricalArchivalIdentifierTokenExceedingLineWidth',
    });
    expect(megaWordsSvg).toContain('Supercalifragilistic-');
    expect(megaWordsSvg).toContain('…');

    // 5. Extreme single unhyphenated mega-word title + extreme 3-line overflowing title and subtitle + overflowing kicker and metadataLine
    const singleMegaTitle = renderOgCardSvg({
      title: 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMNOPQRSTUVWXYZ',
      subtitle: 'Short subtitle',
    });
    expect(singleMegaTitle).toContain('…');

    const overflowAll = renderOgCardSvg({
      kicker:
        'HISTORICAL ARCHIVE COLLECTION OF THE NORTHERN TERRITORY AND WESTERN HOMESTEAD GENEALOGY SOCIETY',
      title:
        'Chronicles of the Western Homestead Families Across Seven Generations in Oregon, Ohio, Illinois, Vermont, Maine, and Kentucky Territories',
      subtitle:
        'An extensive biographical compilation documenting homestead deeds, municipal birth registers, county probate ledgers, church baptisms, and migration journals preserved across multiple archives.',
      metadataLine:
        'SPRINGFIELD, SANGAMON COUNTY, ILLINOIS · PORTLAND, MULTNOMAH COUNTY, OREGON · COLUMBUS, FRANKLIN COUNTY, OHIO',
    });
    expect(overflowAll).toContain('font-size="42"');
    expect(overflowAll).toContain('font-size="27"');
    expect(overflowAll).toContain('font-size="18"');
    expect(overflowAll).toContain('…');

    const legibleMobileCard = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Arthur Alder',
      subtitle: '1842–1918',
      metadataLine: 'TOWN & SETTLEMENT',
    });
    expect(legibleMobileCard).toContain('font-size="28"');
    expect(legibleMobileCard).toContain('font-size="22"');

    const longKickerCard = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · KINSHIP FINDER',
      title: 'Kinship Finder',
      subtitle: 'Trace relationships',
    });
    expect(longKickerCard).toContain('font-size="20"');

    // 6. Single oversized word after a normal word on a non-final line vs final line
    const mixedMega = renderOgCardSvg({
      title:
        'Lead UnbreakableMegaIdentifierTokenExceedingSingleLineWidthOne ' +
        'UnbreakableMegaIdentifierTokenExceedingSingleLineWidthTwo',
      subtitle:
        'Alpha, Beta, Gamma, Delta, Epsilon, Zeta, Eta, Theta, Iota, Kappa, Lambda, Mu, Nu, Xi, Omicron, Pi, Rho, Sigma, Tau, Upsilon, Phi, Chi, Psi, Omega, Extra Words To Force Trailing Comma Ellipsis',
    });
    expect(mixedMega).toContain('Lead');
    expect(mixedMega).toContain('…');
  });

  it('strips trailing join punctuation in linear time for pathological whitespace and punctuation input', () => {
    const start = performance.now();
    const svg = renderPodcastArtworkSvg({
      title: `Alder Family Archive, ${'--- '.repeat(250)}End`,
      subtitle: `${'\t'.repeat(5000)}Alder · ${'—'.repeat(200)}`,
    });
    const elapsedMs = performance.now() - start;

    expect(svg).toContain('viewBox="0 0 1400 1400"');
    expect(svg).toContain('Alder Family Archive');
    expect(svg).toContain('…');
    expect(svg).not.toContain(',…');
    expect(elapsedMs).toBeLessThan(1000);
  });

  it('emits relationship-aware kinship OG metadata with MRCA/via connector, step count, overlap, and living redaction', () => {
    const config = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder Family', gedcomSourceName: 'ALDER_TEST' },
      brand: { dynamicOg: true },
    });
    const ancestorA = {
      id: 'per_a',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder (1744)',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M' as const,
      is_living: false,
      lineage_group: 'ancestor' as const,
      birth_edtf: '1744',
      death_edtf: '1786',
      portrait_url: null,
    };
    const ancestorB = {
      id: 'per_b',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F' as const,
      is_living: false,
      lineage_group: 'ancestor' as const,
      birth_edtf: '1809',
      death_edtf: '1865',
      portrait_url: null,
    };
    const livingPerson = {
      id: 'per_living',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U' as const,
      is_living: true,
      lineage_group: 'descendant' as const,
      birth_edtf: '1992',
      death_edtf: '',
      portrait_url: null,
    };

    const mrcaMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: ancestorA.slug, to: ancestorB.slug },
      fromPerson: ancestorA,
      toPerson: ancestorB,
      kinship: {
        headline: 'Arthur Alder (1744) is the 1st Cousin of Clara Alder',
        connected: true,
        stepCount: 4,
        relationshipLabel: '1st Cousin of',
        commonAncestorName: 'Elias Alder',
        connectorKind: 'mrca',
        overlapYears: { start: 1809, end: 1825, durationYears: 16 },
        lifespanSpan: '1744–1865',
      },
    });
    expect(mrcaMeta.redacted).toBe(false);
    expect(mrcaMeta.title).toBe(
      'Arthur Alder (1744) is the 1st Cousin of Clara Alder | Alder Family Archive'
    );
    expect(mrcaMeta.description).toContain('Common ancestor: Elias Alder');
    expect(mrcaMeta.description).toContain('4 steps');
    expect(mrcaMeta.description).toContain('16 yrs lifespan overlap (1809–1825)');

    const viaMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: ancestorA.slug, to: ancestorB.slug },
      fromPerson: ancestorA,
      toPerson: ancestorB,
      kinship: {
        headline: 'Arthur Alder (1744) is the Grandparent of Clara Alder',
        connected: true,
        stepCount: 2,
        relationshipLabel: 'Grandparent of',
        commonAncestorName: 'Thomas Alder',
        connectorKind: 'via',
        overlapYears: null,
        lifespanSpan: '1744–1865',
      },
    });
    expect(viaMeta.description).toContain('Connected via Thomas Alder');
    expect(viaMeta.description).toContain('2 steps');
    expect(viaMeta.description).toContain('No lifespan overlap');

    const redactedIntermediateMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: ancestorA.slug, to: ancestorB.slug },
      fromPerson: ancestorA,
      toPerson: ancestorB,
      kinship: {
        headline: 'Arthur Alder (1744) is the Grandparent of Clara Alder',
        connected: true,
        stepCount: 2,
        relationshipLabel: 'Grandparent of',
        commonAncestorName: null,
        connectorKind: null,
        overlapYears: null,
      },
    });
    expect(redactedIntermediateMeta.title).toContain('Grandparent of Clara Alder');
    expect(redactedIntermediateMeta.description).not.toContain('Common ancestor');
    expect(redactedIntermediateMeta.description).not.toContain('Connected via');

    const unconnectedMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: ancestorA.slug, to: ancestorB.slug },
      fromPerson: ancestorA,
      toPerson: ancestorB,
      kinship: {
        connected: false,
        stepCount: 0,
        overlapYears: null,
      },
    });
    expect(unconnectedMeta.title).toBe('Arthur Alder (1744) & Clara Alder — Kinship | Alder Family Archive');
    expect(unconnectedMeta.description).toContain('No documented kinship path');

    const livingMeta = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'kinship', from: ancestorA.slug, to: livingPerson.slug },
      fromPerson: ancestorA,
      toPerson: livingPerson,
      kinship: {
        headline: 'Should never appear',
        connected: true,
        stepCount: 1,
      },
    });
    expect(livingMeta.redacted).toBe(true);
    expect(livingMeta.title).toBe('Kinship Finder | Alder Family Archive');
    expect(livingMeta.title).not.toContain('Sidney');
    expect(livingMeta.imagePath).toBe('/og/kinship.png');
  });

  it('renders dual-portrait, single-portrait + monogram, and dual-monogram kinship OG cards cleanly', () => {
    const pngDataUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

    const dualPortraitSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · KINSHIP FINDER',
      title: 'Arthur Alder is the Grandparent of Clara Alder',
      subtitle: 'Connected via Thomas Alder · 2 steps',
      metadataLine: 'No lifespan overlap · 1744–1865',
      kinshipPortraits: [
        { initials: 'AA', portraitDataUri: pngDataUri },
        { initials: 'CA', portraitDataUri: pngDataUri },
      ],
    });
    expect(dualPortraitSvg).toContain('id="kl-kinship-clip-0"');
    expect(dualPortraitSvg).toContain('id="kl-kinship-clip-1"');
    expect((dualPortraitSvg.match(/<image /g) ?? []).length).toBe(2);

    const mixedSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · KINSHIP FINDER',
      title: 'Arthur Alder is the Grandparent of Clara Alder',
      subtitle: 'Connected via Thomas Alder · 2 steps',
      kinshipPortraits: [{ initials: 'AA' }, { initials: 'CA', portraitDataUri: pngDataUri }],
    });
    expect(mixedSvg).not.toContain('id="kl-kinship-clip-0"');
    expect(mixedSvg).toContain('id="kl-kinship-clip-1"');
    expect((mixedSvg.match(/<image /g) ?? []).length).toBe(1);
    expect(mixedSvg).toContain('>AA<');

    const monogramOnlySvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · KINSHIP FINDER',
      title: 'Arthur Alder is the Grandparent of Clara Alder',
      subtitle: '2 steps',
      surface: 'navy',
      kinshipPortraits: [{ initials: 'AA' }, { initials: 'CA' }],
    });
    expect(monogramOnlySvg).not.toContain('<image ');
    expect(monogramOnlySvg).toContain('>AA<');
    expect(monogramOnlySvg).toContain('>CA<');
  });

  it('sanitizes and formats audio OG timestamps and resolves episode-specific OG metadata fail-closed', () => {
    expect(sanitizeOgAudioTimestamp(undefined)).toBeUndefined();
    expect(sanitizeOgAudioTimestamp(null)).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('')).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('0')).toBeUndefined();
    expect(sanitizeOgAudioTimestamp(-5)).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('notanumber')).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('86401')).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('134.9')).toBeUndefined();
    expect(sanitizeOgAudioTimestamp('134')).toBe(134);
    expect(sanitizeOgAudioTimestamp(134.9)).toBe(134);
    expect(sanitizeOgAudioTimestamp(86400)).toBe(86400);

    expect(formatOgAudioTimestamp(134)).toBe('2:14');
    expect(formatOgAudioTimestamp(3665)).toBe('1:01:05');

    const config = parseKinloomConfig({
      schemaVersion: 1,
      site: {
        title: 'Alder Family Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_ARCHIVE',
        description: 'Five generations of the Alder family.',
      },
      brand: { dynamicOg: true },
      branches: [{ id: 'alder', label: 'Alder' }],
    });

    const episodeOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'podcast', audio: 'clara-alder-biography', t: 134 },
      audioEpisode: {
        id: 'nar_clara',
        slug: 'clara-alder-biography',
        title: 'Life of Clara Alder',
        description: 'A narrated biography of Clara Alder.',
        kind: 'biography',
        durationSeconds: 185,
        startSeconds: 134,
      },
    });
    expect(episodeOg.title).toContain('Life of Clara Alder');
    expect(episodeOg.description).toContain('Starts at 2:14');
    expect(episodeOg.imagePath).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');
    expect(episodeOg.redacted).toBe(false);

    const personEpisodeOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'person', id: 'clara-alder', audio: 'clara-alder-biography', t: 134 },
      audioEpisode: {
        id: 'nar_clara',
        slug: 'clara-alder-biography',
        title: 'Life of Clara Alder',
        description: 'A narrated biography of Clara Alder.',
        kind: 'biography',
        durationSeconds: 185,
        startSeconds: 134,
      },
    });
    expect(personEpisodeOg.imagePath).toBe('/og/podcast.png?audio=clara-alder-biography&t=134');
    expect(personEpisodeOg.title).toContain('Life of Clara Alder');

    const redactedOg = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'podcast', audio: 'living-person-episode', t: 45 },
      audioEpisodeRedacted: true,
    });
    expect(redactedOg.redacted).toBe(true);
    expect(redactedOg.imagePath).toBe('/og/site.png');
    expect(redactedOg.title).not.toContain('living-person-episode');
  });

  it('resolves Ancestor Fan Chart OG metadata and redacts living anchors', () => {
    const config = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_FAN' },
      brand: { dynamicOg: true },
      branches: [{ id: 'alder', label: 'Alder', surnames: ['Alder'] }],
    });
    const deceased: RawPerson = {
      id: 'per_arthur',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1854',
      death_edtf: '1931',
      portrait_url: null,
    };
    const living: RawPerson = {
      id: 'per_sidney',
      slug: 'sidney-alder',
      full_name: 'Sidney Alder',
      given_name: 'Sidney',
      surname: 'Alder',
      alt_names: [],
      sex: 'X',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1992',
      death_edtf: '',
      portrait_url: null,
    };

    const fanDeceased = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', surface: 'fan', anchor: 'arthur-alder', branch: 'alder' },
      anchorPerson: deceased,
      referenceYear: 2026,
    });
    expect(fanDeceased.redacted).toBe(false);
    expect(fanDeceased.title).toBe('Arthur Alder — Ancestor Fan Chart | Alder Family Archive');
    expect(fanDeceased.description).toContain('Arthur Alder');
    expect(fanDeceased.description).toContain('1854–1931');
    expect(fanDeceased.imagePath).toBe('/og/tree.png?surface=fan&anchor=arthur-alder&branch=alder');

    const fanLiving = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', surface: 'fan', anchor: 'sidney-alder', branch: 'alder' },
      anchorPerson: living,
      referenceYear: 2026,
    });
    expect(fanLiving.redacted).toBe(true);
    expect(fanLiving.title).toBe('Ancestor Fan Chart | Alder Family Archive');
    expect(fanLiving.title).not.toContain('Sidney');
    expect(fanLiving.imagePath).toBe('/og/tree.png?surface=fan');

    const fanGeneric = resolveRouteOgMetadata({
      siteConfig: config,
      route: { kind: 'tree', surface: 'fan' },
      referenceYear: 2026,
    });
    expect(fanGeneric.redacted).toBe(false);
    expect(fanGeneric.title).toBe('Ancestor Fan Chart | Alder Family Archive');
    expect(fanGeneric.imagePath).toBe('/og/tree.png?surface=fan');
  });

  it('renders concentric-arc Fan Chart OG cards with portrait, monogram, and generic hub variants', () => {
    const pngDataUri =
      'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

    const portraitSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · ANCESTOR FAN CHART',
      title: 'Arthur Alder',
      subtitle: '1854–1931 · Ancestor Fan Chart',
      fanChart: { initials: 'AA', portraitDataUri: pngDataUri },
    });
    expect(portraitSvg).toContain('width="1200" height="630"');
    expect(portraitSvg).toContain('data-og-visual="fan-chart"');
    expect(portraitSvg).toContain('id="kl-fan-focal-clip"');
    expect(portraitSvg).toContain('<image href="data:image/png;base64,');

    const monogramSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE · ANCESTOR FAN CHART',
      title: 'Arthur Alder',
      subtitle: '1854–1931 · Ancestor Fan Chart',
      surface: 'navy',
      fanChart: { initials: 'AA' },
    });
    expect(monogramSvg).toContain('data-og-visual="fan-chart"');
    expect(monogramSvg).not.toContain('<image ');
    expect(monogramSvg).toContain('>AA<');

    const genericSvg = renderOgCardSvg({
      kicker: 'ALDER FAMILY ARCHIVE',
      title: 'Ancestor Fan Chart',
      subtitle: 'Concentric ancestral lineage and family pedigree',
      fanChart: {},
    });
    expect(genericSvg).toContain('data-og-visual="fan-chart"');
    expect(genericSvg).not.toContain('<image ');
  });
});

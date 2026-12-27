import {
  type BrandIconVariant,
  type BrandSurface,
  contrastRatio,
  deriveDarkModeFaviconAccent,
  escapeXml,
  type FaviconColorMode,
  KINLOOM_BRAND_PALETTE,
  KINLOOM_ICON_SIZES,
  KINLOOM_OG_DIMENSIONS,
  KINLOOM_PODCAST_ARTWORK_SIZE,
  normalizeHex,
  type OgFanChartPanelOptions,
  type OgKinshipPortraitSlot,
  type RenderFaviconSvgOptions,
  relativeLuminance,
  renderDarkFaviconSvg,
  renderFaviconSvg,
  renderIconSvg,
  renderKinloomMarkPaths,
  renderLightFaviconSvg,
  renderOgCardSvg,
  renderPodcastArtworkSvg,
} from './brandkitSvg.js';
import { edtfYear } from './edtf.js';
import type { PodcastEpisodeKind } from './podcast/extractEpisodes.js';
import { isPersonLivingPublic, resolveEffectiveLiving } from './privacy.js';
import {
  joinPwaBasePath,
  normalizePwaBaseUrl,
  PWA_SHARE_TARGET_ACCEPT_TYPES,
  PWA_SHARE_TARGET_FIELD_NAME,
} from './pwa.js';
import { DEFAULT_MIGRATION_ERAS, type KinloomSiteConfig, type PrivacyConfig } from './schemas/config.js';
import type { MediaItem, Place, RawPerson } from './schemas/entities.js';
import {
  buildCanonicalRouteUrl,
  buildWebSiteJsonLd,
  renderCanonicalLinkTag,
  renderJsonLdScriptTag,
} from './seo.js';

export {
  type BrandIconVariant,
  type BrandSurface,
  contrastRatio,
  deriveDarkModeFaviconAccent,
  escapeXml,
  type FaviconColorMode,
  KINLOOM_BRAND_PALETTE,
  KINLOOM_ICON_SIZES,
  KINLOOM_OG_DIMENSIONS,
  KINLOOM_PODCAST_ARTWORK_SIZE,
  type OgFanChartPanelOptions,
  type OgKinshipPortraitSlot,
  type RenderFaviconSvgOptions,
  relativeLuminance,
  renderDarkFaviconSvg,
  renderFaviconSvg,
  renderIconSvg,
  renderKinloomMarkPaths,
  renderLightFaviconSvg,
  renderOgCardSvg,
  renderPodcastArtworkSvg,
};

export interface ResolvedBrandSpec {
  readonly siteName: string;
  readonly title: string;
  readonly shortName: string;
  readonly subtitle: string;
  readonly description: string;
  readonly metadataLine: string;
  readonly footerCredit: string | null;
  readonly accent: string;
  readonly surface: BrandSurface;
  readonly themeColorLight: string;
  readonly themeColorDark: string;
  readonly ogImagePath: string;
  readonly ogImageAlt: string;
  readonly canonicalUrl: string | null;
  readonly dynamicOg: boolean;
}

export interface BrandOverrides {
  readonly siteName?: string;
  readonly title?: string;
  readonly subtitle?: string;
  readonly description?: string;
  readonly metadataLine?: string;
  readonly accent?: string;
  readonly surface?: BrandSurface;
  readonly footerCredit?: string | null;
  readonly ogImagePath?: string;
  readonly ogImageAlt?: string;
  readonly canonicalUrl?: string;
  readonly customMarkInnerSvg?: string;
  readonly vignetteDataUri?: string;
  readonly baseUrl?: string;
}

export interface WebManifestIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: string;
  readonly purpose: 'any' | 'maskable';
}

export interface WebManifestShareTargetFile {
  readonly name: string;
  readonly accept: readonly string[];
}

export interface WebManifestShareTarget {
  readonly action: string;
  readonly method: 'POST';
  readonly enctype: 'multipart/form-data';
  readonly params: {
    readonly title: string;
    readonly text: string;
    readonly url: string;
    readonly files: readonly WebManifestShareTargetFile[];
  };
}

export interface WebManifestShortcutIcon {
  readonly src: string;
  readonly sizes: string;
  readonly type: string;
}

export interface WebManifestShortcut {
  readonly name: string;
  readonly short_name: string;
  readonly description: string;
  readonly url: string;
  readonly icons?: readonly WebManifestShortcutIcon[];
}

export interface KinloomWebManifest {
  readonly id: string;
  readonly name: string;
  readonly short_name: string;
  readonly description: string;
  readonly start_url: string;
  readonly scope: string;
  readonly display: 'standalone';
  readonly orientation: 'any';
  readonly background_color: string;
  readonly theme_color: string;
  readonly icons: readonly WebManifestIcon[];
  readonly share_target: WebManifestShareTarget;
  readonly shortcuts: readonly WebManifestShortcut[];
}

export type OgRouteKind =
  | 'site'
  | 'person'
  | 'place'
  | 'places'
  | 'tree'
  | 'map'
  | 'kinship'
  | 'stories'
  | 'story'
  | 'recipes'
  | 'recipe'
  | 'time'
  | 'evidence'
  | 'books'
  | 'media'
  | 'podcast';

export const BOOK_OG_FORMATS = ['portrait-pdf', 'landscape-pdf', 'epub'] as const;
export type BookOgFormat = (typeof BOOK_OG_FORMATS)[number];

const BOOK_OG_FORMAT_LABELS: Readonly<Record<BookOgFormat, string>> = {
  'portrait-pdf': 'Portrait Print PDF',
  'landscape-pdf': 'Landscape Monograph PDF',
  epub: 'Kindle / E-Reader (EPUB)',
};

const MAX_OG_BOOK_VOLUME = 999;

/**
 * Sanitizes a `?format=` query parameter for `/books` against the explicit allowlist.
 */
export function sanitizeOgBookFormat(raw?: string | null): BookOgFormat | undefined {
  const normalized = raw?.trim().toLowerCase();
  if (!normalized) {
    return undefined;
  }
  if (normalized === 'portrait-pdf' || normalized === 'landscape-pdf' || normalized === 'epub') {
    return normalized;
  }
  return undefined;
}

/**
 * Sanitizes a `?volume=` query parameter for `/books` as a positive integer,
 * optionally constrained to published bounds (`1..maxVolume`).
 */
export function sanitizeOgBookVolume(
  raw?: string | number | null,
  maxVolume?: number | null
): number | undefined {
  let parsed: number;
  if (typeof raw === 'number') {
    parsed = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (!/^\d{1,4}$/.test(trimmed)) {
      return undefined;
    }
    parsed = Number.parseInt(trimmed, 10);
  } else {
    return undefined;
  }
  if (!Number.isInteger(parsed) || parsed < 1) {
    return undefined;
  }
  const upperBound =
    typeof maxVolume === 'number' && Number.isInteger(maxVolume) && maxVolume >= 1
      ? Math.min(maxVolume, MAX_OG_BOOK_VOLUME)
      : MAX_OG_BOOK_VOLUME;
  if (parsed > upperBound) {
    return undefined;
  }
  return parsed;
}

export function formatBookOgFormatLabel(format?: BookOgFormat | string | null): string | null {
  const safe = sanitizeOgBookFormat(format);
  return safe ? BOOK_OG_FORMAT_LABELS[safe] : null;
}

const MAX_OG_AUDIO_TIMESTAMP_SECONDS = 86_400;

/**
 * Sanitizes an audio clip timestamp query parameter (`?t=<seconds>`).
 * Returns a positive integer in `1..86400`, or `undefined` when missing, zero, or invalid.
 */
export function sanitizeOgAudioTimestamp(raw: string | number | null | undefined): number | undefined {
  if (typeof raw === 'number') {
    if (!Number.isFinite(raw) || raw <= 0) {
      return undefined;
    }
    const floored = Math.floor(raw);
    return floored >= 1 && floored <= MAX_OG_AUDIO_TIMESTAMP_SECONDS ? floored : undefined;
  }
  if (typeof raw !== 'string') {
    return undefined;
  }
  const trimmed = raw.trim();
  if (!/^\d{1,5}$/.test(trimmed)) {
    return undefined;
  }
  const parsed = Number.parseInt(trimmed, 10);
  return Number.isInteger(parsed) && parsed >= 1 && parsed <= MAX_OG_AUDIO_TIMESTAMP_SECONDS
    ? parsed
    : undefined;
}

/**
 * Formats an integer number of seconds as `m:ss` or `h:mm:ss` for Open Graph titles and cards.
 */
export function formatOgAudioTimestamp(seconds: number): string {
  const safe = Math.max(0, Math.floor(seconds));
  const hrs = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  return hrs > 0 ? `${hrs}:${pad2(mins)}:${pad2(secs)}` : `${mins}:${pad2(secs)}`;
}

export type OgRouteDescriptor =
  | { readonly kind: 'site' }
  | {
      readonly kind: 'person';
      readonly id?: string | undefined;
      readonly item?: string | undefined;
      readonly callout?: string | undefined;
      readonly audio?: string | undefined;
      readonly t?: number | undefined;
    }
  | { readonly kind: 'place'; readonly id?: string | undefined }
  | { readonly kind: 'places' }
  | {
      readonly kind: 'tree';
      readonly surface?: 'fan' | undefined;
      readonly anchor?: string | undefined;
      readonly focus?: string | undefined;
      readonly branch?: string | undefined;
    }
  | {
      readonly kind: 'map';
      readonly person?: string | undefined;
      readonly place?: string | undefined;
      readonly era?: string | undefined;
      readonly year?: string | undefined;
    }
  | {
      readonly kind: 'kinship';
      readonly from?: string | undefined;
      readonly to?: string | undefined;
    }
  | { readonly kind: 'stories' }
  | {
      readonly kind: 'story';
      readonly slug?: string | undefined;
      readonly audio?: string | undefined;
      readonly t?: number | undefined;
    }
  | { readonly kind: 'recipes' }
  | {
      readonly kind: 'recipe';
      readonly slug?: string | undefined;
      readonly item?: string | undefined;
      readonly callout?: string | undefined;
    }
  | {
      readonly kind: 'time';
      readonly year?: string | undefined;
      readonly era?: string | undefined;
    }
  | {
      readonly kind: 'evidence';
      readonly tab?: string | undefined;
      readonly item?: string | undefined;
      readonly callout?: string | undefined;
      readonly read?: string | undefined;
      readonly page?: number | undefined;
    }
  | {
      readonly kind: 'books';
      readonly format?: BookOgFormat | undefined;
      readonly volume?: number | undefined;
    }
  | {
      readonly kind: 'media';
      readonly id?: string | undefined;
      readonly callout?: string | undefined;
    }
  | {
      readonly kind: 'podcast';
      readonly audio?: string | undefined;
      readonly t?: number | undefined;
    };

/**
 * Pre-filtered podcast / narrative audio episode metadata for Open Graph tags and cards.
 * Living-person privacy state: callers must verify that the narrative and every linked subject
 * are non-living and scrub living relatives' names before constructing this object.
 */
export interface OgAudioEpisodeMetadataInput {
  readonly slug: string;
  readonly id: string;
  readonly title: string;
  readonly description?: string | null | undefined;
  readonly kind?: PodcastEpisodeKind | undefined;
  /** Pre-filtered deceased author/subject display name (omitted if living or group story). */
  readonly author?: string | null | undefined;
  readonly durationSeconds?: number | null | undefined;
  /** Optional positive integer starting timestamp in seconds (`?t=`). */
  readonly startSeconds?: number | null | undefined;
  /** Pre-filtered safe artwork media key (verified non-living portrait or chapter artwork). */
  readonly artworkMediaKey?: string | null | undefined;
  readonly canonicalPath?: string | undefined;
}

export interface OgMediaMetadataInput {
  readonly id: string;
  readonly kind: MediaItem['kind'] | 'recipe_photo';
  readonly caption: string;
  readonly dateEdtf?: string | null | undefined;
  readonly provenance?: string | null | undefined;
  /** Pre-filtered deceased person display name (must be null/undefined if linked to a living person). */
  readonly personName?: string | null | undefined;
  /** Validated canonical callout key (`callout.id` or zero-based index). */
  readonly calloutKey?: string | null | undefined;
  readonly calloutLabel?: string | null | undefined;
  readonly calloutNote?: string | null | undefined;
}

export interface OgStoryMetadataInput {
  readonly slug: string;
  readonly title: string;
  readonly summary?: string | null | undefined;
  readonly personId?: string | null | undefined;
  /** Raw person record for the story subject; evaluated against living-person privacy policy. */
  readonly person?: RawPerson | null | undefined;
  readonly publishedAt?: string | null | undefined;
  /** Pre-filtered story author name (omitted when matching a living person). */
  readonly author?: string | null | undefined;
  /** Ordered relative asset paths from `beats[].media.asset` for cover vignette resolution. */
  readonly coverMediaCandidates?: readonly string[] | undefined;
}

export interface OgRecipeMetadataInput {
  readonly slug: string;
  readonly title: string;
  readonly summary?: string | null | undefined;
  /** Pre-filtered deceased ancestor display name (must be null/undefined if attributed person is living). */
  readonly attributedPersonName?: string | null | undefined;
  /** Optional raw person record for attribution; evaluated against living-person privacy policy. */
  readonly attributedPerson?: RawPerson | null | undefined;
  /** True when `redactLivingRecipeAttribution` redacted a living attributed person. */
  readonly attributedPersonRedacted?: boolean | undefined;
  readonly sourceEra?: string | null | undefined;
  readonly course?: string | null | undefined;
}

export interface OgKinshipMetadataInput {
  /** Computed grammatical relationship headline (e.g. "Abraham Lincoln (1744) is the Grandparent of Abraham Lincoln"). */
  readonly headline?: string | null | undefined;
  /** True when a documented kinship path connects the two deceased people. */
  readonly connected: boolean;
  /** Number of genealogical steps along the shortest path. */
  readonly stepCount: number;
  /** Raw relationship label from `findKinshipPath` (e.g. "Grandparent of"). */
  readonly relationshipLabel?: string | null | undefined;
  /** Pre-filtered deceased common ancestor or connecting relative name (must be null/undefined if living). */
  readonly commonAncestorName?: string | null | undefined;
  /** Whether `commonAncestorName` is a V-topology MRCA apex (`mrca`) or a linear intermediate (`via`). */
  readonly connectorKind?: 'mrca' | 'via' | null | undefined;
  /** Lifespan overlap years when both endpoints have birth years and overlapped. */
  readonly overlapYears?:
    | {
        readonly start: number;
        readonly end: number;
        readonly durationYears: number;
      }
    | null
    | undefined;
  /** Combined deceased lifespan span (e.g. "1744–1865") when available. */
  readonly lifespanSpan?: string | null | undefined;
}

/**
 * Pre-filtered archival reading document metadata for Open Graph tags and cards.
 * Callers must enforce living-person privacy checks and scrub living names before passing
 * document fields here.
 */
export interface OgReadingDocumentMetadataInput {
  readonly sourceId: string;
  readonly title: string;
  readonly author?: string | null | undefined;
  readonly provenance?: string | null | undefined;
  readonly page?: number | null | undefined;
  readonly pageLabel?: string | null | undefined;
  readonly totalPages?: number | null | undefined;
  readonly excerpt?: string | null | undefined;
  readonly imageUrl?: string | null | undefined;
}

export function extractReadingExcerpt(text: string | null | undefined, maxLength = 180): string {
  if (!text) {
    return '';
  }
  const normalized = text.replace(/\s+/g, ' ').trim();
  if (!normalized || normalized.length <= maxLength) {
    return normalized;
  }
  const sliced = normalized.slice(0, Math.max(1, maxLength - 1));
  const lastSpace = sliced.lastIndexOf(' ');
  const trimmed = lastSpace > Math.floor(maxLength * 0.6) ? sliced.slice(0, lastSpace) : sliced;
  return `${trimmed.replace(/[,;:\-—\s]+$/, '')}…`;
}

export interface OgBookFormatAvailability {
  readonly format: BookOgFormat;
  readonly label: string;
  readonly totalVolumes: number;
  readonly pageCount?: number | undefined;
}

/**
 * Pre-filtered published Family Book metadata for Open Graph tags and cards.
 * Living-person privacy filter: callers must never pass `edition: 'private'` manifests
 * into public OG metadata; `resolveRouteOgMetadata` also ignores `edition === 'private'`
 * as defense-in-depth.
 */
export interface OgBookMetadataInput {
  readonly title?: string | null | undefined;
  readonly edition?: 'public' | 'private' | undefined;
  readonly publishedAt?: string | null | undefined;
  readonly totalPeople: number;
  readonly totalVolumes: number;
  readonly epubTotalVolumes?: number | undefined;
  readonly pageCount?: number | undefined;
  readonly coverPreviewUrl?: string | null | undefined;
  readonly formats?: readonly OgBookFormatAvailability[] | undefined;
  readonly selectedVolumeTitle?: string | null | undefined;
  readonly selectedVolumePageCount?: number | undefined;
  readonly selectedVolumeNumber?: number | undefined;
  readonly selectedFormatTotalVolumes?: number | undefined;
}

export interface RouteOgMetadata {
  readonly title: string;
  readonly description: string;
  readonly imagePath: string;
  readonly imageAlt: string;
  readonly ogType: 'website' | 'profile' | 'article' | 'book';
  readonly redacted: boolean;
}

function deriveShortName(title: string): string {
  const trimmed = title.trim();
  if (trimmed.length <= 16) {
    return trimmed;
  }
  const words = trimmed.split(/\s+/);
  let acc = '';
  for (const word of words) {
    const candidate = acc ? `${acc} ${word}` : word;
    if (candidate.length > 16) {
      break;
    }
    acc = candidate;
  }
  const cleaned = acc.replace(/[\s&·–—-]+$/, '').trim();
  return cleaned || trimmed.slice(0, 16).trim();
}

export function resolveBrandSpec(
  config?: KinloomSiteConfig | null,
  overrides?: BrandOverrides
): ResolvedBrandSpec {
  const brand = config?.brand;
  const title = overrides?.title?.trim() || brand?.title?.trim() || config?.site.title?.trim() || 'Kinloom';
  const siteName = overrides?.siteName?.trim() || brand?.siteName?.trim() || title;
  const defaultSubtitle = config?.site.familyName
    ? `${config.site.familyName} · Archival Explorer`
    : 'Archival Family History Explorer';
  const subtitle = overrides?.subtitle?.trim() || brand?.subtitle?.trim() || defaultSubtitle;
  const description =
    overrides?.description?.trim() ||
    config?.site.description?.trim() ||
    'Archival family history explorer built with Kinloom.';
  const metadataLine = overrides?.metadataLine?.trim() || brand?.metadataLine?.trim() || '';
  const accent = normalizeHex(
    overrides?.accent ?? brand?.accent ?? config?.theme?.accent,
    KINLOOM_BRAND_PALETTE.ochre
  );
  const surface: BrandSurface = overrides?.surface ?? brand?.surface ?? 'parchment';
  const themeColorLight = normalizeHex(brand?.themeColorLight, KINLOOM_BRAND_PALETTE.parchment);
  const themeColorDark = normalizeHex(brand?.themeColorDark, KINLOOM_BRAND_PALETTE.charcoalFolio);
  const showFooterCredit = brand?.showFooterCredit ?? false;
  const rawFooter =
    overrides?.footerCredit !== undefined
      ? overrides.footerCredit
      : showFooterCredit
        ? config?.site.footerCredit
        : null;
  const footerCredit = rawFooter?.trim() ? rawFooter.trim() : null;
  const ogImagePath = overrides?.ogImagePath?.trim() || brand?.ogImage?.trim() || '/og-default.png';
  const ogImageAlt = overrides?.ogImageAlt?.trim() || brand?.ogImageAlt?.trim() || `${title} — ${subtitle}`;
  const canonicalUrl = normalizeCanonicalUrl(overrides?.canonicalUrl ?? config?.site.canonicalUrl);

  return {
    siteName,
    title,
    shortName: deriveShortName(title),
    subtitle,
    description,
    metadataLine,
    footerCredit,
    accent,
    surface,
    themeColorLight,
    themeColorDark,
    ogImagePath,
    ogImageAlt,
    canonicalUrl,
    dynamicOg: brand?.dynamicOg ?? false,
  };
}

export function buildWebManifest(
  config?: KinloomSiteConfig | null,
  overrides?: BrandOverrides
): KinloomWebManifest {
  const spec = resolveBrandSpec(config, overrides);
  const baseUrl = normalizePwaBaseUrl(overrides?.baseUrl);
  const surfaceColor = spec.surface === 'navy' ? spec.themeColorDark : spec.themeColorLight;
  const icon192Src = joinPwaBasePath(baseUrl, 'icon-192.png');
  const shortcutIcons: readonly WebManifestShortcutIcon[] = [
    {
      src: icon192Src,
      sizes: '192x192',
      type: 'image/png',
    },
  ];
  return {
    id: baseUrl,
    name: spec.title,
    short_name: spec.shortName,
    description: spec.description,
    start_url: baseUrl,
    scope: baseUrl,
    display: 'standalone',
    orientation: 'any',
    background_color: surfaceColor,
    theme_color: surfaceColor,
    icons: [
      {
        src: icon192Src,
        sizes: '192x192',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: joinPwaBasePath(baseUrl, 'icon-512.png'),
        sizes: '512x512',
        type: 'image/png',
        purpose: 'any',
      },
      {
        src: joinPwaBasePath(baseUrl, 'icon-maskable-512.png'),
        sizes: '512x512',
        type: 'image/png',
        purpose: 'maskable',
      },
    ],
    share_target: {
      action: joinPwaBasePath(baseUrl, 'share-target'),
      method: 'POST',
      enctype: 'multipart/form-data',
      params: {
        title: 'title',
        text: 'text',
        url: 'url',
        files: [
          {
            name: PWA_SHARE_TARGET_FIELD_NAME,
            accept: [...PWA_SHARE_TARGET_ACCEPT_TYPES],
          },
        ],
      },
    },
    shortcuts: [
      {
        name: 'Family Tree',
        short_name: 'Tree',
        description: 'Open the interactive family tree',
        url: joinPwaBasePath(baseUrl, 'tree'),
        icons: shortcutIcons,
      },
      {
        name: 'Family Map',
        short_name: 'Map',
        description: 'Explore family places and migrations',
        url: joinPwaBasePath(baseUrl, 'map'),
        icons: shortcutIcons,
      },
      {
        name: 'Evidence',
        short_name: 'Evidence',
        description: 'Review archival sources and documents',
        url: joinPwaBasePath(baseUrl, 'evidence'),
        icons: shortcutIcons,
      },
      {
        name: 'Recipes',
        short_name: 'Recipes',
        description: 'Browse the family recipe box',
        url: joinPwaBasePath(baseUrl, 'recipes'),
        icons: shortcutIcons,
      },
    ],
  };
}

export const THEME_INIT_SCRIPT_PATH = '/theme-init.js';

export function renderThemeInitScriptSource(): string {
  return `try{var t=localStorage.getItem('kinloom-theme');if(t==='light'||t==='dark'){document.documentElement.dataset.theme=t;document.documentElement.style.colorScheme=t;var m=document.querySelector('meta[name="color-scheme"]');if(m)m.content=t;var c=t==='dark'?'#171614':'#F5EFE2';var ts=document.querySelectorAll('meta[name="theme-color"]');for(var i=0;i<ts.length;i++)ts[i].content=c;}}catch(e){}\n`;
}

export function renderThemeInitScript(baseUrl?: string): string {
  const src = escapeXml(joinPwaBasePath(baseUrl, 'theme-init.js'));
  return `<script src="${src}"></script>`;
}

function normalizeCanonicalUrl(raw?: string | null): string | null {
  const trimmed = raw?.trim();
  if (!trimmed) {
    return null;
  }
  try {
    const parsed = new URL(trimmed);
    if ((parsed.protocol !== 'https:' && parsed.protocol !== 'http:') || !parsed.hostname) {
      return null;
    }
    const basePath = normalizePwaBaseUrl(parsed.pathname);
    return basePath === '/' ? parsed.origin : `${parsed.origin}${basePath.slice(0, -1)}`;
  } catch {
    return null;
  }
}

function resolveOgImageUrl(ogImagePath: string, baseUrl: string, canonicalUrl: string | null): string {
  if (/^https?:\/\//i.test(ogImagePath)) {
    return ogImagePath;
  }

  if (canonicalUrl) {
    const parsed = new URL(canonicalUrl);
    const canonicalBasePath = normalizePwaBaseUrl(parsed.pathname);
    const effectiveBase = baseUrl !== '/' ? baseUrl : canonicalBasePath;
    const resolvedPath =
      effectiveBase !== '/' && ogImagePath.startsWith(effectiveBase)
        ? ogImagePath
        : joinPwaBasePath(effectiveBase, ogImagePath);
    return `${parsed.origin}${resolvedPath}`;
  }

  if (baseUrl !== '/' && ogImagePath.startsWith(baseUrl)) {
    return ogImagePath;
  }
  return joinPwaBasePath(baseUrl, ogImagePath);
}

export function renderBrandkitHeadTags(
  config?: KinloomSiteConfig | null,
  overrides?: BrandOverrides
): string {
  const spec = resolveBrandSpec(config, overrides);
  const baseUrl = normalizePwaBaseUrl(overrides?.baseUrl);
  const siteName = escapeXml(spec.siteName);
  const title = escapeXml(spec.title);
  const shortName = escapeXml(spec.shortName);
  const description = escapeXml(spec.description);
  const resolvedOgImageUrl = resolveOgImageUrl(spec.ogImagePath, baseUrl, spec.canonicalUrl);
  const ogImage = escapeXml(resolvedOgImageUrl);
  const ogAlt = escapeXml(spec.ogImageAlt);

  const tags = [
    `<meta name="description" content="${description}" />`,
    `<meta name="color-scheme" content="light dark" />`,
    `<meta name="theme-color" content="${spec.themeColorLight}" media="(prefers-color-scheme: light)" />`,
    `<meta name="theme-color" content="${spec.themeColorDark}" media="(prefers-color-scheme: dark)" />`,
    renderThemeInitScript(baseUrl),
    `<meta name="mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-capable" content="yes" />`,
    `<meta name="apple-mobile-web-app-status-bar-style" content="default" />`,
    `<meta name="apple-mobile-web-app-title" content="${shortName}" />`,
    `<meta property="og:site_name" content="${siteName}" />`,
    `<meta property="og:title" content="${title}" />`,
    `<meta property="og:description" content="${description}" />`,
    `<meta property="og:type" content="website" />`,
    `<meta property="og:image" content="${ogImage}" />`,
    `<meta property="og:image:width" content="${KINLOOM_OG_DIMENSIONS.width}" />`,
    `<meta property="og:image:height" content="${KINLOOM_OG_DIMENSIONS.height}" />`,
    `<meta property="og:image:alt" content="${ogAlt}" />`,
    `<meta name="twitter:card" content="summary_large_image" />`,
    `<meta name="twitter:title" content="${title}" />`,
    `<meta name="twitter:description" content="${description}" />`,
    `<meta name="twitter:image" content="${ogImage}" />`,
    `<meta name="twitter:image:alt" content="${ogAlt}" />`,
    `<link rel="icon" href="${joinPwaBasePath(baseUrl, 'favicon.ico')}" sizes="48x48" />`,
    `<link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: light)" href="${joinPwaBasePath(baseUrl, 'favicon-light.svg')}" />`,
    `<link rel="icon" type="image/svg+xml" media="(prefers-color-scheme: dark)" href="${joinPwaBasePath(baseUrl, 'favicon-dark.svg')}" />`,
    `<link rel="icon" type="image/svg+xml" href="${joinPwaBasePath(baseUrl, 'favicon.svg')}" />`,
    `<link rel="apple-touch-icon" sizes="180x180" href="${joinPwaBasePath(baseUrl, 'apple-touch-icon.png')}" />`,
    `<link rel="manifest" href="${joinPwaBasePath(baseUrl, 'site.webmanifest')}" />`,
  ];

  if (spec.canonicalUrl) {
    const canonicalPageUrl = buildCanonicalRouteUrl(spec.canonicalUrl, '/');
    tags.push(
      renderCanonicalLinkTag(canonicalPageUrl),
      renderJsonLdScriptTag(
        buildWebSiteJsonLd({
          siteConfig: config,
          canonicalUrl: canonicalPageUrl,
          name: spec.title,
          description: spec.description,
          imageUrl: resolvedOgImageUrl,
        })
      )
    );
  }

  return tags.join('\n');
}

export function formatDeceasedLifespan(person: Pick<RawPerson, 'birth_edtf' | 'death_edtf'>): string {
  const birth = edtfYear(person.birth_edtf);
  const death = edtfYear(person.death_edtf);
  if (birth !== null && death !== null) {
    return `${birth}–${death}`;
  }
  if (birth !== null) {
    return `b. ${birth}`;
  }
  if (death !== null) {
    return `d. ${death}`;
  }
  return 'Historical Record';
}

/**
 * Evaluates whether a raw or pre-filtered person record must be redacted from public Open Graph
 * metadata and cards. Combines living-placeholder detection, {@link resolveEffectiveLiving},
 * and fail-closed {@link isPersonLivingPublic} checks (defaulting missing referenceYear to 0).
 */
export function isOgPersonRedacted(
  person: Pick<RawPerson, 'is_living' | 'full_name' | 'birth_edtf' | 'death_edtf'>,
  privacy?: Partial<PrivacyConfig>,
  referenceYear?: number
): boolean {
  const trimmedName = person.full_name.trim();
  if ((person.is_living && trimmedName === '') || trimmedName === 'Living') {
    return true;
  }
  const effectiveRefYear = referenceYear ?? privacy?.referenceYear ?? 0;
  if (resolveEffectiveLiving(person, privacy, effectiveRefYear)) {
    return true;
  }
  return isPersonLivingPublic({
    explicitLiving: person.is_living,
    hasDeathOrBurial: Boolean(person.death_edtf?.trim()),
    birthYear: edtfYear(person.birth_edtf),
    earliestEventYear: null,
    referenceYear: effectiveRefYear,
    livingCutoffYears: privacy?.livingCutoffYears ?? 101,
  });
}

const EVIDENCE_TAB_LABELS: Readonly<Record<string, string>> = {
  sources: 'Sources',
  conflicts: 'Discrepancies',
  citations: 'Citations',
  uncited: 'Needs Citation',
  media: 'Media & Scans',
};

export function formatEvidenceTabLabel(tab?: string | null): string | null {
  const normalized = tab?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  return EVIDENCE_TAB_LABELS[normalized] ?? null;
}

export interface AllowedOgFilterOption {
  readonly id: string;
  readonly label: string;
}

/**
 * Resolves a `?branch=` query parameter strictly against configured `siteConfig.branches` IDs
 * so unrecognized values cannot spoof Open Graph card text or explode OG cache keys.
 */
export function resolveAllowedOgBranch(
  rawBranch: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'branches'>
): AllowedOgFilterOption | null {
  const normalized = rawBranch?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  for (const branch of siteConfig.branches) {
    if (branch.id.trim().toLowerCase() === normalized) {
      return { id: branch.id, label: branch.label.trim() || branch.id };
    }
  }
  return null;
}

/**
 * Resolves an `?era=` query parameter strictly against configured `siteConfig.migrationEras`
 * (or {@link DEFAULT_MIGRATION_ERAS} when unconfigured) so arbitrary text cannot spoof OG cards
 * or create unbounded cache keys.
 */
export function resolveAllowedOgEra(
  rawEra: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'migrationEras'>
): AllowedOgFilterOption | null {
  const normalized = rawEra?.trim().toLowerCase();
  if (!normalized) {
    return null;
  }
  const eras = siteConfig.migrationEras.length > 0 ? siteConfig.migrationEras : DEFAULT_MIGRATION_ERAS;
  for (const era of eras) {
    if (era.id.trim().toLowerCase() === normalized) {
      return { id: era.id, label: era.label.trim() || era.id };
    }
  }
  return null;
}

function formatBranchHeading(label: string): string {
  return /\bbranch$/i.test(label) ? label : `${label} Branch`;
}

function appendOgQueryParams(
  basePath: string,
  entries: ReadonlyArray<readonly [string, string | undefined]>
): string {
  const params = new URLSearchParams();
  for (const [key, rawValue] of entries) {
    const trimmed = rawValue?.trim();
    if (trimmed) {
      params.set(key, trimmed);
    }
  }
  const qs = params.toString();
  return qs ? `${basePath}?${qs}` : basePath;
}

function formatOgMediaKindLabel(kind: OgMediaMetadataInput['kind']): string {
  switch (kind) {
    case 'portrait':
      return 'Archival Portrait';
    case 'family_photo':
      return 'Family Photograph';
    case 'record_scan':
      return 'Archival Record Scan';
    case 'headstone':
      return 'Headstone Photograph';
    case 'document_scan':
      return 'Document Scan';
    case 'milestone':
      return 'Milestone Photograph';
    case 'video_story':
      return 'Video Recording';
    case 'audio_oral_history':
      return 'Oral History Recording';
    case 'recipe_photo':
      return 'Recipe Card Photograph';
  }
}

function buildMediaOgMetadata(media: OgMediaMetadataInput, spec: ResolvedBrandSpec): RouteOgMetadata {
  const mediaTitle = media.caption.trim() || formatOgMediaKindLabel(media.kind);
  const calloutLabel = media.calloutLabel?.trim() || null;
  const calloutNote = media.calloutNote?.trim() || null;
  const title = calloutLabel
    ? `${calloutLabel} — ${mediaTitle} | ${spec.title}`
    : `${mediaTitle} | ${spec.title}`;
  const dateSuffix = media.dateEdtf?.trim() ? ` (${media.dateEdtf.trim()})` : '';
  const description = calloutNote
    ? `${calloutNote} — ${mediaTitle} in ${spec.title}.`
    : calloutLabel
      ? `Highlighted excerpt "${calloutLabel}" in ${mediaTitle}${dateSuffix} in ${spec.title}.`
      : `${mediaTitle}${dateSuffix} in ${spec.title}.`;
  const imagePath = spec.dynamicOg
    ? appendOgQueryParams(`/og/media/${encodeURIComponent(media.id)}.png`, [
        ['callout', media.calloutKey ?? undefined],
      ])
    : spec.ogImagePath;
  const imageAlt = calloutLabel
    ? `${calloutLabel} — ${mediaTitle} — ${spec.title}`
    : `${mediaTitle} — ${spec.title}`;
  return {
    title,
    description,
    imagePath,
    imageAlt,
    ogType: 'article',
    redacted: false,
  };
}

function buildAudioEpisodeOgMetadata(
  episode: OgAudioEpisodeMetadataInput,
  spec: ResolvedBrandSpec
): RouteOgMetadata {
  const episodeTitle = episode.title.trim() || 'Family Podcast Episode';
  const startSeconds = sanitizeOgAudioTimestamp(episode.startSeconds);
  const timeLabel = startSeconds !== undefined ? formatOgAudioTimestamp(startSeconds) : null;
  const title = timeLabel
    ? `${episodeTitle} (${timeLabel}) — Family Podcast | ${spec.title}`
    : `${episodeTitle} — Family Podcast | ${spec.title}`;
  const rawDescription = episode.description?.trim() || `Listen to ${episodeTitle} from ${spec.title}.`;
  const description = timeLabel ? `Starts at ${timeLabel} · ${rawDescription}` : rawDescription;
  const imagePath = spec.dynamicOg
    ? appendOgQueryParams('/og/podcast.png', [
        ['audio', episode.slug.trim() || episode.id.trim()],
        ['t', startSeconds !== undefined ? String(startSeconds) : undefined],
      ])
    : spec.ogImagePath;
  const imageAlt = timeLabel
    ? `${episodeTitle} (${timeLabel}) — Family Podcast — ${spec.title}`
    : `${episodeTitle} — Family Podcast — ${spec.title}`;
  return {
    title,
    description,
    imagePath,
    imageAlt,
    ogType: 'article',
    redacted: false,
  };
}

function normalizeOgRouteKind(
  route: OgRouteKind | OgRouteDescriptor | undefined,
  person: RawPerson | null | undefined,
  place: Place | null | undefined,
  story: OgStoryMetadataInput | null | undefined,
  recipe: OgRecipeMetadataInput | null | undefined,
  media: OgMediaMetadataInput | null | undefined
): OgRouteKind {
  if (typeof route === 'string') {
    return route;
  }
  if (route) {
    return route.kind;
  }
  if (media) {
    return 'media';
  }
  if (story) {
    return 'story';
  }
  if (recipe) {
    return 'recipe';
  }
  if (person) {
    return 'person';
  }
  if (place) {
    return 'place';
  }
  return 'site';
}

/**
 * Resolves privacy-safe Open Graph metadata for any Kinloom route.
 * Accepts raw person records and enforces {@link isOgPersonRedacted} before emitting any
 * person names, lifespans, or entity-specific image paths; falls back to generic view or
 * site metadata with `redacted: true` whenever a referenced person is living or redacted.
 * Allowlists `branch` and `era` filters against `siteConfig` to prevent card spoofing.
 * When `media` is supplied (pre-filtered for living-person privacy) and `mediaRedacted` is
 * not set, emits artifact-specific OG tags pointing to `/og/media/:id.png`.
 */
export function resolveRouteOgMetadata(options: {
  siteConfig: KinloomSiteConfig;
  route?: OgRouteKind | OgRouteDescriptor;
  person?: RawPerson | null;
  place?: Place | null;
  focusPerson?: RawPerson | null;
  anchorPerson?: RawPerson | null;
  fromPerson?: RawPerson | null;
  toPerson?: RawPerson | null;
  kinship?: OgKinshipMetadataInput | null;
  story?: OgStoryMetadataInput | null;
  recipe?: OgRecipeMetadataInput | null;
  media?: OgMediaMetadataInput | null;
  mediaRedacted?: boolean;
  audioEpisode?: OgAudioEpisodeMetadataInput | null;
  audioEpisodeRedacted?: boolean;
  readingDocument?: OgReadingDocumentMetadataInput | null;
  book?: OgBookMetadataInput | null;
  privacyConfig?: PrivacyConfig;
  referenceYear?: number;
}): RouteOgMetadata {
  const spec = resolveBrandSpec(options.siteConfig);
  const privacy = options.privacyConfig ?? options.siteConfig.privacy;
  const referenceYear = options.referenceYear ?? privacy.referenceYear;
  const siteImagePath = spec.dynamicOg ? '/og/site.png' : spec.ogImagePath;
  const fallback: RouteOgMetadata = {
    title: spec.title,
    description: spec.description,
    imagePath: siteImagePath,
    imageAlt: spec.ogImageAlt,
    ogType: 'website',
    redacted: false,
  };

  const descriptor = typeof options.route === 'object' ? options.route : undefined;
  const routeKind = normalizeOgRouteKind(
    options.route,
    options.person,
    options.place,
    options.story,
    options.recipe,
    options.media
  );

  if (routeKind === 'media' || options.mediaRedacted || options.media) {
    if (options.mediaRedacted || !options.media) {
      return {
        ...fallback,
        redacted: Boolean(options.mediaRedacted),
      };
    }
    return buildMediaOgMetadata(options.media, spec);
  }

  if (options.audioEpisodeRedacted) {
    return {
      ...fallback,
      redacted: true,
    };
  }

  if (options.audioEpisode) {
    return buildAudioEpisodeOgMetadata(options.audioEpisode, spec);
  }

  if (routeKind === 'site') {
    return fallback;
  }

  if (routeKind === 'tree') {
    const isFan = descriptor?.kind === 'tree' && descriptor.surface === 'fan';
    const anchorParam = descriptor?.kind === 'tree' ? descriptor.anchor?.trim() : undefined;
    const focusParam = descriptor?.kind === 'tree' ? descriptor.focus?.trim() : undefined;
    const allowedBranch =
      descriptor?.kind === 'tree' ? resolveAllowedOgBranch(descriptor.branch, options.siteConfig) : null;
    const focusPerson = options.focusPerson ?? options.person ?? null;
    const anchorPerson = options.anchorPerson ?? null;
    const focusRedacted = Boolean(focusPerson && isOgPersonRedacted(focusPerson, privacy, referenceYear));
    const anchorRedacted = Boolean(anchorPerson && isOgPersonRedacted(anchorPerson, privacy, referenceYear));
    const anyRedacted = focusRedacted || anchorRedacted;

    if (isFan) {
      if (anyRedacted) {
        return {
          title: `Ancestor Fan Chart | ${spec.title}`,
          description: `Interactive ancestor fan chart for ${spec.title}.`,
          imagePath: spec.dynamicOg
            ? appendOgQueryParams('/og/tree.png', [['surface', 'fan']])
            : spec.ogImagePath,
          imageAlt: `Ancestor Fan Chart — ${spec.title}`,
          ogType: 'website',
          redacted: true,
        };
      }

      const fanPerson = anchorPerson ?? focusPerson;
      if (fanPerson) {
        const displayName = fanPerson.full_name.trim() || 'Historical Person';
        const lifespan = formatDeceasedLifespan(fanPerson);
        const fanAnchorValue = anchorPerson
          ? anchorParam || anchorPerson.slug || anchorPerson.id
          : focusParam || fanPerson.slug || fanPerson.id;
        const imagePath = spec.dynamicOg
          ? appendOgQueryParams('/og/tree.png', [
              ['surface', 'fan'],
              ['anchor', fanAnchorValue],
              ['branch', allowedBranch?.id],
            ])
          : spec.ogImagePath;
        return {
          title: `${displayName} — Ancestor Fan Chart | ${spec.title}`,
          description: `Ancestor fan chart for ${displayName} (${lifespan}) in ${spec.title}.`,
          imagePath,
          imageAlt: `${displayName} — Ancestor Fan Chart — ${spec.title}`,
          ogType: 'website',
          redacted: false,
        };
      }

      if (allowedBranch) {
        const branchHeading = formatBranchHeading(allowedBranch.label);
        return {
          title: `${branchHeading} — Ancestor Fan Chart | ${spec.title}`,
          description: `Interactive ancestor fan chart for the ${allowedBranch.label} branch in ${spec.title}.`,
          imagePath: spec.dynamicOg
            ? appendOgQueryParams('/og/tree.png', [
                ['surface', 'fan'],
                ['branch', allowedBranch.id],
              ])
            : spec.ogImagePath,
          imageAlt: `${branchHeading} — Ancestor Fan Chart — ${spec.title}`,
          ogType: 'website',
          redacted: false,
        };
      }

      return {
        title: `Ancestor Fan Chart | ${spec.title}`,
        description: `Interactive ancestor fan chart for ${spec.title}.`,
        imagePath: spec.dynamicOg
          ? appendOgQueryParams('/og/tree.png', [['surface', 'fan']])
          : spec.ogImagePath,
        imageAlt: `Ancestor Fan Chart — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    if (anyRedacted) {
      return {
        title: `Family Tree | ${spec.title}`,
        description: `Interactive family tree for ${spec.title}.`,
        imagePath: spec.dynamicOg
          ? appendOgQueryParams('/og/tree.png', [['branch', allowedBranch?.id]])
          : spec.ogImagePath,
        imageAlt: `Family Tree — ${spec.title}`,
        ogType: 'website',
        redacted: true,
      };
    }

    if (focusPerson) {
      const displayName = focusPerson.full_name.trim() || 'Historical Person';
      const lifespan = formatDeceasedLifespan(focusPerson);
      const imagePath = spec.dynamicOg
        ? appendOgQueryParams('/og/tree.png', [
            ['focus', focusParam || focusPerson.slug || focusPerson.id],
            ['branch', allowedBranch?.id],
          ])
        : spec.ogImagePath;
      return {
        title: `${displayName} — Family Tree | ${spec.title}`,
        description: `Family tree centered on ${displayName} (${lifespan}) in ${spec.title}.`,
        imagePath,
        imageAlt: `${displayName} — Family Tree — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    if (allowedBranch) {
      const branchHeading = formatBranchHeading(allowedBranch.label);
      return {
        title: `${branchHeading} — Family Tree | ${spec.title}`,
        description: `Interactive family tree for the ${allowedBranch.label} branch in ${spec.title}.`,
        imagePath: spec.dynamicOg
          ? appendOgQueryParams('/og/tree.png', [['branch', allowedBranch.id]])
          : spec.ogImagePath,
        imageAlt: `${branchHeading} — Family Tree — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    return {
      title: `Family Tree | ${spec.title}`,
      description: `Interactive family tree for ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/tree.png' : spec.ogImagePath,
      imageAlt: `Family Tree — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'map') {
    const personParam = descriptor?.kind === 'map' ? descriptor.person?.trim() : undefined;
    const placeParam = descriptor?.kind === 'map' ? descriptor.place?.trim() : undefined;
    const allowedEra =
      descriptor?.kind === 'map' ? resolveAllowedOgEra(descriptor.era, options.siteConfig) : null;
    const yearParam = descriptor?.kind === 'map' ? descriptor.year?.trim() : undefined;
    const mapPerson = options.person ?? null;
    const mapPlace = options.place ?? null;
    const personRedacted = Boolean(mapPerson && isOgPersonRedacted(mapPerson, privacy, referenceYear));

    if (personRedacted) {
      return {
        title: `Migration Map | ${spec.title}`,
        description: `Geographic places and migration map for ${spec.title}.`,
        imagePath: spec.dynamicOg ? '/og/map.png' : spec.ogImagePath,
        imageAlt: `Migration Map — ${spec.title}`,
        ogType: 'website',
        redacted: true,
      };
    }

    const queryEntries: Array<readonly [string, string | undefined]> = [
      ['person', mapPerson ? personParam || mapPerson.slug || mapPerson.id : undefined],
      ['place', mapPlace ? placeParam || mapPlace.slug || mapPlace.id : undefined],
      ['era', allowedEra?.id],
      ['year', yearParam],
    ];
    const imagePath = spec.dynamicOg ? appendOgQueryParams('/og/map.png', queryEntries) : spec.ogImagePath;

    if (mapPerson) {
      const displayName = mapPerson.full_name.trim() || 'Historical Person';
      const detailParts = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
      const suffix = detailParts ? ` (${detailParts})` : '';
      return {
        title: `${displayName}${suffix} — Migration Map | ${spec.title}`,
        description: `Geographic journey of ${displayName} in ${spec.title}.`,
        imagePath,
        imageAlt: `${displayName} — Migration Map — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    if (mapPlace) {
      const placeName = mapPlace.full_name.trim() || mapPlace.name.trim() || 'Historical Place';
      return {
        title: `${placeName} — Migration Map | ${spec.title}`,
        description: `Geographic places around ${placeName} in ${spec.title}.`,
        imagePath,
        imageAlt: `${placeName} — Migration Map — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    if (yearParam || allowedEra) {
      const filterLabel = [yearParam, allowedEra?.label].filter(Boolean).join(' · ');
      return {
        title: `Migration Map (${filterLabel}) | ${spec.title}`,
        description: `Geographic places and migration map for ${filterLabel} in ${spec.title}.`,
        imagePath,
        imageAlt: `Migration Map (${filterLabel}) — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    return {
      title: `Migration Map | ${spec.title}`,
      description: `Geographic places and migration map for ${spec.title}.`,
      imagePath,
      imageAlt: `Migration Map — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'kinship') {
    const fromParam = descriptor?.kind === 'kinship' ? descriptor.from?.trim() : undefined;
    const toParam = descriptor?.kind === 'kinship' ? descriptor.to?.trim() : undefined;
    const fromPerson = options.fromPerson ?? null;
    const toPerson = options.toPerson ?? null;
    const fromRedacted = Boolean(fromPerson && isOgPersonRedacted(fromPerson, privacy, referenceYear));
    const toRedacted = Boolean(toPerson && isOgPersonRedacted(toPerson, privacy, referenceYear));

    if (fromRedacted || toRedacted) {
      return {
        title: `Kinship Finder | ${spec.title}`,
        description: `Explore family relationships in ${spec.title}.`,
        imagePath: spec.dynamicOg ? '/og/kinship.png' : spec.ogImagePath,
        imageAlt: `Kinship Finder — ${spec.title}`,
        ogType: 'website',
        redacted: true,
      };
    }

    if (fromPerson && toPerson) {
      const fromName = fromPerson.full_name.trim() || 'Historical Person';
      const toName = toPerson.full_name.trim() || 'Historical Person';
      const imagePath = spec.dynamicOg
        ? appendOgQueryParams('/og/kinship.png', [
            ['from', fromParam || fromPerson.slug || fromPerson.id],
            ['to', toParam || toPerson.slug || toPerson.id],
          ])
        : spec.ogImagePath;
      const kinship = options.kinship ?? null;
      const headline = kinship?.connected ? kinship.headline?.trim() || null : null;
      if (kinship && headline) {
        const descParts: string[] = [];
        const ancestorName = kinship.commonAncestorName?.trim();
        if (ancestorName) {
          descParts.push(
            kinship.connectorKind === 'mrca'
              ? `Common ancestor: ${ancestorName}`
              : `Connected via ${ancestorName}`
          );
        }
        if (kinship.stepCount > 0) {
          descParts.push(`${kinship.stepCount} step${kinship.stepCount === 1 ? '' : 's'}`);
        }
        if (kinship.overlapYears) {
          const { start, end, durationYears } = kinship.overlapYears;
          descParts.push(
            `${durationYears} yr${durationYears === 1 ? '' : 's'} lifespan overlap (${start}–${end})`
          );
        } else {
          descParts.push('No lifespan overlap');
        }
        return {
          title: `${headline} | ${spec.title}`,
          description: `${descParts.join(' · ')} in ${spec.title}.`,
          imagePath,
          imageAlt: `${headline} — ${spec.title}`,
          ogType: 'website',
          redacted: false,
        };
      }
      const fallbackDescription =
        kinship && !kinship.connected
          ? kinship.overlapYears
            ? `No documented kinship path between ${fromName} and ${toName} · ${kinship.overlapYears.durationYears} yr${kinship.overlapYears.durationYears === 1 ? '' : 's'} lifespan overlap (${kinship.overlapYears.start}–${kinship.overlapYears.end}) in ${spec.title}.`
            : `No documented kinship path between ${fromName} and ${toName} in ${spec.title}.`
          : `Explore the family relationship between ${fromName} and ${toName} in ${spec.title}.`;
      return {
        title: `${fromName} & ${toName} — Kinship | ${spec.title}`,
        description: fallbackDescription,
        imagePath,
        imageAlt: `${fromName} and ${toName} — Kinship — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }

    return {
      title: `Kinship Finder | ${spec.title}`,
      description: `Explore family relationships in ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/kinship.png' : spec.ogImagePath,
      imageAlt: `Kinship Finder — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'places') {
    return {
      title: `Places | ${spec.title}`,
      description: `Geographic gazetteer and historical places in ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/places.png' : spec.ogImagePath,
      imageAlt: `Places — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'books') {
    const safeBook = options.book?.edition === 'public' ? options.book : null;
    const rawFormat = descriptor?.kind === 'books' ? descriptor.format : undefined;
    const safeFormat = sanitizeOgBookFormat(rawFormat);
    const matchingFormatEntry =
      safeFormat && safeBook?.formats
        ? safeBook.formats.find((entry) => entry.format === safeFormat)
        : undefined;
    const maxVolumeBound =
      safeBook?.selectedFormatTotalVolumes ??
      matchingFormatEntry?.totalVolumes ??
      (safeFormat === 'epub'
        ? (safeBook?.epubTotalVolumes ?? safeBook?.totalVolumes)
        : safeBook?.totalVolumes);
    const rawVolume = descriptor?.kind === 'books' ? descriptor.volume : undefined;
    const safeVolume = sanitizeOgBookVolume(rawVolume, maxVolumeBound);
    const formatLabel = formatBookOgFormatLabel(safeFormat);
    const imagePath = spec.dynamicOg
      ? appendOgQueryParams('/og/books.png', [
          ['format', safeFormat],
          ['volume', safeVolume !== undefined ? String(safeVolume) : undefined],
        ])
      : spec.ogImagePath;

    const formatLabelsList =
      safeBook?.formats && safeBook.formats.length > 0 ? safeBook.formats.map((entry) => entry.label) : [];
    const formatCountSummary = (volumeCount: number): string =>
      `${volumeCount} ${volumeCount === 1 ? 'volume' : 'volumes'}`;
    const ancestorCountSummary = (peopleCount: number): string =>
      `${peopleCount} ${peopleCount === 1 ? 'ancestor' : 'ancestors'}`;

    if (formatLabel && safeVolume !== undefined) {
      const volumeDetailParts: string[] = [];
      if (safeBook?.selectedVolumePageCount && safeBook.selectedVolumePageCount > 0) {
        volumeDetailParts.push(`${safeBook.selectedVolumePageCount} pages`);
      }
      if (safeBook && safeBook.totalPeople > 0) {
        volumeDetailParts.push(ancestorCountSummary(safeBook.totalPeople));
      }
      const detailSuffix = volumeDetailParts.length > 0 ? ` (${volumeDetailParts.join(', ')})` : '';
      return {
        title: `Volume ${safeVolume} — ${formatLabel} — Family Book | ${spec.title}`,
        description: `Read or download Volume ${safeVolume} in ${formatLabel}${detailSuffix} from the ${spec.title} Family Book.`,
        imagePath,
        imageAlt: `Volume ${safeVolume} — ${formatLabel} — Family Book — ${spec.title}`,
        ogType: 'book',
        redacted: false,
      };
    }

    if (formatLabel) {
      const formatVolumes = matchingFormatEntry?.totalVolumes ?? maxVolumeBound;
      const detailParts: string[] = [];
      if (formatVolumes !== undefined && formatVolumes > 0) {
        detailParts.push(formatCountSummary(formatVolumes));
      }
      if (matchingFormatEntry?.pageCount && matchingFormatEntry.pageCount > 0) {
        detailParts.push(`${matchingFormatEntry.pageCount} pages`);
      }
      if (safeBook && safeBook.totalPeople > 0) {
        detailParts.push(ancestorCountSummary(safeBook.totalPeople));
      }
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(', ')})` : '';
      return {
        title: `${formatLabel} — Family Book | ${spec.title}`,
        description: `Read or download the ${formatLabel} edition${detailSuffix} of ${spec.title}.`,
        imagePath,
        imageAlt: `${formatLabel} — Family Book — ${spec.title}`,
        ogType: 'book',
        redacted: false,
      };
    }

    if (safeVolume !== undefined) {
      const detailParts: string[] = [];
      if (safeBook?.selectedVolumePageCount && safeBook.selectedVolumePageCount > 0) {
        detailParts.push(`${safeBook.selectedVolumePageCount} pages`);
      }
      if (safeBook && safeBook.totalPeople > 0) {
        detailParts.push(ancestorCountSummary(safeBook.totalPeople));
      }
      const detailSuffix = detailParts.length > 0 ? ` (${detailParts.join(', ')})` : '';
      return {
        title: `Volume ${safeVolume} — Family Book | ${spec.title}`,
        description: `Read or download Volume ${safeVolume}${detailSuffix} of the ${spec.title} Family Book.`,
        imagePath,
        imageAlt: `Volume ${safeVolume} — Family Book — ${spec.title}`,
        ogType: 'book',
        redacted: false,
      };
    }

    if (safeBook) {
      const summaryParts: string[] = [formatCountSummary(safeBook.totalVolumes)];
      if (safeBook.totalPeople > 0) {
        summaryParts.push(ancestorCountSummary(safeBook.totalPeople));
      }
      if (safeBook.pageCount && safeBook.pageCount > 0) {
        summaryParts.push(`${safeBook.pageCount} pages`);
      }
      const formatsClause = formatLabelsList.length > 0 ? ` in ${formatLabelsList.join(', ')}` : '';
      return {
        title: `Family Book | ${spec.title}`,
        description: `Read or download the ${spec.title} Family Book (${summaryParts.join(', ')})${formatsClause}.`,
        imagePath,
        imageAlt: `Family Book — ${spec.title}`,
        ogType: 'book',
        redacted: false,
      };
    }

    return {
      title: `Family Book | ${spec.title}`,
      description: `Read or download archival family book editions for ${spec.title}.`,
      imagePath,
      imageAlt: `Family Book — ${spec.title}`,
      ogType: 'book',
      redacted: false,
    };
  }

  if (routeKind === 'podcast') {
    return {
      title: `Family Podcast | ${spec.title}`,
      description: `Listen to narrated biographies and family stories from ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/podcast.png' : spec.ogImagePath,
      imageAlt: `Family Podcast — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'time') {
    const yearParam = descriptor?.kind === 'time' ? descriptor.year?.trim() : undefined;
    const allowedEra =
      descriptor?.kind === 'time' ? resolveAllowedOgEra(descriptor.era, options.siteConfig) : null;
    const imagePath = spec.dynamicOg
      ? appendOgQueryParams('/og/time.png', [
          ['year', yearParam],
          ['era', allowedEra?.id],
        ])
      : spec.ogImagePath;

    if (yearParam) {
      return {
        title: `Historical Snapshot ${yearParam} | ${spec.title}`,
        description: `Family archive snapshot for ${yearParam} in ${spec.title}.`,
        imagePath,
        imageAlt: `Historical Snapshot ${yearParam} — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }
    if (allowedEra) {
      return {
        title: `Historical Snapshot — ${allowedEra.label} | ${spec.title}`,
        description: `Family archive snapshot for ${allowedEra.label} in ${spec.title}.`,
        imagePath,
        imageAlt: `Historical Snapshot — ${allowedEra.label} — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }
    return {
      title: `Historical Snapshot | ${spec.title}`,
      description: `Explore family history across time in ${spec.title}.`,
      imagePath,
      imageAlt: `Historical Snapshot — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'evidence') {
    if (options.media && !options.mediaRedacted) {
      return buildMediaOgMetadata(options.media, spec);
    }
    const readingDoc = options.readingDocument ?? null;
    if (readingDoc) {
      const docTitle = readingDoc.title.trim() || 'Original Source';
      const pageLabel = readingDoc.pageLabel?.trim() || '';
      const hasPageInTitle = pageLabel.length > 0 && docTitle.toLowerCase().includes(pageLabel.toLowerCase());
      const titleBase = pageLabel && !hasPageInTitle ? `${docTitle} — ${pageLabel}` : docTitle;
      const excerpt = readingDoc.excerpt?.trim() || '';
      const provenance = readingDoc.provenance?.trim() || '';
      const author = readingDoc.author?.trim() || '';
      const fallbackDescParts = [author || null, provenance || null].filter(Boolean);
      const description =
        excerpt ||
        (fallbackDescParts.length > 0
          ? `${fallbackDescParts.join(' · ')} — ${spec.title}.`
          : `Original source manuscript and transcript in ${spec.title}.`);
      const resolvedPage =
        readingDoc.page !== null && readingDoc.page !== undefined && readingDoc.page > 0
          ? String(readingDoc.page)
          : descriptor?.kind === 'evidence' && descriptor.page !== undefined && descriptor.page > 0
            ? String(descriptor.page)
            : undefined;
      const imagePath = spec.dynamicOg
        ? appendOgQueryParams('/og/evidence.png', [
            ['read', readingDoc.sourceId.trim()],
            ['page', resolvedPage],
          ])
        : spec.ogImagePath;
      return {
        title: `${titleBase} | ${spec.title}`,
        description,
        imagePath,
        imageAlt: `${titleBase} — ${spec.title}`,
        ogType: 'article',
        redacted: false,
      };
    }

    const tabParam = descriptor?.kind === 'evidence' ? descriptor.tab?.trim().toLowerCase() : undefined;
    const tabLabel = formatEvidenceTabLabel(tabParam);
    const imagePath = spec.dynamicOg
      ? appendOgQueryParams('/og/evidence.png', [['tab', tabLabel ? tabParam : undefined]])
      : spec.ogImagePath;

    if (tabLabel) {
      return {
        title: `Evidence Registry — ${tabLabel} | ${spec.title}`,
        description: `${tabLabel} in the ${spec.title} evidence registry.`,
        imagePath,
        imageAlt: `Evidence Registry — ${tabLabel} — ${spec.title}`,
        ogType: 'website',
        redacted: Boolean(options.mediaRedacted),
      };
    }
    return {
      title: `Evidence Registry | ${spec.title}`,
      description: `Original sources, preserved discrepancies, and archival scans in ${spec.title}.`,
      imagePath,
      imageAlt: `Evidence Registry — ${spec.title}`,
      ogType: 'website',
      redacted: Boolean(options.mediaRedacted),
    };
  }

  if (routeKind === 'stories') {
    return {
      title: `Family Stories | ${spec.title}`,
      description: `Illustrated narratives and family stories in ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/stories.png' : spec.ogImagePath,
      imageAlt: `Family Stories — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'story') {
    const story = options.story;
    if (!story) {
      return {
        title: `Family Stories | ${spec.title}`,
        description: `Illustrated narratives and family stories in ${spec.title}.`,
        imagePath: spec.dynamicOg ? '/og/stories.png' : spec.ogImagePath,
        imageAlt: `Family Stories — ${spec.title}`,
        ogType: 'website',
        redacted: false,
      };
    }
    const storyPerson = story.person ?? options.person ?? null;
    if (storyPerson && isOgPersonRedacted(storyPerson, privacy, referenceYear)) {
      return {
        ...fallback,
        redacted: true,
      };
    }
    const storyTitle = story.title.trim() || 'Family Story';
    const storySummary = story.summary?.trim() || `${storyTitle} in ${spec.title}.`;
    const imagePath = spec.dynamicOg ? `/og/story/${encodeURIComponent(story.slug)}.png` : spec.ogImagePath;
    return {
      title: `${storyTitle} | ${spec.title}`,
      description: storySummary,
      imagePath,
      imageAlt: `${storyTitle} — ${spec.title}`,
      ogType: 'article',
      redacted: false,
    };
  }

  if (routeKind === 'recipes') {
    return {
      title: `Family Recipes | ${spec.title}`,
      description: `Heirloom family recipes and kitchen stories in ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/recipes.png' : spec.ogImagePath,
      imageAlt: `Family Recipes — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (routeKind === 'recipe') {
    const recipe = options.recipe;
    const genericRecipes: RouteOgMetadata = {
      title: `Family Recipes | ${spec.title}`,
      description: `Heirloom family recipes and kitchen stories in ${spec.title}.`,
      imagePath: spec.dynamicOg ? '/og/recipes.png' : spec.ogImagePath,
      imageAlt: `Family Recipes — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
    if (!recipe) {
      return genericRecipes;
    }
    const attributedPerson = recipe.attributedPerson ?? null;
    const isAttributedLiving =
      recipe.attributedPersonRedacted === true ||
      Boolean(attributedPerson && isOgPersonRedacted(attributedPerson, privacy, referenceYear));
    if (isAttributedLiving) {
      return {
        ...genericRecipes,
        redacted: true,
      };
    }
    if (options.media && !options.mediaRedacted) {
      return buildMediaOgMetadata(options.media, spec);
    }

    const recipeTitle = recipe.title.trim() || 'Family Recipe';
    const safeAttribution = attributedPerson?.full_name.trim() || recipe.attributedPersonName?.trim() || null;
    const baseSummary = recipe.summary?.trim();
    const description = baseSummary
      ? safeAttribution
        ? `${baseSummary} — From ${safeAttribution} in ${spec.title}.`
        : baseSummary
      : safeAttribution
        ? `${recipeTitle}, from ${safeAttribution} in ${spec.title}.`
        : `${recipeTitle} in ${spec.title}.`;
    const imagePath = spec.dynamicOg ? `/og/recipe/${encodeURIComponent(recipe.slug)}.png` : spec.ogImagePath;
    return {
      title: `${recipeTitle} | ${spec.title}`,
      description,
      imagePath,
      imageAlt: `${recipeTitle} — ${spec.title}`,
      ogType: 'article',
      redacted: Boolean(options.mediaRedacted),
    };
  }

  if (routeKind === 'place') {
    const place = options.place;
    if (!place) {
      return fallback;
    }
    const placeName = place.full_name.trim() || place.name.trim() || 'Historical Place';
    const summary = place.summary?.trim();
    const imagePath = spec.dynamicOg ? `/og/place/${encodeURIComponent(place.id)}.png` : spec.ogImagePath;

    return {
      title: `${placeName} | ${spec.title}`,
      description: summary || `${placeName} in ${spec.title}.`,
      imagePath,
      imageAlt: `${placeName} — ${spec.title}`,
      ogType: 'website',
      redacted: false,
    };
  }

  if (!options.person) {
    return fallback;
  }

  if (isOgPersonRedacted(options.person, privacy, referenceYear)) {
    return {
      ...fallback,
      redacted: true,
    };
  }
  if (options.media && !options.mediaRedacted) {
    return buildMediaOgMetadata(options.media, spec);
  }

  const displayName = options.person.full_name.trim() || 'Historical Person';
  const lifespan = formatDeceasedLifespan(options.person);
  const personTitle = `${displayName} (${lifespan}) | ${spec.title}`;
  const personDescription = `${displayName} (${lifespan}) in ${spec.title}.`;
  const imagePath = spec.dynamicOg
    ? `/og/person/${encodeURIComponent(options.person.id)}.png`
    : spec.ogImagePath;

  return {
    title: personTitle,
    description: personDescription,
    imagePath,
    imageAlt: `${displayName} (${lifespan}) — ${spec.title}`,
    ogType: 'profile',
    redacted: Boolean(options.mediaRedacted),
  };
}

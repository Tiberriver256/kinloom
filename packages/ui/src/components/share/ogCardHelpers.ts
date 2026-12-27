import {
  KINLOOM_PRERENDERED_OG_META_CONTENT_STATIC,
  KINLOOM_PRERENDERED_OG_META_NAME,
  resolveOgCardImagePathFromRoute,
} from '@kinloom/core';

/**
 * Detects whether the current static HTML shell was emitted by `kinloom prerender-static`
 * with pre-rendered `/og/*.png` assets via `<meta name="kinloom-prerendered-og" content="static" />`.
 */
export function hasPrerenderedStaticOgSignal(doc?: Document | null): boolean {
  const targetDoc = doc === undefined ? (typeof document !== 'undefined' ? document : null) : doc;
  if (!targetDoc || typeof targetDoc.querySelector !== 'function') {
    return false;
  }
  const meta = targetDoc.querySelector(`meta[name="${KINLOOM_PRERENDERED_OG_META_NAME}"]`);
  const content = meta?.getAttribute('content')?.trim().toLowerCase();
  return content === KINLOOM_PRERENDERED_OG_META_CONTENT_STATIC || content === 'true' || content === '1';
}

/**
 * Maps a supported Kinloom archive route to its canonical `/og/*.png` image path,
 * forwarding only allowlisted explorer/book/media/podcast query parameters.
 * Returns `null` when neither dynamic OG nor prerendered static OG is enabled,
 * or when the route has no OG card.
 */
export function resolveOgCardImagePath(params: {
  readonly mode: 'archive' | 'page';
  readonly targetPath?: string | undefined;
  readonly baseUrl?: string | undefined;
  readonly dynamicOg?: boolean | undefined;
  readonly prerenderedStaticOg?: boolean | undefined;
  readonly isLiving?: boolean | undefined;
}): string | null {
  return resolveOgCardImagePathFromRoute(params);
}

function slugifyFilenameBase(value: string): string {
  const normalized = value
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
    .replace(/-+$/g, '');
  return normalized || 'kinloom-archive';
}

/**
 * Builds a descriptive, privacy-safe PNG filename for the exported archival card.
 * Never includes a living person's name in the filename.
 */
export function buildOgCardDownloadFilename(params: {
  readonly mode: 'archive' | 'page';
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving?: boolean | undefined;
}): string {
  const rawTitle =
    params.mode === 'page' && !params.isLiving && params.pageTitle?.trim()
      ? params.pageTitle.trim()
      : params.archiveTitle.trim() || 'kinloom-archive';
  return `${slugifyFilenameBase(rawTitle)}-card.png`;
}

/**
 * Builds accurate, privacy-safe alt text for the inline 1200x630 archival preview card.
 */
export function buildOgCardAltText(params: {
  readonly mode: 'archive' | 'page';
  readonly pageTitle?: string | undefined;
  readonly archiveTitle: string;
  readonly isLiving?: boolean | undefined;
}): string {
  const archive = params.archiveTitle.trim() || 'Family Archive';
  if (params.isLiving) {
    return `Archive link preview card for ${archive} (living family details hidden)`;
  }
  if (params.mode === 'page' && params.pageTitle?.trim()) {
    return `Archival link preview card for ${params.pageTitle.trim()}`;
  }
  return `Archival link preview card for ${archive}`;
}

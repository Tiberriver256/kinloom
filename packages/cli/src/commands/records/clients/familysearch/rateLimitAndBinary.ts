import { looksLikeHtmlErrorPage, parseRetryAfterMs } from '../../runtime/http.js';
import { detectBotChallengeHtml } from '../../runtime/primitives.js';
import {
  type DasFrameIdentity,
  extractDasFrameIdentityFromName,
  type ParsedMemoryDownloadTarget,
} from './dasFilm.js';
import { FamilySearchError } from './types.js';

const IDENT_HOSTS = new Set([
  'ident.familysearch.org',
  'identbeta.familysearch.org',
  'identint.familysearch.org',
]);

export const FAMILYSEARCH_RATE_LIMIT_MAX_RETRIES = 3;

export const FAMILYSEARCH_RATE_LIMIT_BASE_DELAY_MS = 500;

export const FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS = 15_000;

export function computeRateLimitDelayMs(options: {
  readonly retryIndex: number;
  readonly retryAfterHeader?: string | null | undefined;
  readonly nowMs: number;
  readonly random?: (() => number) | undefined;
  readonly baseDelayMs?: number | undefined;
  readonly maxDelayMs?: number | undefined;
}): number {
  const maxDelayMs = Math.max(0, options.maxDelayMs ?? FAMILYSEARCH_RATE_LIMIT_MAX_DELAY_MS);
  const retryAfter = parseRetryAfterMs(options.retryAfterHeader ?? null, options.nowMs, maxDelayMs);
  if (retryAfter !== undefined) {
    return Math.max(0, Math.min(maxDelayMs, retryAfter));
  }
  const baseDelayMs = Math.max(1, options.baseDelayMs ?? FAMILYSEARCH_RATE_LIMIT_BASE_DELAY_MS);
  const retryIndex = Math.max(0, Math.floor(options.retryIndex));
  const rawExp = Math.min(maxDelayMs, baseDelayMs * 2 ** retryIndex);
  const rawRand = options.random ? options.random() : Math.random();
  const clampedRand = Number.isFinite(rawRand) ? Math.min(1, Math.max(0, rawRand)) : 0.5;
  return Math.max(0, Math.min(maxDelayMs, Math.round(rawExp * (0.5 + 0.5 * clampedRand))));
}

const DOWNLOAD_MIME_EXTENSIONS: Readonly<
  Record<string, { readonly canonical: string; readonly accepted: readonly string[] }>
> = {
  'application/pdf': { canonical: '.pdf', accepted: ['.pdf'] },
  'image/jpeg': { canonical: '.jpg', accepted: ['.jpg', '.jpeg'] },
  'image/jpg': { canonical: '.jpg', accepted: ['.jpg', '.jpeg'] },
  'image/png': { canonical: '.png', accepted: ['.png'] },
  'image/gif': { canonical: '.gif', accepted: ['.gif'] },
  'image/webp': { canonical: '.webp', accepted: ['.webp'] },
  'image/tiff': { canonical: '.tif', accepted: ['.tif', '.tiff'] },
  'image/bmp': { canonical: '.bmp', accepted: ['.bmp'] },
  'image/svg+xml': { canonical: '.svg', accepted: ['.svg'] },
  'audio/mpeg': { canonical: '.mp3', accepted: ['.mp3'] },
  'audio/wav': { canonical: '.wav', accepted: ['.wav'] },
  'audio/x-wav': { canonical: '.wav', accepted: ['.wav'] },
  'audio/wave': { canonical: '.wav', accepted: ['.wav'] },
  'audio/mp4': { canonical: '.m4a', accepted: ['.m4a', '.mp4'] },
  'audio/x-m4a': { canonical: '.m4a', accepted: ['.m4a', '.mp4'] },
  'audio/ogg': { canonical: '.ogg', accepted: ['.ogg'] },
  'video/mp4': { canonical: '.mp4', accepted: ['.mp4'] },
  'video/webm': { canonical: '.webm', accepted: ['.webm'] },
  'text/plain': { canonical: '.txt', accepted: ['.txt'] },
  'text/html': { canonical: '.html', accepted: ['.html', '.htm'] },
  'application/json': { canonical: '.json', accepted: ['.json'] },
  'application/zip': { canonical: '.zip', accepted: ['.zip'] },
};

function extractLowercaseFileExtension(filePath: string): string {
  const trimmed = filePath.trim();
  const lastSlash = Math.max(trimmed.lastIndexOf('/'), trimmed.lastIndexOf('\\'));
  const baseName = lastSlash >= 0 ? trimmed.slice(lastSlash + 1) : trimmed;
  const lastDot = baseName.lastIndexOf('.');
  if (lastDot <= 0 || lastDot === baseName.length - 1) {
    return '';
  }
  return baseName.slice(lastDot).toLowerCase();
}

export interface FsDownloadExtensionCheck {
  readonly extension_mismatch: boolean;
  readonly suggested_extension: string | null;
}

function sanitizeDownloadFilenameToken(raw: string): string {
  const cleaned = raw
    .trim()
    .replace(/[^A-Za-z0-9._-]+/g, '-')
    .replace(/\.{2,}/g, '.')
    .replace(/^[.-]+|[.-]+$/g, '');
  return cleaned.length > 0 ? cleaned.slice(0, 120) : 'item';
}

export function inferDownloadExtension(contentType: string): string {
  const normalizedMime = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  const spec = Object.hasOwn(DOWNLOAD_MIME_EXTENSIONS, normalizedMime)
    ? DOWNLOAD_MIME_EXTENSIONS[normalizedMime]
    : undefined;
  return spec?.canonical ?? '.bin';
}

export function buildDownloadOutputFilename(options: {
  readonly parsedTarget: ParsedMemoryDownloadTarget;
  readonly resolvedIdentity: DasFrameIdentity;
  readonly ark: string | null;
  readonly contentType: string;
  readonly urlHash?: string | undefined;
  readonly usedNames?: Set<string> | undefined;
}): string {
  const ext = inferDownloadExtension(options.contentType);
  let stem: string;
  const target = options.parsedTarget;
  switch (target.kind) {
    case 'das_frame_locator': {
      const dgs = options.resolvedIdentity.dgs_number ?? target.dgsNumber;
      const imageNum =
        options.resolvedIdentity.image_number ??
        extractDasFrameIdentityFromName(target.frameName).image_number;
      stem =
        imageNum !== null
          ? `dgs-${dgs}-img-${String(imageNum).padStart(4, '0')}`
          : `dgs-${dgs}-${sanitizeDownloadFilenameToken(target.frameName)}`;
      break;
    }
    case 'record_image_ark':
    case 'memory_ark': {
      const rawArk = options.ark ?? target.ark;
      const arkId = rawArk.replace(/^ark:\/61903\//i, '');
      stem = `ark-${sanitizeDownloadFilenameToken(arkId)}`;
      break;
    }
    case 'memory_id': {
      stem = `memory-${sanitizeDownloadFilenameToken(target.memoryId)}`;
      break;
    }
    case 'das_apid': {
      if (options.resolvedIdentity.dgs_number && options.resolvedIdentity.image_number !== null) {
        stem = `dgs-${options.resolvedIdentity.dgs_number}-img-${String(options.resolvedIdentity.image_number).padStart(4, '0')}`;
      } else {
        stem = `apid-${sanitizeDownloadFilenameToken(target.apid)}`;
      }
      break;
    }
    case 'artifact_url': {
      stem = `artifact-${sanitizeDownloadFilenameToken(options.urlHash ?? target.url)}`;
      break;
    }
    default: {
      const _exhaustive: never = target;
      return _exhaustive;
    }
  }

  const used = options.usedNames;
  let candidate = `${stem}${ext}`;
  if (!used) {
    return candidate;
  }
  let suffix = 2;
  while (used.has(candidate.toLowerCase())) {
    candidate = `${stem}-${suffix}${ext}`;
    suffix += 1;
  }
  used.add(candidate.toLowerCase());
  return candidate;
}

export function checkDownloadExtensionMismatch(
  contentType: string,
  outputPath: string
): FsDownloadExtensionCheck {
  const normalizedMime = (contentType.split(';')[0] ?? '').trim().toLowerCase();
  const spec = Object.hasOwn(DOWNLOAD_MIME_EXTENSIONS, normalizedMime)
    ? DOWNLOAD_MIME_EXTENSIONS[normalizedMime]
    : undefined;
  if (!spec) {
    return { extension_mismatch: false, suggested_extension: null };
  }
  const actualExt = extractLowercaseFileExtension(outputPath);
  if (actualExt && spec.accepted.includes(actualExt)) {
    return { extension_mismatch: false, suggested_extension: null };
  }
  return { extension_mismatch: true, suggested_extension: spec.canonical };
}

export function assertValidBinaryDownloadResponse(res: {
  readonly status: number;
  readonly url: string;
  readonly contentType: string;
  readonly bytes: Buffer;
}): void {
  if (res.status === 204) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch returned HTTP 204 (no content) for ${res.url}; no binary media is available.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: 204 }
    );
  }
  if (res.status === 429) {
    throw new FamilySearchError(
      'RATE_LIMITED',
      `FamilySearch rate limited download request (HTTP 429) for ${res.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: 429 }
    );
  }
  if (res.status === 404) {
    throw new FamilySearchError('NOT_FOUND', `FamilySearch resource not found (HTTP 404): ${res.url}`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: 404,
    });
  }
  if (res.status === 410) {
    throw new FamilySearchError(
      'NOT_FOUND',
      `FamilySearch resource is retired or gone (HTTP 410): ${res.url}`,
      {
        exitCode: 1,
        requiresInteractiveHuman: false,
        status: 410,
      }
    );
  }
  if (res.status < 200 || res.status >= 300) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Download failed with HTTP ${res.status} for ${res.url}.`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  if (res.bytes.length === 0) {
    throw new FamilySearchError('TRANSPORT_ERROR', `Download returned an empty 0-byte body for ${res.url}.`, {
      exitCode: 1,
      requiresInteractiveHuman: false,
      status: res.status,
    });
  }
  const mediaType = (res.contentType.split(';')[0] ?? '').trim().toLowerCase();
  if (
    mediaType === 'text/html' ||
    mediaType === 'application/xhtml+xml' ||
    looksLikeHtmlErrorPage(res.bytes)
  ) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected media bytes from ${res.url}, but received an HTML page (${res.contentType}).`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
  if (mediaType === 'application/json' || mediaType.endsWith('+json')) {
    throw new FamilySearchError(
      'TRANSPORT_ERROR',
      `Expected binary media from ${res.url}, but received JSON (${res.contentType}).`,
      { exitCode: 1, requiresInteractiveHuman: false, status: res.status }
    );
  }
}

export function detectFamilySearchChallenge(html: string, headers?: Headers): boolean {
  if (headers) {
    if ((headers.get('cf-mitigated') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
    if ((headers.get('x-amzn-waf-action') ?? '').trim().toLowerCase() === 'challenge') {
      return true;
    }
  }
  if (detectBotChallengeHtml(html)) {
    return true;
  }
  const sample = html.slice(0, 8192).toLowerCase();
  return (
    sample.includes('pardon our interruption') ||
    sample.includes('visid_incap') ||
    sample.includes('_incapsula_resource') ||
    sample.includes('incap_ses')
  );
}

export function detectFamilySearchLoginRedirect(url: string, html?: string): boolean {
  try {
    const parsed = new URL(url);
    const host = parsed.hostname.toLowerCase();
    if (IDENT_HOSTS.has(host)) {
      return true;
    }
    const lowerPath = parsed.pathname.toLowerCase();
    if (lowerPath.startsWith('/auth/') || lowerPath.startsWith('/cis-web/oauth2/')) {
      return true;
    }
  } catch {
    // Non-URL input falls through to HTML inspection.
  }

  if (html) {
    const sample = html.slice(0, 8192).toLowerCase();
    if (
      sample.includes('ident.familysearch.org/cis-web/oauth2') ||
      (sample.includes('<title>sign in') && sample.includes('familysearch'))
    ) {
      return true;
    }
  }
  return false;
}

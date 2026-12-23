import {
  BOOK_OG_FORMATS,
  type BookOgFormat,
  formatBookOgFormatLabel,
  type OgBookFormatAvailability,
  type OgBookMetadataInput,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
} from '../brandkit.js';
import type { SeoBookJsonLdInput, SeoBookWorkExampleInput } from '../seo.js';
import {
  type BookPublishedArtifactEntry,
  type BookPublishedManifest,
  isSafeSameOriginRelativePath,
} from './contracts.js';

export interface ResolvedBookManifestOgData {
  readonly bookMetadata: OgBookMetadataInput;
  readonly bookJsonLd: SeoBookJsonLdInput;
  readonly coverPreviewUrl: string | null;
  readonly effectiveFormat?: BookOgFormat | undefined;
  readonly effectiveVolume?: number | undefined;
}

function resolveSchemaBookFormat(
  format: BookOgFormat
): 'https://schema.org/EBook' | 'https://schema.org/Hardcover' | 'https://schema.org/Paperback' {
  switch (format) {
    case 'epub':
      return 'https://schema.org/EBook';
    case 'landscape-pdf':
      return 'https://schema.org/Hardcover';
    case 'portrait-pdf':
      return 'https://schema.org/Paperback';
  }
}

function resolveEncodingFormat(format: BookOgFormat): 'application/pdf' | 'application/epub+zip' {
  return format === 'epub' ? 'application/epub+zip' : 'application/pdf';
}

function pickSafeCoverPreviewUrl(
  artifacts: readonly BookPublishedArtifactEntry[],
  preferredFormat?: BookOgFormat,
  preferredVolume?: number
): string | null {
  const candidates: BookPublishedArtifactEntry[] = [];
  if (preferredFormat) {
    const formatMatches = artifacts.filter((a) => a.format === preferredFormat && a.kind !== 'epub-bundle');
    if (preferredVolume !== undefined) {
      candidates.push(
        ...formatMatches.filter((a) => a.volumeNumber === preferredVolume && a.kind === 'cover'),
        ...formatMatches.filter((a) => a.volumeNumber === preferredVolume && a.kind === 'interior'),
        ...formatMatches.filter((a) => a.volumeNumber === preferredVolume)
      );
    }
    candidates.push(
      ...formatMatches.filter((a) => a.kind === 'cover'),
      ...formatMatches.filter((a) => a.kind === 'interior'),
      ...formatMatches
    );
  }
  candidates.push(
    ...artifacts.filter((a) => a.kind === 'cover'),
    ...artifacts.filter((a) => a.kind === 'interior'),
    ...artifacts
  );

  for (const artifact of candidates) {
    const url = artifact.coverPreviewUrl?.trim();
    if (url && isSafeSameOriginRelativePath(url)) {
      return url;
    }
  }
  return null;
}

function sumFormatPageCount(
  artifacts: readonly BookPublishedArtifactEntry[],
  format: BookOgFormat
): number | undefined {
  const interiors = artifacts.filter((a) => a.format === format && a.kind === 'interior');
  const pool =
    interiors.length > 0
      ? interiors
      : artifacts.filter((a) => a.format === format && a.kind !== 'epub-bundle');
  let total = 0;
  let counted = false;
  for (const item of pool) {
    if (typeof item.pageCount === 'number' && Number.isInteger(item.pageCount) && item.pageCount > 0) {
      total += item.pageCount;
      counted = true;
    }
  }
  return counted ? total : undefined;
}

function computeFormatVolumeCount(
  artifacts: readonly BookPublishedArtifactEntry[],
  format: BookOgFormat,
  manifest: BookPublishedManifest
): number {
  const matching = artifacts.filter((a) => a.format === format && a.kind !== 'epub-bundle');
  if (matching.length === 0) {
    return 0;
  }
  const uniqueVolumes = new Set(matching.map((a) => a.volumeNumber));
  const declaredMax = Math.max(
    uniqueVolumes.size,
    ...matching.map((a) => a.totalVolumes),
    format === 'epub' ? (manifest.epubTotalVolumes ?? 0) : 0
  );
  return declaredMax;
}

function buildEditionUrl(canonicalBaseUrl: string, format: BookOgFormat, volume?: number): string {
  const cleanBase = canonicalBaseUrl.split('?')[0]?.split('#')[0] ?? canonicalBaseUrl;
  const params = new URLSearchParams();
  params.set('format', format);
  if (volume !== undefined) {
    params.set('volume', String(volume));
  }
  return `${cleanBase}?${params.toString()}`;
}

/**
 * Derives privacy-safe Open Graph metadata, Schema.org `Book` JSON-LD input, and validated
 * cover preview path from a published `BookPublishedManifest`.
 *
 * Living-person privacy filter: fails closed (`returns null`) whenever `manifest.edition === 'private'`
 * or the manifest has no published artifacts. Validates `coverPreviewUrl` with
 * {@link isSafeSameOriginRelativePath} and constrains `volume` against published bounds.
 */
export function buildBookOgAndJsonLdFromManifest(params: {
  readonly manifest: BookPublishedManifest;
  readonly siteTitle?: string | null | undefined;
  readonly canonicalBooksUrl?: string | null | undefined;
  readonly format?: string | null | undefined;
  readonly volume?: string | number | null | undefined;
}): ResolvedBookManifestOgData | null {
  const { manifest, siteTitle, canonicalBooksUrl } = params;
  if (manifest.edition === 'private' || manifest.artifacts.length === 0) {
    return null;
  }

  const formats: OgBookFormatAvailability[] = [];
  for (const fmt of BOOK_OG_FORMATS) {
    const volCount = computeFormatVolumeCount(manifest.artifacts, fmt, manifest);
    if (volCount <= 0) {
      continue;
    }
    const label = formatBookOgFormatLabel(fmt) ?? fmt;
    const pageCount = sumFormatPageCount(manifest.artifacts, fmt);
    formats.push({
      format: fmt,
      label,
      totalVolumes: volCount,
      ...(pageCount !== undefined ? { pageCount } : {}),
    });
  }

  const safeFormat = sanitizeOgBookFormat(params.format);
  const selectedFormatEntry = safeFormat ? formats.find((entry) => entry.format === safeFormat) : undefined;
  const maxVolumeBound =
    selectedFormatEntry?.totalVolumes ??
    (safeFormat === 'epub' ? (manifest.epubTotalVolumes ?? manifest.totalVolumes) : manifest.totalVolumes);
  const safeVolume = sanitizeOgBookVolume(params.volume, maxVolumeBound);

  let selectedArtifact: BookPublishedArtifactEntry | undefined;
  if (safeFormat && safeVolume !== undefined) {
    selectedArtifact =
      manifest.artifacts.find(
        (a) => a.format === safeFormat && a.kind === 'interior' && a.volumeNumber === safeVolume
      ) ??
      manifest.artifacts.find(
        (a) => a.format === safeFormat && a.kind !== 'epub-bundle' && a.volumeNumber === safeVolume
      );
  } else if (safeVolume !== undefined) {
    selectedArtifact =
      manifest.artifacts.find((a) => a.kind === 'interior' && a.volumeNumber === safeVolume) ??
      manifest.artifacts.find((a) => a.kind !== 'epub-bundle' && a.volumeNumber === safeVolume);
  }

  const primaryPageCount =
    sumFormatPageCount(manifest.artifacts, 'portrait-pdf') ??
    sumFormatPageCount(manifest.artifacts, 'landscape-pdf') ??
    sumFormatPageCount(manifest.artifacts, 'epub');

  const coverPreviewUrl = pickSafeCoverPreviewUrl(manifest.artifacts, safeFormat, safeVolume);

  const bookMetadata: OgBookMetadataInput = {
    edition: 'public',
    publishedAt: manifest.publishedAt,
    totalPeople: manifest.totalPeople,
    totalVolumes: manifest.totalVolumes,
    ...(manifest.epubTotalVolumes !== undefined ? { epubTotalVolumes: manifest.epubTotalVolumes } : {}),
    ...(primaryPageCount !== undefined ? { pageCount: primaryPageCount } : {}),
    ...(coverPreviewUrl ? { coverPreviewUrl } : {}),
    ...(formats.length > 0 ? { formats } : {}),
    ...(selectedArtifact?.volumeTitle ? { selectedVolumeTitle: selectedArtifact.volumeTitle } : {}),
    ...(selectedArtifact?.pageCount !== undefined
      ? { selectedVolumePageCount: selectedArtifact.pageCount }
      : {}),
    ...(safeVolume !== undefined ? { selectedVolumeNumber: safeVolume } : {}),
    ...(selectedFormatEntry ? { selectedFormatTotalVolumes: selectedFormatEntry.totalVolumes } : {}),
  };

  const resolvedTitle = siteTitle?.trim() || 'Family Archive';
  const baseUrl = canonicalBooksUrl?.trim() || '/books';
  const workExample: SeoBookWorkExampleInput[] = formats.map((entry) => ({
    format: entry.format,
    name: `${resolvedTitle} — ${entry.label}`,
    url: buildEditionUrl(baseUrl, entry.format),
    bookFormat: resolveSchemaBookFormat(entry.format),
    encodingFormat: resolveEncodingFormat(entry.format),
    ...(entry.pageCount !== undefined ? { numberOfPages: entry.pageCount } : {}),
  }));

  const selectedBookFormat = safeFormat ? resolveSchemaBookFormat(safeFormat) : 'https://schema.org/EBook';
  const effectivePages = selectedArtifact?.pageCount ?? selectedFormatEntry?.pageCount ?? primaryPageCount;

  const bookJsonLd: SeoBookJsonLdInput = {
    name: `${resolvedTitle} — Family Book`,
    description: `Read or download the ${resolvedTitle} Family Book (${manifest.totalVolumes} ${manifest.totalVolumes === 1 ? 'volume' : 'volumes'}, ${manifest.totalPeople} ${manifest.totalPeople === 1 ? 'ancestor' : 'ancestors'}).`,
    datePublished: manifest.publishedAt,
    ...(effectivePages !== undefined && effectivePages > 0 ? { numberOfPages: effectivePages } : {}),
    bookFormat: selectedBookFormat,
    edition: 'public',
    ...(workExample.length > 0 ? { workExample } : {}),
  };

  return {
    bookMetadata,
    bookJsonLd,
    coverPreviewUrl,
    ...(safeFormat ? { effectiveFormat: safeFormat } : {}),
    ...(safeVolume !== undefined ? { effectiveVolume: safeVolume } : {}),
  };
}

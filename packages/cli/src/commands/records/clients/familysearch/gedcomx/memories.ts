import {
  readFiniteNumber,
  readLinkHref,
  readLocalizedText,
  readNonEmptyString,
  readRecord,
  readRecordArray,
} from '../identifiers.js';
import { finalizeMemoriesResult } from '../normalizerResultHelpers.js';
import {
  FAMILYSEARCH_ENDPOINTS,
  type FamilySearchAuthMode,
  type FamilySearchEnv,
  type FamilySearchMemoryFilter,
  type FamilySearchMemoryType,
  type FsMemoriesResult,
  type FsMemoryItem,
} from '../types.js';

export function normalizeMemoryType(
  rawResourceType: string | null,
  contentType: string | null
): FamilySearchMemoryType {
  const combined = `${rawResourceType ?? ''} ${contentType ?? ''}`.toLowerCase();
  if (combined.includes('audio') || combined.includes('mp3') || combined.includes('wav')) {
    return 'audio';
  }
  if (combined.includes('story') || combined.includes('text/plain') || combined.includes('text/html')) {
    return 'story';
  }
  if (combined.includes('document') || combined.includes('pdf') || combined.includes('application/')) {
    return 'document';
  }
  return 'photo';
}

function isNonBinaryMemoryPath(rawUrl: string): boolean {
  try {
    const parsed = new URL(rawUrl);
    const p = parsed.pathname.toLowerCase();
    return p.startsWith('/platform/memories/') || p.startsWith('/memories/memory/');
  } catch {
    return true;
  }
}

export function readBinaryCandidateUrl(value: unknown): string | null {
  const url = readNonEmptyString(value);
  if (!url || !/^https?:\/\//i.test(url)) {
    return null;
  }
  return isNonBinaryMemoryPath(url) ? null : url;
}

export function selectMemoryArtifactUrl(desc: Record<string, unknown>): string | null {
  const about = readBinaryCandidateUrl(desc['about']);
  if (about) {
    return about;
  }
  const links = readRecord(desc['links']);
  const imageHref = readBinaryCandidateUrl(readLinkHref(links, 'image'));
  if (imageHref) {
    return imageHref;
  }
  const digitalArtifactHref = readBinaryCandidateUrl(readLinkHref(links, 'digital-artifact'));
  if (digitalArtifactHref) {
    return digitalArtifactHref;
  }
  const thumbHref = readBinaryCandidateUrl(readLinkHref(links, 'image-thumbnail'));
  if (thumbHref) {
    return thumbHref;
  }
  // Never select /platform/memories/.../artifacts/0?flag=fsh (returns HTTP 405 on GET).
  return readBinaryCandidateUrl(readLinkHref(links, 'artifact'));
}

export function selectMemoryThumbnailUrl(desc: Record<string, unknown>): string | null {
  const links = readRecord(desc['links']);
  return (
    readLinkHref(links, 'image-thumbnail') ??
    readLinkHref(links, 'image-icon') ??
    readNonEmptyString(desc['thumbnailUrl']) ??
    readNonEmptyString(desc['thumbUrl']) ??
    readNonEmptyString(desc['iconUrl'])
  );
}

export function extractArtifactMetadataFields(container: Record<string, unknown>): {
  readonly width: number | null;
  readonly height: number | null;
  readonly size: number | null;
  readonly filename: string | null;
} {
  const metaList = readRecordArray(container['artifactMetadata']);
  const meta = metaList[0] ?? null;
  const width = readFiniteNumber(meta?.['width'] ?? container['width']);
  const height = readFiniteNumber(meta?.['height'] ?? container['height']);
  const size = readFiniteNumber(meta?.['size'] ?? container['size']);
  const filename =
    readNonEmptyString(meta?.['filename']) ??
    readNonEmptyString(container['filename']) ??
    readNonEmptyString(container['fileName']);
  return { width, height, size, filename };
}

export interface NormalizeMemoriesResponseOptions {
  readonly payload: unknown;
  readonly pid: string;
  readonly filterType: FamilySearchMemoryFilter;
  readonly limit: number;
  readonly env: FamilySearchEnv;
  readonly transport: FamilySearchAuthMode;
}

export function normalizeMemoriesResponse(options: NormalizeMemoriesResponseOptions): FsMemoriesResult {
  const { payload, pid, filterType, limit, env, transport } = options;
  const root = readRecord(payload);
  const descriptions = root ? readRecordArray(root['sourceDescriptions']) : [];
  const allItems: FsMemoryItem[] = [];

  for (const desc of descriptions) {
    const id = readNonEmptyString(desc['id']);
    if (!id) {
      continue;
    }
    const contentType = readNonEmptyString(desc['mediaType']);
    const resourceType = readNonEmptyString(desc['resourceType']);
    const mediaType = normalizeMemoryType(resourceType, contentType);
    const links = readRecord(desc['links']);
    const artifactUrl = selectMemoryArtifactUrl(desc);
    const thumbnailUrl = selectMemoryThumbnailUrl(desc);
    const meta = extractArtifactMetadataFields(desc);
    const pageUrl =
      readLinkHref(links, 'memory') ??
      `${FAMILYSEARCH_ENDPOINTS[env].webOrigin}/memories/memory/${encodeURIComponent(id)}`;

    allItems.push({
      id,
      title: readLocalizedText(desc['titles']) ?? '(untitled memory)',
      media_type: mediaType,
      content_type: contentType,
      url: pageUrl,
      artifact_url: artifactUrl,
      thumbnail_url: thumbnailUrl,
      width: meta.width,
      height: meta.height,
      size: meta.size,
      filename: meta.filename,
      description: readLocalizedText(desc['descriptions']),
    });
  }

  return finalizeMemoriesResult(allItems, pid, filterType, limit, env, transport);
}

export function extractArtifactUrlFromMemoryPayload(payload: unknown): string | null {
  const root = readRecord(payload);
  if (!root) {
    return null;
  }
  const descriptions = readRecordArray(root['sourceDescriptions']);
  const candidates = descriptions.length > 0 ? descriptions : [root];
  for (const desc of candidates) {
    const found = selectMemoryArtifactUrl(desc);
    if (found) {
      return found;
    }
  }
  return null;
}

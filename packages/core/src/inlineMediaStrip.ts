/**
 * Pure zero-Zod parser, privacy-safe resolver, and archive validator for standalone
 * inline document strip directives in narrative Markdown:
 *
 * - `[[media:<mediaId>]]`
 * - `[[media:<mediaId>|<caption text>]]`
 * - `[[media:<mediaId>#<calloutId>]]`
 * - `[[media:<mediaId>#<calloutId>|<caption text>]]`
 * - `[[media:<mediaId>@<x>,<y>,<w>,<h>]]`
 * - `[[media:<mediaId>@<x>,<y>,<w>,<h>|<caption text>]]`
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - {@link resolveInlineMediaStrip} enforces fail-closed living-person privacy checks on both
 *   raw and pre-filtered archive collections, rejecting any media item flagged as living-redacted
 *   or linked to any living person in `peopleById`.
 */

import { isPreviewableCitationImage } from './citations.js';
import type { MediaCallout, MediaItem, Narrative, Person } from './schemas/entities.js';
import { getMediaPersonIds, isValidMediaCalloutBbox, type MediaCalloutBbox } from './schemas/pureHelpers.js';

export type InlineMediaStripCrop =
  | { readonly kind: 'callout'; readonly calloutId: string }
  | { readonly kind: 'bbox'; readonly bbox: MediaCalloutBbox };

export interface ParsedInlineMediaStrip {
  readonly mediaId: string;
  readonly crop?: InlineMediaStripCrop | undefined;
  readonly caption?: string | undefined;
  readonly raw: string;
}

export interface ResolvedInlineMediaStrip {
  readonly media: MediaItem;
  readonly caption: string;
  readonly calloutIndex: number | null;
  readonly callout: MediaCallout | null;
  readonly bbox: MediaCalloutBbox | null;
}

export interface ResolveInlineMediaStripOptions {
  readonly mediaById?: ReadonlyMap<string, MediaItem> | undefined;
  readonly mediaItems?: readonly MediaItem[] | undefined;
  readonly peopleById?: ReadonlyMap<string, Pick<Person, 'id' | 'is_living' | 'full_name'>> | undefined;
}

const STANDALONE_MEDIA_STRIP_RE =
  /^\[\[media:([A-Za-z0-9._:-]+)(?:#([A-Za-z0-9._:-]+)|@([0-9.,\s+-]+))?(?:\|([^\]]*))?\]\]$/;

const RAW_MEDIA_STRIP_CANDIDATE_RE = /^\[\[media:([^\]]*)\]\]$/;

const BBOX_MATCH_EPSILON = 1e-4;

function parseRawBboxSpec(raw: string): MediaCalloutBbox | null {
  const parts = raw.split(',').map((part) => part.trim());
  if (parts.length !== 4 || parts.some((part) => part.length === 0)) {
    return null;
  }
  const nums = parts.map((part) => Number(part));
  if (!isValidMediaCalloutBbox(nums)) {
    return null;
  }
  return nums;
}

function bboxesRoughlyEqual(a: MediaCalloutBbox, b: MediaCalloutBbox): boolean {
  return (
    Math.abs(a[0] - b[0]) <= BBOX_MATCH_EPSILON &&
    Math.abs(a[1] - b[1]) <= BBOX_MATCH_EPSILON &&
    Math.abs(a[2] - b[2]) <= BBOX_MATCH_EPSILON &&
    Math.abs(a[3] - b[3]) <= BBOX_MATCH_EPSILON
  );
}

/**
 * Parses a single trimmed line into a {@link ParsedInlineMediaStrip} directive.
 * Returns `null` when the line is not a valid standalone `[[media:...]]` directive
 * or carries an out-of-bounds `@x,y,w,h` crop specification.
 */
export function parseInlineMediaStripLine(line: string): ParsedInlineMediaStrip | null {
  const trimmed = line.trim();
  const match = STANDALONE_MEDIA_STRIP_RE.exec(trimmed);
  if (!match || !match[1]) {
    return null;
  }
  const mediaId = match[1];
  const calloutId = match[2];
  const rawBbox = match[3];
  const rawCaption = match[4]?.trim();

  let crop: InlineMediaStripCrop | undefined;
  if (calloutId) {
    crop = { kind: 'callout', calloutId };
  } else if (rawBbox !== undefined) {
    const bbox = parseRawBboxSpec(rawBbox);
    if (!bbox) {
      return null;
    }
    crop = { kind: 'bbox', bbox };
  }

  return {
    mediaId,
    ...(crop ? { crop } : {}),
    ...(rawCaption ? { caption: rawCaption } : {}),
    raw: trimmed,
  };
}

/**
 * Extracts every valid standalone `[[media:...]]` directive from narrative Markdown
 * in reading order while skipping fenced code blocks.
 */
export function extractInlineMediaStrips(markdown: string): ParsedInlineMediaStrip[] {
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const strips: ParsedInlineMediaStrip[] = [];
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      continue;
    }
    if (inCodeFence) {
      continue;
    }
    const parsed = parseInlineMediaStripLine(trimmed);
    if (parsed) {
      strips.push(parsed);
    }
  }
  return strips;
}

/**
 * Removes standalone `[[media:...]]` lines from Markdown so plain-text transcripts,
 * RSS descriptions, and audio scripts never expose raw directive syntax.
 */
export function stripInlineMediaStripDirectives(markdown: string): string {
  if (!markdown.includes('[[media:')) {
    return markdown;
  }
  const lines = markdown.replaceAll('\r\n', '\n').split('\n');
  const kept: string[] = [];
  let inCodeFence = false;

  for (const rawLine of lines) {
    const trimmed = rawLine.trim();
    if (trimmed.startsWith('```')) {
      inCodeFence = !inCodeFence;
      kept.push(rawLine);
      continue;
    }
    if (!inCodeFence && RAW_MEDIA_STRIP_CANDIDATE_RE.test(trimmed)) {
      continue;
    }
    kept.push(rawLine);
  }
  return kept.join('\n');
}

function lookupMediaById(mediaId: string, options: ResolveInlineMediaStripOptions): MediaItem | undefined {
  if (options.mediaById) {
    return options.mediaById.get(mediaId);
  }
  return options.mediaItems?.find((item) => item.id === mediaId);
}

/**
 * Resolves a parsed inline media strip against archive media and enforces fail-closed
 * living-person privacy checks. Returns `null` when the media item is missing, non-image,
 * or linked to any living person.
 */
export function resolveInlineMediaStrip(
  strip: ParsedInlineMediaStrip,
  options: ResolveInlineMediaStripOptions
): ResolvedInlineMediaStrip | null {
  const media = lookupMediaById(strip.mediaId, options);
  if (!media || !isPreviewableCitationImage(media)) {
    return null;
  }

  if (options.peopleById) {
    for (const pid of getMediaPersonIds(media)) {
      const person = options.peopleById.get(pid);
      if (person && (person.is_living || person.full_name.trim().toLowerCase() === 'living')) {
        return null;
      }
    }
  }

  let calloutIndex: number | null = null;
  let callout: MediaCallout | null = null;
  let bbox: MediaCalloutBbox | null = null;

  const callouts = media.callouts ?? [];
  if (strip.crop?.kind === 'callout') {
    const targetId = strip.crop.calloutId;
    const foundIndex = callouts.findIndex((c) => c.id?.trim() === targetId);
    if (foundIndex !== -1) {
      const found = callouts[foundIndex];
      if (found && isValidMediaCalloutBbox(found.bbox)) {
        calloutIndex = foundIndex;
        callout = found;
        bbox = found.bbox;
      }
    }
  } else if (strip.crop?.kind === 'bbox') {
    const targetBbox = strip.crop.bbox;
    bbox = targetBbox;
    const foundIndex = callouts.findIndex(
      (c) => isValidMediaCalloutBbox(c.bbox) && bboxesRoughlyEqual(c.bbox, targetBbox)
    );
    if (foundIndex !== -1) {
      const found = callouts[foundIndex];
      if (found) {
        calloutIndex = foundIndex;
        callout = found;
      }
    }
  }

  const caption = strip.caption?.trim() || callout?.note?.trim() || media.caption.trim();

  return {
    media,
    caption,
    calloutIndex,
    callout,
    bbox,
  };
}

/**
 * Validates standalone `[[media:...]]` inline strip directives in narrative Markdown against
 * known archive media items, bounding-box bounds, and optional callout IDs.
 */
export function validateNarrativeInlineMediaStrips(
  narratives: readonly (Pick<Narrative, 'id'> & { body_md?: string })[],
  knownMediaIds: ReadonlySet<string>,
  mediaById?: ReadonlyMap<string, Pick<MediaItem, 'id' | 'callouts'>> | null
): string[] {
  const errors: string[] = [];

  for (const narrative of narratives) {
    if (!narrative.body_md || !narrative.body_md.includes('[[media:')) {
      continue;
    }
    const lines = narrative.body_md.replaceAll('\r\n', '\n').split('\n');
    let inCodeFence = false;
    const reported = new Set<string>();

    for (const rawLine of lines) {
      const trimmed = rawLine.trim();
      if (trimmed.startsWith('```')) {
        inCodeFence = !inCodeFence;
        continue;
      }
      if (inCodeFence || !RAW_MEDIA_STRIP_CANDIDATE_RE.test(trimmed)) {
        continue;
      }
      const parsed = parseInlineMediaStripLine(trimmed);
      if (!parsed) {
        const key = `malformed:${trimmed}`;
        if (!reported.has(key)) {
          reported.add(key);
          errors.push(`Narrative '${narrative.id}' contains malformed inline media strip '${trimmed}'.`);
        }
        continue;
      }
      if (!knownMediaIds.has(parsed.mediaId)) {
        const key = `media:${parsed.mediaId}`;
        if (!reported.has(key)) {
          reported.add(key);
          errors.push(`Narrative '${narrative.id}' embeds unknown inline media_id '${parsed.mediaId}'.`);
        }
        continue;
      }
      if (parsed.crop?.kind === 'callout' && mediaById) {
        const targetCalloutId = parsed.crop.calloutId;
        const item = mediaById.get(parsed.mediaId);
        const callouts = item?.callouts ?? [];
        const hasCallout = callouts.some((c) => c.id?.trim() === targetCalloutId);
        if (!hasCallout) {
          const key = `callout:${parsed.mediaId}#${targetCalloutId}`;
          if (!reported.has(key)) {
            reported.add(key);
            errors.push(
              `Narrative '${narrative.id}' references unknown callout '${targetCalloutId}' on media '${parsed.mediaId}'.`
            );
          }
        }
      }
    }
  }

  return errors;
}

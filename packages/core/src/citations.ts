import type { ArchiveEvent, MediaItem, Narrative, SourceRecord } from './schemas/entities.js';

const SINGLE_CITATION_TOKEN_RE = /^\[\^([A-Za-z0-9._:-]+)(?:\|([A-Za-z0-9._:-]+))?\]$/;

const SCAN_MARKDOWN_CITATIONS_RE =
  /```[\s\S]*?```|`[^`\n]+`|\[\^([A-Za-z0-9._:-]+)(?:\|([A-Za-z0-9._:-]+))?\]/g;

const NON_IMAGE_EXTENSIONS: ReadonlySet<string> = new Set([
  'mp4',
  'webm',
  'mov',
  'm4v',
  'mp3',
  'm4a',
  'ogg',
  'wav',
  'flac',
  'pdf',
]);

function isNonImageMediaFile(filePath: string): boolean {
  const qIdx = filePath.indexOf('?');
  const pathname = qIdx === -1 ? filePath : filePath.slice(0, qIdx);
  const dotIdx = pathname.lastIndexOf('.');
  if (dotIdx === -1) {
    return false;
  }
  return NON_IMAGE_EXTENSIONS.has(pathname.slice(dotIdx + 1).toLowerCase());
}

export interface ParsedInlineCitationToken {
  sourceId: string;
  mediaId: string | null;
  raw: string;
}

export interface NarrativeCitationOccurrence {
  sourceId: string;
  mediaId: string | null;
  number: number;
  index: number;
  length: number;
  raw: string;
}

export interface NarrativeCitationReference {
  sourceId: string;
  number: number;
  explicitMediaIds: string[];
}

export interface ExtractedNarrativeCitations {
  references: NarrativeCitationReference[];
  numberBySourceId: ReadonlyMap<string, number>;
  occurrences: NarrativeCitationOccurrence[];
}

export interface ExtractNarrativeCitationsOptions {
  knownSourceIds?: ReadonlySet<string> | ReadonlyMap<string, unknown>;
}

export interface OrderedNarrativeSource {
  source: SourceRecord;
  footnoteNumber: number | null;
}

export type ResolvableCitationMedia = MediaItem & {
  readonly event_ids?: readonly string[];
};

type ResolvableCitationEvent = Pick<ArchiveEvent, 'id' | 'participants' | 'sources'>;

type NonEmptyArray<T> = [T, ...T[]];
type NonEmptyReadonlyArray<T> = readonly [T, ...T[]];

interface IndexedCitationEvent {
  readonly event: ResolvableCitationEvent;
  readonly media: NonEmptyReadonlyArray<ResolvableCitationMedia>;
}

interface CitationMediaIndex {
  readonly mediaLength: number;
  readonly eventsLength: number;
  readonly previewableById: ReadonlyMap<string, MediaItem | null>;
  readonly previewableBySourceId: ReadonlyMap<string, NonEmptyReadonlyArray<ResolvableCitationMedia>>;
  readonly eventsBySourceId: ReadonlyMap<string, NonEmptyReadonlyArray<IndexedCitationEvent>>;
}

const EMPTY_EVENTS_SENTINEL: readonly ResolvableCitationEvent[] = [];

const citationMediaIndexCache = new WeakMap<
  readonly ResolvableCitationMedia[],
  WeakMap<readonly ResolvableCitationEvent[], CitationMediaIndex>
>();

/**
 * Parse a single inline citation token such as `[^src_demo_1880]` or `[^src_demo_1880|med_demo_1]`.
 */
export function parseInlineCitationToken(rawToken: string): ParsedInlineCitationToken | null {
  const match = SINGLE_CITATION_TOKEN_RE.exec(rawToken);
  const sourceId = match?.[1];
  if (!match || !sourceId) {
    return null;
  }
  return {
    sourceId,
    mediaId: match[2] ?? null,
    raw: match[0],
  };
}

/**
 * Scan Markdown in reading order and assign stable 1-based footnote numbers by first appearance
 * of each unique `sourceId`. Code fences and inline code spans are ignored.
 */
export function extractNarrativeCitations(
  markdown: string,
  options?: ExtractNarrativeCitationsOptions
): ExtractedNarrativeCitations {
  const numberBySourceId = new Map<string, number>();
  if (!markdown.includes('[^')) {
    return {
      references: [],
      numberBySourceId,
      occurrences: [],
    };
  }
  const knownSourceIds = options?.knownSourceIds;
  const refBySourceId = new Map<string, NarrativeCitationReference>();
  const references: NarrativeCitationReference[] = [];
  const occurrences: NarrativeCitationOccurrence[] = [];

  SCAN_MARKDOWN_CITATIONS_RE.lastIndex = 0;
  let match: RegExpExecArray | null = SCAN_MARKDOWN_CITATIONS_RE.exec(markdown);

  while (match !== null) {
    const sourceId = match[1];
    if (sourceId !== undefined) {
      if (!knownSourceIds || knownSourceIds.has(sourceId)) {
        const mediaId = match[2] ?? null;
        let num = numberBySourceId.get(sourceId);
        let ref = refBySourceId.get(sourceId);
        if (num === undefined || ref === undefined) {
          num = references.length + 1;
          numberBySourceId.set(sourceId, num);
          ref = {
            sourceId,
            number: num,
            explicitMediaIds: [],
          };
          refBySourceId.set(sourceId, ref);
          references.push(ref);
        }
        if (mediaId && !ref.explicitMediaIds.includes(mediaId)) {
          ref.explicitMediaIds.push(mediaId);
        }
        occurrences.push({
          sourceId,
          mediaId,
          number: num,
          index: match.index,
          length: match[0].length,
          raw: match[0],
        });
      }
    }
    match = SCAN_MARKDOWN_CITATIONS_RE.exec(markdown);
  }

  return {
    references,
    numberBySourceId,
    occurrences,
  };
}

/**
 * Order a narrative's sources so inline-cited sources appear first in exact `[1], [2], [3]` reading
 * order, followed by any remaining uncited `source_ids`.
 */
export function orderNarrativeSources(
  markdown: string,
  narrativeSourceIds: readonly string[],
  sourcesById: ReadonlyMap<string, SourceRecord>
): OrderedNarrativeSource[] {
  const extracted = extractNarrativeCitations(markdown, { knownSourceIds: sourcesById });
  const ordered: OrderedNarrativeSource[] = [];
  const seen = new Set<string>();

  for (const ref of extracted.references) {
    const source = sourcesById.get(ref.sourceId);
    if (!source) {
      continue;
    }
    seen.add(ref.sourceId);
    ordered.push({ source, footnoteNumber: ref.number });
  }

  for (const srcId of narrativeSourceIds) {
    if (seen.has(srcId)) {
      continue;
    }
    const source = sourcesById.get(srcId);
    if (!source) {
      continue;
    }
    seen.add(srcId);
    ordered.push({ source, footnoteNumber: null });
  }

  return ordered;
}

/**
 * Return whether a media item can render as a previewable image thumbnail in a citation popover.
 */
export function isPreviewableCitationImage(media: MediaItem): boolean {
  if (media.kind === 'video_story' || media.kind === 'audio_oral_history') {
    return false;
  }
  const mime = media.mime_type?.toLowerCase().trim() ?? '';
  if (mime.startsWith('video/') || mime.startsWith('audio/') || mime === 'application/pdf') {
    return false;
  }
  if (media.person_name === 'Living' || media.extensions?.['living_redacted'] === true) {
    return false;
  }
  const candidatePath = (media.thumb_file || media.file || '').trim();
  if (!candidatePath || isNonImageMediaFile(candidatePath)) {
    return false;
  }
  return true;
}

function pushUniqueTail<K, V>(map: Map<K, NonEmptyArray<V>>, key: K, value: V): void {
  const list = map.get(key);
  if (!list) {
    map.set(key, [value]);
    return;
  }
  if (list[list.length - 1] !== value) {
    list.push(value);
  }
}

function pushUniqueEventEntry(
  map: Map<string, NonEmptyArray<IndexedCitationEvent>>,
  sourceId: string,
  entry: IndexedCitationEvent
): void {
  const list = map.get(sourceId);
  if (!list) {
    map.set(sourceId, [entry]);
    return;
  }
  if (list[list.length - 1]?.event !== entry.event) {
    list.push(entry);
  }
}

function buildCitationMediaIndex(
  allMedia: readonly ResolvableCitationMedia[],
  allEvents: readonly ResolvableCitationEvent[]
): CitationMediaIndex {
  const previewableById = new Map<string, MediaItem | null>();
  const previewableBySourceId = new Map<string, NonEmptyArray<ResolvableCitationMedia>>();
  const previewableByEventId = new Map<string, NonEmptyArray<ResolvableCitationMedia>>();

  for (const item of allMedia) {
    const previewable = isPreviewableCitationImage(item);
    if (!previewableById.has(item.id)) {
      previewableById.set(item.id, previewable ? item : null);
    }
    if (!previewable) {
      continue;
    }
    if (typeof item.source_id === 'string') {
      const list = previewableBySourceId.get(item.source_id);
      if (list) {
        list.push(item);
      } else {
        previewableBySourceId.set(item.source_id, [item]);
      }
    }
    if (typeof item.event_id === 'string') {
      pushUniqueTail(previewableByEventId, item.event_id, item);
    }
    if (item.event_ids) {
      for (const eventId of item.event_ids) {
        pushUniqueTail(previewableByEventId, eventId, item);
      }
    }
  }

  const eventsBySourceId = new Map<string, NonEmptyArray<IndexedCitationEvent>>();
  if (allEvents.length > 0 && previewableByEventId.size > 0) {
    for (const ev of allEvents) {
      const eventMedia = previewableByEventId.get(ev.id);
      if (!eventMedia) {
        continue;
      }
      const entry: IndexedCitationEvent = { event: ev, media: eventMedia };
      for (const ref of ev.sources) {
        pushUniqueEventEntry(eventsBySourceId, ref.source_id, entry);
      }
    }
  }

  return {
    mediaLength: allMedia.length,
    eventsLength: allEvents.length,
    previewableById,
    previewableBySourceId,
    eventsBySourceId,
  };
}

function getCitationMediaIndex(
  allMedia: readonly ResolvableCitationMedia[],
  allEvents: readonly ResolvableCitationEvent[]
): CitationMediaIndex {
  // Reuse one WeakMap entry for empty/omitted events so default `[]` allocations do not miss the cache.
  const eventsKey = allEvents.length > 0 ? allEvents : EMPTY_EVENTS_SENTINEL;
  let byEvents = citationMediaIndexCache.get(allMedia);
  if (!byEvents) {
    byEvents = new WeakMap<readonly ResolvableCitationEvent[], CitationMediaIndex>();
    citationMediaIndexCache.set(allMedia, byEvents);
  }
  const cached = byEvents.get(eventsKey);
  if (cached && cached.mediaLength === allMedia.length && cached.eventsLength === allEvents.length) {
    return cached;
  }
  const built = buildCitationMediaIndex(allMedia, allEvents);
  byEvents.set(eventsKey, built);
  return built;
}

function mediaHasPerson(item: ResolvableCitationMedia, personId: string): boolean {
  if (item.person_id === personId) {
    return true;
  }
  return Boolean(item.person_ids?.includes(personId));
}

function pickPreferredMedia(
  candidates: NonEmptyReadonlyArray<ResolvableCitationMedia>,
  subjectPersonId?: string | null
): MediaItem {
  if (subjectPersonId) {
    const forSubject = candidates.find((item) => mediaHasPerson(item, subjectPersonId));
    if (forSubject) {
      return forSubject;
    }
  }
  return candidates[0];
}

/**
 * Resolve the best archival image or scan to display inside an inline citation preview card.
 */
export function resolveCitationMedia(
  sourceId: string,
  explicitMediaId?: string | null,
  allMedia: readonly ResolvableCitationMedia[] = [],
  subjectPersonId?: string | null,
  allEvents: readonly ResolvableCitationEvent[] = []
): MediaItem | null {
  if (allMedia.length === 0) {
    return null;
  }

  const index = getCitationMediaIndex(allMedia, allEvents);

  if (explicitMediaId) {
    const explicit = index.previewableById.get(explicitMediaId);
    if (explicit) {
      return explicit;
    }
  }

  const directMatches = index.previewableBySourceId.get(sourceId);
  if (directMatches) {
    return pickPreferredMedia(directMatches, subjectPersonId);
  }

  const matchingEvents = index.eventsBySourceId.get(sourceId);
  if (matchingEvents) {
    const chosen =
      (subjectPersonId
        ? matchingEvents.find((entry) =>
            entry.event.participants.some((pt) => pt.person_id === subjectPersonId)
          )
        : undefined) ?? matchingEvents[0];
    return pickPreferredMedia(chosen.media, subjectPersonId);
  }

  return null;
}

/**
 * Validate inline `[^src_id]` and `[^src_id|med_id]` tokens in narrative Markdown against known
 * archive sources (and optionally known media IDs).
 */
export function validateNarrativeCitations(
  narratives: readonly (Pick<Narrative, 'id'> & { body_md?: string })[],
  knownSourceIds: ReadonlySet<string>,
  knownMediaIds?: ReadonlySet<string> | null
): string[] {
  const errors: string[] = [];

  for (const narrative of narratives) {
    if (!narrative.body_md) {
      continue;
    }
    const extracted = extractNarrativeCitations(narrative.body_md);
    const reportedSources = new Set<string>();
    const reportedMedia = new Set<string>();

    for (const occ of extracted.occurrences) {
      if (!knownSourceIds.has(occ.sourceId) && !reportedSources.has(occ.sourceId)) {
        reportedSources.add(occ.sourceId);
        errors.push(`Narrative '${narrative.id}' cites unknown inline source_id '${occ.sourceId}'.`);
      }
      if (
        occ.mediaId &&
        knownMediaIds &&
        !knownMediaIds.has(occ.mediaId) &&
        !reportedMedia.has(occ.mediaId)
      ) {
        reportedMedia.add(occ.mediaId);
        errors.push(
          `Narrative '${narrative.id}' cites unknown inline media_id '${occ.mediaId}' for source '${occ.sourceId}'.`
        );
      }
    }
  }

  return errors;
}

/**
 * Pure, fail-closed podcast episode extraction from archive narratives and people.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - Designed to accept raw `people` and `narratives` collections (from `ArchiveRepository.loadActiveSnapshot()`)
 *   so that {@link resolveEffectiveLiving} and {@link compileLivingNamePattern} have complete visibility
 *   into living relatives' names before redaction.
 * - Strictly excludes every narrative whose `subject_person_id` or `person_ids` references a living person
 *   AND scrubs living relatives' names from titles, summaries, and descriptions in BOTH `public` and
 *   `private` modes.
 * - Safe to call on pre-filtered collections as well: living records remain excluded fail-closed.
 */

import { fastLocaleCompare } from '../fastCompare.js';
import { stripInlineMediaStripDirectives } from '../inlineMediaStrip.js';
import {
  collectLivingNames,
  compileLivingNamePattern,
  resolveEffectiveLiving,
  scrubLivingNames,
} from '../privacy/policy.js';
import type { PrivacyConfig } from '../schemas/config.js';
import type { Narrative, RawPerson } from '../schemas/entities.js';
import type { DocumentaryStory } from '../schemas/stories.js';

export const PODCAST_EPISODE_KINDS = ['biography', 'family_story', 'memoir', 'documentary'] as const;
export type PodcastEpisodeKind = (typeof PODCAST_EPISODE_KINDS)[number];

export interface PodcastAudioMeta {
  readonly file: string;
  readonly mediaKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationSeconds?: number | undefined;
  readonly label?: string | undefined;
}

export interface PodcastEpisode {
  readonly guid: string;
  readonly narrativeId: string;
  readonly narrativeSlug: string;
  readonly kind: PodcastEpisodeKind;
  readonly title: string;
  readonly description: string;
  readonly author: string | null;
  readonly canonicalPath: string;
  readonly mediaKey: string;
  readonly mimeType: string;
  readonly sizeBytes: number;
  readonly durationSeconds: number | null;
  readonly pubDateIso: string | null;
  readonly artworkUrl?: string | null | undefined;
  readonly artworkMediaKey?: string | null | undefined;
  readonly hasChapters?: boolean | undefined;
  readonly transcriptFormat?: 'vtt' | 'plain' | null | undefined;
}

export interface ExtractPodcastEpisodesInput {
  readonly people: readonly RawPerson[];
  readonly narratives: readonly Narrative[];
  /** Optional narrated documentary stories to index as `documentary` episodes. */
  readonly stories?: readonly DocumentaryStory[] | undefined;
  readonly privacy?: Partial<PrivacyConfig> | undefined;
  readonly referenceYear: number;
  /** Subset of episode kinds to include (defaults to all four). */
  readonly kinds?: readonly PodcastEpisodeKind[] | undefined;
}

const AUDIO_EXTENSION_TO_MIME: Readonly<Record<string, string>> = {
  mp3: 'audio/mpeg',
  m4a: 'audio/mp4',
  aac: 'audio/aac',
  ogg: 'audio/ogg',
  opus: 'audio/opus',
  wav: 'audio/wav',
  flac: 'audio/flac',
  webm: 'audio/webm',
};

const DEFAULT_AUDIO_MIME = 'audio/mpeg';
const MAX_DESCRIPTION_LENGTH = 1000;

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

function asNonNegativeFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function asNonNegativeSafeInt(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) {
    return value;
  }
  return undefined;
}

/**
 * Derives an audio MIME type from a file path extension, falling back to `audio/mpeg`.
 */
export function resolveAudioMimeTypeFromPath(filePath: string): string {
  const withoutQueryOrHash = (filePath.trim().split(/[?#]/, 1)[0] ?? '').trim();
  const lastSegment = withoutQueryOrHash.split('/').pop() ?? '';
  const match = /\.([a-zA-Z0-9]{2,5})$/.exec(lastSegment);
  if (!match) {
    return DEFAULT_AUDIO_MIME;
  }
  const ext = (match[1] ?? '').toLowerCase();
  return AUDIO_EXTENSION_TO_MIME[ext] ?? DEFAULT_AUDIO_MIME;
}

/**
 * Normalizes a narrative audio `file` reference (e.g. `/media/audio/bio.mp3`, `media/audio/bio.mp3`,
 * or `audio/bio.mp3`) into a safe relative media storage key, returning `null` for external URLs
 * or unsafe traversal paths.
 */
export function normalizePodcastMediaKey(rawFile: string): string | null {
  const trimmed = rawFile.trim();
  if (!trimmed) {
    return null;
  }
  const lower = trimmed.toLowerCase();
  if (lower.startsWith('http://') || lower.startsWith('https://') || lower.startsWith('data:')) {
    return null;
  }
  const withoutQueryOrHash = (trimmed.split(/[?#]/, 1)[0] ?? '').trim();
  let relative = withoutQueryOrHash;
  if (relative.startsWith('/media/')) {
    relative = relative.slice('/media/'.length);
  } else if (relative.startsWith('media/')) {
    relative = relative.slice('media/'.length);
  } else if (relative.startsWith('/')) {
    // Reject non-/media/ root paths such as /sources/...
    return null;
  }

  if (!relative || relative.includes('\\') || relative.includes('\0')) {
    return null;
  }
  const segments = relative.split('/');
  for (const segment of segments) {
    if (!segment || segment === '.' || segment === '..') {
      return null;
    }
  }
  return segments.join('/');
}

/**
 * Extracts validated audio metadata from `narrative.extensions.narrative_audio` or `narrative.extensions.audio`.
 * Returns `null` if the narrative has no valid local media audio attachment.
 */
export function readPodcastAudioMeta(narrative: Narrative | undefined): PodcastAudioMeta | null {
  if (!narrative?.extensions) {
    return null;
  }
  const extensions = narrative.extensions as {
    readonly narrative_audio?: unknown;
    readonly audio?: unknown;
  };
  const raw = extensions.narrative_audio ?? extensions.audio;
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    return null;
  }
  const record = raw as {
    readonly file?: unknown;
    readonly duration_seconds?: unknown;
    readonly size_bytes?: unknown;
    readonly mime_type?: unknown;
    readonly label?: unknown;
  };
  const file = asNonEmptyString(record.file);
  if (!file) {
    return null;
  }
  const mediaKey = normalizePodcastMediaKey(file);
  if (!mediaKey) {
    return null;
  }
  const explicitMime = asNonEmptyString(record.mime_type);
  const mimeType = explicitMime?.toLowerCase().startsWith('audio/')
    ? explicitMime.toLowerCase()
    : resolveAudioMimeTypeFromPath(mediaKey);
  const sizeBytes = asNonNegativeSafeInt(record.size_bytes) ?? 0;
  const durationSeconds = asNonNegativeFiniteNumber(record.duration_seconds);
  const label = asNonEmptyString(record.label);

  return {
    file,
    mediaKey,
    mimeType,
    sizeBytes,
    ...(durationSeconds !== undefined ? { durationSeconds } : {}),
    ...(label !== undefined ? { label } : {}),
  };
}

/**
 * Resolves a narrative's podcast episode category (`biography`, `family_story`, or `memoir`).
 * Returns `null` for `research_note` narratives, which are excluded from podcast feeds.
 */
export function resolvePodcastEpisodeKind(narrative: Narrative): PodcastEpisodeKind | null {
  if (narrative.kind === 'biography' || narrative.kind === 'family_story' || narrative.kind === 'memoir') {
    return narrative.kind;
  }
  if (narrative.kind === 'research_note') {
    return null;
  }
  if (narrative.subject_person_id) {
    return 'biography';
  }
  if (narrative.person_ids.length === 1) {
    return 'biography';
  }
  return 'family_story';
}

export function stripMarkdownToPlainText(md: string): string {
  return stripInlineMediaStripDirectives(md)
    .replaceAll(/```[\s\S]*?```/g, ' ')
    .replaceAll(/`([^`]+)`/g, '$1')
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/g, '$1')
    .replaceAll(/^#{1,6}\s+/gm, '')
    .replaceAll(/[*_~>-]+/g, ' ')
    .replaceAll(/\s+/g, ' ')
    .trim();
}

function buildEpisodeDescription(narrative: Narrative, livingPattern: RegExp | null): string {
  const rawText = narrative.summary?.trim()
    ? narrative.summary.trim()
    : stripMarkdownToPlainText(narrative.body_md);
  const scrubbed = livingPattern ? scrubLivingNames(rawText, livingPattern) : rawText;
  if (scrubbed.length <= MAX_DESCRIPTION_LENGTH) {
    return scrubbed;
  }
  return `${scrubbed.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
}

function parseSortableTimestamp(iso: string | undefined): number {
  if (!iso) {
    return 0;
  }
  const ms = Date.parse(iso);
  return Number.isFinite(ms) ? ms : 0;
}

export interface EligiblePodcastNarrative {
  readonly narrative: Narrative;
  readonly audioMeta: PodcastAudioMeta;
  readonly kind: PodcastEpisodeKind;
  readonly subjectPerson: RawPerson | undefined;
}

export interface EligiblePodcastDocumentary {
  readonly story: DocumentaryStory;
  readonly mediaKey: string;
  readonly subjectPerson: RawPerson | undefined;
}

export interface EligiblePodcastSources {
  readonly livingPattern: RegExp | null;
  readonly narratives: readonly EligiblePodcastNarrative[];
  readonly documentaries: readonly EligiblePodcastDocumentary[];
}

/**
 * Resolves privacy-safe, non-living narratives and documentaries along with the compiled
 * living-person name scrubber pattern. Shared by {@link extractPodcastEpisodes} and
 * {@link extractPodcastChaptersAndTranscripts}.
 */
export function resolveEligiblePodcastSources(input: ExtractPodcastEpisodesInput): EligiblePodcastSources {
  const activeKinds = new Set<PodcastEpisodeKind>(
    input.kinds && input.kinds.length > 0 ? input.kinds : PODCAST_EPISODE_KINDS
  );

  const peopleById = new Map<string, RawPerson>();
  const peopleBySlug = new Map<string, RawPerson>();
  const livingPersonIds = new Set<string>();
  const effectivePeople: Pick<RawPerson, 'is_living' | 'full_name' | 'alt_names'>[] = [];

  for (const person of input.people) {
    peopleById.set(person.id, person);
    peopleBySlug.set(person.slug, person);
    const isLiving =
      resolveEffectiveLiving(person, input.privacy, input.referenceYear) ||
      person.full_name.trim().toLowerCase() === 'living';
    if (isLiving) {
      livingPersonIds.add(person.id);
    }
    effectivePeople.push({
      is_living: isLiving,
      full_name: person.full_name,
      alt_names: person.alt_names,
    });
  }

  const livingNames = collectLivingNames(effectivePeople, { excludeDeceasedNamesakes: true });
  const livingPattern = compileLivingNamePattern(livingNames);

  const livingNarrativeIds = new Set<string>();
  const livingNarrativeSlugs = new Set<string>();
  for (const narrative of input.narratives) {
    const linksLiving =
      (narrative.subject_person_id && livingPersonIds.has(narrative.subject_person_id)) ||
      narrative.person_ids.some((pid) => livingPersonIds.has(pid));
    if (linksLiving) {
      livingNarrativeIds.add(narrative.id);
      livingNarrativeSlugs.add(narrative.slug);
    }
  }

  const eligibleNarratives: EligiblePodcastNarrative[] = [];
  for (const narrative of input.narratives) {
    const audioMeta = readPodcastAudioMeta(narrative);
    if (!audioMeta) {
      continue;
    }
    const kind = resolvePodcastEpisodeKind(narrative);
    if (!kind || !activeKinds.has(kind)) {
      continue;
    }
    if (livingNarrativeIds.has(narrative.id)) {
      continue;
    }
    const subjectPerson = narrative.subject_person_id
      ? peopleById.get(narrative.subject_person_id)
      : narrative.person_ids.length === 1 && narrative.person_ids[0]
        ? peopleById.get(narrative.person_ids[0])
        : undefined;
    eligibleNarratives.push({ narrative, audioMeta, kind, subjectPerson });
  }

  const eligibleDocumentaries: EligiblePodcastDocumentary[] = [];
  if (activeKinds.has('documentary') && input.stories && input.stories.length > 0) {
    for (const story of input.stories) {
      if (story.format !== 'documentary' || !story.audio?.asset) {
        continue;
      }
      const mediaKey = normalizePodcastMediaKey(story.audio.asset);
      if (!mediaKey) {
        continue;
      }
      if (livingNarrativeIds.has(story.id) || livingNarrativeSlugs.has(story.slug)) {
        continue;
      }
      const subjectPerson = peopleById.get(story.personId) ?? peopleBySlug.get(story.personId);
      const storyPersonNameMatchesLiving = Boolean(
        livingPattern &&
          story.personName &&
          scrubLivingNames(story.personName, livingPattern) !== story.personName
      );
      if (
        livingPersonIds.has(story.personId) ||
        (subjectPerson && livingPersonIds.has(subjectPerson.id)) ||
        story.personName?.trim().toLowerCase() === 'living' ||
        storyPersonNameMatchesLiving
      ) {
        continue;
      }
      eligibleDocumentaries.push({ story, mediaKey, subjectPerson });
    }
  }

  return {
    livingPattern,
    narratives: eligibleNarratives,
    documentaries: eligibleDocumentaries,
  };
}

/**
 * Extracts eligible, privacy-safe podcast episodes from archive narratives and people.
 *
 * @remarks
 * Always excludes narratives whose `subject_person_id` or `person_ids` references a living person
 * (classified via {@link resolveEffectiveLiving}) and scrubs living relatives' names from all
 * episode titles and descriptions in both `public` and `private` modes.
 */
export function extractPodcastEpisodes(input: ExtractPodcastEpisodesInput): PodcastEpisode[] {
  const { livingPattern, narratives, documentaries } = resolveEligiblePodcastSources(input);
  const episodes: PodcastEpisode[] = [];

  for (const { narrative, audioMeta, kind, subjectPerson } of narratives) {
    const rawTitle = narrative.title.trim();
    const title = livingPattern ? scrubLivingNames(rawTitle, livingPattern) : rawTitle;
    const description = buildEpisodeDescription(narrative, livingPattern);

    const canonicalPath = subjectPerson
      ? `/person/${encodeURIComponent(subjectPerson.slug)}`
      : `/stories/${encodeURIComponent(narrative.slug)}`;

    const artworkMediaKey = subjectPerson?.portrait_url
      ? normalizePodcastMediaKey(subjectPerson.portrait_url)
      : null;
    const plainBody = stripMarkdownToPlainText(narrative.body_md);
    const scrubbedBody = livingPattern ? scrubLivingNames(plainBody, livingPattern).trim() : plainBody;
    const transcriptFormat = scrubbedBody.length > 0 ? 'plain' : null;

    episodes.push({
      guid: `kinloom:podcast:${narrative.id}:${audioMeta.mediaKey}`,
      narrativeId: narrative.id,
      narrativeSlug: narrative.slug,
      kind,
      title,
      description,
      author: subjectPerson?.full_name.trim() || null,
      canonicalPath,
      mediaKey: audioMeta.mediaKey,
      mimeType: audioMeta.mimeType,
      sizeBytes: audioMeta.sizeBytes,
      durationSeconds: audioMeta.durationSeconds ?? null,
      pubDateIso: narrative.updated_at?.trim() || null,
      artworkMediaKey,
      hasChapters: false,
      transcriptFormat,
    });
  }

  for (const { story, mediaKey, subjectPerson } of documentaries) {
    const rawTitle = story.title.trim();
    const title = livingPattern ? scrubLivingNames(rawTitle, livingPattern) : rawTitle;
    const rawSummary = story.summary.trim();
    const scrubbedSummary = livingPattern ? scrubLivingNames(rawSummary, livingPattern) : rawSummary;
    const description =
      scrubbedSummary.length <= MAX_DESCRIPTION_LENGTH
        ? scrubbedSummary
        : `${scrubbedSummary.slice(0, MAX_DESCRIPTION_LENGTH - 1).trimEnd()}…`;
    const rawAuthor = subjectPerson?.full_name.trim() || story.author?.trim() || '';
    const author = rawAuthor
      ? (livingPattern ? scrubLivingNames(rawAuthor, livingPattern).trim() : rawAuthor) || null
      : null;
    const durationSeconds =
      typeof story.audio?.durationMs === 'number' &&
      Number.isFinite(story.audio.durationMs) &&
      story.audio.durationMs > 0
        ? Math.round(story.audio.durationMs / 1000)
        : null;

    let artworkMediaKey: string | null = null;
    for (const beat of story.beats) {
      if (beat.media?.asset) {
        const normalized = normalizePodcastMediaKey(beat.media.asset);
        if (normalized) {
          artworkMediaKey = normalized;
          break;
        }
      }
    }
    if (!artworkMediaKey && subjectPerson?.portrait_url) {
      artworkMediaKey = normalizePodcastMediaKey(subjectPerson.portrait_url);
    }

    const hasChapters = story.beats.length > 0;
    const hasVttTranscript = story.beats.some((beat) => {
      const trimmed = beat.narration.trim();
      if (!trimmed) {
        return false;
      }
      const scrubbed = livingPattern ? scrubLivingNames(trimmed, livingPattern).trim() : trimmed;
      return scrubbed.length > 0;
    });

    episodes.push({
      guid: `kinloom:podcast:story:${story.id}:${mediaKey}`,
      narrativeId: story.id,
      narrativeSlug: story.slug,
      kind: 'documentary',
      title,
      description,
      author,
      canonicalPath: `/stories/${encodeURIComponent(story.slug)}`,
      mediaKey,
      mimeType: resolveAudioMimeTypeFromPath(mediaKey),
      sizeBytes: 0,
      durationSeconds,
      pubDateIso: story.publishedAt?.trim() || null,
      artworkMediaKey,
      hasChapters,
      transcriptFormat: hasVttTranscript ? 'vtt' : null,
    });
  }

  episodes.sort((a, b) => {
    const timeDiff =
      parseSortableTimestamp(b.pubDateIso ?? undefined) - parseSortableTimestamp(a.pubDateIso ?? undefined);
    if (timeDiff !== 0) {
      return timeDiff;
    }
    return fastLocaleCompare(a.narrativeId, b.narrativeId);
  });

  return episodes;
}

/**
 * Pure Podcasting 2.0 JSON Chapters v1.2.0 (`application/json+chapters`), documentary WebVTT
 * (`text/vtt`), and narrative plain-text (`text/plain`) transcript builders with fail-closed
 * living-person privacy scrubbing.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered contract):
 * - {@link extractPodcastChaptersAndTranscripts} accepts raw `people`, `narratives`, and
 *   `stories` collections so {@link resolveEffectiveLiving} and {@link compileLivingNamePattern}
 *   have complete visibility into living relatives' names before redaction.
 * - Excludes every narrative or documentary linked to a living person fail-closed and scrubs
 *   living relatives' names from every chapter title, WebVTT cue, and plain-text transcript in
 *   both `public` and `private` modes.
 * - Cached chapter records store only token-independent `imgMediaKey` references; caller tokens
 *   are injected per request by {@link serializePodcastChaptersJson}.
 */

import { scrubLivingNames } from '../privacy/policy.js';
import type { Narrative } from '../schemas/entities.js';
import type { DocumentaryStory } from '../schemas/stories.js';
import {
  type ExtractPodcastEpisodesInput,
  normalizePodcastMediaKey,
  resolveEligiblePodcastSources,
  stripMarkdownToPlainText,
} from './extractEpisodes.js';
import { buildPodcastEpisodeArtworkUrl } from './serializeRss.js';

export const PODCAST_CHAPTERS_SPEC_VERSION = '1.2.0' as const;

export interface PodcastChapterRecord {
  readonly startTime: number;
  readonly title: string;
  readonly imgMediaKey?: string | null | undefined;
}

export interface PodcastChapterJson {
  readonly startTime: number;
  readonly title: string;
  readonly img?: string | undefined;
}

export interface PodcastChaptersDocument {
  readonly version: typeof PODCAST_CHAPTERS_SPEC_VERSION;
  readonly chapters: readonly PodcastChapterJson[];
}

export interface PodcastTranscriptRecord {
  readonly format: 'vtt' | 'plain';
  readonly content: string;
}

export interface PodcastChaptersAndTranscriptsResult {
  readonly chaptersByEpisodeId: ReadonlyMap<string, readonly PodcastChapterRecord[]>;
  readonly transcriptsByEpisodeId: ReadonlyMap<string, PodcastTranscriptRecord>;
}

/**
 * Formats a millisecond offset as a WebVTT timestamp (`HH:MM:SS.mmm`).
 */
export function formatWebVttTimestamp(ms: number): string {
  const totalMs = Number.isFinite(ms) ? Math.max(0, Math.round(ms)) : 0;
  const hours = Math.floor(totalMs / 3_600_000);
  const minutes = Math.floor((totalMs % 3_600_000) / 60_000);
  const seconds = Math.floor((totalMs % 60_000) / 1000);
  const millis = totalMs % 1000;
  const pad2 = (n: number): string => String(n).padStart(2, '0');
  const pad3 = (n: number): string => String(n).padStart(3, '0');
  return `${pad2(hours)}:${pad2(minutes)}:${pad2(seconds)}.${pad3(millis)}`;
}

function sanitizeWebVttCueText(raw: string): string {
  return raw
    .replaceAll('\r\n', '\n')
    .replaceAll('\r', '\n')
    .replaceAll('-->', '->')
    .replaceAll(/\n{2,}/g, '\n')
    .trim();
}

/**
 * Builds token-independent chapter records from a documentary story's timestamped beats,
 * scrubbing living relatives' names from chapter titles.
 */
export function buildDocumentaryChapterRecords(
  story: DocumentaryStory,
  livingPattern: RegExp | null
): PodcastChapterRecord[] {
  const sortedBeats = [...story.beats].sort((a, b) => a.startMs - b.startMs);
  const chapters: PodcastChapterRecord[] = [];
  for (const beat of sortedBeats) {
    const startTime = Number.isFinite(beat.startMs) && beat.startMs >= 0 ? beat.startMs / 1000 : 0;
    const rawTitle = beat.title.trim();
    const scrubbedTitle = (livingPattern ? scrubLivingNames(rawTitle, livingPattern) : rawTitle).trim();
    const title = scrubbedTitle || `Chapter ${chapters.length + 1}`;
    const imgMediaKey = beat.media?.asset ? normalizePodcastMediaKey(beat.media.asset) : null;
    chapters.push({
      startTime,
      title,
      ...(imgMediaKey ? { imgMediaKey } : {}),
    });
  }
  return chapters;
}

/**
 * Serializes token-independent {@link PodcastChapterRecord} entries into a Podcasting 2.0
 * JSON Chapters v1.2.0 document, injecting caller-specific `siteOrigin` and `token` into `img` URLs.
 */
export function serializePodcastChaptersJson(
  chapters: readonly PodcastChapterRecord[],
  options: {
    readonly siteOrigin: string;
    readonly token?: string | null | undefined;
    readonly buildEpisodeArtworkUrl?:
      | ((params: {
          readonly siteOrigin: string;
          readonly mediaKey: string;
          readonly token?: string | null | undefined;
        }) => string)
      | undefined;
  }
): PodcastChaptersDocument {
  const artworkUrlBuilder = options.buildEpisodeArtworkUrl ?? buildPodcastEpisodeArtworkUrl;
  return {
    version: PODCAST_CHAPTERS_SPEC_VERSION,
    chapters: chapters.map((chapter): PodcastChapterJson => {
      const img = chapter.imgMediaKey
        ? artworkUrlBuilder({
            siteOrigin: options.siteOrigin,
            mediaKey: chapter.imgMediaKey,
            token: options.token,
          })
        : undefined;
      return {
        startTime: chapter.startTime,
        title: chapter.title,
        ...(img ? { img } : {}),
      };
    }),
  };
}

/**
 * Builds a WebVTT (`text/vtt`) transcript from a documentary story's timestamped beats,
 * scrubbing living relatives' names from narration cues. Returns `null` when no non-empty cues exist.
 */
export function buildDocumentaryWebVtt(story: DocumentaryStory, livingPattern: RegExp | null): string | null {
  const sortedBeats = [...story.beats].sort((a, b) => a.startMs - b.startMs);
  const cues: string[] = [];

  for (const beat of sortedBeats) {
    const rawNarration = beat.narration.trim();
    if (!rawNarration) {
      continue;
    }
    const scrubbed = livingPattern ? scrubLivingNames(rawNarration, livingPattern) : rawNarration;
    const cueText = sanitizeWebVttCueText(scrubbed);
    if (!cueText) {
      continue;
    }
    const safeStartMs = Number.isFinite(beat.startMs) ? Math.max(0, beat.startMs) : 0;
    const safeDurationMs = Number.isFinite(beat.durationMs) ? Math.max(0, beat.durationMs) : 0;
    const start = formatWebVttTimestamp(safeStartMs);
    const end = formatWebVttTimestamp(safeStartMs + safeDurationMs);
    cues.push(`${start} --> ${end}\n${cueText}`);
  }

  if (cues.length === 0) {
    return null;
  }
  return `WEBVTT\n\n${cues.join('\n\n')}\n`;
}

/**
 * Builds a plain-text (`text/plain`) transcript from a narrative's `body_md`,
 * scrubbing living relatives' names. Returns `null` when the resulting text is empty.
 */
export function buildNarrativePlainTextTranscript(
  narrative: Narrative,
  livingPattern: RegExp | null
): string | null {
  const plain = stripMarkdownToPlainText(narrative.body_md);
  if (!plain) {
    return null;
  }
  const scrubbed = (livingPattern ? scrubLivingNames(plain, livingPattern) : plain).trim();
  return scrubbed.length > 0 ? scrubbed : null;
}

/**
 * Extracts privacy-safe, token-independent chapter records and transcripts keyed by episode ID
 * (`narrative.id` or `story.id`) using the same fail-closed living-person exclusion rules as
 * {@link extractPodcastEpisodes}.
 */
export function extractPodcastChaptersAndTranscripts(
  input: ExtractPodcastEpisodesInput
): PodcastChaptersAndTranscriptsResult {
  const { livingPattern, narratives, documentaries } = resolveEligiblePodcastSources(input);

  const chaptersByEpisodeId = new Map<string, readonly PodcastChapterRecord[]>();
  const transcriptsByEpisodeId = new Map<string, PodcastTranscriptRecord>();

  for (const { narrative } of narratives) {
    const transcript = buildNarrativePlainTextTranscript(narrative, livingPattern);
    if (transcript) {
      transcriptsByEpisodeId.set(narrative.id, {
        format: 'plain',
        content: transcript,
      });
    }
  }

  for (const { story } of documentaries) {
    const chapters = buildDocumentaryChapterRecords(story, livingPattern);
    if (chapters.length > 0) {
      chaptersByEpisodeId.set(story.id, chapters);
    }
    const vtt = buildDocumentaryWebVtt(story, livingPattern);
    if (vtt) {
      transcriptsByEpisodeId.set(story.id, {
        format: 'vtt',
        content: vtt,
      });
    }
  }

  return {
    chaptersByEpisodeId,
    transcriptsByEpisodeId,
  };
}

import type {
  DocumentaryStory,
  MapStory,
  ScrollStory,
  SpecialtyStory,
  StoryWordTimestamp,
} from '@kinloom/core';
import {
  type FieldErrorMap,
  getFirstFieldError,
  type MutableFieldErrorMap,
} from '../../lib/formValidation.js';

export const STORY_PLAYBACK_RATES = [1, 1.25, 1.5] as const;
export type StoryPlaybackRate = (typeof STORY_PLAYBACK_RATES)[number];

/**
 * Strict half-open `[startMs, endMs)` active word cue resolver so adjacent word cues
 * never double-highlight or linger after `endMs` (while still supporting zero-length point cues).
 */
export function resolveHalfOpenWordIndex(
  words: readonly StoryWordTimestamp[] | undefined,
  timeMs: number
): number {
  if (!words || words.length === 0) {
    return -1;
  }
  for (const [index, cue] of words.entries()) {
    if (cue.endMs <= cue.startMs) {
      if (timeMs === cue.startMs) {
        return index;
      }
      continue;
    }
    if (timeMs >= cue.startMs && timeMs < cue.endMs) {
      return index;
    }
  }
  return -1;
}

/**
 * Splits long-form story prose on blank lines so multi-paragraph beats render
 * as clean `<p>` blocks with single paragraph spacing and zero first-line indent.
 */
const BANNED_ALT_LEAD_IN_RE = /^(?:this\s+is\s+)?(?:an?\s+)?(?:image|photo|picture)\s+of\s+/i;

/**
 * Normalizes story media `alt` text to Cooper Hewitt and JSTOR standards:
 * strips banned "Image of..." / "Photo of..." lead-ins, avoids ALL-CAPS strings,
 * and returns an empty string when the alt text duplicates the adjacent visible caption.
 */
export function formatStoryMediaAlt(rawAlt: string, visibleCaption?: string): string {
  const trimmed = rawAlt.trim();
  if (!trimmed) {
    return '';
  }
  const stripped = trimmed.replace(BANNED_ALT_LEAD_IN_RE, '').trim();
  if (!stripped) {
    return '';
  }
  let normalized = stripped;
  const lettersOnly = normalized.replace(/[^A-Za-z]/g, '');
  if (
    lettersOnly.length > 3 &&
    normalized === normalized.toUpperCase() &&
    normalized !== normalized.toLowerCase()
  ) {
    normalized = normalized.charAt(0).toUpperCase() + normalized.slice(1).toLowerCase();
  } else if (stripped !== trimmed) {
    normalized = normalized.charAt(0).toUpperCase() + normalized.slice(1);
  }
  if (visibleCaption) {
    const cleanAlt = normalized.replace(/\.$/, '').trim().toLowerCase();
    const cleanCaption = visibleCaption.trim().replace(/\.$/, '').trim().toLowerCase();
    if (cleanAlt === cleanCaption) {
      return '';
    }
  }
  return normalized;
}

export function splitStoryProseParagraphs(raw: string): readonly string[] {
  const parts = raw
    .split(/\n\s*\n+/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0);
  return parts.length > 0 ? parts : raw.trim() ? [raw.trim()] : [];
}

export interface StoryBeatDraft {
  readonly id: string;
  readonly title: string;
  readonly prose: string;
  readonly caption: string;
  readonly pullQuote: string;
}

export interface StoryEditorDraft {
  readonly title: string;
  readonly summary: string;
  readonly beats: readonly StoryBeatDraft[];
}

export function storyToEditorDraft(story: SpecialtyStory): StoryEditorDraft {
  if (story.format === 'documentary') {
    return {
      title: story.title,
      summary: story.summary,
      beats: story.beats.map((beat) => ({
        id: beat.id,
        title: beat.title,
        prose: beat.narration,
        caption: beat.caption,
        pullQuote: '',
      })),
    };
  }
  if (story.format === 'scroll') {
    return {
      title: story.title,
      summary: story.summary,
      beats: story.beats.map((beat) => ({
        id: beat.id,
        title: beat.title,
        prose: beat.body,
        caption: beat.caption,
        pullQuote: beat.pullQuote ?? '',
      })),
    };
  }
  return {
    title: story.title,
    summary: story.summary,
    beats: story.beats.map((stop) => ({
      id: stop.id,
      title: stop.title,
      prose: stop.narrative,
      caption: stop.caption,
      pullQuote: '',
    })),
  };
}

export function isStoryDraftDirty(current: StoryEditorDraft, baseline: StoryEditorDraft): boolean {
  if (current.title !== baseline.title || current.summary !== baseline.summary) {
    return true;
  }
  if (current.beats.length !== baseline.beats.length) {
    return true;
  }
  for (let i = 0; i < current.beats.length; i += 1) {
    const a = current.beats[i];
    const b = baseline.beats[i];
    if (
      !a ||
      !b ||
      a.title !== b.title ||
      a.prose !== b.prose ||
      a.caption !== b.caption ||
      a.pullQuote !== b.pullQuote
    ) {
      return true;
    }
  }
  return false;
}

export type StoryDraftFieldKey = 'title' | 'summary' | `beat.${number}.title` | `beat.${number}.prose`;

export function storyBeatTitleFieldKey(index: number): `beat.${number}.title` {
  return `beat.${index}.title`;
}

export function storyBeatProseFieldKey(index: number): `beat.${number}.prose` {
  return `beat.${index}.prose`;
}

export function formatStoryUnitCount(format: SpecialtyStory['format'], count: number): string {
  const [singular, plural] =
    format === 'map'
      ? (['stop', 'stops'] as const)
      : format === 'scroll'
        ? (['chapter', 'chapters'] as const)
        : (['beat', 'beats'] as const);
  return `${count}\u00A0${count === 1 ? singular : plural}`;
}

export function validateStoryEditorDraftFields(
  draft: StoryEditorDraft,
  storyFormat?: SpecialtyStory['format']
): FieldErrorMap<StoryDraftFieldKey> {
  const errors: MutableFieldErrorMap<StoryDraftFieldKey> = {};
  const unit = storyFormat === 'map' ? 'stop' : 'chapter';
  if (draft.title.trim().length < 2) {
    errors.title = 'Enter a story title of at least 2 characters.';
  }
  if (draft.summary.trim().length < 2) {
    errors.summary = 'Enter a short editorial summary for the story.';
  }
  for (let i = 0; i < draft.beats.length; i += 1) {
    const beat = draft.beats[i];
    if (!beat) continue;
    if (beat.title.trim().length === 0) {
      errors[storyBeatTitleFieldKey(i)] = `Enter a heading for ${unit} ${i + 1}.`;
    }
    if (beat.prose.trim().length === 0) {
      errors[storyBeatProseFieldKey(i)] = `Enter narrative prose for ${unit} ${i + 1}.`;
    }
  }
  return errors;
}

export function validateStoryEditorDraft(
  draft: StoryEditorDraft,
  storyFormat?: SpecialtyStory['format']
): string | null {
  return getFirstFieldError(validateStoryEditorDraftFields(draft, storyFormat));
}

export function applyStoryEditorDraft(story: SpecialtyStory, draft: StoryEditorDraft): SpecialtyStory {
  const byId = new Map(draft.beats.map((beat) => [beat.id, beat]));
  if (story.format === 'documentary') {
    const updated: DocumentaryStory = {
      ...story,
      title: draft.title.trim(),
      summary: draft.summary.trim(),
      beats: story.beats.map((beat) => {
        const edited = byId.get(beat.id);
        if (!edited) return beat;
        return {
          ...beat,
          title: edited.title.trim(),
          narration: edited.prose.trim(),
          caption: edited.caption.trim(),
        };
      }),
    };
    return updated;
  }
  if (story.format === 'scroll') {
    const updated: ScrollStory = {
      ...story,
      title: draft.title.trim(),
      summary: draft.summary.trim(),
      beats: story.beats.map((beat) => {
        const edited = byId.get(beat.id);
        if (!edited) return beat;
        const trimmedQuote = edited.pullQuote.trim();
        const nextBeat = {
          ...beat,
          title: edited.title.trim(),
          body: edited.prose.trim(),
          caption: edited.caption.trim(),
          ...(trimmedQuote ? { pullQuote: trimmedQuote } : {}),
        };
        if (!trimmedQuote && 'pullQuote' in nextBeat) {
          const { pullQuote: _removed, ...withoutQuote } = nextBeat;
          return withoutQuote;
        }
        return nextBeat;
      }),
    };
    return updated;
  }
  const updated: MapStory = {
    ...story,
    title: draft.title.trim(),
    summary: draft.summary.trim(),
    beats: story.beats.map((stop) => {
      const edited = byId.get(stop.id);
      if (!edited) return stop;
      return {
        ...stop,
        title: edited.title.trim(),
        narrative: edited.prose.trim(),
        caption: edited.caption.trim(),
      };
    }),
  };
  return updated;
}

const DRAFT_STORAGE_PREFIX = 'kinloom:story-draft:';
export const STORY_DRAFT_CHANGE_EVENT = 'kinloom:story-draft-change';

function notifyStoryDraftChanged(): void {
  if (
    typeof window !== 'undefined' &&
    typeof window.dispatchEvent === 'function' &&
    typeof Event === 'function'
  ) {
    window.dispatchEvent(new Event(STORY_DRAFT_CHANGE_EVENT));
  }
}

export function isStoryDraftStorageKey(key: string | null): boolean {
  return key === null || key.startsWith(DRAFT_STORAGE_PREFIX);
}

export function loadStoredStoryDraft(slug: string): StoryEditorDraft | null {
  if (typeof window === 'undefined') {
    return null;
  }
  try {
    const raw = window.sessionStorage.getItem(`${DRAFT_STORAGE_PREFIX}${slug}`);
    if (!raw) return null;
    const parsed: unknown = JSON.parse(raw);
    if (
      typeof parsed === 'object' &&
      parsed !== null &&
      typeof Reflect.get(parsed, 'title') === 'string' &&
      typeof Reflect.get(parsed, 'summary') === 'string' &&
      Array.isArray(Reflect.get(parsed, 'beats'))
    ) {
      return parsed as StoryEditorDraft;
    }
    return null;
  } catch {
    return null;
  }
}

export function saveStoredStoryDraft(slug: string, draft: StoryEditorDraft): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.sessionStorage.setItem(`${DRAFT_STORAGE_PREFIX}${slug}`, JSON.stringify(draft));
    notifyStoryDraftChanged();
  } catch {
    // Ignore storage quota errors in private browsing
  }
}

export function clearStoredStoryDraft(slug: string): void {
  if (typeof window === 'undefined') {
    return;
  }
  try {
    window.sessionStorage.removeItem(`${DRAFT_STORAGE_PREFIX}${slug}`);
    notifyStoryDraftChanged();
  } catch {
    // Ignore storage errors
  }
}

export function hasStoredStoryDraft(slug: string): boolean {
  return loadStoredStoryDraft(slug) !== null;
}

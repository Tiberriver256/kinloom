import {
  type ArchiveBundle,
  compileLivingNamePattern,
  type KinloomSiteConfig,
  type Narrative,
  type Person,
  resolveEffectiveLiving,
  scrubLivingNames,
} from '@kinloom/core';
import { initialsOf, resolveAssetUrl } from '../../components/Atoms.js';
import {
  type AudioShareOutcome,
  buildNarrativeAudioShareUrl,
  buildPodcastShowcaseUrl,
  shareOrCopyLink,
} from '../../components/shareHelpers.js';
import type {
  ActiveNarrativeAudioTrack,
  NarrativeAudioKind,
  NarrativeAudioTrackMeta,
} from '../../context/NarrativeAudioContext.js';

const MAX_AUDIO_DEEP_LINK_SECONDS = 86_400;

export type { AudioShareOutcome };
export { buildNarrativeAudioShareUrl, buildPodcastShowcaseUrl, shareOrCopyLink };

export interface ParsedAudioDeepLink {
  readonly audio: string;
  readonly timeSeconds: number;
}

function asPositiveFiniteNumber(value: unknown): number | undefined {
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0) {
    return value;
  }
  return undefined;
}

function asNonEmptyString(value: unknown): string | undefined {
  if (typeof value === 'string' && value.trim().length > 0) {
    return value.trim();
  }
  return undefined;
}

/**
 * Resolves the display narrative kind for audio narration controls from explicit `narrative.kind`,
 * falling back to `subject_person_id` / single-person biography heuristics when `kind` is omitted.
 */
export function resolveNarrativeAudioKind(
  narrative: Narrative,
  person: Person | undefined
): NarrativeAudioKind {
  if (
    narrative.kind === 'biography' ||
    narrative.kind === 'family_story' ||
    narrative.kind === 'research_note' ||
    narrative.kind === 'memoir'
  ) {
    return narrative.kind;
  }
  if (person && narrative.subject_person_id === person.id) {
    return 'biography';
  }
  if (
    person &&
    narrative.subject_person_id === undefined &&
    narrative.person_ids.length === 1 &&
    narrative.person_ids[0] === person.id
  ) {
    return 'biography';
  }
  return 'family_story';
}

/**
 * Extracts validated `narrative_audio` metadata from `narrative.extensions`.
 * Returns `null` if the narrative has no attached narration audio.
 */
export function readNarrativeAudioMeta(narrative: Narrative | undefined): NarrativeAudioTrackMeta | null {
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
    readonly editor_notes_start_seconds?: unknown;
    readonly label?: unknown;
    readonly story_voice?: unknown;
    readonly notes_voice?: unknown;
  };
  const file = asNonEmptyString(record.file);
  if (!file) {
    return null;
  }
  const durationSeconds = asPositiveFiniteNumber(record.duration_seconds);
  const notesStart = asPositiveFiniteNumber(record.editor_notes_start_seconds);
  const label = asNonEmptyString(record.label);
  return {
    file,
    duration_seconds: durationSeconds,
    editor_notes_start_seconds:
      notesStart !== undefined && (durationSeconds === undefined || notesStart < durationSeconds)
        ? notesStart
        : undefined,
    story_voice: asNonEmptyString(record.story_voice),
    notes_voice: asNonEmptyString(record.notes_voice),
    ...(label !== undefined ? { label } : {}),
  };
}

export function isNarrativePersonLiving(
  person: Person | undefined,
  privacy?: Partial<KinloomSiteConfig['privacy']> | undefined
): boolean {
  if (!person) {
    return false;
  }
  if (person.is_living || person.full_name.trim().toLowerCase() === 'living') {
    return true;
  }
  const referenceYear = privacy?.referenceYear ?? new Date().getUTCFullYear();
  return resolveEffectiveLiving(person, privacy, referenceYear);
}

/**
 * Parses `?audio=<narrativeSlugOrId>&t=<seconds>` from a URL search string.
 * Returns `null` if `audio` is missing or blank. Invalid or negative `t` values clamp safely to `0`.
 */
export function parseNarrativeAudioDeepLink(search: string): ParsedAudioDeepLink | null {
  if (!search) {
    return null;
  }
  const params = new URLSearchParams(search);
  const audio = params.get('audio')?.trim();
  if (!audio) {
    return null;
  }
  const rawTime = params.get('t')?.trim();
  let timeSeconds = 0;
  if (rawTime) {
    const parsed = Number(rawTime);
    if (Number.isFinite(parsed) && parsed > 0) {
      timeSeconds = Math.min(Math.floor(parsed), MAX_AUDIO_DEEP_LINK_SECONDS);
    }
  }
  return { audio, timeSeconds };
}

/**
 * Resolves a non-living narrated audio track from an archive bundle by narrative slug or id.
 *
 * Living-person privacy state: evaluates `resolveEffectiveLiving` on the subject person and every
 * person referenced in `narrative.person_ids`, returning `null` (fail-closed) if any linked person
 * is missing, redacted, or living, if `narrative.kind === 'research_note'`, and scrubs living names
 * from `narrative.title`.
 */
export function resolveNarrativeAudioTrackFromBundle(params: {
  readonly bundle: ArchiveBundle | null | undefined;
  readonly siteConfig?: KinloomSiteConfig | undefined;
  readonly baseUrl: string;
  readonly audioParam: string;
  readonly defaultStoryVoice?: string | undefined;
  readonly defaultNotesVoice?: string | undefined;
}): ActiveNarrativeAudioTrack | null {
  const { bundle, siteConfig, baseUrl, audioParam } = params;
  const target = audioParam.trim();
  if (!bundle || !target) {
    return null;
  }

  const narrative = (bundle.narratives ?? []).find((item) => item.slug === target || item.id === target);
  if (!narrative || narrative.kind === 'research_note') {
    return null;
  }

  const meta = readNarrativeAudioMeta(narrative);
  if (!meta) {
    return null;
  }

  const privacy = siteConfig?.privacy;
  const peopleById = new Map(bundle.people.map((person) => [person.id, person]));

  const subjectPersonId =
    narrative.subject_person_id ?? (narrative.person_ids.length === 1 ? narrative.person_ids[0] : undefined);
  const subjectPerson = subjectPersonId ? peopleById.get(subjectPersonId) : undefined;
  // Fail closed when a referenced subject person is missing or redacted from the bundle.
  if (subjectPersonId && !subjectPerson) {
    return null;
  }
  if (subjectPerson && isNarrativePersonLiving(subjectPerson, privacy)) {
    return null;
  }
  for (const personId of narrative.person_ids) {
    const linked = peopleById.get(personId);
    if (!linked || isNarrativePersonLiving(linked, privacy)) {
      return null;
    }
  }

  const livingNames = bundle.people
    .filter((person) => isNarrativePersonLiving(person, privacy))
    .map((person) => person.full_name)
    .filter((name) => name.trim().length > 0 && name.trim().toLowerCase() !== 'living');
  const livingPattern = livingNames.length > 0 ? compileLivingNamePattern(livingNames) : null;
  const scrubbedTitle = livingPattern
    ? scrubLivingNames(narrative.title, livingPattern).trim()
    : narrative.title;
  if (!scrubbedTitle) {
    return null;
  }

  const rawPortrait = subjectPerson ? (subjectPerson.thumb_url ?? subjectPerson.portrait_url ?? null) : null;
  const isVerifiedDeceasedPerson = Boolean(subjectPerson && !isNarrativePersonLiving(subjectPerson, privacy));

  return {
    narrativeId: narrative.id,
    narrativeSlug: narrative.slug,
    narrativeTitle: scrubbedTitle,
    narrativeKind: resolveNarrativeAudioKind(narrative, subjectPerson),
    customLabel: meta.label ?? null,
    personName: subjectPerson?.full_name ?? null,
    personSlug: subjectPerson?.slug ?? null,
    personInitials: subjectPerson ? initialsOf(subjectPerson.full_name) : '♫',
    src: resolveAssetUrl(meta.file, baseUrl),
    duration: meta.duration_seconds ?? null,
    editorNotesStart: meta.editor_notes_start_seconds ?? null,
    storyVoice: meta.story_voice ?? params.defaultStoryVoice ?? 'Charon',
    notesVoice: meta.notes_voice ?? params.defaultNotesVoice ?? 'Kore',
    artworkUrl: isVerifiedDeceasedPerson && rawPortrait ? resolveAssetUrl(rawPortrait, baseUrl) : null,
    isLivingSubject: subjectPerson ? !isVerifiedDeceasedPerson : undefined,
  };
}

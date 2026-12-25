import { edtfYear } from '../edtf.js';
import { fastLocaleCompare } from '../fastCompare.js';
import type { PrivacyConfig } from '../schemas/config.js';
import type { ArchiveEvent, BuildMode, MediaItem, Person, RawEvent, RawPerson } from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import { safeParseEntityPayload } from '../schemas/revisions.js';
import { mayMatchPattern, registerPatternPrefilter } from './prefilter.js';

/**
 * Default age threshold in years for the living-person privacy heuristic.
 *
 * @remarks
 * A person without a recorded death or burial whose birth year is greater than
 * `referenceYear - DEFAULT_LIVING_CUTOFF_YEARS` is treated as living.
 */
export const DEFAULT_LIVING_CUTOFF_YEARS = 101;

/**
 * Inputs evaluated by {@link isPersonLivingPublic} to classify living-person privacy status.
 */
export interface LivingStatusInput {
  explicitLiving?: boolean | undefined;
  hasDeathOrBurial: boolean;
  birthYear: number | null;
  earliestEventYear: number | null;
  referenceYear: number;
  livingCutoffYears?: number | undefined;
}

export interface RedactOptions {
  privacy?: Partial<PrivacyConfig> | undefined;
  referenceYear?: number | undefined;
  clone?: boolean | undefined;
  /**
   * Optional pre-resolved effective living status. When provided, skips re-evaluating
   * {@link resolveEffectiveLiving} for this person.
   */
  isLiving?: boolean | undefined;
}

export interface FilterMediaPrivacyOptions {
  cloneInputs?: boolean | undefined;
  stripLivingPortraits?: boolean | undefined;
}

/**
 * Error thrown by {@link assertMediaAllowedForPrivacy} when a media item links to a living person.
 */
export class PrivacyViolationError extends Error {
  readonly code: 'LIVING_MEDIA_FORBIDDEN' | 'PRIVACY_VIOLATION';
  readonly blockedPersonIds: readonly string[];

  constructor(
    message: string,
    options: {
      code?: 'LIVING_MEDIA_FORBIDDEN' | 'PRIVACY_VIOLATION' | undefined;
      blockedPersonIds?: readonly string[] | undefined;
    } = {}
  ) {
    super(message);
    this.name = 'PrivacyViolationError';
    this.code = options.code ?? 'LIVING_MEDIA_FORBIDDEN';
    this.blockedPersonIds = options.blockedPersonIds ?? [];
  }
}

export type MediaPrivacyCheckResult =
  { ok: true } | { ok: false; code: 'LIVING_MEDIA_FORBIDDEN'; message: string; blockedPersonIds: string[] };

/**
 * Evaluates the deterministic living-person privacy heuristic for a person record.
 *
 * @remarks
 * Conservatively returns `true` when both birth and death evidence are absent so undated
 * records cannot leak living relatives in public builds or exports.
 *
 * @param params - Explicit living flag, death/burial flag, birth/event years, and `referenceYear`.
 * @returns `true` if the person must be treated as living under the privacy policy.
 */
export function isPersonLivingPublic(params: LivingStatusInput): boolean {
  const {
    explicitLiving,
    hasDeathOrBurial,
    birthYear,
    earliestEventYear,
    referenceYear,
    livingCutoffYears = DEFAULT_LIVING_CUTOFF_YEARS,
  } = params;
  if (explicitLiving) {
    return true;
  }
  if (hasDeathOrBurial) {
    return false;
  }
  const cutoff = referenceYear - livingCutoffYears;
  if (birthYear !== null) {
    return birthYear > cutoff;
  }
  if (earliestEventYear !== null) {
    return earliestEventYear > cutoff;
  }
  return true;
}

/**
 * Resolves effective living status from `is_living`, `death_edtf`, and the birth-year cutoff.
 *
 * @remarks
 * Pure and deterministic: throws a `RangeError` if a birth-year cutoff must be evaluated
 * without an explicit `referenceYear` or `privacy.referenceYear`.
 *
 * @param person - Minimal person slice containing `is_living`, `birth_edtf`, and `death_edtf`.
 * @param privacy - Optional partial {@link PrivacyConfig} overrides.
 * @param referenceYear - Explicit calendar year used for age-cutoff comparison.
 * @returns `true` when the person is effectively living and subject to privacy redaction.
 * @throws {RangeError} When `birth_edtf` yields a year and no reference year is supplied.
 */
export function resolveEffectiveLiving(
  person: Pick<RawPerson, 'is_living' | 'birth_edtf' | 'death_edtf'>,
  privacy?: Partial<PrivacyConfig>,
  referenceYear?: number
): boolean {
  if (person.is_living) {
    return true;
  }
  if (person.death_edtf && person.death_edtf.trim().length > 0) {
    return false;
  }
  const birthYear = edtfYear(person.birth_edtf);
  if (birthYear !== null) {
    const resolvedReferenceYear = referenceYear ?? privacy?.referenceYear;
    if (resolvedReferenceYear === undefined) {
      throw new RangeError(
        'resolveEffectiveLiving requires an explicit referenceYear or privacy.referenceYear when evaluating birth-year cutoffs.'
      );
    }
    return isPersonLivingPublic({
      explicitLiving: false,
      hasDeathOrBurial: false,
      birthYear,
      earliestEventYear: null,
      referenceYear: resolvedReferenceYear,
      livingCutoffYears: privacy?.livingCutoffYears ?? DEFAULT_LIVING_CUTOFF_YEARS,
    });
  }
  return false;
}

export interface CollectLivingNamesOptions {
  /**
   * When `true`, exclude any living name that matches (case-insensitively) a deceased
   * person's `full_name` or `alt_names` in `people`.
   */
  excludeDeceasedNamesakes?: boolean | undefined;
}

/**
 * Collects unique non-placeholder full and alternate names for living people, longest first.
 *
 * @param people - Person records to scan for living names.
 * @param options - Optional filtering controls (e.g. `excludeDeceasedNamesakes`).
 * @returns Deduplicated array of living-person name strings ordered longest-first for regex scrubbing.
 */
export function collectLivingNames(
  people: readonly Pick<RawPerson, 'is_living' | 'full_name' | 'alt_names'>[],
  options?: CollectLivingNamesOptions
): string[] {
  let deceasedNamesLower: Set<string> | null = null;
  if (options?.excludeDeceasedNamesakes) {
    deceasedNamesLower = new Set<string>();
    for (const p of people) {
      if (p.is_living) {
        continue;
      }
      const full = p.full_name.trim();
      if (full) {
        deceasedNamesLower.add(full.toLowerCase());
      }
      for (const alt of p.alt_names) {
        const trimmed = alt.trim();
        if (trimmed) {
          deceasedNamesLower.add(trimmed.toLowerCase());
        }
      }
    }
  }
  const names = new Set<string>();
  for (const p of people) {
    if (!p.is_living) {
      continue;
    }
    const full = p.full_name.trim();
    const fullLower = full.toLowerCase();
    if (full && fullLower !== 'living' && !deceasedNamesLower?.has(fullLower)) {
      names.add(full);
    }
    for (const alt of p.alt_names) {
      const trimmed = alt.trim();
      const trimmedLower = trimmed.toLowerCase();
      if (trimmed && trimmedLower !== 'living' && !deceasedNamesLower?.has(trimmedLower)) {
        names.add(trimmed);
      }
    }
  }
  return [...names].toSorted((a, b) => b.length - a.length || fastLocaleCompare(a, b));
}

export function escapeLivingNameRegExp(value: string): string {
  return value.replaceAll(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * Compiles a Unicode word-boundary regular expression matching any collected living-person name.
 *
 * @param livingNames - Deduplicated names from {@link collectLivingNames}.
 * @returns Compiled global Unicode `RegExp`, or `null` when `livingNames` is empty.
 */
export function compileLivingNamePattern(livingNames: readonly string[]): RegExp | null {
  if (livingNames.length === 0) {
    return null;
  }
  const body = livingNames.map((name) => escapeLivingNameRegExp(name)).join('|');
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}_])(?:${body})(?![\\p{L}\\p{N}_])`, 'gu');
  registerPatternPrefilter(pattern, livingNames, false);
  return pattern;
}

/**
 * Replaces occurrences of living-person names in prose with `'Living'`.
 *
 * @param text - Input text (title, summary, or narrative body).
 * @param pattern - Pattern returned by {@link compileLivingNamePattern}, or `null`.
 * @returns Scrubbed string with living names replaced by `'Living'`.
 */
export function scrubLivingNames(text: string, pattern: RegExp | null): string {
  if (!text || !pattern || !mayMatchPattern(pattern, text)) {
    return text;
  }
  return text.replaceAll(pattern, 'Living');
}

function clonePersonFast<T extends RawPerson>(p: T): T {
  const copy: RawPerson = {
    ...p,
    alt_names: [...p.alt_names],
    ...(p.pronunciation !== undefined
      ? { pronunciation: p.pronunciation ? structuredClone(p.pronunciation) : null }
      : {}),
    ...(p.extensions !== undefined ? { extensions: structuredClone(p.extensions) } : {}),
  };
  return copy as T;
}

function applyRawLivingRedactionFields(
  target: RawPerson,
  mode: BuildMode,
  options?: RedactOptions
): { birthYear: number | null; stripPortraits: boolean } {
  target.is_living = true;

  if (mode === 'public') {
    target.full_name = 'Living';
    target.given_name = 'Living';
    target.surname = '';
    target.alt_names = [];
    target.birth_edtf = '';
    target.death_edtf = '';
    target.portrait_url = null;
    if ('pronunciation' in target) {
      delete target.pronunciation;
    }
    if ('thumb_url' in target) {
      target.thumb_url = null;
    }
    return { birthYear: null, stripPortraits: true };
  }

  const showBirthDate = options?.privacy?.privateModeShowsBirthDate ?? false;
  const showBirthYear = options?.privacy?.privateModeShowsBirthYear ?? true;
  const stripPortraits = options?.privacy?.stripLivingPortraits ?? true;
  const birthYear = showBirthDate || showBirthYear ? edtfYear(target.birth_edtf) : null;
  if (!showBirthDate) {
    target.birth_edtf = birthYear !== null ? String(birthYear) : '';
  }
  if (stripPortraits) {
    target.portrait_url = null;
    if ('pronunciation' in target) {
      delete target.pronunciation;
    }
    if ('thumb_url' in target) {
      target.thumb_url = null;
    }
  }
  return { birthYear, stripPortraits };
}

export function isCompiledPerson(person: RawPerson | Person): person is Person {
  return 'birth_year' in person && 'death_year' in person && 'media_count' in person;
}

export function redactSingleRawPerson(
  person: RawPerson,
  mode: BuildMode,
  options?: RedactOptions
): RawPerson {
  const copy = options?.clone === false ? person : clonePersonFast(person);
  const isLiving =
    options?.isLiving !== undefined
      ? options.isLiving
      : resolveEffectiveLiving(copy, options?.privacy, options?.referenceYear);
  if (!isLiving) {
    return copy;
  }
  applyRawLivingRedactionFields(copy, mode, options);
  return copy;
}

export function redactCompiledPerson(person: Person, mode: BuildMode, options?: RedactOptions): Person {
  const copy = options?.clone === false ? person : clonePersonFast(person);
  const isLiving =
    options?.isLiving !== undefined
      ? options.isLiving
      : resolveEffectiveLiving(copy, options?.privacy, options?.referenceYear);
  if (!isLiving) {
    return copy;
  }
  const { birthYear, stripPortraits } = applyRawLivingRedactionFields(copy, mode, options);
  if (mode === 'public') {
    copy.birth_year = null;
    copy.death_year = null;
    copy.media_count = 0;
    return copy;
  }
  copy.birth_year = birthYear;
  if (stripPortraits) {
    copy.media_count = 0;
  }
  return copy;
}

/**
 * Redacts a single raw or compiled person record according to the target {@link BuildMode}.
 *
 * @remarks
 * In `'public'` mode, living people have their name replaced with `'Living'`, dates and
 * alternate names cleared, and portrait/pronunciation fields stripped. In `'private'` mode,
 * exact birth dates collapse to year-only (unless disabled) and portraits are stripped by default.
 *
 * @param person - Raw or compiled person record.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional privacy config, `referenceYear`, and `clone` control.
 * @returns Redacted person record (cloned by default).
 */
export function redactSinglePerson(person: Person, mode: BuildMode, options?: RedactOptions): Person;
export function redactSinglePerson(person: RawPerson, mode: BuildMode, options?: RedactOptions): RawPerson;
export function redactSinglePerson(
  person: RawPerson | Person,
  mode: BuildMode,
  options?: RedactOptions
): RawPerson | Person {
  if (isCompiledPerson(person)) {
    return redactCompiledPerson(person, mode, options);
  }
  return redactSingleRawPerson(person, mode, options);
}

/**
 * Sanitizes a person record before persistence by applying `'private'`-mode living-person rules.
 *
 * @param person - Raw or compiled person record to sanitize before writing to storage.
 * @param privacyConfig - Optional partial {@link PrivacyConfig}.
 * @param referenceYear - Explicit calendar year used when evaluating birth-year cutoffs.
 * @returns Cloned and sanitized person record safe to persist.
 */
export function sanitizePersonForWrite(
  person: Person,
  privacyConfig?: Partial<PrivacyConfig>,
  referenceYear?: number
): Person;
export function sanitizePersonForWrite(
  person: RawPerson,
  privacyConfig?: Partial<PrivacyConfig>,
  referenceYear?: number
): RawPerson;
export function sanitizePersonForWrite(
  person: RawPerson | Person,
  privacyConfig?: Partial<PrivacyConfig>,
  referenceYear?: number
): RawPerson | Person {
  const opts: RedactOptions = { privacy: privacyConfig, referenceYear };
  if (isCompiledPerson(person)) {
    return redactCompiledPerson(person, 'private', opts);
  }
  return redactSingleRawPerson(person, 'private', opts);
}

function isCompiledEvent(event: RawEvent | ArchiveEvent): event is ArchiveEvent {
  return 'place_ancestors' in event;
}

export function redactLivingEventSources(sources: RawEvent['sources'], stripScans: boolean): void {
  for (const src of sources) {
    delete src.citation_detail;
    delete src.claimed_date;
    delete src.scan_title;
    if (stripScans) {
      delete src.scan_url;
    }
  }
}

function applyLivingEventWriteRedaction(target: RawEvent, privacyConfig?: Partial<PrivacyConfig>): void {
  const showBirthYear = privacyConfig?.privateModeShowsBirthYear ?? true;
  const stripPortraits = privacyConfig?.stripLivingPortraits ?? true;
  const yr = showBirthYear ? edtfYear(target.edtf_date) : null;
  target.edtf_date = yr !== null ? String(yr) : '';
  target.place_id = null;
  target.summary = 'Living relative record (location and exact date omitted).';
  if (stripPortraits) {
    target.photo_url = undefined;
    delete target.photo_placeholder_caption;
  }
  redactLivingEventSources(target.sources, stripPortraits);
}

export function sanitizeRawEventForWrite(
  event: RawEvent,
  livingPersonIds: ReadonlySet<string>,
  privacyConfig?: Partial<PrivacyConfig>
): RawEvent {
  const hasLivingParticipant = event.participants.some((pt) => livingPersonIds.has(pt.person_id));
  if (!hasLivingParticipant) {
    return {
      ...event,
      participants: event.participants.map((pt) => ({ ...pt })),
      sources: event.sources.map((s) => ({ ...s })),
    };
  }
  const copy = structuredClone(event);
  applyLivingEventWriteRedaction(copy, privacyConfig);
  return copy;
}

export function sanitizeCompiledEventForWrite(
  event: ArchiveEvent,
  livingPersonIds: ReadonlySet<string>,
  privacyConfig?: Partial<PrivacyConfig>
): ArchiveEvent {
  const hasLivingParticipant = event.participants.some((pt) => livingPersonIds.has(pt.person_id));
  if (!hasLivingParticipant) {
    return {
      ...event,
      participants: event.participants.map((pt) => ({ ...pt })),
      sources: event.sources.map((s) => ({ ...s })),
    };
  }
  const copy = structuredClone(event);
  applyLivingEventWriteRedaction(copy, privacyConfig);
  copy.place_ancestors = [];
  return copy;
}

/**
 * Sanitizes an event record before persistence when any participant is in `livingPersonIds`.
 *
 * @remarks
 * Strips `place_id`, `photo_url`, exact month/day precision, and free-text `summary` for
 * events referencing living participants so raw storage never holds unredacted living PII.
 *
 * @param event - Raw or compiled event record.
 * @param livingPersonIds - Set of effective living person IDs.
 * @param privacyConfig - Optional partial {@link PrivacyConfig}.
 * @returns Cloned and sanitized event record.
 */
export function sanitizeEventForWrite(
  event: ArchiveEvent,
  livingPersonIds: ReadonlySet<string>,
  privacyConfig?: Partial<PrivacyConfig>
): ArchiveEvent;
export function sanitizeEventForWrite(
  event: RawEvent,
  livingPersonIds: ReadonlySet<string>,
  privacyConfig?: Partial<PrivacyConfig>
): RawEvent;
export function sanitizeEventForWrite(
  event: RawEvent | ArchiveEvent,
  livingPersonIds: ReadonlySet<string>,
  privacyConfig?: Partial<PrivacyConfig>
): RawEvent | ArchiveEvent {
  if (isCompiledEvent(event)) {
    return sanitizeCompiledEventForWrite(event, livingPersonIds, privacyConfig);
  }
  return sanitizeRawEventForWrite(event, livingPersonIds, privacyConfig);
}

/**
 * Checks whether a media record violates living-person media restrictions.
 *
 * @param media - Media item slice with `id`, `person_id`, `person_ids`, and `event_id`.
 * @param livingPersonIds - Set of effective living person IDs.
 * @param eventsById - Optional event lookup map used to inspect `media.event_id` participants.
 * @returns `{ ok: true }` when permitted, or a structured failure listing `blockedPersonIds`.
 */
export function validateMediaForPrivacy(
  media: Pick<MediaItem, 'id' | 'person_id' | 'person_ids' | 'event_id'>,
  livingPersonIds: ReadonlySet<string>,
  eventsById?: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>
): MediaPrivacyCheckResult {
  const blocked = new Set<string>();
  for (const pid of getMediaPersonIds(media)) {
    if (livingPersonIds.has(pid)) {
      blocked.add(pid);
    }
  }
  if (media.event_id && eventsById) {
    const ev = eventsById.get(media.event_id);
    if (ev) {
      for (const pt of ev.participants) {
        if (livingPersonIds.has(pt.person_id)) {
          blocked.add(pt.person_id);
        }
      }
    }
  }
  if (blocked.size > 0) {
    const blockedPersonIds = [...blocked].toSorted();
    return {
      ok: false,
      code: 'LIVING_MEDIA_FORBIDDEN',
      message: `Media ${media.id} cannot be linked to living person(s): ${blockedPersonIds.join(', ')}`,
      blockedPersonIds,
    };
  }
  return { ok: true };
}

/**
 * Normalizes a local media or source reference path into a canonical leading-slash URL
 * (`/media/<key>` or `/sources/<key>`) so relative keys (`media/<key>`, `./media/<key>`,
 * bare `<key>`, `sources/<key>`) and query-string variants match consistently during
 * living-person privacy checks.
 *
 * Returns `null` for non-strings, empty strings, or external URI schemes (`https:`, `data:`, etc.).
 */
export function normalizeMediaReferencePath(raw: unknown): string | null {
  if (typeof raw !== 'string') {
    return null;
  }
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    return null;
  }
  const withoutQuery = trimmed.split(/[?#]/, 1)[0] ?? '';
  const cleaned = withoutQuery.replace(/^(?:\.\/)+/, '').replace(/^\/+/, '');
  if (cleaned.length === 0 || /^[a-z][a-z0-9+.-]*:/i.test(cleaned)) {
    return null;
  }
  if (cleaned.startsWith('media/')) {
    return cleaned.length > 'media/'.length ? `/${cleaned}` : null;
  }
  if (cleaned.startsWith('sources/')) {
    return cleaned.length > 'sources/'.length ? `/${cleaned}` : null;
  }
  return `/media/${cleaned}`;
}

export function extractRawEventMediaUrls(payload: Record<string, unknown>): string[] {
  const urls = new Set<string>();
  const photoUrl = normalizeMediaReferencePath(payload['photo_url']);
  if (photoUrl !== null) {
    urls.add(photoUrl);
  }
  const sourceUrl = normalizeMediaReferencePath(payload['source_url']);
  if (sourceUrl !== null) {
    urls.add(sourceUrl);
  }
  const rawSources = payload['sources'];
  if (Array.isArray(rawSources)) {
    for (const sourceEntry of rawSources) {
      if (typeof sourceEntry !== 'object' || sourceEntry === null || Array.isArray(sourceEntry)) {
        continue;
      }
      const scanUrl = normalizeMediaReferencePath((sourceEntry as Record<string, unknown>)['scan_url']);
      if (scanUrl !== null) {
        urls.add(scanUrl);
      }
    }
  }
  return [...urls];
}

/**
 * Inspects a raw (unfiltered) `event` payload and returns all normalized local media/source URLs
 * (`photo_url`, `source_url`, and `sources[].scan_url`) that must be blocked for living-person privacy.
 *
 * Returns an empty array when `livingPersonIds` is empty, when the payload contains no local media
 * or source URLs, or when a schema-valid event has no participant in `livingPersonIds`.
 * Fails closed on malformed or schema-invalid `event` payloads by returning every normalized
 * `photo_url`, `source_url`, and `sources[].scan_url` string present on the raw object.
 *
 * @param rawPayload - Raw (unfiltered) event entity payload from storage or revision history.
 * @param livingPersonIds - Set of effective living person IDs.
 * @returns Deduplicated canonical `/media/...` and `/sources/...` paths to block.
 */
export function collectLivingEventMediaUrls(
  rawPayload: unknown,
  livingPersonIds: ReadonlySet<string>
): string[] {
  if (
    livingPersonIds.size === 0 ||
    typeof rawPayload !== 'object' ||
    rawPayload === null ||
    Array.isArray(rawPayload)
  ) {
    return [];
  }

  const candidateUrls = extractRawEventMediaUrls(rawPayload as Record<string, unknown>);
  if (candidateUrls.length === 0) {
    return [];
  }

  const parsed = safeParseEntityPayload('event', rawPayload);
  if (!parsed.success) {
    return candidateUrls;
  }

  for (const participant of parsed.data.participants) {
    if (livingPersonIds.has(participant.person_id)) {
      return candidateUrls;
    }
  }
  return [];
}

/**
 * Extracts deduplicated canonical `/media/...` and `/sources/...` paths from a raw `place`
 * payload (`photo_url` and `sources[].scan_url`).
 */
export function extractRawPlaceMediaUrls(payload: Record<string, unknown>): string[] {
  const urls = new Set<string>();
  const photoUrl = normalizeMediaReferencePath(payload['photo_url']);
  if (photoUrl !== null) {
    urls.add(photoUrl);
  }
  const rawSources = payload['sources'];
  if (Array.isArray(rawSources)) {
    for (const sourceEntry of rawSources) {
      if (typeof sourceEntry !== 'object' || sourceEntry === null || Array.isArray(sourceEntry)) {
        continue;
      }
      const scanUrl = normalizeMediaReferencePath((sourceEntry as Record<string, unknown>)['scan_url']);
      if (scanUrl !== null) {
        urls.add(scanUrl);
      }
    }
  }
  return [...urls];
}

export interface LivingOnlyPlacePersonRef {
  readonly id: string;
  readonly primary_place_id?: string | null | undefined;
  readonly isDeleted?: boolean | undefined;
}

export interface LivingOnlyPlaceEventRef {
  readonly place_id?: string | null | undefined;
  readonly alternate_places?: readonly { readonly place_id?: string | null | undefined }[] | undefined;
  readonly participants?: readonly { readonly person_id: string }[] | undefined;
  readonly isDeleted?: boolean | undefined;
}

export interface LivingOnlyPlaceResidenceSpanRef {
  readonly person_id: string;
  readonly place_id?: string | null | undefined;
  readonly isDeleted?: boolean | undefined;
}

export interface LivingOnlyPlaceNarrativeRef {
  readonly subject_person_id?: string | null | undefined;
  readonly person_ids?: readonly string[] | undefined;
  readonly place_ids?: readonly string[] | undefined;
  readonly living_redacted?: boolean | undefined;
  readonly isDeleted?: boolean | undefined;
}

export interface LivingOnlyPlaceIdsInput {
  readonly livingPersonIds: ReadonlySet<string>;
  readonly places?:
    | readonly { readonly id: string; readonly parent_id?: string | null | undefined }[]
    | undefined;
  readonly people?: readonly LivingOnlyPlacePersonRef[] | undefined;
  readonly events?: readonly LivingOnlyPlaceEventRef[] | undefined;
  readonly residenceSpans?: readonly LivingOnlyPlaceResidenceSpanRef[] | undefined;
  readonly narratives?: readonly LivingOnlyPlaceNarrativeRef[] | undefined;
}

/**
 * Determines which place IDs are living-only: referenced by at least one living person's
 * `primary_place_id`, living-participant event (`place_id` or `alternate_places[].place_id`),
 * living residence span, or living narrative (`place_ids`), and NOT referenced (directly or as
 * an ancestor via `parent_id`) by any active non-living person, event, residence span, or narrative.
 *
 * Standalone gazetteer places (zero living references) and historical/shared places are NOT
 * included in the returned set.
 */
export function collectLivingOnlyPlaceIds(input: LivingOnlyPlaceIdsInput): Set<string> {
  const { livingPersonIds, places, people, events, residenceSpans, narratives } = input;
  if (livingPersonIds.size === 0) {
    return new Set<string>();
  }

  const placeParentById = new Map<string, string | null>();
  if (places) {
    for (const place of places) {
      placeParentById.set(place.id, place.parent_id ?? null);
    }
  }

  const livingReferencedPlaceIds = new Set<string>();
  const retainedPlaceIds = new Set<string>();

  const markRetainedWithAncestors = (placeId: string | null | undefined): void => {
    let cur = typeof placeId === 'string' && placeId.length > 0 ? placeId : null;
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      retainedPlaceIds.add(cur);
      cur = placeParentById.get(cur) ?? null;
    }
  };

  const recordPlaceRef = (
    placeId: string | null | undefined,
    touchesLiving: boolean,
    isDeleted: boolean | undefined
  ): void => {
    if (typeof placeId !== 'string' || placeId.length === 0) {
      return;
    }
    if (touchesLiving) {
      livingReferencedPlaceIds.add(placeId);
    } else if (!isDeleted) {
      markRetainedWithAncestors(placeId);
    }
  };

  if (people) {
    for (const person of people) {
      if (person.primary_place_id) {
        recordPlaceRef(person.primary_place_id, livingPersonIds.has(person.id), person.isDeleted);
      }
    }
  }

  if (events) {
    for (const ev of events) {
      const touchesLiving = (ev.participants ?? []).some((p) => livingPersonIds.has(p.person_id));
      recordPlaceRef(ev.place_id, touchesLiving, ev.isDeleted);
      if (ev.alternate_places) {
        for (const alt of ev.alternate_places) {
          recordPlaceRef(alt.place_id, touchesLiving, ev.isDeleted);
        }
      }
    }
  }

  if (residenceSpans) {
    for (const span of residenceSpans) {
      recordPlaceRef(span.place_id, livingPersonIds.has(span.person_id), span.isDeleted);
    }
  }

  if (narratives) {
    for (const narrative of narratives) {
      const touchesLiving =
        Boolean(narrative.living_redacted) ||
        Boolean(narrative.subject_person_id && livingPersonIds.has(narrative.subject_person_id)) ||
        (narrative.person_ids ?? []).some((pid) => livingPersonIds.has(pid));
      for (const placeId of narrative.place_ids ?? []) {
        recordPlaceRef(placeId, touchesLiving, narrative.isDeleted);
      }
    }
  }

  const livingOnly = new Set<string>();
  for (const placeId of livingReferencedPlaceIds) {
    if (!retainedPlaceIds.has(placeId)) {
      livingOnly.add(placeId);
    }
  }
  return livingOnly;
}

/**
 * Inspects a raw (unfiltered) `place` payload and returns all normalized local media/source URLs
 * (`photo_url` and `sources[].scan_url`) that must be blocked for living-person privacy.
 *
 * Fails closed on malformed or schema-invalid `place` payloads by returning every normalized
 * `photo_url` and `sources[].scan_url` present on the raw object.
 */
export function collectLivingPlaceMediaUrls(
  rawPayload: unknown,
  livingOnlyPlaceIds: ReadonlySet<string>,
  fallbackPlaceId?: string
): string[] {
  if (typeof rawPayload !== 'object' || rawPayload === null || Array.isArray(rawPayload)) {
    return [];
  }

  const candidateUrls = extractRawPlaceMediaUrls(rawPayload as Record<string, unknown>);
  if (candidateUrls.length === 0) {
    return [];
  }

  const parsed = safeParseEntityPayload('place', rawPayload);
  if (!parsed.success) {
    return candidateUrls;
  }

  if (
    livingOnlyPlaceIds.has(parsed.data.id) ||
    (fallbackPlaceId !== undefined && livingOnlyPlaceIds.has(fallbackPlaceId))
  ) {
    return candidateUrls;
  }
  return [];
}

/**
 * Asserts that a media record does not reference any living person directly or via an event.
 *
 * @param media - Media item slice to validate.
 * @param livingPersonIds - Set of effective living person IDs.
 * @param eventsById - Optional event lookup map used to inspect `media.event_id` participants.
 * @throws {PrivacyViolationError} When any linked person or event participant is living.
 */
export function assertMediaAllowedForPrivacy(
  media: Pick<MediaItem, 'id' | 'person_id' | 'person_ids' | 'event_id'>,
  livingPersonIds: ReadonlySet<string>,
  eventsById?: ReadonlyMap<string, Pick<RawEvent, 'id' | 'participants'>>
): void {
  const result = validateMediaForPrivacy(media, livingPersonIds, eventsById);
  if (!result.ok) {
    throw new PrivacyViolationError(result.message, {
      code: result.code,
      blockedPersonIds: result.blockedPersonIds,
    });
  }
}

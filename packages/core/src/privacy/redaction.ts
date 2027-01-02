import { edtfYear } from '../edtf.js';
import type { PrivacyConfig } from '../schemas/config.js';
import type {
  ArchiveEvent,
  BuildMode,
  MediaCalloutBbox,
  MediaItem,
  Narrative,
  Person,
  RawEvent,
  RawPerson,
  ResidenceSpan,
  SourceRecord,
} from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import {
  buildCompiledPrivacyContext,
  type CompiledPrivacyContext,
  getInternalPrivacyFastMatchers,
  type InternalPrivacyFastMatchers,
} from './context.js';
import {
  type FilterMediaPrivacyOptions,
  isCompiledPerson,
  type RedactOptions,
  redactCompiledPerson,
  redactLivingEventSources,
  redactSingleRawPerson,
  scrubLivingNames,
  stripLivingResearchExtensions,
  UNICODE_LIVING_BOUNDARY_PREFIX,
} from './policy.js';
import {
  mayMatchPattern,
  tryCollectAsciiMatchesWithPrefilter,
  tryCollectAsciiMatchesWithPrefilterObj,
  tryScrubAsciiWithPrefilterObj,
  type WordTokenPrefilter,
} from './prefilter.js';

export interface ApplyPrivacyFilterOptions {
  privacy?: Partial<PrivacyConfig> | undefined;
  referenceYear?: number | undefined;
  cloneInputs?: boolean | undefined;
  sources?: readonly SourceRecord[] | undefined;
  /**
   * Optional pre-classified {@link CompiledPrivacyContext} (e.g. from `compileArchive`).
   * When supplied, skips re-evaluating `resolveEffectiveLiving` and recompiling living-name patterns.
   */
  privacyContext?: CompiledPrivacyContext | undefined;
}

function cloneNarrativeFast(n: Narrative): Narrative {
  const out = { id: n.id, slug: n.slug } as Narrative;
  if (n.kind !== undefined) {
    out.kind = n.kind;
  }
  if (n.subject_person_id !== undefined) {
    out.subject_person_id = n.subject_person_id;
  }
  out.title = n.title;
  if (n.summary !== undefined) {
    out.summary = n.summary;
  }
  out.body_md = n.body_md;
  if (n.date_edtf !== undefined) {
    out.date_edtf = n.date_edtf;
  }
  out.person_ids = n.person_ids.slice();
  out.place_ids = n.place_ids.slice();
  out.event_ids = n.event_ids.slice();
  out.source_ids = n.source_ids.slice();
  if (n.updated_at !== undefined) {
    out.updated_at = n.updated_at;
  }
  if (n.has_primary_source !== undefined) {
    out.has_primary_source = n.has_primary_source;
  }
  if (n.living_redacted !== undefined) {
    out.living_redacted = n.living_redacted;
  }
  if (n.extensions !== undefined) {
    out.extensions = structuredClone(n.extensions);
  }
  return out;
}

function scrubEventSourcesLivingNames(sources: RawEvent['sources'], livingPattern: RegExp | null): void {
  if (!livingPattern) {
    return;
  }
  for (const src of sources) {
    if (src.citation_detail) {
      src.citation_detail = scrubLivingNames(src.citation_detail, livingPattern);
    }
    if (src.scan_title) {
      src.scan_title = scrubLivingNames(src.scan_title, livingPattern);
    }
  }
}

function cloneEventFast<T extends RawEvent | ArchiveEvent>(ev: T): T {
  const pts = ev.participants;
  const participants = new Array(pts.length);
  for (let i = 0; i < pts.length; i += 1) {
    const pt = pts[i];
    if (pt) {
      participants[i] = { ...pt };
    }
  }
  const srcs = ev.sources;
  const sources = new Array(srcs.length);
  for (let i = 0; i < srcs.length; i += 1) {
    const sr = srcs[i];
    if (sr) {
      sources[i] = { ...sr };
    }
  }
  const copy = {
    ...ev,
    participants,
    sources,
  } as T;
  if ('place_ancestors' in ev && Array.isArray(ev.place_ancestors)) {
    (copy as ArchiveEvent).place_ancestors = ev.place_ancestors.slice();
  }
  if (ev.alternate_dates !== undefined) {
    copy.alternate_dates = ev.alternate_dates.map((a) => ({ ...a }));
  }
  if (ev.alternate_places !== undefined) {
    copy.alternate_places = ev.alternate_places.map((a) => ({ ...a }));
  }
  if (ev.fact_conflicts !== undefined) {
    copy.fact_conflicts = ev.fact_conflicts.map((a) => ({ ...a }));
  }
  if (ev.weather_metrics !== undefined) {
    copy.weather_metrics = { ...ev.weather_metrics };
  }
  if (ev.extensions !== undefined) {
    copy.extensions = structuredClone(ev.extensions);
  }
  return copy;
}

/**
 * Redacts a single compiled event for living-person privacy in `'public'` or `'private'` mode.
 *
 * @remarks
 * In `'public'` mode, events whose participants are all living are dropped (`null`);
 * mixed living/deceased events have living names scrubbed from titles and conflict notes,
 * summaries replaced, `place_id`, `photo_url`, `photo_placeholder_caption`, and source
 * citation details/claimed dates/scans cleared. In `'private'` mode, living-participant
 * events collapse dates to year-only and clear `place_id`, `summary`, and source citation
 * details/claimed dates/scan titles (plus `scan_url` when `stripLivingPortraits` is enabled).
 *
 * @param event - Compiled {@link ArchiveEvent} to evaluate.
 * @param livingIds - Set of effective living person IDs.
 * @param livingPattern - Pattern from {@link compileLivingNamePattern} for `'public'` scrubbing.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional privacy config and cloning controls.
 * @returns Redacted event, or `null` when dropped in `'public'` mode.
 */
export function redactSingleEvent(
  event: ArchiveEvent,
  livingIds: ReadonlySet<string>,
  livingPattern: RegExp | null,
  mode: BuildMode,
  options?: RedactOptions
): ArchiveEvent | null {
  let hasAnyParticipant = false;
  let hasLivingParticipant = false;
  let allParticipantsLiving = true;
  for (const pt of event.participants) {
    hasAnyParticipant = true;
    if (livingIds.has(pt.person_id)) {
      hasLivingParticipant = true;
    } else {
      allParticipantsLiving = false;
    }
  }

  if (mode === 'public' && hasAnyParticipant && allParticipantsLiving) {
    return null;
  }

  if (!hasLivingParticipant) {
    const copy = options?.clone === false ? event : cloneEventFast(event);
    if (mode === 'public') {
      if (livingPattern) {
        if (copy.title) {
          copy.title = scrubLivingNames(copy.title, livingPattern);
        }
        if (copy.summary) {
          copy.summary = scrubLivingNames(copy.summary, livingPattern);
        }
      }
      scrubEventSourcesLivingNames(copy.sources, livingPattern);
    }
    return copy;
  }

  const copy = options?.clone === false ? event : cloneEventFast(event);

  if (mode === 'public') {
    if (copy.title) {
      copy.title = scrubLivingNames(copy.title, livingPattern);
    }
    copy.summary = 'Shared family milestone (details redacted for living participants).';
    copy.place_id = null;
    copy.photo_url = undefined;
    delete copy.photo_placeholder_caption;
    redactLivingEventSources(copy.sources, true);
    if (copy.alternate_dates) {
      for (const alt of copy.alternate_dates) {
        if (alt.note) {
          alt.note = scrubLivingNames(alt.note, livingPattern);
        }
      }
    }
    if (copy.alternate_places) {
      for (const alt of copy.alternate_places) {
        if (alt.note) {
          alt.note = scrubLivingNames(alt.note, livingPattern);
        }
      }
    }
    if (copy.fact_conflicts) {
      for (const alt of copy.fact_conflicts) {
        if (alt.note) {
          alt.note = scrubLivingNames(alt.note, livingPattern);
        }
      }
    }
    if (copy.extensions !== undefined) {
      const cleaned = stripLivingResearchExtensions(copy.extensions);
      if (cleaned === undefined) {
        delete copy.extensions;
      } else {
        copy.extensions = cleaned;
      }
    }
    return copy;
  }

  const showBirthYear = options?.privacy?.privateModeShowsBirthYear ?? true;
  const stripPortraits = options?.privacy?.stripLivingPortraits ?? true;
  const yr = showBirthYear ? edtfYear(copy.edtf_date) : null;
  copy.edtf_date = yr !== null ? String(yr) : '';
  copy.place_id = null;
  copy.summary = 'Living relative record (location and exact date omitted).';
  if (stripPortraits) {
    copy.photo_url = undefined;
    delete copy.photo_placeholder_caption;
  }
  redactLivingEventSources(copy.sources, stripPortraits);
  return copy;
}

/**
 * Output of {@link applyPrivacyFilter} containing redacted collections and prose review flags.
 */
export interface PrivacyFilterResult<TPerson extends RawPerson> {
  people: TPerson[];
  events: ArchiveEvent[];
  residenceSpans: ResidenceSpan[];
  sources?: SourceRecord[] | undefined;
  reviewFlags: string[];
}

function collectReviewFlagsForField(
  eventId: string,
  title: string,
  fieldText: string,
  fieldLabel: 'event title' | 'summary prose',
  pattern: RegExp,
  reviewFlags: string[]
): boolean {
  if (!fieldText) {
    return false;
  }
  const hasLeadingBoundaryGroup = pattern.source.startsWith(UNICODE_LIVING_BOUNDARY_PREFIX);
  if (hasLeadingBoundaryGroup) {
    const fastMatches = tryCollectAsciiMatchesWithPrefilter(pattern, fieldText);
    if (fastMatches !== null) {
      if (fastMatches.length === 0) {
        return false;
      }
      if (fastMatches.length === 1) {
        const only = fastMatches[0];
        if (only) {
          reviewFlags.push(`[${eventId}] '${title}' mentions living person '${only}' in ${fieldLabel}.`);
          return true;
        }
        return false;
      }
      const seen = new Set<string>();
      let matched = false;
      for (let i = 0; i < fastMatches.length; i += 1) {
        const lname = fastMatches[i];
        if (lname) {
          matched = true;
          if (!seen.has(lname)) {
            seen.add(lname);
            reviewFlags.push(`[${eventId}] '${title}' mentions living person '${lname}' in ${fieldLabel}.`);
          }
        }
      }
      return matched;
    }
  }
  if (!mayMatchPattern(pattern, fieldText)) {
    return false;
  }
  let matched = false;
  const seen = new Set<string>();
  pattern.lastIndex = 0;
  let match: RegExpExecArray | null;
  while ((match = pattern.exec(fieldText)) !== null) {
    const lname = hasLeadingBoundaryGroup ? match[2] : match[0];
    if (lname) {
      matched = true;
      if (!seen.has(lname)) {
        seen.add(lname);
        reviewFlags.push(`[${eventId}] '${title}' mentions living person '${lname}' in ${fieldLabel}.`);
      }
    }
  }
  return matched;
}

function scrubWithLazyPattern(
  text: string,
  pf: WordTokenPrefilter | null,
  getPattern: () => RegExp | null
): string {
  if (!text) {
    return text;
  }
  if (pf) {
    const fast = tryScrubAsciiWithPrefilterObj(pf, text, 'Living');
    if (fast !== null) {
      return fast;
    }
  }
  const pattern = getPattern();
  return pattern ? scrubLivingNames(text, pattern) : text;
}

function collectReviewFlagsFast(
  eventId: string,
  title: string,
  fieldText: string,
  fieldLabel: 'event title' | 'summary prose',
  pf: WordTokenPrefilter | null,
  getPattern: () => RegExp | null,
  reviewFlags: string[]
): boolean {
  if (!fieldText) {
    return false;
  }
  if (pf) {
    const fastMatches = tryCollectAsciiMatchesWithPrefilterObj(pf, fieldText);
    if (fastMatches !== null) {
      if (fastMatches.length === 0) {
        return false;
      }
      if (fastMatches.length === 1) {
        const only = fastMatches[0];
        if (only) {
          reviewFlags.push(`[${eventId}] '${title}' mentions living person '${only}' in ${fieldLabel}.`);
          return true;
        }
        return false;
      }
      const seen = new Set<string>();
      let matched = false;
      for (let i = 0; i < fastMatches.length; i += 1) {
        const lname = fastMatches[i];
        if (lname) {
          matched = true;
          if (!seen.has(lname)) {
            seen.add(lname);
            reviewFlags.push(`[${eventId}] '${title}' mentions living person '${lname}' in ${fieldLabel}.`);
          }
        }
      }
      return matched;
    }
  }
  const pattern = getPattern();
  return pattern
    ? collectReviewFlagsForField(eventId, title, fieldText, fieldLabel, pattern, reviewFlags)
    : false;
}

function scrubEventSourcesFast(sources: RawEvent['sources'], fast: InternalPrivacyFastMatchers): void {
  if (!fast.hasSourceNames || sources.length === 0) {
    return;
  }
  for (let i = 0; i < sources.length; i += 1) {
    const src = sources[i];
    if (!src) continue;
    if (src.citation_detail) {
      src.citation_detail = scrubWithLazyPattern(
        src.citation_detail,
        fast.sourcePrefilter,
        fast.getSourceLivingPattern
      );
    }
    if (src.scan_title) {
      src.scan_title = scrubWithLazyPattern(
        src.scan_title,
        fast.sourcePrefilter,
        fast.getSourceLivingPattern
      );
    }
  }
}

function applyPrivacyFilterCore<TPerson extends RawPerson>(
  people: readonly TPerson[],
  events: readonly ArchiveEvent[],
  residenceSpans: readonly ResidenceSpan[],
  mode: BuildMode,
  redactPerson: (person: TPerson, mode: BuildMode, options: RedactOptions) => TPerson,
  options?: ApplyPrivacyFilterOptions
): PrivacyFilterResult<TPerson> {
  const cloneInputs = options?.cloneInputs ?? true;
  const privacy = options?.privacy;
  const referenceYear = options?.referenceYear;
  const redactOpts: RedactOptions = { privacy, referenceYear, clone: cloneInputs };
  const livingRedactOpts: RedactOptions = { privacy, referenceYear, clone: cloneInputs, isLiving: true };
  const deceasedRedactOpts: RedactOptions = { privacy, referenceYear, clone: cloneInputs, isLiving: false };

  let ctx: CompiledPrivacyContext;
  if (options?.privacyContext) {
    const provided = options.privacyContext;
    if (mode === 'public' && provided.mode !== 'public') {
      throw new RangeError("Cannot reuse a 'private' CompiledPrivacyContext in 'public' mode.");
    }
    const requestedReferenceYear = referenceYear ?? privacy?.referenceYear;
    if (requestedReferenceYear !== undefined && provided.referenceYear !== requestedReferenceYear) {
      throw new RangeError(
        `Cannot reuse CompiledPrivacyContext compiled for referenceYear=${String(provided.referenceYear)} with referenceYear=${String(requestedReferenceYear)}.`
      );
    }
    const requestedLivingCutoffYears = privacy?.livingCutoffYears;
    if (
      requestedLivingCutoffYears !== undefined &&
      provided.livingCutoffYears !== requestedLivingCutoffYears
    ) {
      throw new RangeError(
        `Cannot reuse CompiledPrivacyContext compiled for livingCutoffYears=${String(provided.livingCutoffYears)} with livingCutoffYears=${String(requestedLivingCutoffYears)}.`
      );
    }
    ctx = provided;
  } else {
    ctx = buildCompiledPrivacyContext(people, mode, {
      privacy,
      referenceYear,
    });
  }
  const livingIds = ctx.livingIds;
  const fastMatchers = mode === 'public' ? getInternalPrivacyFastMatchers(ctx) : undefined;
  const livingPattern = mode === 'public' && !fastMatchers ? ctx.livingPattern : null;
  const sourceLivingPattern = mode === 'public' && !fastMatchers ? ctx.sourceLivingPattern : null;
  const unlinkedEventTextPattern = mode === 'public' && !fastMatchers ? ctx.unlinkedEventTextPattern : null;
  const reviewPattern = mode === 'public' && !fastMatchers ? ctx.reviewPattern : null;
  const reviewFlags: string[] = [];

  const outPeople: TPerson[] = people.map((p) =>
    redactPerson(p, mode, livingIds.has(p.id) ? livingRedactOpts : deceasedRedactOpts)
  );

  const hasLivingSet = livingIds.size > 0;
  const outEvents: ArchiveEvent[] = [];

  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev) {
      continue;
    }
    let hasLivingParticipant = false;
    if (hasLivingSet) {
      const pts = ev.participants;
      const ptLen = pts.length;
      if (ptLen === 1) {
        const pt0 = pts[0];
        if (pt0 && livingIds.has(pt0.person_id)) {
          hasLivingParticipant = true;
        }
      } else {
        for (let j = 0; j < ptLen; j += 1) {
          const pt = pts[j];
          if (pt && livingIds.has(pt.person_id)) {
            hasLivingParticipant = true;
            break;
          }
        }
      }
    }

    if (!hasLivingParticipant) {
      const copy = cloneInputs ? cloneEventFast(ev) : ev;
      if (mode === 'public') {
        if (fastMatchers) {
          scrubEventSourcesFast(copy.sources, fastMatchers);
          if (fastMatchers.hasReviewNames || fastMatchers.hasUnlinkedNames) {
            const title = copy.title || '';
            const summary = copy.summary || '';
            const combinedText = title && summary ? `${title}\n${summary}` : title || summary;
            const sentinel = fastMatchers.livingPrefilterSentinel;
            if (combinedText && (!sentinel || mayMatchPattern(sentinel, combinedText))) {
              let titleMatchedReview = true;
              let summaryMatchedReview = true;
              if (fastMatchers.hasReviewNames) {
                titleMatchedReview = collectReviewFlagsFast(
                  copy.id,
                  title,
                  title,
                  'event title',
                  fastMatchers.reviewPrefilter,
                  fastMatchers.getReviewPattern,
                  reviewFlags
                );
                summaryMatchedReview = collectReviewFlagsFast(
                  copy.id,
                  title,
                  summary,
                  'summary prose',
                  fastMatchers.reviewPrefilter,
                  fastMatchers.getReviewPattern,
                  reviewFlags
                );
              }
              if (fastMatchers.hasUnlinkedNames) {
                const samePattern = fastMatchers.reviewSameAsUnlinked;
                if (title && (!samePattern || titleMatchedReview)) {
                  copy.title = scrubWithLazyPattern(
                    title,
                    fastMatchers.unlinkedPrefilter,
                    fastMatchers.getUnlinkedEventTextPattern
                  );
                }
                if (summary && (!samePattern || summaryMatchedReview)) {
                  copy.summary = scrubWithLazyPattern(
                    summary,
                    fastMatchers.unlinkedPrefilter,
                    fastMatchers.getUnlinkedEventTextPattern
                  );
                }
              }
            }
          }
        } else {
          scrubEventSourcesLivingNames(copy.sources, sourceLivingPattern);
          if (reviewPattern || unlinkedEventTextPattern) {
            const title = copy.title || '';
            const summary = copy.summary || '';
            const combinedText = title && summary ? `${title}\n${summary}` : title || summary;
            if (combinedText && (!livingPattern || mayMatchPattern(livingPattern, combinedText))) {
              let titleMatchedReview = true;
              let summaryMatchedReview = true;
              if (reviewPattern) {
                titleMatchedReview = collectReviewFlagsForField(
                  copy.id,
                  title,
                  title,
                  'event title',
                  reviewPattern,
                  reviewFlags
                );
                summaryMatchedReview = collectReviewFlagsForField(
                  copy.id,
                  title,
                  summary,
                  'summary prose',
                  reviewPattern,
                  reviewFlags
                );
              }
              if (unlinkedEventTextPattern) {
                const samePattern = reviewPattern === unlinkedEventTextPattern;
                if (title && (!samePattern || titleMatchedReview)) {
                  copy.title = scrubLivingNames(title, unlinkedEventTextPattern);
                }
                if (summary && (!samePattern || summaryMatchedReview)) {
                  copy.summary = scrubLivingNames(summary, unlinkedEventTextPattern);
                }
              }
            }
          }
        }
      }
      outEvents.push(copy);
      continue;
    }

    const effectiveLivingPattern =
      mode === 'public' ? (fastMatchers ? fastMatchers.getLivingPattern() : livingPattern) : null;
    const redacted = redactSingleEvent(ev, livingIds, effectiveLivingPattern, mode, redactOpts);
    if (redacted) {
      outEvents.push(redacted);
    }
  }

  const stripLivingSpans = mode === 'public' || (privacy?.stripLivingResidenceSpans ?? true);
  const filteredSpans = stripLivingSpans
    ? residenceSpans.filter((s) => !livingIds.has(s.person_id))
    : [...residenceSpans];
  const outSpans = cloneInputs ? filteredSpans.map((s) => ({ ...s })) : filteredSpans;
  let outSources: SourceRecord[] | undefined;
  if (options?.sources !== undefined) {
    if (mode === 'public' && fastMatchers) {
      if (!fastMatchers.hasSourceNames) {
        outSources = cloneInputs ? options.sources.map((s) => ({ ...s })) : [...options.sources];
      } else {
        outSources = options.sources.map((source) => {
          const copy = cloneInputs ? { ...source } : source;
          copy.citation = scrubWithLazyPattern(
            copy.citation,
            fastMatchers.sourcePrefilter,
            fastMatchers.getSourceLivingPattern
          );
          if (copy.author) {
            copy.author = scrubWithLazyPattern(
              copy.author,
              fastMatchers.sourcePrefilter,
              fastMatchers.getSourceLivingPattern
            );
          }
          if (copy.publisher) {
            copy.publisher = scrubWithLazyPattern(
              copy.publisher,
              fastMatchers.sourcePrefilter,
              fastMatchers.getSourceLivingPattern
            );
          }
          if (copy.repository) {
            copy.repository = scrubWithLazyPattern(
              copy.repository,
              fastMatchers.sourcePrefilter,
              fastMatchers.getSourceLivingPattern
            );
          }
          return copy;
        });
      }
    } else {
      outSources = filterSourcesForPrivacy(options.sources, sourceLivingPattern, mode, { cloneInputs });
    }
  }

  return {
    people: outPeople,
    events: outEvents,
    residenceSpans: outSpans,
    ...(outSources !== undefined ? { sources: outSources } : {}),
    reviewFlags,
  };
}

/**
 * Applies the Kinloom living-person privacy filter across people, events, and residence spans.
 *
 * @remarks
 * Always run this filter before deriving residence spans, exporting GEDCOM files, or exposing
 * records to unauthenticated `'public'` callers. In `'public'` mode, `reviewFlags` reports any
 * deceased-only event title or summary that mentions a living person's name.
 *
 * @param people - Raw or compiled person records.
 * @param events - Compiled events to redact or drop.
 * @param residenceSpans - Derived residence spans to filter.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional privacy config, `referenceYear`, and `cloneInputs` flag.
 * @returns {@link PrivacyFilterResult} with redacted people, events, spans, and review flags.
 *
 * @example
 * ```ts
 * const filtered = applyPrivacyFilter(people, events, spans, 'public', {
 *   referenceYear: 2026,
 * });
 * ```
 */
export function applyPrivacyFilter(
  people: readonly Person[],
  events: readonly ArchiveEvent[],
  residenceSpans: readonly ResidenceSpan[],
  mode: BuildMode,
  options?: ApplyPrivacyFilterOptions
): PrivacyFilterResult<Person>;
export function applyPrivacyFilter(
  people: readonly RawPerson[],
  events: readonly ArchiveEvent[],
  residenceSpans: readonly ResidenceSpan[],
  mode: BuildMode,
  options?: ApplyPrivacyFilterOptions
): PrivacyFilterResult<RawPerson>;
export function applyPrivacyFilter(
  people: readonly (RawPerson | Person)[],
  events: readonly ArchiveEvent[],
  residenceSpans: readonly ResidenceSpan[],
  mode: BuildMode,
  options?: ApplyPrivacyFilterOptions
): PrivacyFilterResult<RawPerson> | PrivacyFilterResult<Person> {
  return applyPrivacyFilterCore(
    people,
    events,
    residenceSpans,
    mode,
    (p, m, o) => (isCompiledPerson(p) ? redactCompiledPerson(p, m, o) : redactSingleRawPerson(p, m, o)),
    options
  );
}

/**
 * Filters media items to exclude any portrait, photo, or scan linked to a living person.
 *
 * @param media - Candidate {@link MediaItem} records.
 * @param peopleById - Lookup map of people keyed by `id`.
 * @param eventsById - Optional lookup map of events used to check `item.event_id` participants.
 * @param options - Optional cloning and `stripLivingPortraits` flags (both default to `true`).
 * @returns Filtered array of privacy-safe media items.
 */
export function filterMediaForPrivacy(
  media: readonly MediaItem[],
  peopleById: ReadonlyMap<string, Pick<RawPerson, 'id' | 'is_living' | 'full_name' | 'slug'>>,
  eventsById?: ReadonlyMap<string, Pick<ArchiveEvent, 'id' | 'participants'>>,
  options?: FilterMediaPrivacyOptions
): MediaItem[] {
  const cloneInputs = options?.cloneInputs ?? true;
  const stripLivingPortraits = options?.stripLivingPortraits ?? true;
  const result: MediaItem[] = [];
  for (const item of media) {
    const linkedPersonIds = getMediaPersonIds(item);
    let blocked = false;
    for (const pid of linkedPersonIds) {
      const person = peopleById.get(pid);
      if (!person || (stripLivingPortraits && person.is_living)) {
        blocked = true;
        break;
      }
    }
    if (blocked) {
      continue;
    }
    if (stripLivingPortraits && item.event_id && eventsById) {
      const ev = eventsById.get(item.event_id);
      if (
        ev?.participants.some((pt) => {
          const participant = peopleById.get(pt.person_id);
          return participant?.is_living;
        })
      ) {
        continue;
      }
    }
    const copy: MediaItem = cloneInputs
      ? {
          ...item,
          ...(item.person_ids !== undefined ? { person_ids: [...item.person_ids] } : {}),
          ...(item.callouts !== undefined
            ? {
                callouts: item.callouts.map((c) => ({
                  ...c,
                  bbox: [...c.bbox] as MediaCalloutBbox,
                })),
              }
            : {}),
          ...(item.extensions !== undefined ? { extensions: structuredClone(item.extensions) } : {}),
        }
      : item;
    if (copy.person_id) {
      const target = peopleById.get(copy.person_id);
      if (target) {
        if (target.full_name) {
          copy.person_name = target.full_name;
        }
        if (target.slug) {
          copy.person_slug = target.slug;
        }
      }
    }
    result.push(copy);
  }
  return result;
}

export interface RedactNarrativeOptions {
  clone?: boolean | undefined;
  /**
   * Optional pattern used to scrub narratives that do not link any living person ID
   * (typically compiled with `{ excludeDeceasedNamesakes: true }` so deceased ancestors
   * sharing a full name with a living descendant are not clobbered to `'Living'`).
   * Defaults to `livingPattern` when omitted.
   */
  unlinkedLivingPattern?: RegExp | null | undefined;
}

/**
 * Redacts a single narrative in `'public'` mode by stripping living person links and names.
 *
 * @remarks
 * Returns an unmodified clone in `'private'` mode. In `'public'` mode, removes living IDs
 * from `subject_person_id` and `person_ids` and scrubs living names from title, summary,
 * and `body_md`. Narratives linked to a living person use `livingPattern`; unlinked
 * narratives use `options.unlinkedLivingPattern` when provided (falling back to
 * `livingPattern`) so deceased namesakes can be spared.
 *
 * @param narrative - Narrative record to redact.
 * @param livingIds - Set of effective living person IDs.
 * @param livingPattern - Pattern from {@link compileLivingNamePattern}, or `null`.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional cloning and unlinked-narrative scrubbing pattern controls.
 * @returns Redacted narrative record.
 */
export function redactSingleNarrative(
  narrative: Narrative,
  livingIds: ReadonlySet<string>,
  livingPattern: RegExp | null,
  mode: BuildMode,
  options?: RedactNarrativeOptions
): Narrative {
  const copy = options?.clone === false ? narrative : cloneNarrativeFast(narrative);
  if (mode !== 'public') {
    return copy;
  }

  const hasLivingSubject = Boolean(copy.subject_person_id && livingIds.has(copy.subject_person_id));
  const hasLivingPerson = copy.person_ids.some((pid) => livingIds.has(pid));

  if (hasLivingSubject) {
    delete copy.subject_person_id;
  }
  if (hasLivingPerson) {
    copy.person_ids = copy.person_ids.filter((pid) => !livingIds.has(pid));
  }
  if (hasLivingSubject || hasLivingPerson) {
    copy.living_redacted = true;
    if (copy.extensions !== undefined) {
      const cleaned = stripLivingResearchExtensions(copy.extensions);
      if (cleaned === undefined) {
        delete copy.extensions;
      } else {
        copy.extensions = cleaned;
      }
    }
  }
  const effectivePattern =
    hasLivingSubject || hasLivingPerson
      ? livingPattern
      : options?.unlinkedLivingPattern !== undefined
        ? options.unlinkedLivingPattern
        : livingPattern;
  if (effectivePattern) {
    copy.title = scrubLivingNames(copy.title, effectivePattern);
    if (copy.summary) {
      copy.summary = scrubLivingNames(copy.summary, effectivePattern);
    }
    copy.body_md = scrubLivingNames(copy.body_md, effectivePattern);
  }
  return copy;
}

/**
 * Returns `true` when a narrative references at least one living person and zero deceased people
 * (so it must be omitted entirely in `'public'` mode rather than left behind with empty `person_ids`).
 */
export function isLivingOnlyNarrative(
  narrative: Pick<Narrative, 'subject_person_id' | 'person_ids'>,
  livingIds: ReadonlySet<string>
): boolean {
  const hasLivingSubject = Boolean(narrative.subject_person_id && livingIds.has(narrative.subject_person_id));
  const hasLivingPerson = narrative.person_ids.some((pid) => livingIds.has(pid));
  if (!hasLivingSubject && !hasLivingPerson) {
    return false;
  }
  return !narrative.person_ids.some((pid) => !livingIds.has(pid));
}

/**
 * Applies {@link redactSingleNarrative} across an array of narratives for the target build mode.
 *
 * @remarks
 * In `'public'` mode, narratives that link only living people (no deceased `person_ids`) are
 * omitted completely so private living biographies never leak as orphaned unlinked records.
 *
 * @param narratives - Narrative records to filter.
 * @param livingIds - Set of effective living person IDs.
 * @param livingPattern - Pattern from {@link compileLivingNamePattern}, or `null`.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional `cloneInputs` flag (default `true`) and `unlinkedLivingPattern`.
 * @returns Array of privacy-filtered narratives.
 */
export function filterNarrativesForPrivacy(
  narratives: readonly Narrative[],
  livingIds: ReadonlySet<string>,
  livingPattern: RegExp | null,
  mode: BuildMode,
  options?: { cloneInputs?: boolean | undefined; unlinkedLivingPattern?: RegExp | null | undefined }
): Narrative[] {
  const clone = options?.cloneInputs ?? true;
  const redactOpts: RedactNarrativeOptions =
    options?.unlinkedLivingPattern !== undefined
      ? { clone, unlinkedLivingPattern: options.unlinkedLivingPattern }
      : { clone };
  if (mode !== 'public') {
    return narratives.map((n) => redactSingleNarrative(n, livingIds, livingPattern, mode, redactOpts));
  }
  const result: Narrative[] = [];
  for (const n of narratives) {
    if (isLivingOnlyNarrative(n, livingIds)) {
      continue;
    }
    result.push(redactSingleNarrative(n, livingIds, livingPattern, mode, redactOpts));
  }
  return result;
}

export interface RedactSourceOptions {
  clone?: boolean | undefined;
}

/**
 * Redacts a single cataloged source in `'public'` mode by scrubbing living person full names
 * from `citation`, `author`, `publisher`, and `repository`.
 *
 * @remarks
 * Returns an unmodified clone in `'private'` mode. In `'public'` mode, uses `livingPattern`
 * to replace living full names with `'Living'` without altering normal historical citations
 * or bare surnames.
 *
 * @param source - Cataloged {@link SourceRecord} to redact.
 * @param livingPattern - Compiled living-name pattern, or `null`.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional cloning control.
 * @returns Redacted source record.
 */
export function redactSingleSource(
  source: SourceRecord,
  livingPattern: RegExp | null,
  mode: BuildMode,
  options?: RedactSourceOptions
): SourceRecord {
  const copy: SourceRecord = options?.clone === false ? source : { ...source };
  if (mode !== 'public' || !livingPattern) {
    return copy;
  }
  copy.citation = scrubLivingNames(copy.citation, livingPattern);
  if (copy.author) {
    copy.author = scrubLivingNames(copy.author, livingPattern);
  }
  if (copy.publisher) {
    copy.publisher = scrubLivingNames(copy.publisher, livingPattern);
  }
  if (copy.repository) {
    copy.repository = scrubLivingNames(copy.repository, livingPattern);
  }
  return copy;
}

/**
 * Applies {@link redactSingleSource} across an array of sources for the target build mode.
 *
 * @param sources - Cataloged {@link SourceRecord} records to filter.
 * @param livingPattern - Compiled living-name pattern, or `null`.
 * @param mode - Target archive visibility mode (`'public'` or `'private'`).
 * @param options - Optional `cloneInputs` flag (default `true`).
 * @returns Array of privacy-filtered source records.
 */
export function filterSourcesForPrivacy(
  sources: readonly SourceRecord[],
  livingPattern: RegExp | null,
  mode: BuildMode,
  options?: { cloneInputs?: boolean | undefined }
): SourceRecord[] {
  const clone = options?.cloneInputs ?? true;
  return sources.map((source) => redactSingleSource(source, livingPattern, mode, { clone }));
}

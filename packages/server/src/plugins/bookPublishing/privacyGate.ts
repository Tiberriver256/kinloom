import {
  type ArchiveBundle,
  type ArchiveEvent,
  applyPrivacyFilter,
  collectLivingNames,
  compileLivingNamePattern,
  edtfYear,
  filterMediaForPrivacy,
  filterNarrativesForPrivacy,
  getMediaPersonIds,
  type KinloomSiteConfig,
  type KinshipEdge,
  type MediaItem,
  type Narrative,
  type Person,
  type Place,
  type ResidenceSpan,
  resolveEffectiveLiving,
  type SourceRecord,
  scrubLivingNames,
} from '@kinloom/core';
import type { BookEdition } from './types.js';

function sanitizeLivingPersonTier2(person: Person, showBirthYear: boolean): Person {
  const parsedYear =
    typeof person.birth_year === 'number' && Number.isFinite(person.birth_year)
      ? person.birth_year
      : edtfYear(person.birth_edtf);
  const birthYear = showBirthYear ? parsedYear : null;
  return {
    id: person.id,
    slug: person.slug,
    full_name: person.full_name,
    given_name: person.given_name,
    surname: person.surname,
    alt_names: [],
    sex: person.sex,
    is_living: true,
    lineage_group: person.lineage_group,
    ...(person.branch !== undefined ? { branch: person.branch } : {}),
    birth_edtf: birthYear !== null ? String(birthYear) : '',
    death_edtf: '',
    birth_year: birthYear,
    death_year: null,
    portrait_url: null,
    thumb_url: null,
    primary_place_id: null,
    event_count: 0,
    media_count: 0,
  };
}

export class BookPrivacyError extends Error {
  readonly code: 'BOOK_PRIVATE_EDITION_OPT_IN_REQUIRED' | 'BOOK_PRIVACY_REVIEW_REQUIRED';
  readonly reviewFlags: readonly string[];

  constructor(
    code: 'BOOK_PRIVATE_EDITION_OPT_IN_REQUIRED' | 'BOOK_PRIVACY_REVIEW_REQUIRED',
    message: string,
    reviewFlags: readonly string[] = []
  ) {
    super(message);
    this.name = 'BookPrivacyError';
    this.code = code;
    this.reviewFlags = reviewFlags;
  }
}

export interface BookPrivacyGateInput {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly edition: BookEdition;
  readonly includeLiving?: boolean | undefined;
  readonly allowLivingPortraits?: boolean | undefined;
  readonly acknowledgeReviewFlags?: boolean | undefined;
  readonly referenceYear: number;
  readonly dedication?: string | undefined;
}

export interface RedactedBookArchive {
  readonly edition: BookEdition;
  readonly colophonNotice: string;
  readonly people: readonly Person[];
  readonly events: readonly ArchiveEvent[];
  readonly residenceSpans: readonly ResidenceSpan[];
  readonly places: readonly Place[];
  readonly kinship: readonly KinshipEdge[];
  readonly sources: readonly SourceRecord[];
  readonly media: readonly MediaItem[];
  readonly narratives: readonly Narrative[];
  readonly dedication: string;
  readonly excludedLivingPeopleCount: number;
  readonly excludedLivingMediaCount: number;
  readonly reviewFlags: readonly string[];
  readonly reviewFlagsAcknowledged: boolean;
}

/**
 * Mandatory living-person privacy redaction gate for all book builds, HTML/PDF exports,
 * and POD publisher submissions. Delegates living detection, name scrubbing, event redaction,
 * media stripping, and narrative filtering directly to @kinloom/core.
 */
export function runBookPrivacyGate(input: BookPrivacyGateInput): RedactedBookArchive {
  const { bundle, siteConfig, edition, referenceYear } = input;

  if (edition === 'private' && input.includeLiving !== true) {
    throw new BookPrivacyError(
      'BOOK_PRIVATE_EDITION_OPT_IN_REQUIRED',
      'Private family book editions require explicit includeLiving confirmation.'
    );
  }

  const bundleLivingIds = new Set<string>();
  const effectiveLivingIds = new Set<string>();
  const effectiveLivingPeople: Pick<Person, 'is_living' | 'full_name' | 'alt_names'>[] = [];
  const registerLivingCandidate = (person: Person, inPrimarySlice: boolean): void => {
    const isLiving = resolveEffectiveLiving(person, siteConfig.privacy, referenceYear);
    if (!isLiving) {
      return;
    }
    if (inPrimarySlice) {
      bundleLivingIds.add(person.id);
    }
    if (!effectiveLivingIds.has(person.id)) {
      effectiveLivingIds.add(person.id);
      effectiveLivingPeople.push({
        is_living: true,
        full_name: person.full_name,
        alt_names: person.alt_names,
      });
    }
  };
  for (const person of bundle.people) {
    registerLivingCandidate(person, true);
  }
  if ('ancestralContext' in bundle) {
    const ctx = (bundle as { readonly ancestralContext?: { readonly people?: readonly Person[] } })
      .ancestralContext;
    for (const person of ctx?.people ?? []) {
      registerLivingCandidate(person, false);
    }
  }

  const livingNames = collectLivingNames(effectiveLivingPeople);
  const livingPattern = compileLivingNamePattern(livingNames);

  const filtered = applyPrivacyFilter(bundle.people, bundle.events, bundle.residence_spans, edition, {
    privacy: siteConfig.privacy,
    referenceYear,
    cloneInputs: true,
  });

  if (edition === 'public' && filtered.reviewFlags.length > 0 && input.acknowledgeReviewFlags !== true) {
    throw new BookPrivacyError(
      'BOOK_PRIVACY_REVIEW_REQUIRED',
      `Public book privacy gate flagged ${filtered.reviewFlags.length} potential living-person mention(s). Review and resolve them or explicitly acknowledge review flags.`,
      filtered.reviewFlags
    );
  }

  const peopleById = new Map<string, Person>();
  for (const person of filtered.people) {
    peopleById.set(person.id, person);
  }
  const eventsById = new Map<string, ArchiveEvent>();
  for (const ev of filtered.events) {
    eventsById.set(ev.id, ev);
  }

  const rawLivingEventIds = new Set<string>(
    bundle.events
      .filter((ev) => ev.participants.some((pt) => effectiveLivingIds.has(pt.person_id)))
      .map((ev) => ev.id)
  );

  const rawMedia = bundle.media ?? [];
  const stripLivingPortraits = true;
  const nonLivingMedia = rawMedia.filter((item) => {
    if (item.event_id && rawLivingEventIds.has(item.event_id)) {
      return false;
    }
    if (getMediaPersonIds(item).some((pid) => effectiveLivingIds.has(pid))) {
      return false;
    }
    return true;
  });

  const filteredMedia = filterMediaForPrivacy(nonLivingMedia, peopleById, eventsById, {
    cloneInputs: true,
    stripLivingPortraits,
  }).map((item) => {
    if (edition !== 'public' || !livingPattern) {
      return item;
    }
    return {
      ...item,
      caption: scrubLivingNames(item.caption, livingPattern),
      ...(item.provenance ? { provenance: scrubLivingNames(item.provenance, livingPattern) } : {}),
    };
  });

  const rawNarratives = (bundle.narratives ?? []).filter((narrative) => {
    if (narrative.subject_person_id && effectiveLivingIds.has(narrative.subject_person_id)) {
      return false;
    }
    if (
      !narrative.subject_person_id &&
      narrative.person_ids.length > 0 &&
      narrative.person_ids.every((pid) => effectiveLivingIds.has(pid))
    ) {
      return false;
    }
    return true;
  });
  const filteredNarratives = filterNarrativesForPrivacy(
    rawNarratives,
    effectiveLivingIds,
    livingPattern,
    edition,
    {
      cloneInputs: true,
    }
  ).map((narrative) => {
    if (edition !== 'public' || !livingPattern) {
      return narrative;
    }
    return {
      ...narrative,
      title: scrubLivingNames(narrative.title, livingPattern),
      ...(narrative.summary ? { summary: scrubLivingNames(narrative.summary, livingPattern) } : {}),
      body_md: scrubLivingNames(narrative.body_md, livingPattern),
    };
  });

  // Public edition omits every living person completely.
  // Private edition enforces Tier 2 minimal living fields strictly at the gate boundary.
  const showBirthYearInPrivate = siteConfig.privacy?.privateModeShowsBirthYear ?? true;
  const includedPeople =
    edition === 'public'
      ? filtered.people.filter((person) => !effectiveLivingIds.has(person.id) && !person.is_living)
      : filtered.people.map((person) =>
          effectiveLivingIds.has(person.id) || person.is_living
            ? sanitizeLivingPersonTier2(person, showBirthYearInPrivate)
            : person
        );

  const includedPersonIds = new Set(includedPeople.map((p) => p.id));

  // Strip ALL events involving any living participant in BOTH public and private editions
  // so zero living marriage dates, marriage places, addresses, or placeholder lines ever print.
  const includedEvents = filtered.events
    .filter((ev) => !ev.participants.some((pt) => effectiveLivingIds.has(pt.person_id)))
    .map((ev) => {
      if (edition !== 'public' || !livingPattern) {
        return ev;
      }
      return {
        ...ev,
        title: scrubLivingNames(ev.title, livingPattern),
        summary: scrubLivingNames(ev.summary, livingPattern),
      };
    });

  const includedResidenceSpans = filtered.residenceSpans.filter(
    (span) => !effectiveLivingIds.has(span.person_id)
  );

  const includedKinship = bundle.kinship.filter(
    (edge) => includedPersonIds.has(edge.from) && includedPersonIds.has(edge.to)
  );

  const livingReferencedPlaceIds = new Set<string>();
  for (const person of bundle.people) {
    if (effectiveLivingIds.has(person.id) && person.primary_place_id) {
      livingReferencedPlaceIds.add(person.primary_place_id);
    }
  }
  for (const ev of bundle.events) {
    if (rawLivingEventIds.has(ev.id) && ev.place_id) {
      livingReferencedPlaceIds.add(ev.place_id);
    }
  }
  for (const span of bundle.residence_spans) {
    if (effectiveLivingIds.has(span.person_id) && span.place_id) {
      livingReferencedPlaceIds.add(span.place_id);
    }
  }

  const retainedPlaceIds = new Set<string>();
  const placeParentById = new Map<string, string | null>(
    bundle.places.map((pl) => [pl.id, pl.parent_id ?? null])
  );
  const markPlaceWithAncestors = (placeId: string | null | undefined): void => {
    let cur = placeId ?? null;
    const visited = new Set<string>();
    while (cur && !visited.has(cur)) {
      visited.add(cur);
      retainedPlaceIds.add(cur);
      cur = placeParentById.get(cur) ?? null;
    }
  };
  for (const person of includedPeople) {
    if (!person.is_living) {
      markPlaceWithAncestors(person.primary_place_id);
    }
  }
  for (const ev of includedEvents) {
    markPlaceWithAncestors(ev.place_id);
  }
  for (const span of includedResidenceSpans) {
    markPlaceWithAncestors(span.place_id);
  }
  for (const nar of filteredNarratives) {
    for (const pid of nar.place_ids ?? []) {
      markPlaceWithAncestors(pid);
    }
  }

  const includedPlaces = bundle.places
    .filter((place) => !livingReferencedPlaceIds.has(place.id) || retainedPlaceIds.has(place.id))
    .map((place) => {
      const copy: Place = { ...place };
      if (edition === 'public' && livingPattern) {
        if (copy.summary) {
          copy.summary = scrubLivingNames(copy.summary, livingPattern);
        }
        if (copy.photo_caption) {
          copy.photo_caption = scrubLivingNames(copy.photo_caption, livingPattern);
        }
      }
      return copy;
    });

  const includedSources = bundle.sources.map((source) => {
    const copy: SourceRecord = { ...source };
    if (edition === 'public' && livingPattern) {
      copy.citation = scrubLivingNames(copy.citation, livingPattern);
    }
    return copy;
  });

  const cleanDedication =
    edition === 'public' && livingPattern
      ? scrubLivingNames(input.dedication?.trim() ?? '', livingPattern)
      : (input.dedication?.trim() ?? '');

  const excludedLivingPeopleCount = edition === 'public' ? bundleLivingIds.size : 0;
  const excludedLivingMediaCount = Math.max(0, rawMedia.length - filteredMedia.length);

  return {
    edition,
    colophonNotice:
      edition === 'private'
        ? 'Private Family Edition. Not for Public Distribution.'
        : 'Public Archival Edition. Living relatives and private living media redacted.',
    people: includedPeople,
    events: includedEvents,
    residenceSpans: includedResidenceSpans,
    places: includedPlaces,
    kinship: includedKinship,
    sources: includedSources,
    media: filteredMedia,
    narratives: filteredNarratives,
    dedication: cleanDedication,
    excludedLivingPeopleCount,
    excludedLivingMediaCount,
    reviewFlags: filtered.reviewFlags,
    reviewFlagsAcknowledged: Boolean(input.acknowledgeReviewFlags && filtered.reviewFlags.length > 0),
  };
}

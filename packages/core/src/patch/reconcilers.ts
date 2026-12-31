import { compareArchiveEvents } from '../compile/enrichment.js';
import { EVENT_HERO_MEDIA_KINDS } from '../compileArchive.js';
import {
  compileLivingNameRegex,
  isLivingOnlyNarrative,
  redactSingleEvent,
  redactSingleNarrative,
  redactSingleSource,
  scrubLivingNames,
} from '../privacy.js';
import {
  appendResidenceSpansForPerson,
  buildPlaceAncestors,
  getProximityPairCache,
  type ResidenceAnchor,
  samePlaceOrWithin15Miles,
} from '../residenceSpans.js';
import type { ArchiveEvent, Place, ResidenceSpan } from '../schemas/entities.js';
import { getMediaPersonIds } from '../schemas/pureHelpers.js';
import { arraysEqualStrings, type PatchWorkingState, setTombstone, updateUncitedKey } from './patchState.js';

export function reconcileNewlyLivingEntities(state: PatchWorkingState): void {
  if (state.newlyLivingPersonIds.size === 0) {
    return;
  }
  const { living } = state.ensurePeopleIndex();
  const newlyLivingEntries = [...state.newlyLivingNamesById.values()];
  const livingPattern = state.mode === 'public' ? state.getLivingPattern() : null;
  const unlinkedLivingPattern = state.mode === 'public' ? state.getUnlinkedLivingPattern() : null;
  const sourceLivingPattern =
    state.mode === 'public'
      ? compileLivingNameRegex(
          newlyLivingEntries,
          state.people.filter((p) => !p.is_living)
        )
      : null;

  for (let i = 0; i < state.events.length; i += 1) {
    const ev = state.events[i];
    if (!ev?.participants.some((pt) => state.newlyLivingPersonIds.has(pt.person_id))) {
      continue;
    }
    const redacted = redactSingleEvent(ev, living, livingPattern, state.mode, {
      privacy: state.privacy,
      clone: true,
    });
    for (const pt of ev.participants) {
      state.affectedEventCountPersonIds.add(pt.person_id);
      if (ev.event_kind === 'residence_anchor') {
        state.affectedSpanPersonIds.add(pt.person_id);
      }
    }
    if (!redacted) {
      setTombstone(state.ensureMutableEvents(), i);
      state.eventsHasDeletions = true;
      state.syncEventInPersonIndex(ev, null, false);
      updateUncitedKey(state, 'event', ev.id, undefined, true);
    } else {
      state.ensureMutableEvents()[i] = redacted;
      state.syncEventInPersonIndex(ev, redacted, compareArchiveEvents(ev, redacted) !== 0);
    }
  }
  if (state.eventsHasDeletions) {
    state.invalidateEventsIndex();
    state.finalizeCollections();
  }

  if (state.narratives && state.mode === 'public') {
    for (let i = 0; i < state.narratives.length; i += 1) {
      const nar = state.narratives[i];
      if (!nar) {
        continue;
      }
      const hitsNewlyLiving =
        (nar.subject_person_id !== undefined && state.newlyLivingPersonIds.has(nar.subject_person_id)) ||
        nar.person_ids.some((pid) => state.newlyLivingPersonIds.has(pid));
      if (!hitsNewlyLiving && !unlinkedLivingPattern) {
        continue;
      }
      if (isLivingOnlyNarrative(nar, living)) {
        state.ensureNarrativesIndex(true).delete(nar.id);
        setTombstone(state.ensureMutableNarratives(), i);
        state.narrativesHasDeletions = true;
        updateUncitedKey(state, 'narrative', nar.id, undefined, true);
        continue;
      }
      state.ensureMutableNarratives()[i] = redactSingleNarrative(nar, living, livingPattern, state.mode, {
        clone: true,
        unlinkedLivingPattern,
      });
    }
    if (state.narrativesHasDeletions) {
      state.finalizeCollections();
    }
  }

  if (unlinkedLivingPattern && state.places.length > 0) {
    const mutablePlaces = state.ensureMutablePlaces();
    for (let i = 0; i < mutablePlaces.length; i += 1) {
      const pl = mutablePlaces[i];
      if (!pl) continue;
      if (pl.summary || pl.photo_caption) {
        mutablePlaces[i] = {
          ...pl,
          ...(pl.summary ? { summary: scrubLivingNames(pl.summary, unlinkedLivingPattern) } : {}),
          ...(pl.photo_caption
            ? { photo_caption: scrubLivingNames(pl.photo_caption, unlinkedLivingPattern) }
            : {}),
        };
      }
    }
  }

  if (unlinkedLivingPattern && state.media.length > 0) {
    const mutableMedia = state.ensureMutableMedia();
    for (let i = 0; i < mutableMedia.length; i += 1) {
      const item = mutableMedia[i];
      if (!item) continue;
      if (item.caption || item.provenance) {
        mutableMedia[i] = {
          ...item,
          ...(item.caption ? { caption: scrubLivingNames(item.caption, unlinkedLivingPattern) } : {}),
          ...(item.provenance
            ? { provenance: scrubLivingNames(item.provenance, unlinkedLivingPattern) }
            : {}),
        };
      }
    }
  }

  if (sourceLivingPattern && state.sources.length > 0) {
    const mutableSources = state.ensureMutableSources();
    mutableSources.forEach((source, i) => {
      mutableSources[i] = redactSingleSource(source, sourceLivingPattern, state.mode, { clone: true });
    });
  }
}

export function reconcileAffectedMedia(state: PatchWorkingState): void {
  if (
    state.deletedPersonIds.size === 0 &&
    !(state.newlyLivingPersonIds.size > 0 && state.stripLivingPortraits) &&
    state.renamedPersonIds.size === 0
  ) {
    return;
  }

  const { idxById, living } = state.ensurePeopleIndex();
  const evIdxMap = state.ensureEventsIndex();
  for (let i = 0; i < state.media.length; i += 1) {
    const item = state.media[i];
    if (!item) {
      continue;
    }
    const linkedPids = getMediaPersonIds(item);
    let drop = false;
    for (const pid of linkedPids) {
      if (state.deletedPersonIds.has(pid) || (state.stripLivingPortraits && living.has(pid))) {
        drop = true;
        break;
      }
    }
    if (!drop && state.stripLivingPortraits && item.event_id) {
      const eIdx = evIdxMap.get(item.event_id);
      const ev = eIdx !== undefined ? state.events[eIdx] : undefined;
      if (ev?.participants.some((pt) => living.has(pt.person_id))) {
        drop = true;
      }
    }
    if (drop) {
      setTombstone(state.ensureMutableMedia(), i);
      state.mediaHasDeletions = true;
      state.mediaMutated = true;
      updateUncitedKey(state, 'media', item.id, undefined, true);
      for (const pid of linkedPids) {
        state.affectedMediaPersonIds.add(pid);
        if (item.kind === 'portrait') {
          const urls = state.deletedPortraitUrlByPerson.get(pid) ?? new Set<string>();
          urls.add(item.file);
          state.deletedPortraitUrlByPerson.set(pid, urls);
        }
      }
      if (item.event_id && EVENT_HERO_MEDIA_KINDS.has(item.kind)) {
        state.affectedMediaEventIds.add(item.event_id);
        const urls = state.deletedHeroPhotoByEvent.get(item.event_id) ?? new Set<string>();
        urls.add(item.file);
        state.deletedHeroPhotoByEvent.set(item.event_id, urls);
      }
    } else if (item.person_id && state.renamedPersonIds.has(item.person_id)) {
      const pIdx = idxById.get(item.person_id);
      const target = pIdx !== undefined ? state.people[pIdx] : undefined;
      if (target) {
        state.mediaMutated = true;
        state.ensureMutableMedia()[i] = {
          ...item,
          ...(target.full_name ? { person_name: target.full_name } : {}),
          ...(target.slug ? { person_slug: target.slug } : {}),
        };
      }
    }
  }
  if (state.mediaHasDeletions) {
    state.finalizeCollections();
  }
}

export function reconcilePlaceAncestorsAndSpans(state: PatchWorkingState): void {
  if (!state.placesMutated) {
    return;
  }
  const pMap = state.ensurePlacesById();
  const prevAncestors = state.previousBundle.place_ancestors;
  state.placeAncestors = buildPlaceAncestors(pMap);

  const changedAncestorPlaceIds = new Set<string>();
  for (const pid of Object.keys(state.placeAncestors)) {
    if (!arraysEqualStrings(prevAncestors[pid], state.placeAncestors[pid])) {
      changedAncestorPlaceIds.add(pid);
    }
  }
  for (const pid of Object.keys(prevAncestors)) {
    if (!(pid in state.placeAncestors)) {
      changedAncestorPlaceIds.add(pid);
    }
  }

  const oldPlacesById = new Map<string, Place>(pMap);
  for (const [pid, oldPlace] of state.placesBeforeMutation.entries()) {
    oldPlacesById.set(pid, oldPlace);
  }

  const proximityAffectedByPlaceId = new Map<string, boolean>();
  state.events.forEach((ev, i) => {
    if (ev.place_id && changedAncestorPlaceIds.has(ev.place_id)) {
      const updated: ArchiveEvent = {
        ...ev,
        place_ancestors: [...(state.placeAncestors[ev.place_id] ?? [])],
      };
      state.ensureMutableEvents()[i] = updated;
      state.syncEventInPersonIndex(ev, updated, false);
    }
    if (ev.event_kind === 'residence_anchor' && ev.place_id) {
      let placeProximityAffected = proximityAffectedByPlaceId.get(ev.place_id);
      if (placeProximityAffected === undefined) {
        placeProximityAffected = state.mutatedPlaceIds.has(ev.place_id);
        if (!placeProximityAffected) {
          for (const mPid of state.mutatedPlaceIds) {
            if (
              samePlaceOrWithin15Miles(pMap, ev.place_id, mPid) ||
              samePlaceOrWithin15Miles(oldPlacesById, ev.place_id, mPid) ||
              pMap.get(ev.place_id)?.parent_id === mPid ||
              oldPlacesById.get(ev.place_id)?.parent_id === mPid
            ) {
              placeProximityAffected = true;
              break;
            }
          }
        }
        proximityAffectedByPlaceId.set(ev.place_id, placeProximityAffected);
      }
      if (placeProximityAffected) {
        for (const pt of ev.participants) {
          state.affectedSpanPersonIds.add(pt.person_id);
        }
      }
    }
  });
}

function reconcileEventCounts(state: PatchWorkingState): void {
  const affectedCounts = state.affectedEventCountPersonIds;
  if (affectedCounts.size === 0) {
    return;
  }

  const { idxById } = state.ensurePeopleIndex();
  const eventsByPersonId = state.ensureEventsByPersonId();
  const placeCounts = new Map<string, number>();

  for (const pid of affectedCounts) {
    const pIdx = idxById.get(pid);
    const prev = pIdx !== undefined ? state.people[pIdx] : undefined;
    if (pIdx === undefined || !prev) {
      continue;
    }
    const pEvts = eventsByPersonId.get(pid);
    let primaryPlaceId: string | null = null;
    let nextCount = 0;

    if (pEvts && pEvts.length > 0) {
      nextCount = pEvts.length;
      const [ev0, ev1] = pEvts;
      if (ev0 && !ev1) {
        primaryPlaceId = ev0.place_id ?? null;
      } else if (ev0 && ev1 && nextCount === 2) {
        primaryPlaceId = ev0.place_id || ev1.place_id || null;
      } else {
        placeCounts.clear();
        let bestCount = -1;
        for (const pev of pEvts) {
          const placeId = pev.place_id;
          if (placeId) {
            const count = (placeCounts.get(placeId) ?? 0) + 1;
            placeCounts.set(placeId, count);
            if (count > bestCount) {
              bestCount = count;
              primaryPlaceId = placeId;
            }
          }
        }
      }
    }

    if (prev.event_count !== nextCount || prev.primary_place_id !== primaryPlaceId) {
      state.ensureMutablePeople()[pIdx] = {
        ...prev,
        event_count: nextCount,
        primary_place_id: primaryPlaceId,
      };
    }
  }
}

function reconcilePersonMediaStats(state: PatchWorkingState): void {
  if (state.affectedMediaPersonIds.size === 0) {
    return;
  }
  const { idxById } = state.ensurePeopleIndex();
  const mediaCounts = new Map<string, number>();
  const portraitFromMedia = new Map<string, string>();

  for (const item of state.media) {
    const pids = getMediaPersonIds(item);
    for (const pid of pids) {
      if (!state.affectedMediaPersonIds.has(pid)) {
        continue;
      }
      mediaCounts.set(pid, (mediaCounts.get(pid) ?? 0) + 1);
      if (item.kind === 'portrait' && !portraitFromMedia.has(pid)) {
        portraitFromMedia.set(pid, item.file);
      }
    }
  }

  for (const pid of state.affectedMediaPersonIds) {
    const pIdx = idxById.get(pid);
    const prev = pIdx !== undefined ? state.people[pIdx] : undefined;
    if (pIdx === undefined || !prev) {
      continue;
    }
    if (prev.is_living && state.stripLivingPortraits) {
      if (prev.portrait_url !== null || prev.media_count !== 0 || prev.thumb_url !== null) {
        state.ensureMutablePeople()[pIdx] = { ...prev, portrait_url: null, thumb_url: null, media_count: 0 };
      }
      continue;
    }
    const nextMediaCount = mediaCounts.get(pid) ?? 0;
    let nextPortrait = prev.portrait_url;
    const deletedUrls = state.deletedPortraitUrlByPerson.get(pid);
    if (
      deletedUrls &&
      nextPortrait &&
      deletedUrls.has(nextPortrait) &&
      !state.explicitPortraitPersonIds.has(pid)
    ) {
      nextPortrait = portraitFromMedia.get(pid) ?? null;
    } else if (!nextPortrait) {
      nextPortrait = portraitFromMedia.get(pid) ?? null;
    }
    if (prev.media_count !== nextMediaCount || prev.portrait_url !== nextPortrait) {
      state.ensureMutablePeople()[pIdx] = {
        ...prev,
        media_count: nextMediaCount,
        portrait_url: nextPortrait,
      };
    }
  }
}

function reconcileEventHeroPhotos(state: PatchWorkingState): void {
  if (state.affectedMediaEventIds.size === 0) {
    return;
  }
  const { living } = state.ensurePeopleIndex();
  const evIdxMap = state.ensureEventsIndex();
  const heroByEvent = new Map<string, { file: string; caption: string }>();

  for (const item of state.media) {
    if (
      item.event_id &&
      state.affectedMediaEventIds.has(item.event_id) &&
      EVENT_HERO_MEDIA_KINDS.has(item.kind) &&
      !heroByEvent.has(item.event_id)
    ) {
      heroByEvent.set(item.event_id, { file: item.file, caption: item.caption });
    }
  }

  for (const evId of state.affectedMediaEventIds) {
    const eIdx = evIdxMap.get(evId);
    const prev = eIdx !== undefined ? state.events[eIdx] : undefined;
    if (eIdx === undefined || !prev) {
      continue;
    }
    const hasLiving = prev.participants.some((pt) => living.has(pt.person_id));
    const deletedHeroUrls = state.deletedHeroPhotoByEvent.get(evId);
    if (hasLiving && state.stripLivingPortraits) {
      if (deletedHeroUrls && prev.photo_placeholder_caption !== undefined) {
        const updated: ArchiveEvent = { ...prev };
        delete updated.photo_placeholder_caption;
        state.ensureMutableEvents()[eIdx] = updated;
        state.syncEventInPersonIndex(prev, updated, false);
      }
      continue;
    }
    let nextPhoto = prev.photo_url;
    let nextCaption = prev.photo_placeholder_caption;
    if (deletedHeroUrls && nextPhoto && deletedHeroUrls.has(nextPhoto)) {
      const replacement = heroByEvent.get(evId);
      nextPhoto = replacement?.file;
      nextCaption = replacement?.caption || undefined;
    } else if (!nextPhoto) {
      const fallback = heroByEvent.get(evId);
      if (fallback) {
        nextPhoto = fallback.file;
        if (fallback.caption) {
          nextCaption = fallback.caption;
        }
      }
    }
    if (nextPhoto !== prev.photo_url || nextCaption !== prev.photo_placeholder_caption) {
      const updated: ArchiveEvent = { ...prev };
      if (nextPhoto !== undefined) {
        updated.photo_url = nextPhoto;
      } else {
        delete updated.photo_url;
      }
      if (nextCaption !== undefined) {
        updated.photo_placeholder_caption = nextCaption;
      } else {
        delete updated.photo_placeholder_caption;
      }
      state.ensureMutableEvents()[eIdx] = updated;
      state.syncEventInPersonIndex(prev, updated, false);
    }
  }
}

export function reconcilePersonAndEventDerivedStats(state: PatchWorkingState): void {
  reconcileEventCounts(state);
  reconcilePersonMediaStats(state);
  reconcileEventHeroPhotos(state);
}

export function reconcileResidenceSpans(state: PatchWorkingState): void {
  if (state.affectedSpanPersonIds.size === 0) {
    return;
  }
  const { idxById } = state.ensurePeopleIndex();
  const pMap = state.ensurePlacesById();

  const anchorsByPerson = new Map<string, ResidenceAnchor[]>();
  if (state.hasWarmEventsByPersonId()) {
    const eventsByPersonId = state.ensureEventsByPersonId();
    for (const pid of state.affectedSpanPersonIds) {
      const pEvents = eventsByPersonId.get(pid);
      if (!pEvents) {
        continue;
      }
      let list: ResidenceAnchor[] | undefined;
      for (const ev of pEvents) {
        if (
          ev.event_kind !== 'residence_anchor' ||
          ev.time_min === null ||
          ev.time_max === null ||
          !ev.place_id
        ) {
          continue;
        }
        if (!list) {
          list = [ev as ResidenceAnchor];
          anchorsByPerson.set(pid, list);
        } else {
          list.push(ev as ResidenceAnchor);
        }
      }
    }
  } else {
    for (const ev of state.events) {
      if (
        ev.event_kind !== 'residence_anchor' ||
        ev.time_min === null ||
        ev.time_max === null ||
        !ev.place_id
      ) {
        continue;
      }
      for (const pt of ev.participants) {
        if (!state.affectedSpanPersonIds.has(pt.person_id)) {
          continue;
        }
        let list = anchorsByPerson.get(pt.person_id);
        if (!list) {
          list = [ev as ResidenceAnchor];
          anchorsByPerson.set(pt.person_id, list);
        } else {
          list.push(ev as ResidenceAnchor);
        }
      }
    }
  }

  const placesCacheKey: object = state.placesMutated ? pMap : state.previousBundle.places;
  const pairCache = getProximityPairCache(pMap, placesCacheKey);
  const emptySpans: readonly ResidenceSpan[] = [];
  const recomputedSpansByPerson = new Map<string, readonly ResidenceSpan[]>();
  for (const pid of state.affectedSpanPersonIds) {
    const pIdx = idxById.get(pid);
    const person = pIdx !== undefined ? state.people[pIdx] : undefined;
    if (!person || (!state.includeLivingSpans && person.is_living)) {
      recomputedSpansByPerson.set(pid, emptySpans);
      continue;
    }
    const anchors = anchorsByPerson.get(pid);
    if (anchors && anchors.length > 0) {
      const buf: ResidenceSpan[] = [];
      appendResidenceSpansForPerson(pid, anchors, pMap, pairCache, buf, 0);
      recomputedSpansByPerson.set(pid, buf);
    } else {
      recomputedSpansByPerson.set(pid, emptySpans);
    }
  }

  const existingSpansByPerson = new Map<string, ResidenceSpan[]>();
  for (const span of state.previousBundle.residence_spans) {
    if (state.affectedSpanPersonIds.has(span.person_id) || state.deletedPersonIds.has(span.person_id)) {
      continue;
    }
    let list = existingSpansByPerson.get(span.person_id);
    if (!list) {
      list = [span];
      existingSpansByPerson.set(span.person_id, list);
    } else {
      list.push(span);
    }
  }

  const nextSpans: ResidenceSpan[] = [];
  let spanIdx = 0;
  for (const person of state.people) {
    const personSpans = state.affectedSpanPersonIds.has(person.id)
      ? (recomputedSpansByPerson.get(person.id) ?? emptySpans)
      : (existingSpansByPerson.get(person.id) ?? emptySpans);
    for (const span of personSpans) {
      spanIdx += 1;
      const expectedId = `span_${String(spanIdx).padStart(4, '0')}`;
      nextSpans.push(span.id === expectedId ? span : { ...span, id: expectedId });
    }
  }
  state.residenceSpans = nextSpans;
}

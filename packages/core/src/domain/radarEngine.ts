import { haversineMiles, intervalsOverlap } from '../edtf.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  ConfidenceTier,
  CoPresenceItem,
  KinshipRelation,
  Person,
  Place,
  RadarSnapshot,
} from '../schemas/entities.js';

const RING_CAP = 8;

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const TIER_PRIORITY: Record<ConfidenceTier, number> = {
  Confirmed: 3,
  Inferred: 2,
  Possible: 1,
};

interface IndexedPersonalEvent {
  readonly event: ArchiveEvent;
  readonly ancestorSet: ReadonlySet<string>;
}

interface CompiledRadarIndex {
  readonly eventsRef: ArchiveBundle['events'];
  readonly eventsLength: number;
  readonly spansRef: ArchiveBundle['residence_spans'];
  readonly kinshipRef: ArchiveBundle['kinship'];
  readonly kinshipLength: number;
  readonly ancestorsRef: ArchiveBundle['place_ancestors'];
  readonly directByFrom: ReadonlyMap<string, ReadonlyMap<string, KinshipRelation>>;
  readonly parentsByChild: ReadonlyMap<string, ReadonlySet<string>>;
  readonly personalAndFamilyEvents: readonly IndexedPersonalEvent[];
  readonly localEvents: readonly ArchiveEvent[];
  readonly macroEvents: readonly ArchiveEvent[];
  readonly ancestorSetByPlaceId: ReadonlyMap<string, ReadonlySet<string>>;
}

const radarIndexCache = new WeakMap<ArchiveBundle, CompiledRadarIndex>();

function buildRadarIndex(bundle: ArchiveBundle): CompiledRadarIndex {
  const directByFrom = new Map<string, Map<string, KinshipRelation>>();
  const parentsByChild = new Map<string, Set<string>>();

  for (const edge of bundle.kinship) {
    let toMap = directByFrom.get(edge.from);
    if (!toMap) {
      toMap = new Map<string, KinshipRelation>();
      directByFrom.set(edge.from, toMap);
    }
    if (!toMap.has(edge.to)) {
      toMap.set(edge.to, edge.relation);
    }
    if (edge.relation === 'child') {
      let parents = parentsByChild.get(edge.from);
      if (!parents) {
        parents = new Set<string>();
        parentsByChild.set(edge.from, parents);
      }
      parents.add(edge.to);
    }
  }

  const personalAndFamilyEvents: IndexedPersonalEvent[] = [];
  const localEvents: ArchiveEvent[] = [];
  const macroEvents: ArchiveEvent[] = [];

  for (const ev of bundle.events) {
    if (ev.scope === 'personal' || ev.scope === 'family') {
      const anc = ev.place_ancestors;
      personalAndFamilyEvents.push({
        event: ev,
        ancestorSet: anc && anc.length > 0 ? new Set(anc) : EMPTY_STRING_SET,
      });
    } else if (ev.scope === 'local' || ev.scope === 'state') {
      localEvents.push(ev);
    } else if (ev.scope === 'national' || ev.scope === 'global') {
      macroEvents.push(ev);
    }
  }

  const ancestorSetByPlaceId = new Map<string, ReadonlySet<string>>();
  if (bundle.place_ancestors) {
    for (const [placeId, ancestors] of Object.entries(bundle.place_ancestors)) {
      ancestorSetByPlaceId.set(placeId, ancestors.length > 0 ? new Set(ancestors) : EMPTY_STRING_SET);
    }
  }

  return {
    eventsRef: bundle.events,
    eventsLength: bundle.events.length,
    spansRef: bundle.residence_spans,
    kinshipRef: bundle.kinship,
    kinshipLength: bundle.kinship.length,
    ancestorsRef: bundle.place_ancestors,
    directByFrom,
    parentsByChild,
    personalAndFamilyEvents,
    localEvents,
    macroEvents,
    ancestorSetByPlaceId,
  };
}

function getOrBuildRadarIndex(bundle: ArchiveBundle): CompiledRadarIndex {
  const cached = radarIndexCache.get(bundle);
  if (
    cached &&
    cached.eventsRef === bundle.events &&
    cached.eventsLength === bundle.events.length &&
    cached.spansRef === bundle.residence_spans &&
    cached.kinshipRef === bundle.kinship &&
    cached.kinshipLength === bundle.kinship.length &&
    cached.ancestorsRef === bundle.place_ancestors
  ) {
    return cached;
  }
  const built = buildRadarIndex(bundle);
  radarIndexCache.set(bundle, built);
  return built;
}

function getKinshipInfoFromIndex(
  index: CompiledRadarIndex,
  fromPersonId: string,
  toPersonId: string
): { label: string; rank: number } {
  const direct = index.directByFrom.get(fromPersonId)?.get(toPersonId);
  if (direct) {
    if (direct === 'spouse') {
      return { label: 'Spouse', rank: 1 };
    }
    if (direct === 'parent') {
      return { label: 'Child', rank: 1 };
    }
    if (direct === 'child') {
      return { label: 'Parent', rank: 1 };
    }
  }
  const myParents = index.parentsByChild.get(fromPersonId);
  if (myParents && myParents.size > 0) {
    const theirParents = index.parentsByChild.get(toPersonId);
    if (theirParents && theirParents.size > 0) {
      const [smaller, larger] =
        myParents.size <= theirParents.size ? [myParents, theirParents] : [theirParents, myParents];
      for (const parentId of smaller) {
        if (larger.has(parentId)) {
          return { label: 'Sibling', rank: 2 };
        }
      }
    }
  }
  return { label: 'Relative', rank: 3 };
}

export function getKinshipInfo(
  bundle: ArchiveBundle,
  fromPersonId: string,
  toPersonId: string
): { label: string; rank: number } {
  return getKinshipInfoFromIndex(getOrBuildRadarIndex(bundle), fromPersonId, toPersonId);
}

function placesMatchSpatial(
  pA: Place | undefined,
  pB: Place | undefined,
  ancA: readonly string[],
  ancBSet: ReadonlySet<string>,
  placesById: ReadonlyMap<string, Place>
): { matched: boolean; distanceMiles: number | null } {
  if (!pA || !pB) {
    return { matched: false, distanceMiles: null };
  }
  if (pA.id === pB.id) {
    return { matched: true, distanceMiles: 0 };
  }
  const dist = haversineMiles(pA.lat, pA.lng, pB.lat, pB.lng);
  if (dist <= 15) {
    return { matched: true, distanceMiles: Math.round(dist * 10) / 10 };
  }
  if (ancA.length > 0 && ancBSet.size > 0) {
    const sharedCounty = ancA.find(
      (id) => ancBSet.has(id) && (placesById.get(id)?.place_type === 'county' || id.includes('county'))
    );
    if (sharedCounty) {
      return { matched: true, distanceMiles: Math.round(dist * 10) / 10 };
    }
  }
  if (
    pA.parent_id &&
    pA.parent_id === pB.parent_id &&
    pA.place_type !== 'state' &&
    pA.place_type !== 'country'
  ) {
    return { matched: true, distanceMiles: Math.round(dist * 10) / 10 };
  }
  return { matched: false, distanceMiles: null };
}

function computeCoPresenceWithIndex(
  bundle: ArchiveBundle,
  index: CompiledRadarIndex,
  activeEvent: ArchiveEvent,
  focusedPersonId: string,
  peopleById: ReadonlyMap<string, Person>,
  placesById: ReadonlyMap<string, Place>
): CoPresenceItem[] {
  const activePlace = activeEvent.place_id ? placesById.get(activeEvent.place_id) : undefined;
  const activeAncestors = activeEvent.place_ancestors ?? [];
  const bestByPerson = new Map<string, CoPresenceItem>();

  const registerCandidate = (
    personId: string,
    tier: ConfidenceTier,
    distanceMiles: number | null,
    sameHousehold: boolean,
    placeId: string | null,
    matchedEventId: string | null
  ): void => {
    if (personId === focusedPersonId) {
      return;
    }
    const prev = bestByPerson.get(personId);
    if (prev) {
      const nextPriority = TIER_PRIORITY[tier];
      const prevPriority = TIER_PRIORITY[prev.tier];
      if (
        nextPriority < prevPriority ||
        (nextPriority === prevPriority && (!sameHousehold || prev.sameHousehold))
      ) {
        return;
      }
      bestByPerson.set(personId, {
        person: prev.person,
        tier,
        distanceMiles,
        sameHousehold,
        kinshipLabel: prev.kinshipLabel,
        kinshipRank: prev.kinshipRank,
        placeId,
        matchedEventId,
      });
      return;
    }
    const person = peopleById.get(personId);
    if (!person) {
      return;
    }
    const kin = getKinshipInfoFromIndex(index, focusedPersonId, personId);
    bestByPerson.set(personId, {
      person,
      tier,
      distanceMiles,
      sameHousehold,
      kinshipLabel: kin.label,
      kinshipRank: kin.rank,
      placeId,
      matchedEventId,
    });
  };

  for (const pt of activeEvent.participants) {
    registerCandidate(pt.person_id, 'Confirmed', 0, true, activeEvent.place_id, activeEvent.id);
  }

  for (const indexed of index.personalAndFamilyEvents) {
    const ev = indexed.event;
    if (ev.id === activeEvent.id) {
      continue;
    }
    if (!intervalsOverlap(activeEvent.time_min, activeEvent.time_max, ev.time_min, ev.time_max, 180)) {
      continue;
    }
    const evPlace = ev.place_id ? placesById.get(ev.place_id) : undefined;
    const spatial = placesMatchSpatial(
      activePlace,
      evPlace,
      activeAncestors,
      indexed.ancestorSet,
      placesById
    );
    if (!spatial.matched) {
      continue;
    }

    const exactTime = intervalsOverlap(
      activeEvent.time_min,
      activeEvent.time_max,
      ev.time_min,
      ev.time_max,
      0
    );
    const tier: ConfidenceTier = exactTime ? 'Confirmed' : 'Inferred';
    for (const pt of ev.participants) {
      const sameHouse = spatial.distanceMiles === 0 && (pt.role === 'household' || pt.role === 'spouse');
      registerCandidate(pt.person_id, tier, spatial.distanceMiles, sameHouse, ev.place_id, ev.id);
    }
  }

  for (const span of bundle.residence_spans) {
    if (!intervalsOverlap(activeEvent.time_min, activeEvent.time_max, span.time_min, span.time_max, 0)) {
      continue;
    }
    const spPlace = placesById.get(span.place_id);
    const spAncSet = index.ancestorSetByPlaceId.get(span.place_id) ?? EMPTY_STRING_SET;
    const spatial = placesMatchSpatial(activePlace, spPlace, activeAncestors, spAncSet, placesById);
    if (!spatial.matched) {
      continue;
    }
    registerCandidate(
      span.person_id,
      span.confidence_tier,
      spatial.distanceMiles,
      spatial.distanceMiles === 0,
      span.place_id,
      span.from_event_id
    );
  }

  return [...bestByPerson.values()].toSorted((a, b) => {
    if (a.sameHousehold !== b.sameHousehold) {
      return a.sameHousehold ? -1 : 1;
    }
    const da = a.distanceMiles ?? 9999;
    const db = b.distanceMiles ?? 9999;
    if (da !== db) {
      return da - db;
    }
    if (a.kinshipRank !== b.kinshipRank) {
      return a.kinshipRank - b.kinshipRank;
    }
    return TIER_PRIORITY[b.tier] - TIER_PRIORITY[a.tier];
  });
}

/**
 * Computes and sorts all co-present people for `activeEvent` using the WeakMap-cached
 * radar index without scanning local/state or national/global context events.
 *
 * @remarks
 * Operates on the living-person privacy state already present in `bundle` (pre-filtered
 * for `'public'` bundles or raw for `'private'` bundles).
 */
export function computeCoPresenceForEvent(
  bundle: ArchiveBundle,
  activeEvent: ArchiveEvent | null,
  focusedPersonId: string,
  peopleById: ReadonlyMap<string, Person>,
  placesById: ReadonlyMap<string, Place>
): CoPresenceItem[] {
  if (!activeEvent || activeEvent.time_min === null || activeEvent.time_max === null) {
    return [];
  }
  const index = getOrBuildRadarIndex(bundle);
  return computeCoPresenceWithIndex(bundle, index, activeEvent, focusedPersonId, peopleById, placesById);
}

export function computeRadarForEvent(
  bundle: ArchiveBundle,
  activeEvent: ArchiveEvent | null,
  focusedPersonId: string,
  peopleById: ReadonlyMap<string, Person>,
  placesById: ReadonlyMap<string, Place>
): RadarSnapshot {
  if (!activeEvent || activeEvent.time_min === null || activeEvent.time_max === null) {
    return {
      coPresenceVisible: [],
      coPresenceOverflow: [],
      localVisible: [],
      localOverflow: [],
      macroVisible: [],
      macroOverflow: [],
    };
  }

  const index = getOrBuildRadarIndex(bundle);
  const coAll = computeCoPresenceWithIndex(
    bundle,
    index,
    activeEvent,
    focusedPersonId,
    peopleById,
    placesById
  );

  const activePlace = activeEvent.place_id ? placesById.get(activeEvent.place_id) : undefined;
  const activeAncestors = activeEvent.place_ancestors ?? [];
  const activeAncSet = new Set(activeAncestors);

  const isCountryPlace = (placeId: string): boolean => placesById.get(placeId)?.place_type === 'country';

  const localAll = index.localEvents
    .filter((ev) => {
      if (!intervalsOverlap(activeEvent.time_min, activeEvent.time_max, ev.time_min, ev.time_max, 365)) {
        return false;
      }
      if (!activePlace || !ev.place_id) {
        return false;
      }
      if (activeAncSet.has(ev.place_id)) {
        return !isCountryPlace(ev.place_id);
      }
      const evAnc = ev.place_ancestors ?? [];
      return evAnc.some((id) => activeAncSet.has(id) && !isCountryPlace(id));
    })
    .toSorted((a, b) => (b.severity_rank ?? 0) - (a.severity_rank ?? 0));

  const macroAll = index.macroEvents
    .filter((ev) =>
      intervalsOverlap(activeEvent.time_min, activeEvent.time_max, ev.time_min, ev.time_max, 180)
    )
    .toSorted((a, b) => (b.severity_rank ?? 0) - (a.severity_rank ?? 0));

  return {
    coPresenceVisible: coAll.slice(0, RING_CAP),
    coPresenceOverflow: coAll.slice(RING_CAP),
    localVisible: localAll.slice(0, RING_CAP),
    localOverflow: localAll.slice(RING_CAP),
    macroVisible: macroAll.slice(0, RING_CAP),
    macroOverflow: macroAll.slice(RING_CAP),
  };
}

export function getEventsForPerson(bundle: ArchiveBundle, personId: string): ArchiveEvent[] {
  return bundle.events
    .filter((ev) => ev.participants.some((p) => p.person_id === personId))
    .toSorted((a, b) => {
      const am = a.time_min ?? Number.MAX_SAFE_INTEGER;
      const bm = b.time_min ?? Number.MAX_SAFE_INTEGER;
      return am - bm;
    });
}

export function findNearestEventForPerson(
  bundle: ArchiveBundle,
  personId: string,
  targetTimeMin: number | null
): ArchiveEvent | null {
  const list = getEventsForPerson(bundle, personId);
  const [first] = list;
  if (!first) {
    return null;
  }
  if (targetTimeMin === null) {
    return first;
  }
  let best = first;
  let bestDiff = Math.abs((best.time_min ?? targetTimeMin) - targetTimeMin);
  for (const ev of list) {
    if (ev.time_min === null) {
      continue;
    }
    const diff = Math.abs(ev.time_min - targetTimeMin);
    if (diff < bestDiff) {
      best = ev;
      bestDiff = diff;
    }
  }
  return best;
}

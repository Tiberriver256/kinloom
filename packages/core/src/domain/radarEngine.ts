import { haversineMiles, intervalsOverlap } from '../edtf.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  ConfidenceTier,
  CoPresenceItem,
  KinshipRelation,
  Person,
  Place,
  ResidenceSpan,
} from '../schemas/entities.js';

const EMPTY_STRING_SET: ReadonlySet<string> = new Set();

const TIER_PRIORITY: Record<ConfidenceTier, number> = {
  Confirmed: 3,
  Inferred: 2,
  Possible: 1,
};

interface SpatialMatchResult {
  readonly matched: boolean;
  readonly distanceMiles: number | null;
}

interface IndexedPersonalEvent {
  readonly event: ArchiveEvent;
  readonly ancestorSet: ReadonlySet<string>;
  readonly usesCanonicalPlaceAncestors: boolean;
}

interface IndexedIntervalEntry<T> {
  readonly item: T;
  readonly timeMin: number;
  readonly timeMax: number;
  readonly order: number;
}

interface IntervalTreeNode<T> {
  readonly entry: IndexedIntervalEntry<T>;
  readonly timeMin: number;
  readonly timeMax: number;
  readonly subtreeMax: number;
  readonly left: IntervalTreeNode<T> | null;
  readonly right: IntervalTreeNode<T> | null;
}

interface CompiledRadarIndex {
  readonly eventsRef: ArchiveBundle['events'];
  readonly eventsLength: number;
  readonly spansRef: ArchiveBundle['residence_spans'];
  readonly spansLength: number;
  readonly kinshipRef: ArchiveBundle['kinship'];
  readonly kinshipLength: number;
  readonly ancestorsRef: ArchiveBundle['place_ancestors'];
  readonly directByFrom: ReadonlyMap<string, ReadonlyMap<string, KinshipRelation>>;
  readonly parentsByChild: ReadonlyMap<string, ReadonlySet<string>>;
  readonly eventIntervalRoot: IntervalTreeNode<IndexedPersonalEvent> | null;
  readonly spanIntervalRoot: IntervalTreeNode<ResidenceSpan> | null;
  readonly ancestorSetByPlaceId: ReadonlyMap<string, ReadonlySet<string>>;
}

const radarIndexCache = new WeakMap<ArchiveBundle, CompiledRadarIndex>();

function buildTemporalIntervalIndex<T>(
  rawEntries: readonly IndexedIntervalEntry<T>[]
): IntervalTreeNode<T> | null {
  if (rawEntries.length === 0) {
    return null;
  }

  const entries = [...rawEntries].sort((a, b) =>
    a.timeMin < b.timeMin ? -1 : a.timeMin > b.timeMin ? 1 : a.order - b.order
  );

  const buildNode = (lo: number, hi: number): IntervalTreeNode<T> | null => {
    if (lo > hi) {
      return null;
    }
    const mid = (lo + hi) >> 1;
    const entry = entries[mid];
    if (!entry) {
      return null;
    }
    const left = buildNode(lo, mid - 1);
    const right = buildNode(mid + 1, hi);
    const subtreeMax = Math.max(
      entry.timeMax,
      left ? left.subtreeMax : Number.NEGATIVE_INFINITY,
      right ? right.subtreeMax : Number.NEGATIVE_INFINITY
    );
    return {
      entry,
      timeMin: entry.timeMin,
      timeMax: entry.timeMax,
      subtreeMax,
      left,
      right,
    };
  };

  return buildNode(0, entries.length - 1);
}

function queryTemporalIntervalIndex<T>(
  root: IntervalTreeNode<T> | null,
  queryMin: number,
  queryMax: number
): IndexedIntervalEntry<T>[] {
  const results: IndexedIntervalEntry<T>[] = [];
  if (!root) {
    return results;
  }

  const stack: IntervalTreeNode<T>[] = [root];
  for (let node = stack.pop(); node !== undefined; node = stack.pop()) {
    if (node.subtreeMax < queryMin) {
      continue;
    }
    if (node.right && node.timeMin <= queryMax && node.right.subtreeMax >= queryMin) {
      stack.push(node.right);
    }
    if (node.timeMin <= queryMax && node.timeMax >= queryMin) {
      results.push(node.entry);
    }
    if (node.left && node.left.subtreeMax >= queryMin) {
      stack.push(node.left);
    }
  }

  if (results.length > 1) {
    results.sort((a, b) => a.order - b.order);
  }
  return results;
}

function resolveEventAncestorSet(
  anc: readonly string[] | undefined,
  canonicalSet: ReadonlySet<string> | undefined
): { ancestorSet: ReadonlySet<string>; usesCanonicalPlaceAncestors: boolean } {
  if (anc === undefined) {
    return {
      ancestorSet: canonicalSet ?? EMPTY_STRING_SET,
      usesCanonicalPlaceAncestors: true,
    };
  }
  if (anc.length === 0) {
    return {
      ancestorSet: EMPTY_STRING_SET,
      usesCanonicalPlaceAncestors: !canonicalSet || canonicalSet.size === 0,
    };
  }
  if (canonicalSet && canonicalSet.size === anc.length) {
    const deduped = new Set(anc);
    if (deduped.size === canonicalSet.size && anc.every((id) => canonicalSet.has(id))) {
      return { ancestorSet: canonicalSet, usesCanonicalPlaceAncestors: true };
    }
    return { ancestorSet: deduped, usesCanonicalPlaceAncestors: false };
  }
  return { ancestorSet: new Set(anc), usesCanonicalPlaceAncestors: false };
}

function buildRadarIndex(bundle: ArchiveBundle): CompiledRadarIndex {
  const directByFrom = new Map<string, Map<string, KinshipRelation>>();
  const explicitDirect = new Map<string, Set<string>>();
  const parentsByChild = new Map<string, Set<string>>();

  const addParent = (childId: string, parentId: string): void => {
    let parents = parentsByChild.get(childId);
    if (!parents) {
      parents = new Set<string>();
      parentsByChild.set(childId, parents);
    }
    parents.add(parentId);
  };

  for (const edge of bundle.kinship) {
    let toMap = directByFrom.get(edge.from);
    if (!toMap) {
      toMap = new Map<string, KinshipRelation>();
      directByFrom.set(edge.from, toMap);
    }
    let expSet = explicitDirect.get(edge.from);
    if (!expSet) {
      expSet = new Set<string>();
      explicitDirect.set(edge.from, expSet);
    }
    if (!expSet.has(edge.to)) {
      expSet.add(edge.to);
      toMap.set(edge.to, edge.relation);
    }

    const inverse: KinshipRelation =
      edge.relation === 'parent' ? 'child' : edge.relation === 'child' ? 'parent' : 'spouse';
    let invMap = directByFrom.get(edge.to);
    if (!invMap) {
      invMap = new Map<string, KinshipRelation>();
      directByFrom.set(edge.to, invMap);
    }
    if (!invMap.has(edge.from)) {
      invMap.set(edge.from, inverse);
    }

    if (edge.relation === 'child') {
      addParent(edge.from, edge.to);
    } else if (edge.relation === 'parent') {
      addParent(edge.to, edge.from);
    }
  }

  const ancestorSetByPlaceId = new Map<string, ReadonlySet<string>>();
  if (bundle.place_ancestors) {
    for (const [placeId, ancestors] of Object.entries(bundle.place_ancestors)) {
      ancestorSetByPlaceId.set(placeId, ancestors.length > 0 ? new Set(ancestors) : EMPTY_STRING_SET);
    }
  }

  const indexedEvents: IndexedIntervalEntry<IndexedPersonalEvent>[] = [];
  for (let i = 0; i < bundle.events.length; i += 1) {
    const ev = bundle.events[i];
    if (!ev || (ev.scope !== 'personal' && ev.scope !== 'family')) {
      continue;
    }
    if (
      ev.time_min === null ||
      ev.time_max === null ||
      !Number.isFinite(ev.time_min) ||
      !Number.isFinite(ev.time_max)
    ) {
      continue;
    }
    const canonicalSet = ev.place_id ? ancestorSetByPlaceId.get(ev.place_id) : undefined;
    const { ancestorSet, usesCanonicalPlaceAncestors } = resolveEventAncestorSet(
      ev.place_ancestors,
      canonicalSet
    );
    indexedEvents.push({
      item: {
        event: ev,
        ancestorSet,
        usesCanonicalPlaceAncestors,
      },
      timeMin: ev.time_min,
      timeMax: ev.time_max,
      order: i,
    });
  }

  const indexedSpans: IndexedIntervalEntry<ResidenceSpan>[] = [];
  for (let i = 0; i < bundle.residence_spans.length; i += 1) {
    const span = bundle.residence_spans[i];
    if (
      !span ||
      typeof span.time_min !== 'number' ||
      typeof span.time_max !== 'number' ||
      !Number.isFinite(span.time_min) ||
      !Number.isFinite(span.time_max)
    ) {
      continue;
    }
    indexedSpans.push({
      item: span,
      timeMin: span.time_min,
      timeMax: span.time_max,
      order: i,
    });
  }

  return {
    eventsRef: bundle.events,
    eventsLength: bundle.events.length,
    spansRef: bundle.residence_spans,
    spansLength: bundle.residence_spans.length,
    kinshipRef: bundle.kinship,
    kinshipLength: bundle.kinship.length,
    ancestorsRef: bundle.place_ancestors,
    directByFrom,
    parentsByChild,
    eventIntervalRoot: buildTemporalIntervalIndex(indexedEvents),
    spanIntervalRoot: buildTemporalIntervalIndex(indexedSpans),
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
    cached.spansLength === bundle.residence_spans.length &&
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

function placesMatchSpatial(
  pA: Place | undefined,
  pB: Place | undefined,
  ancA: readonly string[],
  ancBSet: ReadonlySet<string>,
  placesById: ReadonlyMap<string, Place>
): SpatialMatchResult {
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
  index: CompiledRadarIndex,
  activeEvent: ArchiveEvent,
  activeTimeMin: number,
  activeTimeMax: number,
  focusedPersonId: string,
  peopleById: ReadonlyMap<string, Person>,
  placesById: ReadonlyMap<string, Place>
): CoPresenceItem[] {
  const activePlace = activeEvent.place_id ? placesById.get(activeEvent.place_id) : undefined;
  const activeAncestors =
    activeEvent.place_ancestors ??
    (activeEvent.place_id ? index.ancestorsRef?.[activeEvent.place_id] : undefined) ??
    [];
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

  if (activePlace) {
    const spatialCacheByPlaceId = new Map<string, SpatialMatchResult>();
    const matchPlaceSpatial = (
      candidatePlaceId: string,
      candidateAncSet: ReadonlySet<string>,
      usePlaceCache: boolean
    ): SpatialMatchResult => {
      if (usePlaceCache) {
        const cached = spatialCacheByPlaceId.get(candidatePlaceId);
        if (cached !== undefined) {
          return cached;
        }
        const computed = placesMatchSpatial(
          activePlace,
          placesById.get(candidatePlaceId),
          activeAncestors,
          candidateAncSet,
          placesById
        );
        spatialCacheByPlaceId.set(candidatePlaceId, computed);
        return computed;
      }
      return placesMatchSpatial(
        activePlace,
        placesById.get(candidatePlaceId),
        activeAncestors,
        candidateAncSet,
        placesById
      );
    };

    const overlappingEvents = queryTemporalIntervalIndex(
      index.eventIntervalRoot,
      activeTimeMin - 180,
      activeTimeMax + 180
    );
    for (const entry of overlappingEvents) {
      const indexed = entry.item;
      const ev = indexed.event;
      if (ev.id === activeEvent.id || !ev.place_id) {
        continue;
      }
      if (!intervalsOverlap(activeTimeMin, activeTimeMax, ev.time_min, ev.time_max, 180)) {
        continue;
      }
      const spatial = matchPlaceSpatial(
        ev.place_id,
        indexed.ancestorSet,
        indexed.usesCanonicalPlaceAncestors
      );
      if (!spatial.matched) {
        continue;
      }

      const exactTime = intervalsOverlap(activeTimeMin, activeTimeMax, ev.time_min, ev.time_max, 0);
      const tier: ConfidenceTier = exactTime ? 'Confirmed' : 'Inferred';
      for (const pt of ev.participants) {
        const sameHouse = spatial.distanceMiles === 0 && (pt.role === 'household' || pt.role === 'spouse');
        registerCandidate(pt.person_id, tier, spatial.distanceMiles, sameHouse, ev.place_id, ev.id);
      }
    }

    const overlappingSpans = queryTemporalIntervalIndex(index.spanIntervalRoot, activeTimeMin, activeTimeMax);
    for (const entry of overlappingSpans) {
      const span = entry.item;
      if (!intervalsOverlap(activeTimeMin, activeTimeMax, span.time_min, span.time_max, 0)) {
        continue;
      }
      const spAncSet = index.ancestorSetByPlaceId.get(span.place_id) ?? EMPTY_STRING_SET;
      const spatial = matchPlaceSpatial(span.place_id, spAncSet, true);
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
  return computeCoPresenceWithIndex(
    index,
    activeEvent,
    activeEvent.time_min,
    activeEvent.time_max,
    focusedPersonId,
    peopleById,
    placesById
  );
}

interface CachedPersonEventsIndex {
  readonly eventsRef: ArchiveBundle['events'];
  readonly eventsLen: number;
  readonly byPersonId: ReadonlyMap<string, readonly ArchiveEvent[]>;
}

const personEventsIndexCache = new WeakMap<ArchiveBundle, CachedPersonEventsIndex>();

function getOrBuildPersonEventsIndex(bundle: ArchiveBundle): ReadonlyMap<string, readonly ArchiveEvent[]> {
  const cached = personEventsIndexCache.get(bundle);
  if (cached && cached.eventsRef === bundle.events && cached.eventsLen === bundle.events.length) {
    return cached.byPersonId;
  }

  const byPersonId = new Map<string, ArchiveEvent[]>();
  const events = bundle.events;
  for (let i = 0; i < events.length; i += 1) {
    const ev = events[i];
    if (!ev) {
      continue;
    }
    const participants = ev.participants;
    if (participants.length === 1) {
      const pid = participants[0]?.person_id;
      if (pid) {
        let bucket = byPersonId.get(pid);
        if (!bucket) {
          bucket = [];
          byPersonId.set(pid, bucket);
        }
        bucket.push(ev);
      }
      continue;
    }
    const seen = participants.length > 1 ? new Set<string>() : null;
    for (let j = 0; j < participants.length; j += 1) {
      const pid = participants[j]?.person_id;
      if (!pid || (seen && seen.has(pid))) {
        continue;
      }
      seen?.add(pid);
      let bucket = byPersonId.get(pid);
      if (!bucket) {
        bucket = [];
        byPersonId.set(pid, bucket);
      }
      bucket.push(ev);
    }
  }

  for (const list of byPersonId.values()) {
    if (list.length > 1) {
      list.sort((a, b) => {
        const am = a.time_min ?? Number.MAX_SAFE_INTEGER;
        const bm = b.time_min ?? Number.MAX_SAFE_INTEGER;
        return am - bm;
      });
    }
  }

  personEventsIndexCache.set(bundle, {
    eventsRef: bundle.events,
    eventsLen: bundle.events.length,
    byPersonId,
  });
  return byPersonId;
}

export function getEventsForPerson(bundle: ArchiveBundle, personId: string): ArchiveEvent[] {
  const list = getOrBuildPersonEventsIndex(bundle).get(personId);
  return list ? list.slice() : [];
}

export function findNearestEventForPerson(
  bundle: ArchiveBundle,
  personId: string,
  targetTimeMin: number | null
): ArchiveEvent | null {
  const list = getOrBuildPersonEventsIndex(bundle).get(personId);
  const first = list?.[0];
  if (!first || !list) {
    return null;
  }
  if (targetTimeMin === null) {
    return first;
  }
  let best = first;
  let bestDiff = Math.abs((best.time_min ?? targetTimeMin) - targetTimeMin);
  for (let i = 0; i < list.length; i += 1) {
    const ev = list[i];
    if (!ev || ev.time_min === null) {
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

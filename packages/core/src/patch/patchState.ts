import { getCurrentReferenceYear, parseIsoReferenceYear } from '../clock.js';
import { compareArchiveEvents } from '../compile/enrichment.js';
import { collectLivingNames, compileLivingNamePattern } from '../privacy.js';
import type { KinloomSiteConfig, PrivacyConfig } from '../schemas/config.js';
import type {
  ArchiveBundle,
  ArchiveEvent,
  BuildMode,
  KinshipEdge,
  MediaItem,
  Narrative,
  Person,
  Place,
  ResidenceSpan,
  SourceRecord,
} from '../schemas/entities.js';
import { deriveKinshipEdgeId } from '../schemas/pureHelpers.js';
import type { EntityPayload, EntityType, RevisionAction } from '../schemas/revisions.js';

export interface BundlePatchMutation {
  revision_id?: number | undefined;
  entity_type: EntityType;
  entity_id: string;
  action: RevisionAction;
  before_json?: EntityPayload | null | undefined;
  after_json: EntityPayload | null;
  has_primary_source?: boolean | undefined;
}

export interface PatchCompiledBundleOptions {
  generatedAt?: string | undefined;
  referenceYear?: number | undefined;
  legacyContainerSourceIds?: ReadonlySet<string> | undefined;
  /**
   * Authoritative living-person names (full_name and alt_names) from raw storage.
   * When incrementally patching an already-redacted `'public'` bundle, pre-existing
   * living people already have `full_name === 'Living'` and `alt_names === []`, so
   * callers should supply `livingNames` (e.g. via `collectLivingNames(rawPeople)`)
   * or fall back to a full `compileArchive` rebuild so newly created or updated
   * narratives, sources, and events scrub pre-existing living names.
   */
  livingNames?: readonly string[] | undefined;
}

const COW_INDEX_COMPACT_THRESHOLD = 256;
const COW_DELETED = -1;

export interface CowIndex {
  readonly base: Map<string, number>;
  readonly delta: Map<string, number> | null;
}

export interface BundleIndexMemo {
  peopleIdxById: Map<string, number> | null;
  livingIds: Set<string> | null;
  eventsIdxById: Map<string, number> | null;
  eventsByPersonId: Map<string, ArchiveEvent[]> | null;
  placesById: Map<string, Place> | null;
  placesIdxById: Map<string, number> | null;
  sourcesIdxById: Map<string, number> | null;
  kinshipIdxById: CowIndex | null;
  mediaIdxById: Map<string, number> | null;
  narrativesIdxById: Map<string, number> | null;
  publicLivingPatternComputed: boolean;
  publicLivingPattern: RegExp | null;
}

const bundleIndexCache = new WeakMap<ArchiveBundle, BundleIndexMemo>();

function getOrCreateBundleMemo(bundle: ArchiveBundle): BundleIndexMemo {
  let memo = bundleIndexCache.get(bundle);
  if (!memo) {
    memo = {
      peopleIdxById: null,
      livingIds: null,
      eventsIdxById: null,
      eventsByPersonId: null,
      placesById: null,
      placesIdxById: null,
      sourcesIdxById: null,
      kinshipIdxById: null,
      mediaIdxById: null,
      narrativesIdxById: null,
      publicLivingPatternComputed: false,
      publicLivingPattern: null,
    };
    bundleIndexCache.set(bundle, memo);
  }
  return memo;
}

export function attachBundleIndexMemo(bundle: ArchiveBundle, memo: BundleIndexMemo): void {
  bundleIndexCache.set(bundle, memo);
}

export function setTombstone<T>(arr: T[], idx: number): void {
  (arr as Array<T | undefined>)[idx] = undefined;
}

export function compactInPlace<T>(arr: T[]): void {
  let write = 0;
  for (let read = 0; read < arr.length; read += 1) {
    const item = arr[read];
    if (item !== undefined) {
      if (write !== read) {
        arr[write] = item;
      }
      write += 1;
    }
  }
  arr.length = write;
}

export interface PatchWorkingState {
  readonly previousBundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: BuildMode;
  readonly privacy: PrivacyConfig;
  readonly stripLivingPortraits: boolean;
  readonly includeLivingSpans: boolean;
  readonly legacyContainerSourceIds?: ReadonlySet<string> | undefined;

  readonly people: readonly Person[];
  readonly events: readonly ArchiveEvent[];
  readonly places: readonly Place[];
  readonly sources: readonly SourceRecord[];
  readonly kinship: readonly KinshipEdge[];
  readonly media: readonly MediaItem[];
  readonly narratives: readonly Narrative[] | undefined;
  ensureMutablePeople(): Person[];
  ensureMutableEvents(): ArchiveEvent[];
  ensureMutablePlaces(): Place[];
  ensureMutableSources(): SourceRecord[];
  ensureMutableKinship(): KinshipEdge[];
  ensureMutableMedia(): MediaItem[];
  ensureMutableNarratives(): Narrative[];
  getFinalCollections(): {
    people: Person[];
    events: ArchiveEvent[];
    places: Place[];
    sources: SourceRecord[];
    kinship: KinshipEdge[];
    media: MediaItem[];
    narratives: Narrative[] | undefined;
  };
  placeAncestors: Record<string, string[]>;
  residenceSpans: ResidenceSpan[];
  getUncitedKeys(): Set<string>;
  readonly hasUncitedChanges: () => boolean;
  markUncitedChanged(): void;

  readonly affectedEventCountPersonIds: Set<string>;
  readonly affectedSpanPersonIds: Set<string>;
  readonly affectedMediaPersonIds: Set<string>;
  readonly affectedMediaEventIds: Set<string>;
  readonly explicitPortraitPersonIds: Set<string>;
  readonly deletedPortraitUrlByPerson: Map<string, Set<string>>;
  readonly deletedHeroPhotoByEvent: Map<string, Set<string>>;
  readonly placesBeforeMutation: Map<string, Place>;
  placesMutated: boolean;
  mediaMutated: boolean;
  peopleHasDeletions: boolean;
  eventsHasDeletions: boolean;
  readonly dirtyOrderEventIds: Set<string>;
  placesHasDeletions: boolean;
  sourcesHasDeletions: boolean;
  kinshipHasDeletions: boolean;
  mediaHasDeletions: boolean;
  narrativesHasDeletions: boolean;
  readonly mutatedPlaceIds: Set<string>;
  readonly newlyLivingPersonIds: Set<string>;
  readonly newlyLivingNamesById: Map<
    string,
    { full_name: string; given_name: string; surname: string; alt_names: string[] }
  >;
  readonly deletedPersonIds: Set<string>;
  readonly renamedPersonIds: Set<string>;

  ensurePeopleIndex(forMutation?: boolean): { idxById: Map<string, number>; living: Set<string> };
  ensureEventsIndex(forMutation?: boolean): Map<string, number>;
  invalidateEventsIndex(): void;
  hasWarmEventsByPersonId(): boolean;
  canWarmBaseEventsByPersonId(): boolean;
  ensureEventsByPersonId(): Map<string, ArchiveEvent[]>;
  syncEventInPersonIndex(
    prevEvent: ArchiveEvent | null,
    nextEvent: ArchiveEvent | null,
    sortOrderChanged: boolean
  ): void;
  ensurePlacesById(forMutation?: boolean): Map<string, Place>;
  ensurePlacesIndex(forMutation?: boolean): Map<string, number>;
  ensureSourcesIndex(forMutation?: boolean): Map<string, number>;
  getKinshipIndex(edgeId: string): number | undefined;
  setKinshipIndex(edgeId: string, idx: number): void;
  deleteKinshipIndex(edgeId: string): void;
  ensureMediaIndex(forMutation?: boolean): Map<string, number>;
  invalidateMediaIndex(): void;
  invalidateNarrativesIndex(): void;
  ensureNarrativesIndex(forMutation?: boolean): Map<string, number>;
  finalizeCollections(): void;
  markLivingPatternDirty(): void;
  getLivingPattern(): RegExp | null;
  getUnlinkedLivingPattern(): RegExp | null;
  getLivingRedactedCount(): number;
  buildDerivedMemo(): BundleIndexMemo;
}

export function createPatchWorkingState(
  previousBundle: ArchiveBundle,
  siteConfig: KinloomSiteConfig,
  mode: BuildMode,
  options?: PatchCompiledBundleOptions
): PatchWorkingState {
  const effectiveReferenceYear =
    options?.referenceYear ??
    siteConfig.privacy.referenceYear ??
    parseIsoReferenceYear(options?.generatedAt ?? previousBundle.meta.generated_at) ??
    getCurrentReferenceYear();
  const privacy: PrivacyConfig = {
    ...siteConfig.privacy,
    referenceYear: effectiveReferenceYear,
  };
  let people: Person[] = previousBundle.people;
  let peopleCloned = false;
  let events: ArchiveEvent[] = previousBundle.events;
  let eventsCloned = false;
  let places: Place[] = previousBundle.places;
  let placesCloned = false;
  let sources: SourceRecord[] = previousBundle.sources;
  let sourcesCloned = false;
  let kinship: KinshipEdge[] = previousBundle.kinship;
  let kinshipCloned = false;
  let media: MediaItem[] = previousBundle.media ?? [];
  let mediaCloned = !previousBundle.media;
  let narratives: Narrative[] | undefined = previousBundle.narratives;
  let narrativesCloned = narratives === undefined;

  const baseMemo = getOrCreateBundleMemo(previousBundle);
  let peopleIdxById: Map<string, number> | null = baseMemo.peopleIdxById;
  let livingIds: Set<string> | null = baseMemo.livingIds;
  let peopleIndexCloned = false;
  let livingIdsCloned = false;
  let peopleStructurallyMutated = false;

  let eventsIdxById: Map<string, number> | null = baseMemo.eventsIdxById;
  let eventsIndexCloned = false;
  let eventsStructurallyMutated = false;

  let eventsByPersonId: Map<string, ArchiveEvent[]> | null = baseMemo.eventsByPersonId;
  let eventsByPersonIdCloned = false;
  let eventsByPersonIdStructurallyMutated = false;
  let allPersonEventListsOwned = false;
  const ownedPersonEventLists = new Set<string>();
  const dirtyOrderPersonIds = new Set<string>();

  const flushDirtyPersonEventOrders = (): void => {
    if (eventsByPersonId === null || dirtyOrderPersonIds.size === 0) {
      return;
    }
    for (const pid of dirtyOrderPersonIds) {
      const list = eventsByPersonId.get(pid);
      if (list && list.length > 1) {
        list.sort(compareArchiveEvents);
      }
    }
    dirtyOrderPersonIds.clear();
  };

  const ensureMutablePersonEventsMap = (): Map<string, ArchiveEvent[]> | null => {
    if (eventsByPersonId === null) {
      return null;
    }
    eventsByPersonIdStructurallyMutated = true;
    if (!eventsByPersonIdCloned) {
      eventsByPersonId = new Map(eventsByPersonId);
      eventsByPersonIdCloned = true;
    }
    return eventsByPersonId;
  };

  const getMutablePersonEventList = (
    map: Map<string, ArchiveEvent[]>,
    pid: string
  ): ArchiveEvent[] | undefined => {
    const existing = map.get(pid);
    if (!existing) {
      return undefined;
    }
    if (!allPersonEventListsOwned && !ownedPersonEventLists.has(pid)) {
      const copy = existing.slice();
      map.set(pid, copy);
      ownedPersonEventLists.add(pid);
      return copy;
    }
    return existing;
  };

  const collectUniqueParticipantIds = (ev: ArchiveEvent | null): Set<string> => {
    const ids = new Set<string>();
    if (!ev) {
      return ids;
    }
    for (const pt of ev.participants) {
      ids.add(pt.person_id);
    }
    return ids;
  };

  let placesById: Map<string, Place> | null = baseMemo.placesById;
  let placesByIdCloned = false;

  let placesIdxById: Map<string, number> | null = baseMemo.placesIdxById;
  let placesIndexCloned = false;
  let placesIndexStructurallyMutated = false;

  let sourcesIdxById: Map<string, number> | null = baseMemo.sourcesIdxById;
  let sourcesIndexCloned = false;
  let sourcesStructurallyMutated = false;

  let kinshipBase: Map<string, number> | null = baseMemo.kinshipIdxById?.base ?? null;
  let kinshipDelta: Map<string, number> | null = baseMemo.kinshipIdxById?.delta ?? null;
  let kinshipDeltaCloned = false;
  let kinshipStructurallyMutated = false;

  const ensureKinshipBase = (): Map<string, number> => {
    if (kinshipBase === null) {
      const idxMap = new Map<string, number>();
      for (let i = 0; i < kinship.length; i += 1) {
        const edge = kinship[i];
        if (edge !== undefined) {
          idxMap.set(deriveKinshipEdgeId(edge), i);
        }
      }
      kinshipBase = idxMap;
      kinshipDelta = null;
      kinshipDeltaCloned = false;
      if (!kinshipStructurallyMutated && !kinshipCloned) {
        baseMemo.kinshipIdxById = { base: kinshipBase, delta: null };
      }
    }
    return kinshipBase;
  };

  let mediaIdxById: Map<string, number> | null = baseMemo.mediaIdxById;
  let mediaIndexCloned = false;
  let mediaStructurallyMutated = false;

  let narrativesIdxById: Map<string, number> | null = baseMemo.narrativesIdxById;
  let narrativesIndexCloned = false;
  let narrativesStructurallyMutated = false;

  const extraLivingNames: string[] = [];
  if (options?.livingNames) {
    for (const rawName of options.livingNames) {
      const trimmed = rawName.trim();
      if (trimmed && trimmed.toLowerCase() !== 'living') {
        extraLivingNames.push(trimmed);
      }
    }
  }

  let livingPatternDirty = extraLivingNames.length > 0 || !baseMemo.publicLivingPatternComputed;
  let cachedLivingPattern: RegExp | null = extraLivingNames.length > 0 ? null : baseMemo.publicLivingPattern;
  let unlinkedLivingPatternDirty = true;
  let cachedUnlinkedLivingPattern: RegExp | null = null;

  const newlyLivingNamesById = new Map<
    string,
    { full_name: string; given_name: string; surname: string; alt_names: string[] }
  >();

  const buildLivingNameSources = (
    hasDeletions: boolean
  ): Pick<Person, 'is_living' | 'full_name' | 'alt_names'>[] => {
    const activePeople = hasDeletions ? people.filter((p): p is Person => p !== undefined) : people;
    if (extraLivingNames.length === 0 && newlyLivingNamesById.size === 0) {
      return activePeople;
    }
    const combined: Pick<Person, 'is_living' | 'full_name' | 'alt_names'>[] = [...activePeople];
    if (extraLivingNames.length > 0) {
      combined.push({ is_living: true, full_name: '', alt_names: extraLivingNames });
    }
    for (const entry of newlyLivingNamesById.values()) {
      combined.push({ is_living: true, full_name: entry.full_name, alt_names: entry.alt_names });
    }
    return combined;
  };

  let uncitedSet: Set<string> | null = null;
  let uncitedChanged = false;
  const ensureUncitedSet = (): Set<string> => {
    if (!uncitedSet) {
      uncitedSet = new Set<string>(previousBundle.meta.uncited_entity_keys ?? []);
    }
    return uncitedSet;
  };

  return {
    previousBundle,
    siteConfig,
    mode,
    privacy,
    stripLivingPortraits: mode === 'public' || privacy.stripLivingPortraits,
    includeLivingSpans: mode === 'private' && !privacy.stripLivingResidenceSpans,
    legacyContainerSourceIds: options?.legacyContainerSourceIds,

    get people(): readonly Person[] {
      return people;
    },
    get events(): readonly ArchiveEvent[] {
      return events;
    },
    get places(): readonly Place[] {
      return places;
    },
    get sources(): readonly SourceRecord[] {
      return sources;
    },
    get kinship(): readonly KinshipEdge[] {
      return kinship;
    },
    get media(): readonly MediaItem[] {
      return media;
    },
    get narratives(): readonly Narrative[] | undefined {
      return narratives;
    },
    ensureMutablePeople(): Person[] {
      if (!peopleCloned) {
        people = [...people];
        peopleCloned = true;
      }
      return people;
    },
    ensureMutableEvents(): ArchiveEvent[] {
      if (!eventsCloned) {
        events = [...events];
        eventsCloned = true;
      }
      return events;
    },
    ensureMutablePlaces(): Place[] {
      if (!placesCloned) {
        places = [...places];
        placesCloned = true;
      }
      return places;
    },
    ensureMutableSources(): SourceRecord[] {
      if (!sourcesCloned) {
        sources = [...sources];
        sourcesCloned = true;
      }
      return sources;
    },
    ensureMutableKinship(): KinshipEdge[] {
      if (!kinshipCloned) {
        kinship = [...kinship];
        kinshipCloned = true;
      }
      return kinship;
    },
    ensureMutableMedia(): MediaItem[] {
      if (!mediaCloned) {
        media = [...media];
        mediaCloned = true;
      }
      return media;
    },
    ensureMutableNarratives(): Narrative[] {
      if (narratives === undefined) {
        narratives = [];
        narrativesCloned = true;
      } else if (!narrativesCloned) {
        narratives = [...narratives];
        narrativesCloned = true;
      }
      return narratives;
    },
    getFinalCollections() {
      return { people, events, places, sources, kinship, media, narratives };
    },
    placeAncestors: previousBundle.place_ancestors,
    residenceSpans: previousBundle.residence_spans,
    getUncitedKeys: ensureUncitedSet,
    hasUncitedChanges: () => uncitedChanged,
    markUncitedChanged() {
      uncitedChanged = true;
    },

    affectedEventCountPersonIds: new Set<string>(),
    affectedSpanPersonIds: new Set<string>(),
    affectedMediaPersonIds: new Set<string>(),
    affectedMediaEventIds: new Set<string>(),
    explicitPortraitPersonIds: new Set<string>(),
    deletedPortraitUrlByPerson: new Map<string, Set<string>>(),
    deletedHeroPhotoByEvent: new Map<string, Set<string>>(),
    placesBeforeMutation: new Map<string, Place>(),
    placesMutated: false,
    mediaMutated: false,
    peopleHasDeletions: false,
    eventsHasDeletions: false,
    dirtyOrderEventIds: new Set<string>(),
    placesHasDeletions: false,
    sourcesHasDeletions: false,
    kinshipHasDeletions: false,
    mediaHasDeletions: false,
    narrativesHasDeletions: false,
    mutatedPlaceIds: new Set<string>(),
    newlyLivingPersonIds: new Set<string>(),
    newlyLivingNamesById,
    deletedPersonIds: new Set<string>(),
    renamedPersonIds: new Set<string>(),

    ensurePeopleIndex(forMutation = false) {
      if (peopleIdxById === null || livingIds === null) {
        const needIdx = peopleIdxById === null;
        const needLiving = livingIds === null;
        const idxMap = peopleIdxById ?? new Map<string, number>();
        const livSet = livingIds ?? new Set<string>();
        for (let i = 0; i < people.length; i += 1) {
          const p = people[i];
          if (p === undefined) {
            continue;
          }
          if (needIdx) {
            idxMap.set(p.id, i);
          }
          if (needLiving && p.is_living) {
            livSet.add(p.id);
          }
        }
        peopleIdxById = idxMap;
        livingIds = livSet;
        if (!peopleCloned && !peopleStructurallyMutated) {
          if (needIdx) {
            baseMemo.peopleIdxById = peopleIdxById;
            peopleIndexCloned = false;
          }
          if (needLiving) {
            baseMemo.livingIds = livingIds;
            livingIdsCloned = false;
          }
        } else {
          if (needIdx) {
            peopleIndexCloned = true;
          }
          if (needLiving) {
            livingIdsCloned = true;
          }
        }
      }
      if (forMutation) {
        peopleStructurallyMutated = true;
        if (!peopleIndexCloned) {
          peopleIdxById = new Map(peopleIdxById);
          peopleIndexCloned = true;
        }
        if (!livingIdsCloned) {
          livingIds = new Set(livingIds);
          livingIdsCloned = true;
        }
      }
      return { idxById: peopleIdxById, living: livingIds };
    },

    ensureEventsIndex(forMutation = false) {
      if (eventsIdxById === null) {
        const idxMap = new Map<string, number>();
        for (let i = 0; i < events.length; i += 1) {
          const ev = events[i];
          if (ev !== undefined) {
            idxMap.set(ev.id, i);
          }
        }
        eventsIdxById = idxMap;
        if (!eventsCloned && !eventsStructurallyMutated) {
          baseMemo.eventsIdxById = eventsIdxById;
          eventsIndexCloned = false;
        } else {
          eventsIndexCloned = true;
        }
      }
      if (forMutation) {
        eventsStructurallyMutated = true;
        if (!eventsIndexCloned) {
          eventsIdxById = new Map(eventsIdxById);
          eventsIndexCloned = true;
        }
      }
      return eventsIdxById;
    },

    invalidateEventsIndex() {
      eventsIdxById = null;
      eventsIndexCloned = false;
      eventsStructurallyMutated = true;
    },

    hasWarmEventsByPersonId() {
      return eventsByPersonId !== null;
    },

    canWarmBaseEventsByPersonId() {
      return (
        eventsByPersonId === null &&
        !eventsCloned &&
        !eventsStructurallyMutated &&
        !eventsByPersonIdStructurallyMutated
      );
    },

    ensureEventsByPersonId() {
      if (eventsByPersonId === null) {
        const map = new Map<string, ArchiveEvent[]>();
        const pushPersonEvent = (personId: string, ev: ArchiveEvent): void => {
          let list = map.get(personId);
          if (!list) {
            list = [ev];
            map.set(personId, list);
          } else {
            list.push(ev);
          }
        };
        for (let i = 0; i < events.length; i += 1) {
          const ev = events[i];
          if (ev === undefined) {
            continue;
          }
          const pts = ev.participants;
          const [pt0, pt1] = pts;
          if (!pt0) {
            continue;
          }
          if (!pt1) {
            pushPersonEvent(pt0.person_id, ev);
            continue;
          }
          if (pts.length === 2) {
            pushPersonEvent(pt0.person_id, ev);
            if (pt1.person_id !== pt0.person_id) {
              pushPersonEvent(pt1.person_id, ev);
            }
            continue;
          }
          const seenInEvent = new Set<string>();
          for (const pt of pts) {
            const pid = pt.person_id;
            if (seenInEvent.has(pid)) {
              continue;
            }
            seenInEvent.add(pid);
            pushPersonEvent(pid, ev);
          }
        }
        eventsByPersonId = map;
        if (!eventsCloned && !eventsStructurallyMutated && !eventsByPersonIdStructurallyMutated) {
          baseMemo.eventsByPersonId = eventsByPersonId;
          eventsByPersonIdCloned = false;
          allPersonEventListsOwned = false;
          ownedPersonEventLists.clear();
        } else {
          eventsByPersonIdCloned = true;
          allPersonEventListsOwned = true;
          ownedPersonEventLists.clear();
        }
      }
      flushDirtyPersonEventOrders();
      return eventsByPersonId;
    },

    syncEventInPersonIndex(
      prevEvent: ArchiveEvent | null,
      nextEvent: ArchiveEvent | null,
      sortOrderChanged: boolean
    ) {
      if (eventsByPersonId === null) {
        return;
      }
      const prevPts = prevEvent?.participants;
      const nextPts = nextEvent?.participants;
      if ((!prevPts || prevPts.length === 0) && (!nextPts || nextPts.length === 0)) {
        return;
      }

      const map = ensureMutablePersonEventsMap();
      if (!map) {
        return;
      }

      // Fast path: single participant unchanged across update
      const prevPt0 = prevPts?.length === 1 ? prevPts[0] : undefined;
      const nextPt0 = nextPts?.length === 1 ? nextPts[0] : undefined;
      if (
        prevEvent !== null &&
        nextEvent !== null &&
        prevPt0 &&
        nextPt0 &&
        prevPt0.person_id === nextPt0.person_id
      ) {
        const pid = nextPt0.person_id;
        const list = getMutablePersonEventList(map, pid);
        if (list) {
          let replaced = false;
          for (let i = 0; i < list.length; i += 1) {
            if (list[i]?.id === prevEvent.id) {
              list[i] = nextEvent;
              replaced = true;
              break;
            }
          }
          if (!replaced) {
            list.push(nextEvent);
            dirtyOrderPersonIds.add(pid);
          } else if (sortOrderChanged) {
            dirtyOrderPersonIds.add(pid);
          }
        } else {
          map.set(pid, [nextEvent]);
          ownedPersonEventLists.add(pid);
        }
        return;
      }

      const prevPids = collectUniqueParticipantIds(prevEvent);
      const nextPids = collectUniqueParticipantIds(nextEvent);

      if (prevEvent !== null) {
        for (const pid of prevPids) {
          if (nextEvent !== null && nextPids.has(pid)) {
            const list = getMutablePersonEventList(map, pid);
            if (list) {
              let replaced = false;
              for (let i = 0; i < list.length; i += 1) {
                if (list[i]?.id === prevEvent.id) {
                  list[i] = nextEvent;
                  replaced = true;
                  break;
                }
              }
              if (!replaced) {
                list.push(nextEvent);
                dirtyOrderPersonIds.add(pid);
              } else if (sortOrderChanged) {
                dirtyOrderPersonIds.add(pid);
              }
            } else {
              map.set(pid, [nextEvent]);
              ownedPersonEventLists.add(pid);
            }
          } else {
            const list = getMutablePersonEventList(map, pid);
            if (list) {
              for (let i = 0; i < list.length; i += 1) {
                if (list[i]?.id === prevEvent.id) {
                  list.splice(i, 1);
                  break;
                }
              }
              if (list.length === 0) {
                map.delete(pid);
              }
            }
          }
        }
      }

      if (nextEvent !== null) {
        for (const pid of nextPids) {
          if (prevPids.has(pid)) {
            continue;
          }
          const list = getMutablePersonEventList(map, pid);
          if (list) {
            list.push(nextEvent);
            dirtyOrderPersonIds.add(pid);
          } else {
            map.set(pid, [nextEvent]);
            ownedPersonEventLists.add(pid);
          }
        }
      }
    },

    ensurePlacesById(forMutation = false) {
      if (placesById === null) {
        const map = new Map<string, Place>();
        for (const pl of places) {
          if (pl !== undefined) {
            map.set(pl.id, pl);
          }
        }
        placesById = map;
        if (!this.placesMutated && !placesCloned) {
          baseMemo.placesById = placesById;
          placesByIdCloned = false;
        } else {
          placesByIdCloned = true;
        }
      }
      if (forMutation && !placesByIdCloned) {
        placesById = new Map(placesById);
        placesByIdCloned = true;
      }
      return placesById;
    },

    ensurePlacesIndex(forMutation = false) {
      if (placesIdxById === null) {
        const idxMap = new Map<string, number>();
        for (let i = 0; i < places.length; i += 1) {
          const pl = places[i];
          if (pl !== undefined) {
            idxMap.set(pl.id, i);
          }
        }
        placesIdxById = idxMap;
        if (!placesIndexStructurallyMutated) {
          baseMemo.placesIdxById = placesIdxById;
          placesIndexCloned = false;
        } else {
          placesIndexCloned = true;
        }
      }
      if (forMutation) {
        placesIndexStructurallyMutated = true;
        if (!placesIndexCloned) {
          placesIdxById = new Map(placesIdxById);
          placesIndexCloned = true;
        }
      }
      return placesIdxById;
    },

    ensureSourcesIndex(forMutation = false) {
      if (sourcesIdxById === null) {
        const idxMap = new Map<string, number>();
        for (let i = 0; i < sources.length; i += 1) {
          const src = sources[i];
          if (src !== undefined) {
            idxMap.set(src.id, i);
          }
        }
        sourcesIdxById = idxMap;
        if (!sourcesStructurallyMutated) {
          baseMemo.sourcesIdxById = sourcesIdxById;
          sourcesIndexCloned = false;
        } else {
          sourcesIndexCloned = true;
        }
      }
      if (forMutation) {
        sourcesStructurallyMutated = true;
        if (!sourcesIndexCloned) {
          sourcesIdxById = new Map(sourcesIdxById);
          sourcesIndexCloned = true;
        }
      }
      return sourcesIdxById;
    },

    getKinshipIndex(edgeId: string): number | undefined {
      if (kinshipDelta !== null) {
        const d = kinshipDelta.get(edgeId);
        if (d !== undefined) {
          return d === COW_DELETED ? undefined : d;
        }
      }
      return ensureKinshipBase().get(edgeId);
    },

    setKinshipIndex(edgeId: string, idx: number): void {
      ensureKinshipBase();
      if (!kinshipDeltaCloned || kinshipDelta === null) {
        kinshipDelta = kinshipDelta !== null ? new Map(kinshipDelta) : new Map();
        kinshipDeltaCloned = true;
      }
      kinshipStructurallyMutated = true;
      kinshipDelta.set(edgeId, idx);
    },

    deleteKinshipIndex(edgeId: string): void {
      const base = ensureKinshipBase();
      if (!kinshipDeltaCloned || kinshipDelta === null) {
        kinshipDelta = kinshipDelta !== null ? new Map(kinshipDelta) : new Map();
        kinshipDeltaCloned = true;
      }
      kinshipStructurallyMutated = true;
      if (base.has(edgeId)) {
        kinshipDelta.set(edgeId, COW_DELETED);
      } else {
        kinshipDelta.delete(edgeId);
      }
    },

    ensureMediaIndex(forMutation = false) {
      if (mediaIdxById === null) {
        const idxMap = new Map<string, number>();
        for (let i = 0; i < media.length; i += 1) {
          const item = media[i];
          if (item !== undefined) {
            idxMap.set(item.id, i);
          }
        }
        mediaIdxById = idxMap;
        if (!mediaStructurallyMutated) {
          baseMemo.mediaIdxById = mediaIdxById;
          mediaIndexCloned = false;
        } else {
          mediaIndexCloned = true;
        }
      }
      if (forMutation) {
        mediaStructurallyMutated = true;
        if (!mediaIndexCloned) {
          mediaIdxById = new Map(mediaIdxById);
          mediaIndexCloned = true;
        }
      }
      return mediaIdxById;
    },

    invalidateMediaIndex() {
      mediaIdxById = null;
      mediaIndexCloned = false;
      mediaStructurallyMutated = true;
    },

    invalidateNarrativesIndex() {
      narrativesIdxById = null;
      narrativesIndexCloned = false;
      narrativesStructurallyMutated = true;
    },

    ensureNarrativesIndex(forMutation = false) {
      if (narrativesIdxById === null) {
        const idxMap = new Map<string, number>();
        const list = this.narratives;
        if (list) {
          for (let i = 0; i < list.length; i += 1) {
            const nar = list[i];
            if (nar !== undefined) {
              idxMap.set(nar.id, i);
            }
          }
        }
        narrativesIdxById = idxMap;
        if (!narrativesStructurallyMutated) {
          baseMemo.narrativesIdxById = narrativesIdxById;
          narrativesIndexCloned = false;
        } else {
          narrativesIndexCloned = true;
        }
      }
      if (forMutation) {
        narrativesStructurallyMutated = true;
        if (!narrativesIndexCloned) {
          narrativesIdxById = new Map(narrativesIdxById);
          narrativesIndexCloned = true;
        }
      }
      return narrativesIdxById;
    },

    finalizeCollections() {
      if (this.peopleHasDeletions) {
        compactInPlace(people);
        this.peopleHasDeletions = false;
        peopleIdxById = null;
        peopleIndexCloned = false;
        peopleStructurallyMutated = true;
      }
      if (this.dirtyOrderEventIds.size > 0) {
        const dirtyIds = this.dirtyOrderEventIds;
        if (dirtyIds.size * 2 > events.length) {
          if (this.eventsHasDeletions) {
            compactInPlace(events);
            this.eventsHasDeletions = false;
          }
          events.sort(compareArchiveEvents);
          dirtyIds.clear();
          this.invalidateEventsIndex();
        } else {
          const dirtyEvents: ArchiveEvent[] = [];
          if (eventsIdxById !== null) {
            for (const id of dirtyIds) {
              const idx = eventsIdxById.get(id);
              if (idx !== undefined) {
                const ev = events[idx];
                if (ev !== undefined) {
                  dirtyEvents.push(ev);
                  setTombstone(events, idx);
                }
              }
            }
          } else {
            for (let i = 0; i < events.length; i += 1) {
              const ev = events[i];
              if (ev !== undefined && dirtyIds.has(ev.id)) {
                dirtyEvents.push(ev);
                setTombstone(events, i);
              }
            }
          }
          if (dirtyEvents.length > 1) {
            dirtyEvents.sort(compareArchiveEvents);
          }

          const merged = new Array<ArchiveEvent>(events.length);
          let outIdx = 0;
          let dIdx = 0;
          const dLen = dirtyEvents.length;
          let dirtyEv = dLen > 0 ? dirtyEvents[0] : undefined;

          for (let cIdx = 0; cIdx < events.length; cIdx += 1) {
            const cleanEv = events[cIdx];
            if (cleanEv === undefined) {
              continue;
            }
            while (dirtyEv !== undefined && compareArchiveEvents(dirtyEv, cleanEv) <= 0) {
              merged[outIdx] = dirtyEv;
              outIdx += 1;
              dIdx += 1;
              dirtyEv = dIdx < dLen ? dirtyEvents[dIdx] : undefined;
            }
            merged[outIdx] = cleanEv;
            outIdx += 1;
          }
          while (dirtyEv !== undefined) {
            merged[outIdx] = dirtyEv;
            outIdx += 1;
            dIdx += 1;
            dirtyEv = dIdx < dLen ? dirtyEvents[dIdx] : undefined;
          }
          merged.length = outIdx;

          events = merged;
          eventsCloned = true;
          this.eventsHasDeletions = false;
          dirtyIds.clear();
          this.invalidateEventsIndex();
        }
      } else if (this.eventsHasDeletions) {
        if (eventsIdxById !== null) {
          eventsStructurallyMutated = true;
          if (!eventsIndexCloned) {
            eventsIdxById = new Map(eventsIdxById);
            eventsIndexCloned = true;
          }
          let write = 0;
          for (let read = 0; read < events.length; read += 1) {
            const item = events[read];
            if (item !== undefined) {
              if (write !== read) {
                events[write] = item;
                eventsIdxById.set(item.id, write);
              }
              write += 1;
            }
          }
          events.length = write;
        } else {
          compactInPlace(events);
        }
        this.eventsHasDeletions = false;
      }
      if (this.placesHasDeletions) {
        compactInPlace(places);
        this.placesHasDeletions = false;
        placesIdxById = null;
        placesIndexCloned = false;
        placesIndexStructurallyMutated = true;
      }
      if (this.sourcesHasDeletions) {
        compactInPlace(sources);
        this.sourcesHasDeletions = false;
        sourcesIdxById = null;
        sourcesIndexCloned = false;
        sourcesStructurallyMutated = true;
      }
      if (this.kinshipHasDeletions) {
        compactInPlace(kinship);
        this.kinshipHasDeletions = false;
        kinshipBase = null;
        kinshipDelta = null;
        kinshipDeltaCloned = false;
        kinshipStructurallyMutated = true;
      }
      if (this.mediaHasDeletions) {
        compactInPlace(media);
        this.mediaHasDeletions = false;
        this.invalidateMediaIndex();
      }
      if (this.narrativesHasDeletions && narratives) {
        compactInPlace(narratives);
        this.narrativesHasDeletions = false;
        narrativesIdxById = null;
        narrativesIndexCloned = false;
        narrativesStructurallyMutated = true;
      }
      flushDirtyPersonEventOrders();
    },

    markLivingPatternDirty() {
      livingPatternDirty = true;
      unlinkedLivingPatternDirty = true;
    },

    getLivingPattern() {
      if (mode !== 'public') {
        return null;
      }
      if (livingPatternDirty) {
        const sources = buildLivingNameSources(this.peopleHasDeletions);
        cachedLivingPattern = compileLivingNamePattern(collectLivingNames(sources));
        livingPatternDirty = false;
        if (
          !peopleCloned &&
          !peopleStructurallyMutated &&
          !peopleIndexCloned &&
          !livingIdsCloned &&
          extraLivingNames.length === 0 &&
          newlyLivingNamesById.size === 0
        ) {
          baseMemo.publicLivingPattern = cachedLivingPattern;
          baseMemo.publicLivingPatternComputed = true;
        }
      }
      return cachedLivingPattern;
    },

    getUnlinkedLivingPattern() {
      if (mode !== 'public') {
        return null;
      }
      if (unlinkedLivingPatternDirty) {
        const sources = buildLivingNameSources(this.peopleHasDeletions);
        const allNames = collectLivingNames(sources);
        if (livingPatternDirty) {
          cachedLivingPattern = compileLivingNamePattern(allNames);
          livingPatternDirty = false;
          if (
            !peopleCloned &&
            !peopleStructurallyMutated &&
            !peopleIndexCloned &&
            !livingIdsCloned &&
            extraLivingNames.length === 0 &&
            newlyLivingNamesById.size === 0
          ) {
            baseMemo.publicLivingPattern = cachedLivingPattern;
            baseMemo.publicLivingPatternComputed = true;
          }
        }
        const safeNames = collectLivingNames(sources, { excludeDeceasedNamesakes: true });
        cachedUnlinkedLivingPattern =
          safeNames.length === allNames.length ? cachedLivingPattern : compileLivingNamePattern(safeNames);
        unlinkedLivingPatternDirty = false;
      }
      return cachedUnlinkedLivingPattern;
    },

    getLivingRedactedCount() {
      return livingIds !== null ? livingIds.size : previousBundle.meta.counts.living_redacted;
    },

    buildDerivedMemo(): BundleIndexMemo {
      flushDirtyPersonEventOrders();
      const canCachePattern =
        !livingPatternDirty &&
        mode === 'public' &&
        extraLivingNames.length === 0 &&
        newlyLivingNamesById.size === 0;
      let derivedKinshipIdx: CowIndex | null = null;
      if (kinshipBase !== null) {
        if (kinshipDelta !== null && kinshipDelta.size >= COW_INDEX_COMPACT_THRESHOLD) {
          const merged = new Map(kinshipBase);
          for (const [k, v] of kinshipDelta) {
            if (v === COW_DELETED) {
              merged.delete(k);
            } else {
              merged.set(k, v);
            }
          }
          derivedKinshipIdx = { base: merged, delta: null };
        } else {
          derivedKinshipIdx = { base: kinshipBase, delta: kinshipDelta };
        }
      }
      return {
        peopleIdxById,
        livingIds,
        eventsIdxById,
        eventsByPersonId,
        placesById,
        placesIdxById,
        sourcesIdxById,
        kinshipIdxById: derivedKinshipIdx,
        mediaIdxById,
        narrativesIdxById,
        publicLivingPatternComputed: canCachePattern,
        publicLivingPattern: canCachePattern ? cachedLivingPattern : null,
      };
    },
  };
}

export function arraysEqualStrings(
  a: readonly string[] | undefined,
  b: readonly string[] | undefined
): boolean {
  if (a === b) {
    return true;
  }
  if (!a || !b || a.length !== b.length) {
    return false;
  }
  for (let i = 0; i < a.length; i += 1) {
    if (a[i] !== b[i]) {
      return false;
    }
  }
  return true;
}

export function updateUncitedKey(
  state: Pick<
    PatchWorkingState,
    'previousBundle' | 'getUncitedKeys' | 'markUncitedChanged' | 'hasUncitedChanges'
  >,
  entityType: EntityType,
  entityId: string,
  hasPrimarySource: boolean | undefined,
  deleted: boolean
): void {
  if (entityType === 'kinship_edge') {
    return;
  }
  const shouldBeUncited = !deleted && hasPrimarySource === false;
  // Fast short-circuit when the previous bundle had zero uncited entities, none were added in this batch, and this mutation is cited!
  if (!shouldBeUncited && !state.previousBundle.meta.uncited_entity_keys && !state.hasUncitedChanges()) {
    return;
  }
  const uncitedKeys = state.getUncitedKeys();
  const key = `${entityType}:${entityId}`;
  if (!shouldBeUncited) {
    if (uncitedKeys.delete(key)) {
      state.markUncitedChanged();
    }
  } else if (!uncitedKeys.has(key)) {
    uncitedKeys.add(key);
    state.markUncitedChanged();
  }
}

export function resolveEffectivePrimarySource(
  entity: { has_primary_source?: boolean | undefined },
  mutationHasPrimarySource: boolean | undefined
): boolean | undefined {
  const effective =
    entity.has_primary_source !== undefined
      ? entity.has_primary_source
      : mutationHasPrimarySource === false
        ? false
        : undefined;
  if (effective === false && entity.has_primary_source === undefined) {
    entity.has_primary_source = false;
  }
  return effective;
}

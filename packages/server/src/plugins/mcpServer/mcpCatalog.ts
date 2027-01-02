import {
  type ArchiveBundle,
  type ArchiveEvent,
  applyPrivacyFilter,
  collectLivingNames,
  compileLivingNamePattern,
  findKinshipPath,
  type KinloomMcpPromptContribution,
  type KinloomMcpResourceContribution,
  type KinloomMcpScope,
  type KinloomMcpServerToolContext,
  type KinloomMcpToolContribution,
  type KinloomServerPlugin,
  type KinloomSiteConfig,
  McpEmptyInputSchema,
  McpEvidenceGapsInputSchema,
  McpGetEventInputSchema,
  McpGetNarrativeInputSchema,
  McpGetPersonInputSchema,
  McpKinshipPathInputSchema,
  McpListRevisionsInputSchema,
  McpSearchEventsInputSchema,
  McpSearchPeopleInputSchema,
  McpSearchPlacesInputSchema,
  McpSearchSourcesInputSchema,
  type Narrative,
  namespaceAgentToolName,
  type Person,
  type Place,
  type RevisionRecord,
  redactSingleSource,
  resolveEffectiveLiving,
  type SourceRecord,
  scrubLivingNames,
  validateMediaForPrivacy,
} from '@kinloom/core';
import { frameUntrustedArchivalText } from './mcpProtocol.js';

export interface McpToolDescriptor {
  readonly name: string;
  readonly description: string;
  readonly inputSchema: Readonly<Record<string, unknown>>;
  readonly annotations: {
    readonly readOnlyHint: boolean;
    readonly destructiveHint: boolean;
    readonly idempotentHint: boolean;
  };
}

export interface McpResourceDescriptor {
  readonly uri: string;
  readonly name: string;
  readonly description: string;
  readonly mimeType: string;
}

export interface McpPromptDescriptor {
  readonly name: string;
  readonly description: string;
  readonly arguments?: readonly {
    readonly name: string;
    readonly description: string;
    readonly required?: boolean;
  }[];
}

export interface McpCatalogExecutionContext {
  readonly bundle: ArchiveBundle;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly origin: string;
  readonly scope: KinloomMcpScope;
  readonly referenceYear?: number | undefined;
  readonly listRevisions: (params: {
    readonly entityId?: string | undefined;
    readonly limit: number;
  }) => Promise<readonly RevisionRecord[]>;
  readonly siblingPlugins: readonly KinloomServerPlugin[];
}

function resolveMcpReferenceYear(siteConfig: KinloomSiteConfig, referenceYear?: number): number {
  if (typeof referenceYear === 'number' && Number.isFinite(referenceYear)) {
    return Math.trunc(referenceYear);
  }
  if (
    typeof siteConfig.privacy.referenceYear === 'number' &&
    Number.isFinite(siteConfig.privacy.referenceYear)
  ) {
    return Math.trunc(siteConfig.privacy.referenceYear);
  }
  return new Date().getUTCFullYear();
}

function isLivingOrRedacted(
  person: Person,
  privacy: KinloomSiteConfig['privacy'],
  referenceYear: number
): boolean {
  return (
    Boolean(person.is_living) ||
    person.full_name.trim() === 'Living' ||
    resolveEffectiveLiving(person, privacy, referenceYear)
  );
}

function collectLivingPersonIds(
  bundle: ArchiveBundle,
  privacy: KinloomSiteConfig['privacy'],
  referenceYear: number
): ReadonlySet<string> {
  return new Set(bundle.people.filter((p) => isLivingOrRedacted(p, privacy, referenceYear)).map((p) => p.id));
}

function getLivingNamePattern(bundle: ArchiveBundle, livingIds: ReadonlySet<string>): RegExp | null {
  const deceasedNames = new Set<string>();
  const effectivePeople: Person[] = [];
  for (const person of bundle.people) {
    if (livingIds.has(person.id)) {
      effectivePeople.push(person.is_living ? person : { ...person, is_living: true });
      continue;
    }
    effectivePeople.push(person);
    const full = person.full_name.trim().toLowerCase();
    if (full) deceasedNames.add(full);
    for (const alt of person.alt_names) {
      const trimmed = alt.trim().toLowerCase();
      if (trimmed) deceasedNames.add(trimmed);
    }
  }
  const livingNames = collectLivingNames(effectivePeople).filter(
    (name) => !deceasedNames.has(name.trim().toLowerCase())
  );
  return compileLivingNamePattern(livingNames);
}

function collectVisiblePlaces(bundle: ArchiveBundle, livingIds: ReadonlySet<string>): readonly Place[] {
  const livingReferencedPlaceIds = new Set<string>();
  for (const person of bundle.people) {
    if (livingIds.has(person.id) && person.primary_place_id) {
      livingReferencedPlaceIds.add(person.primary_place_id);
    }
  }
  for (const ev of bundle.events) {
    if (eventReferencesLivingPerson(ev, livingIds) && ev.place_id) {
      livingReferencedPlaceIds.add(ev.place_id);
    }
  }
  for (const span of bundle.residence_spans ?? []) {
    if (livingIds.has(span.person_id) && span.place_id) {
      livingReferencedPlaceIds.add(span.place_id);
    }
  }
  for (const nar of bundle.narratives ?? []) {
    if (narrativeReferencesLivingPerson(nar, livingIds)) {
      for (const pid of nar.place_ids ?? []) {
        livingReferencedPlaceIds.add(pid);
      }
    }
  }
  if (livingReferencedPlaceIds.size === 0) {
    return bundle.places;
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

  for (const person of bundle.people) {
    if (!livingIds.has(person.id)) {
      markPlaceWithAncestors(person.primary_place_id);
    }
  }
  for (const ev of bundle.events) {
    if (!eventReferencesLivingPerson(ev, livingIds)) {
      markPlaceWithAncestors(ev.place_id);
    }
  }
  for (const span of bundle.residence_spans ?? []) {
    if (!livingIds.has(span.person_id)) {
      markPlaceWithAncestors(span.place_id);
    }
  }
  for (const nar of bundle.narratives ?? []) {
    if (!narrativeReferencesLivingPerson(nar, livingIds)) {
      for (const pid of nar.place_ids ?? []) {
        markPlaceWithAncestors(pid);
      }
    }
  }

  return bundle.places.filter(
    (place) => !livingReferencedPlaceIds.has(place.id) || retainedPlaceIds.has(place.id)
  );
}

function eventReferencesLivingPerson(event: ArchiveEvent, livingIds: ReadonlySet<string>): boolean {
  return event.participants.some((part) => livingIds.has(part.person_id));
}

function narrativeReferencesLivingPerson(narrative: Narrative, livingIds: ReadonlySet<string>): boolean {
  return (
    Boolean(narrative.living_redacted) ||
    Boolean(narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
    narrative.person_ids.some((pid) => livingIds.has(pid))
  );
}

function scrubEventSourceRefs(
  sources: ArchiveEvent['sources'],
  livingNamePattern: RegExp | null
): ArchiveEvent['sources'] {
  if (!livingNamePattern) {
    return sources;
  }
  return sources.map((src) => ({
    ...src,
    ...(typeof src.citation_detail === 'string'
      ? { citation_detail: scrubLivingNames(src.citation_detail, livingNamePattern) }
      : {}),
    ...(typeof src.scan_title === 'string'
      ? { scan_title: scrubLivingNames(src.scan_title, livingNamePattern) }
      : {}),
  }));
}

interface PrecomputedSiblingRedactionInputs {
  readonly livingIds: ReadonlySet<string>;
  readonly livingNamePattern: RegExp | null;
  readonly getVisiblePlaces: () => readonly Place[];
  readonly getVisiblePlaceIds: () => ReadonlySet<string>;
}

/**
 * Builds a deceased-only, privacy-filtered {@link ArchiveBundle} view for sibling MCP plugins.
 *
 * Privacy boundary: strips living/redacted people, living-participant events, living-linked
 * kinship edges, residence spans, narratives, media, and pronunciations, and scrubs remaining
 * living-person names (preserving deceased namesakes) from events, places, sources, narratives,
 * and media captions in both `'private'` and `'public'` archive modes.
 */
function redactBundleForMcpSibling(
  bundle: ArchiveBundle,
  siteConfig: KinloomSiteConfig,
  effectiveReferenceYear: number,
  precomputed: PrecomputedSiblingRedactionInputs
): ArchiveBundle {
  const livingNamePattern = precomputed.livingNamePattern;
  const filtered = applyPrivacyFilter(bundle.people, bundle.events, bundle.residence_spans ?? [], 'public', {
    privacy: siteConfig.privacy,
    referenceYear: effectiveReferenceYear,
    cloneInputs: true,
  });
  const baseLivingIds = precomputed.livingIds;
  const livingIds = new Set<string>(baseLivingIds);
  for (const person of filtered.people) {
    if (isLivingOrRedacted(person, siteConfig.privacy, effectiveReferenceYear)) {
      livingIds.add(person.id);
    }
  }

  const people = filtered.people.filter(
    (p) => !isLivingOrRedacted(p, siteConfig.privacy, effectiveReferenceYear)
  );
  const events = filtered.events
    .filter((e) => !eventReferencesLivingPerson(e, livingIds))
    .map((e) => ({
      ...e,
      title: scrubLivingNames(e.title, livingNamePattern),
      summary: scrubLivingNames(e.summary, livingNamePattern),
      sources: scrubEventSourceRefs(e.sources, livingNamePattern),
    }));
  const residenceSpans = filtered.residenceSpans.filter((s) => !livingIds.has(s.person_id));
  const rawVisiblePlaces =
    livingIds.size === baseLivingIds.size
      ? precomputed.getVisiblePlaces()
      : collectVisiblePlaces(bundle, livingIds);
  const places = rawVisiblePlaces.map((p) => {
    const copy: Place = { ...p };
    if (livingNamePattern) {
      if (copy.summary) {
        copy.summary = scrubLivingNames(copy.summary, livingNamePattern);
      }
      if (copy.photo_caption) {
        copy.photo_caption = scrubLivingNames(copy.photo_caption, livingNamePattern);
      }
    }
    return copy;
  });
  const visiblePlaceIds =
    livingIds.size === baseLivingIds.size
      ? precomputed.getVisiblePlaceIds()
      : new Set(places.map((p) => p.id));
  const placeAncestors: Record<string, string[]> = {};
  for (const [placeId, ancestors] of Object.entries(bundle.place_ancestors ?? {})) {
    if (visiblePlaceIds.has(placeId)) {
      placeAncestors[placeId] = ancestors.filter((id) => visiblePlaceIds.has(id));
    }
  }
  const kinship = bundle.kinship
    .filter((edge) => !livingIds.has(edge.from) && !livingIds.has(edge.to))
    .map((edge) => ({ ...edge }));
  const sources = bundle.sources.map((s) =>
    redactSingleSource(s, livingNamePattern, 'public', { clone: true })
  );

  const narratives = bundle.narratives
    ?.filter((n) => !narrativeReferencesLivingPerson(n, livingIds))
    .map((n) => ({
      ...n,
      person_ids: [...n.person_ids],
      place_ids: n.place_ids.filter((id) => visiblePlaceIds.has(id)),
      event_ids: [...n.event_ids],
      source_ids: [...n.source_ids],
      title: scrubLivingNames(n.title, livingNamePattern),
      ...(n.summary ? { summary: scrubLivingNames(n.summary, livingNamePattern) } : {}),
      body_md: scrubLivingNames(n.body_md, livingNamePattern),
    }));

  const eventsById = new Map(bundle.events.map((e) => [e.id, e]));
  const media = bundle.media
    ?.filter((m) => validateMediaForPrivacy(m, livingIds, eventsById).ok)
    .map((m) => ({
      ...m,
      ...(m.person_ids ? { person_ids: [...m.person_ids] } : {}),
      ...(livingNamePattern && m.caption ? { caption: scrubLivingNames(m.caption, livingNamePattern) } : {}),
      ...(livingNamePattern && m.provenance
        ? { provenance: scrubLivingNames(m.provenance, livingNamePattern) }
        : {}),
      ...(livingNamePattern && m.transcription
        ? { transcription: scrubLivingNames(m.transcription, livingNamePattern) }
        : {}),
      ...(livingNamePattern && m.translation
        ? { translation: scrubLivingNames(m.translation, livingNamePattern) }
        : {}),
      ...(m.callouts
        ? {
            callouts: m.callouts.map((c) => ({
              ...c,
              label: livingNamePattern ? scrubLivingNames(c.label, livingNamePattern) : c.label,
              ...(c.note !== undefined
                ? { note: livingNamePattern ? scrubLivingNames(c.note, livingNamePattern) : c.note }
                : {}),
              bbox: [...c.bbox] as [number, number, number, number],
            })),
          }
        : {}),
    }));

  const pronunciations = bundle.pronunciations
    ? Object.fromEntries(
        Object.entries(bundle.pronunciations)
          .filter(([id]) => !livingIds.has(id))
          .map(([id, entry]) => [id, structuredClone(entry)])
      )
    : undefined;

  const allowedByType: Readonly<Record<string, ReadonlySet<string>>> = {
    person: new Set(people.map((p) => p.id)),
    event: new Set(events.map((e) => e.id)),
    place: visiblePlaceIds,
    source: new Set(sources.map((s) => s.id)),
    narrative: new Set((narratives ?? []).map((n) => n.id)),
    media: new Set((media ?? []).map((m) => m.id)),
  };
  const uncitedEntityKeys = bundle.meta.uncited_entity_keys?.filter((key) => {
    const sep = key.indexOf(':');
    return sep > 0 && (allowedByType[key.slice(0, sep)]?.has(key.slice(sep + 1)) ?? false);
  });

  return {
    ...bundle,
    meta: {
      ...bundle.meta,
      build_mode: 'public',
      ...(uncitedEntityKeys !== undefined ? { uncited_entity_keys: uncitedEntityKeys } : {}),
      counts: {
        people: people.length,
        living_redacted: 0,
        events: events.length,
        residence_spans: residenceSpans.length,
        places: places.length,
        sources: sources.length,
        ...(media !== undefined ? { media: media.length } : {}),
        ...(narratives !== undefined ? { narratives: narratives.length } : {}),
      },
    },
    people,
    events,
    residence_spans: residenceSpans,
    places,
    place_ancestors: placeAncestors,
    kinship,
    sources,
    ...(narratives !== undefined ? { narratives } : {}),
    ...(media !== undefined ? { media } : {}),
    ...(pronunciations !== undefined ? { pronunciations } : {}),
  };
}

const MAX_PRIVACY_MEMOS_PER_BUNDLE = 4;

interface SearchableMcpPerson {
  readonly person: Person;
  readonly searchHaystack: string;
}

interface SearchableMcpEvent {
  readonly event: ArchiveEvent;
  readonly scrubbedTitle: string;
  readonly searchHaystack: string;
  readonly participantIds: readonly string[];
}

interface SearchableMcpPlace {
  readonly place: Place;
  readonly searchHaystack: string;
}

interface SearchableMcpSource {
  readonly source: SourceRecord;
  readonly searchHaystack: string;
}

interface McpBundlePrivacyMemo {
  readonly getLivingIds: () => ReadonlySet<string>;
  readonly getLivingNamePattern: () => RegExp | null;
  readonly getDeceasedPeople: () => readonly Person[];
  readonly getPeopleById: () => ReadonlyMap<string, Person>;
  readonly getPeopleBySlug: () => ReadonlyMap<string, Person>;
  readonly getVisibleEvents: () => readonly ArchiveEvent[];
  readonly getVisibleEventsById: () => ReadonlyMap<string, ArchiveEvent>;
  readonly getVisibleNarratives: () => readonly Narrative[];
  readonly getVisiblePlaces: () => readonly Place[];
  readonly getVisiblePlaceIds: () => ReadonlySet<string>;
  readonly getVisiblePlacesById: () => ReadonlyMap<string, Place>;
  readonly getVisibleEventCountByPlaceId: () => ReadonlyMap<string, number>;
  readonly getSearchablePeople: () => readonly SearchableMcpPerson[];
  readonly getSearchableEvents: () => readonly SearchableMcpEvent[];
  readonly peekSearchableEvents: () => readonly SearchableMcpEvent[] | undefined;
  readonly getSearchablePlaces: () => readonly SearchableMcpPlace[];
  readonly getSearchableSources: () => readonly SearchableMcpSource[];
  readonly getAllowedByType: () => Readonly<Record<string, ReadonlySet<string>>>;
  readonly getDeceasedKinshipBundle: () => ArchiveBundle;
  readonly cloneRedactedSiblingBundle: () => ArchiveBundle;
}

const bundlePrivacyMemos = new WeakMap<ArchiveBundle, Map<string, McpBundlePrivacyMemo>>();

function buildMcpPrivacyCacheKey(
  privacy: KinloomSiteConfig['privacy'],
  effectiveReferenceYear: number
): string {
  return [
    effectiveReferenceYear,
    privacy.livingCutoffYears ?? '',
    privacy.privateModeShowsBirthYear !== false ? 1 : 0,
    privacy.stripLivingPortraits !== false ? 1 : 0,
    privacy.stripLivingResidenceSpans !== false ? 1 : 0,
    privacy.markGedcomLivingConfidential !== false ? 1 : 0,
  ].join(':');
}

function isWrappableCowTarget(value: unknown): value is Record<PropertyKey, unknown> | unknown[] {
  if (typeof value !== 'object' || value === null) {
    return false;
  }
  if (Array.isArray(value)) {
    return true;
  }
  const proto = Object.getPrototypeOf(value) as unknown;
  return proto === Object.prototype || proto === null;
}

/**
 * Wraps a pre-redacted JSON-like bundle object in a lazy copy-on-write Proxy so
 * read-only MCP sibling tools pay zero `structuredClone` overhead while any
 * property mutation, deletion, or array splice stays isolated from the shared template.
 */
function createCopyOnWriteProxy<T extends object>(source: T): T {
  let draft: T | null = null;
  let nestedProxies: Map<PropertyKey, unknown> | null = null;
  let ownedKeys: Set<PropertyKey> | null = null;

  const ensureDraft = (): T => {
    if (draft === null) {
      draft = (Array.isArray(source) ? source.slice() : { ...source }) as T;
    }
    return draft;
  };

  return new Proxy(source, {
    get(_target, prop, receiver): unknown {
      const active = draft ?? source;
      if (ownedKeys?.has(prop)) {
        return Reflect.get(active, prop, active);
      }
      if (nestedProxies?.has(prop)) {
        return nestedProxies.get(prop);
      }
      const value = Reflect.get(active, prop, active);
      if (typeof value === 'function') {
        // Bind Array/Object methods to the proxy receiver so mutating methods
        // (push, splice, sort, etc.) route through the Proxy `set`/`deleteProperty` traps.
        return value;
      }
      if (isWrappableCowTarget(value)) {
        const wrapped = createCopyOnWriteProxy(value);
        if (nestedProxies === null) {
          nestedProxies = new Map();
        }
        nestedProxies.set(prop, wrapped);
        return wrapped;
      }
      void receiver;
      return value;
    },
    set(_target, prop, value): boolean {
      const active = ensureDraft();
      const ok = Reflect.set(active, prop, value, active);
      if (ok) {
        nestedProxies?.delete(prop);
        if (ownedKeys === null) {
          ownedKeys = new Set();
        }
        ownedKeys.add(prop);
      }
      return ok;
    },
    deleteProperty(_target, prop): boolean {
      const active = ensureDraft();
      const ok = Reflect.deleteProperty(active, prop);
      if (ok) {
        nestedProxies?.delete(prop);
        ownedKeys?.delete(prop);
      }
      return ok;
    },
    defineProperty(_target, prop, descriptor): boolean {
      const active = ensureDraft();
      const ok = Reflect.defineProperty(active, prop, descriptor);
      if (ok) {
        nestedProxies?.delete(prop);
        if (ownedKeys === null) {
          ownedKeys = new Set();
        }
        ownedKeys.add(prop);
      }
      return ok;
    },
    has(_target, prop): boolean {
      return Reflect.has(draft ?? source, prop);
    },
    ownKeys(): ArrayLike<string | symbol> {
      return Reflect.ownKeys(draft ?? source);
    },
    getOwnPropertyDescriptor(_target, prop): PropertyDescriptor | undefined {
      return Reflect.getOwnPropertyDescriptor(draft ?? source, prop);
    },
    getPrototypeOf(): object | null {
      return Reflect.getPrototypeOf(draft ?? source);
    },
  });
}

function createMcpBundlePrivacyMemo(
  bundle: ArchiveBundle,
  siteConfig: KinloomSiteConfig,
  effectiveReferenceYear: number
): McpBundlePrivacyMemo {
  const privacy = siteConfig.privacy;
  let livingIds: ReadonlySet<string> | undefined;
  let livingNamePatternComputed = false;
  let livingNamePattern: RegExp | null = null;
  let deceasedPeople: readonly Person[] | undefined;
  let peopleById: ReadonlyMap<string, Person> | undefined;
  let peopleBySlug: ReadonlyMap<string, Person> | undefined;
  let visibleEvents: readonly ArchiveEvent[] | undefined;
  let visibleEventsById: ReadonlyMap<string, ArchiveEvent> | undefined;
  let visibleNarratives: readonly Narrative[] | undefined;
  let visiblePlaces: readonly Place[] | undefined;
  let visiblePlaceIds: ReadonlySet<string> | undefined;
  let visiblePlacesById: ReadonlyMap<string, Place> | undefined;
  let visibleEventCountByPlaceId: ReadonlyMap<string, number> | undefined;
  let searchablePeople: readonly SearchableMcpPerson[] | undefined;
  let searchableEvents: readonly SearchableMcpEvent[] | undefined;
  let searchablePlaces: readonly SearchableMcpPlace[] | undefined;
  let searchableSources: readonly SearchableMcpSource[] | undefined;
  let allowedByType: Readonly<Record<string, ReadonlySet<string>>> | undefined;
  let deceasedKinshipBundle: ArchiveBundle | undefined;
  let redactedSiblingBundleTemplate: ArchiveBundle | undefined;

  const getLivingIds = (): ReadonlySet<string> => {
    if (livingIds === undefined) {
      livingIds = collectLivingPersonIds(bundle, privacy, effectiveReferenceYear);
    }
    return livingIds;
  };

  const getLivingNamePatternMemo = (): RegExp | null => {
    if (!livingNamePatternComputed) {
      livingNamePattern = getLivingNamePattern(bundle, getLivingIds());
      livingNamePatternComputed = true;
    }
    return livingNamePattern;
  };

  const getDeceasedPeople = (): readonly Person[] => {
    if (deceasedPeople === undefined) {
      const ids = getLivingIds();
      deceasedPeople = bundle.people.filter((p) => !ids.has(p.id));
    }
    return deceasedPeople;
  };

  const getPeopleById = (): ReadonlyMap<string, Person> => {
    if (peopleById === undefined) {
      peopleById = new Map(bundle.people.map((p) => [p.id, p]));
    }
    return peopleById;
  };

  const getPeopleBySlug = (): ReadonlyMap<string, Person> => {
    if (peopleBySlug === undefined) {
      const bySlug = new Map<string, Person>();
      for (const p of bundle.people) {
        if (!bySlug.has(p.slug)) {
          bySlug.set(p.slug, p);
        }
      }
      peopleBySlug = bySlug;
    }
    return peopleBySlug;
  };

  const getVisibleEvents = (): readonly ArchiveEvent[] => {
    if (visibleEvents === undefined) {
      const ids = getLivingIds();
      visibleEvents = bundle.events.filter((e) => !eventReferencesLivingPerson(e, ids));
    }
    return visibleEvents;
  };

  const getVisibleEventsById = (): ReadonlyMap<string, ArchiveEvent> => {
    if (visibleEventsById === undefined) {
      visibleEventsById = new Map(getVisibleEvents().map((e) => [e.id, e]));
    }
    return visibleEventsById;
  };

  const getVisibleNarratives = (): readonly Narrative[] => {
    if (visibleNarratives === undefined) {
      const ids = getLivingIds();
      visibleNarratives = (bundle.narratives ?? []).filter((n) => !narrativeReferencesLivingPerson(n, ids));
    }
    return visibleNarratives;
  };

  const getVisiblePlaces = (): readonly Place[] => {
    if (visiblePlaces === undefined) {
      visiblePlaces = collectVisiblePlaces(bundle, getLivingIds());
    }
    return visiblePlaces;
  };

  const getVisiblePlaceIds = (): ReadonlySet<string> => {
    if (visiblePlaceIds === undefined) {
      visiblePlaceIds = new Set(getVisiblePlaces().map((p) => p.id));
    }
    return visiblePlaceIds;
  };

  const getVisiblePlacesById = (): ReadonlyMap<string, Place> => {
    if (visiblePlacesById === undefined) {
      visiblePlacesById = new Map(getVisiblePlaces().map((p) => [p.id, p]));
    }
    return visiblePlacesById;
  };

  const getVisibleEventCountByPlaceId = (): ReadonlyMap<string, number> => {
    if (visibleEventCountByPlaceId === undefined) {
      const counts = new Map<string, number>();
      for (const ev of getVisibleEvents()) {
        if (ev.place_id) {
          counts.set(ev.place_id, (counts.get(ev.place_id) ?? 0) + 1);
        }
      }
      visibleEventCountByPlaceId = counts;
    }
    return visibleEventCountByPlaceId;
  };

  const getSearchablePeople = (): readonly SearchableMcpPerson[] => {
    if (searchablePeople === undefined) {
      searchablePeople = getDeceasedPeople().map((person) => ({
        person,
        searchHaystack: `${person.full_name} ${person.slug} ${person.alt_names.join(' ')}`.toLowerCase(),
      }));
    }
    return searchablePeople;
  };

  const getSearchableEvents = (): readonly SearchableMcpEvent[] => {
    if (searchableEvents === undefined) {
      const pattern = getLivingNamePatternMemo();
      searchableEvents = getVisibleEvents().map((event) => {
        const scrubbedTitle = scrubLivingNames(event.title, pattern);
        const scrubbedSummary = scrubLivingNames(event.summary, pattern);
        return {
          event,
          scrubbedTitle,
          searchHaystack:
            `${scrubbedTitle} ${scrubbedSummary} ${event.category ?? ''} ${event.event_kind}`.toLowerCase(),
          participantIds: event.participants.map((part) => part.person_id),
        };
      });
    }
    return searchableEvents;
  };

  const peekSearchableEvents = (): readonly SearchableMcpEvent[] | undefined => searchableEvents;

  const getSearchablePlaces = (): readonly SearchableMcpPlace[] => {
    if (searchablePlaces === undefined) {
      const pattern = getLivingNamePatternMemo();
      searchablePlaces = getVisiblePlaces().map((place) => {
        const scrubbedSummary = place.summary ? scrubLivingNames(place.summary, pattern) : '';
        return {
          place,
          searchHaystack: `${place.name} ${place.full_name} ${place.slug} ${scrubbedSummary}`.toLowerCase(),
        };
      });
    }
    return searchablePlaces;
  };

  const getSearchableSources = (): readonly SearchableMcpSource[] => {
    if (searchableSources === undefined) {
      const pattern = getLivingNamePatternMemo();
      searchableSources = bundle.sources.map((raw) => {
        const source = redactSingleSource(raw, pattern, 'public', { clone: true });
        return {
          source,
          searchHaystack:
            `${source.citation} ${source.author ?? ''} ${source.repository ?? ''}`.toLowerCase(),
        };
      });
    }
    return searchableSources;
  };

  const getAllowedByType = (): Readonly<Record<string, ReadonlySet<string>>> => {
    if (allowedByType === undefined) {
      const ids = getLivingIds();
      const eventsById = new Map(bundle.events.map((e) => [e.id, e]));
      allowedByType = {
        person: new Set(getDeceasedPeople().map((p) => p.id)),
        event: new Set(getVisibleEvents().map((e) => e.id)),
        place: getVisiblePlaceIds(),
        source: new Set(bundle.sources.map((s) => s.id)),
        narrative: new Set(getVisibleNarratives().map((n) => n.id)),
        media: new Set(
          (bundle.media ?? []).filter((m) => validateMediaForPrivacy(m, ids, eventsById).ok).map((m) => m.id)
        ),
      };
    }
    return allowedByType;
  };

  const getDeceasedKinshipBundle = (): ArchiveBundle => {
    if (deceasedKinshipBundle === undefined) {
      const ids = getLivingIds();
      const deceasedSpans = (bundle.residence_spans ?? []).filter((s) => !ids.has(s.person_id));
      const deceasedKinship = bundle.kinship.filter((edge) => !ids.has(edge.from) && !ids.has(edge.to));
      deceasedKinshipBundle = {
        ...bundle,
        people: [...getDeceasedPeople()],
        events: [...getVisibleEvents()],
        residence_spans: deceasedSpans,
        places: [...getVisiblePlaces()],
        kinship: deceasedKinship,
      };
    }
    return deceasedKinshipBundle;
  };

  const cloneRedactedSiblingBundle = (): ArchiveBundle => {
    if (redactedSiblingBundleTemplate === undefined) {
      redactedSiblingBundleTemplate = redactBundleForMcpSibling(bundle, siteConfig, effectiveReferenceYear, {
        livingIds: getLivingIds(),
        livingNamePattern: getLivingNamePatternMemo(),
        getVisiblePlaces,
        getVisiblePlaceIds,
      });
    }
    return createCopyOnWriteProxy(redactedSiblingBundleTemplate);
  };

  return {
    getLivingIds,
    getLivingNamePattern: getLivingNamePatternMemo,
    getDeceasedPeople,
    getPeopleById,
    getPeopleBySlug,
    getVisibleEvents,
    getVisibleEventsById,
    getVisibleNarratives,
    getVisiblePlaces,
    getVisiblePlaceIds,
    getVisiblePlacesById,
    getVisibleEventCountByPlaceId,
    getSearchablePeople,
    getSearchableEvents,
    peekSearchableEvents,
    getSearchablePlaces,
    getSearchableSources,
    getAllowedByType,
    getDeceasedKinshipBundle,
    cloneRedactedSiblingBundle,
  };
}

function getOrCreateMcpBundlePrivacyMemo(
  bundle: ArchiveBundle,
  siteConfig: KinloomSiteConfig,
  effectiveReferenceYear: number
): McpBundlePrivacyMemo {
  const cacheKey = buildMcpPrivacyCacheKey(siteConfig.privacy, effectiveReferenceYear);
  let perBundle = bundlePrivacyMemos.get(bundle);
  if (!perBundle) {
    perBundle = new Map<string, McpBundlePrivacyMemo>();
    bundlePrivacyMemos.set(bundle, perBundle);
  }
  const existing = perBundle.get(cacheKey);
  if (existing) {
    if (perBundle.size > 1) {
      perBundle.delete(cacheKey);
      perBundle.set(cacheKey, existing);
    }
    return existing;
  }
  if (perBundle.size >= MAX_PRIVACY_MEMOS_PER_BUNDLE) {
    const oldestKey = perBundle.keys().next().value;
    if (oldestKey !== undefined) {
      perBundle.delete(oldestKey);
    }
  }
  const memo = createMcpBundlePrivacyMemo(bundle, siteConfig, effectiveReferenceYear);
  perBundle.set(cacheKey, memo);
  return memo;
}

function parseOffsetCursor(cursor: string | undefined): number {
  if (!cursor) return 0;
  const parsed = Number.parseInt(cursor, 10);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : 0;
}

function paginateAndMap<T, U>(
  items: readonly T[],
  cursor: string | undefined,
  limit: number,
  mapItem: (item: T) => U
): {
  readonly items: readonly U[];
  readonly total: number;
  readonly has_more: boolean;
  readonly next_cursor: string | null;
} {
  const offset = parseOffsetCursor(cursor);
  const clamped = Math.max(1, Math.min(50, Math.floor(limit)));
  const end = Math.min(items.length, offset + clamped);
  const mapped: U[] = [];
  for (let i = offset; i < end; i += 1) {
    const item = items[i];
    if (item !== undefined) {
      mapped.push(mapItem(item));
    }
  }
  const nextOffset = offset + mapped.length;
  const hasMore = nextOffset < items.length;
  return {
    items: mapped,
    total: items.length,
    has_more: hasMore,
    next_cursor: hasMore ? String(nextOffset) : null,
  };
}

const CORE_READ_TOOLS: readonly McpToolDescriptor[] = [
  {
    name: 'archive_overview',
    description:
      'Returns archive title, mode (public/private), entity counts, and living-person privacy policy summary.',
    inputSchema: { type: 'object', properties: {}, additionalProperties: false },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_event',
    description:
      'Returns a privacy-redacted archival event dossier by ID, including participants and citations.',
    inputSchema: {
      type: 'object',
      properties: { id: { type: 'string', description: 'Event ID' } },
      required: ['id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_evidence_gaps',
    description:
      'Lists deceased ancestors missing primary source citations or having unresolved fact conflicts.',
    inputSchema: {
      type: 'object',
      properties: { limit: { type: 'integer', minimum: 1, maximum: 50 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_kinship_path',
    description:
      'Finds the shortest documented genealogical relationship path between two people (respecting living-person redaction).',
    inputSchema: {
      type: 'object',
      properties: {
        from_person: { type: 'string', description: 'Starting person ID or slug' },
        to_person: { type: 'string', description: 'Target person ID or slug' },
      },
      required: ['from_person', 'to_person'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_narrative',
    description:
      'Fetches an archival narrative or biographical essay by ID or slug with untrusted-content framing.',
    inputSchema: {
      type: 'object',
      properties: { id_or_slug: { type: 'string' } },
      required: ['id_or_slug'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'get_person',
    description:
      'Returns a privacy-redacted person dossier by ID or slug: vital facts, linked events, relatives, and kinloom:// URI.',
    inputSchema: {
      type: 'object',
      properties: { id_or_slug: { type: 'string', description: 'Person ID or URL slug' } },
      required: ['id_or_slug'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'list_recent_revisions',
    description: 'Lists recent archival revisions with author type and steward review status.',
    inputSchema: {
      type: 'object',
      properties: {
        entity_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'search_events',
    description: 'Searches privacy-redacted historical events by keyword, category, person ID, or place ID.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        event_type: { type: 'string' },
        person_id: { type: 'string' },
        place_id: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        cursor: { type: 'string' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'search_people',
    description:
      'Searches people in the archive by name, birth-year range, or keyword with compact summary rows.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        birth_year_min: { type: 'integer' },
        birth_year_max: { type: 'integer' },
        cursor: { type: 'string' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'search_places',
    description: 'Searches historical places by name or summary with linked event counts.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        cursor: { type: 'string' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
  {
    name: 'search_sources',
    description: 'Searches primary and secondary archival sources by citation or repository keyword.',
    inputSchema: {
      type: 'object',
      properties: {
        query: { type: 'string' },
        limit: { type: 'integer', minimum: 1, maximum: 50 },
        cursor: { type: 'string' },
      },
      required: ['query'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, destructiveHint: false, idempotentHint: true },
  },
];

const CORE_PROMPTS: readonly McpPromptDescriptor[] = [
  {
    name: 'draft_biography_from_sources',
    description: 'Synthesize a cited biographical draft strictly from get_person and search_sources outputs.',
    arguments: [{ name: 'person_slug', description: 'Target deceased person slug', required: true }],
  },
  {
    name: 'prepare_research_batch',
    description: 'Checklist for formatting a primary-source-backed archival research proposal.',
    arguments: [{ name: 'topic', description: 'Family branch or ancestor focus', required: false }],
  },
  {
    name: 'resolve_fact_conflict',
    description: 'Compare conflicting dates or places across sources for an ancestor.',
    arguments: [{ name: 'person_slug', description: 'Target person slug', required: true }],
  },
  {
    name: 'verify_person_citations',
    description: 'Audit a deceased ancestor’s events against primary sources and flag evidence gaps.',
    arguments: [{ name: 'person_slug', description: 'Target deceased person slug', required: true }],
  },
];

interface ResolvedSiblingTool {
  readonly namespacedName: string;
  readonly pluginId: string;
  readonly contribution: KinloomMcpToolContribution;
}

function collectSiblingTools(siblingPlugins: readonly KinloomServerPlugin[]): readonly ResolvedSiblingTool[] {
  const seen = new Set<string>(CORE_READ_TOOLS.map((t) => t.name));
  const out: ResolvedSiblingTool[] = [];
  for (const plugin of siblingPlugins) {
    if (!plugin.mcpTools) continue;
    for (const tool of plugin.mcpTools) {
      if (!tool.readOnly) {
        continue;
      }
      const namespacedName = namespaceAgentToolName(plugin.id, tool.name);
      if (seen.has(namespacedName)) {
        continue;
      }
      seen.add(namespacedName);
      out.push({ namespacedName, pluginId: plugin.id, contribution: tool });
    }
  }
  return out;
}

export function listMcpTools(siblingPlugins: readonly KinloomServerPlugin[]): readonly McpToolDescriptor[] {
  const siblingDescriptors: McpToolDescriptor[] = collectSiblingTools(siblingPlugins).map((s) => ({
    name: s.namespacedName,
    description: s.contribution.description,
    inputSchema: { type: 'object', additionalProperties: true },
    annotations: {
      readOnlyHint: s.contribution.readOnly,
      destructiveHint: false,
      idempotentHint: s.contribution.readOnly,
    },
  }));
  return [...CORE_READ_TOOLS, ...siblingDescriptors].sort((a, b) => a.name.localeCompare(b.name));
}

export function listMcpResources(
  siblingPlugins: readonly KinloomServerPlugin[]
): readonly McpResourceDescriptor[] {
  const core: McpResourceDescriptor[] = [
    {
      uri: 'kinloom://archive/overview',
      name: 'Archive Overview',
      description: 'JSON metadata, entity counts, and privacy policy for this family archive.',
      mimeType: 'application/json',
    },
    {
      uri: 'kinloom://revisions/recent',
      name: 'Recent Revisions',
      description: 'Latest 25 revisions with author attribution and steward review status.',
      mimeType: 'application/json',
    },
  ];
  const sibling: McpResourceDescriptor[] = [];
  for (const plugin of siblingPlugins) {
    for (const res of plugin.mcpResources ?? []) {
      sibling.push({
        uri: res.uri,
        name: res.name,
        description: res.description,
        mimeType: res.mimeType,
      });
    }
  }
  return [...core, ...sibling].sort((a, b) => a.uri.localeCompare(b.uri));
}

export function listMcpPrompts(
  siblingPlugins: readonly KinloomServerPlugin[]
): readonly McpPromptDescriptor[] {
  const sibling: McpPromptDescriptor[] = [];
  for (const plugin of siblingPlugins) {
    for (const p of plugin.mcpPrompts ?? []) {
      sibling.push({
        name: namespaceAgentToolName(plugin.id, p.name),
        description: p.description,
        ...(p.arguments ? { arguments: p.arguments } : {}),
      });
    }
  }
  return [...CORE_PROMPTS, ...sibling].sort((a, b) => a.name.localeCompare(b.name));
}

/**
 * Executes a read-only MCP tool against the compiled archive bundle.
 *
 * Privacy boundary: `ctx.bundle` may be either pre-filtered (`public` mode) or raw/unredacted
 * (`private` mode). This handler enforces living-person redaction on both modes before returning
 * people, events, places, narratives, sources, revisions, or aggregate counts, and passes a
 * deceased-only pre-filtered bundle view to sibling plugin tool hooks.
 */
export async function executeMcpTool(
  toolName: string,
  rawArgs: unknown,
  ctx: McpCatalogExecutionContext
): Promise<{ readonly found: boolean; readonly isError?: boolean; readonly payload: unknown }> {
  const { bundle, siteConfig, mode } = ctx;
  const effectiveReferenceYear = resolveMcpReferenceYear(siteConfig, ctx.referenceYear);
  const narratives = bundle.narratives ?? [];
  const getMemo = (): McpBundlePrivacyMemo =>
    getOrCreateMcpBundlePrivacyMemo(bundle, siteConfig, effectiveReferenceYear);

  switch (toolName) {
    case 'archive_overview': {
      McpEmptyInputSchema.parse(rawArgs ?? {});
      const memo = getMemo();
      const deceasedCount = memo.getDeceasedPeople().length;
      const visibleEventCount = memo.getVisibleEvents().length;
      const visiblePlaceCount = memo.getVisiblePlaces().length;
      const visibleNarrativeCount = memo.getVisibleNarratives().length;
      return {
        found: true,
        payload: {
          title: siteConfig.site.title,
          description: siteConfig.site.description ?? null,
          mode,
          privacy_policy:
            'Living people are redacted at the archive boundary. Only historical deceased records are exposed to AI assistants.',
          counts: {
            deceased_people: deceasedCount,
            places: visiblePlaceCount,
            events: visibleEventCount,
            sources: bundle.sources.length,
            narratives: visibleNarrativeCount,
          },
        },
      };
    }

    case 'search_people': {
      const parsed = McpSearchPeopleInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid search_people arguments.' } };
      }
      const memo = getMemo();
      const needle = parsed.data.query.toLowerCase();
      const birthYearMin = parsed.data.birth_year_min;
      const birthYearMax = parsed.data.birth_year_max;
      const matched: Person[] = [];
      for (const entry of memo.getSearchablePeople()) {
        const p = entry.person;
        const by = p.birth_year;
        if (birthYearMin !== undefined && (by === null || by < birthYearMin)) {
          continue;
        }
        if (birthYearMax !== undefined && (by === null || by > birthYearMax)) {
          continue;
        }
        if (!entry.searchHaystack.includes(needle)) {
          continue;
        }
        matched.push(p);
      }
      return {
        found: true,
        payload: paginateAndMap(matched, parsed.data.cursor, parsed.data.limit ?? 20, (p) => ({
          id: p.id,
          slug: p.slug,
          full_name: p.full_name,
          birth_year: p.birth_year,
          death_year: p.death_year,
          branch: p.branch ?? null,
          has_primary_source: Boolean(p.has_primary_source),
          resource_uri: `kinloom://person/${p.id}`,
        })),
      };
    }

    case 'get_person': {
      const parsed = McpGetPersonInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid get_person arguments.' } };
      }
      const memo = getMemo();
      const livingIds = memo.getLivingIds();
      const peopleById = memo.getPeopleById();
      const key = parsed.data.id_or_slug;
      const person = peopleById.get(key) ?? memo.getPeopleBySlug().get(key);
      if (!person || livingIds.has(person.id)) {
        return {
          found: true,
          isError: true,
          payload: { error: 'Person not found or is living/redacted.' },
        };
      }
      const livingNamePattern = memo.getLivingNamePattern();
      const relatives: { id: string; slug: string; full_name: string; relation: string }[] = [];
      for (const edge of bundle.kinship) {
        if (edge.from !== person.id && edge.to !== person.id) continue;
        const otherId = edge.from === person.id ? edge.to : edge.from;
        const other = peopleById.get(otherId);
        if (!other || livingIds.has(other.id)) continue;
        relatives.push({
          id: other.id,
          slug: other.slug,
          full_name: other.full_name,
          relation: edge.relation,
        });
      }
      const events: {
        id: string;
        event_kind: ArchiveEvent['event_kind'];
        category: ArchiveEvent['category'] | null;
        title: string;
        date: string | null;
      }[] = [];
      const cachedSearchable = memo.peekSearchableEvents();
      if (cachedSearchable) {
        for (const entry of cachedSearchable) {
          if (!entry.participantIds.includes(person.id)) continue;
          const e = entry.event;
          events.push({
            id: e.id,
            event_kind: e.event_kind,
            category: e.category ?? null,
            title: entry.scrubbedTitle,
            date: e.display_date || e.edtf_date || null,
          });
          if (events.length >= 30) break;
        }
      } else {
        for (const e of memo.getVisibleEvents()) {
          if (!e.participants.some((part) => part.person_id === person.id)) continue;
          events.push({
            id: e.id,
            event_kind: e.event_kind,
            category: e.category ?? null,
            title: scrubLivingNames(e.title, livingNamePattern),
            date: e.display_date || e.edtf_date || null,
          });
          if (events.length >= 30) break;
        }
      }
      return {
        found: true,
        payload: {
          id: person.id,
          slug: person.slug,
          full_name: person.full_name,
          birth_date: person.birth_edtf || null,
          death_date: person.death_edtf || null,
          birth_year: person.birth_year,
          death_year: person.death_year,
          branch: person.branch ?? null,
          has_primary_source: Boolean(person.has_primary_source),
          relatives,
          events,
          resource_uri: `kinloom://person/${person.id}`,
        },
      };
    }

    case 'get_kinship_path': {
      const parsed = McpKinshipPathInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid get_kinship_path arguments.' } };
      }
      const memo = getMemo();
      const livingIds = memo.getLivingIds();
      const peopleById = memo.getPeopleById();
      const peopleBySlug = memo.getPeopleBySlug();
      const from = peopleById.get(parsed.data.from_person) ?? peopleBySlug.get(parsed.data.from_person);
      const to = peopleById.get(parsed.data.to_person) ?? peopleBySlug.get(parsed.data.to_person);
      if (!from || !to || livingIds.has(from.id) || livingIds.has(to.id)) {
        return { found: true, isError: true, payload: { error: 'Person not found or redacted.' } };
      }
      const kinship = findKinshipPath({
        fromId: from.id,
        toId: to.id,
        bundle: memo.getDeceasedKinshipBundle(),
        placesById: memo.getVisiblePlacesById(),
        referenceYear: effectiveReferenceYear,
      });
      if (!kinship.connected) {
        return { found: true, payload: { connected: false, path: [] } };
      }
      const steps: { id: string; slug: string; full_name: string }[] = [];
      for (const pid of kinship.personIds) {
        const p = peopleById.get(pid);
        if (!p || livingIds.has(p.id)) {
          return { found: true, payload: { connected: false, path: [] } };
        }
        steps.push({ id: p.id, slug: p.slug, full_name: p.full_name });
      }
      return {
        found: true,
        payload: { connected: true, label: kinship.relationshipLabel, path: steps },
      };
    }

    case 'search_events': {
      const parsed = McpSearchEventsInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid search_events arguments.' } };
      }
      const memo = getMemo();
      const needle = parsed.data.query?.toLowerCase();
      const eventType = parsed.data.event_type;
      const personId = parsed.data.person_id;
      const placeId = parsed.data.place_id;
      const limit = parsed.data.limit ?? 20;

      if (needle || memo.peekSearchableEvents() !== undefined) {
        const matched: SearchableMcpEvent[] = [];
        for (const entry of memo.getSearchableEvents()) {
          const e = entry.event;
          if (eventType && e.category !== eventType && e.event_kind !== eventType) {
            continue;
          }
          if (placeId && e.place_id !== placeId) {
            continue;
          }
          if (personId && !entry.participantIds.includes(personId)) {
            continue;
          }
          if (needle && !entry.searchHaystack.includes(needle)) {
            continue;
          }
          matched.push(entry);
        }
        return {
          found: true,
          payload: paginateAndMap(matched, parsed.data.cursor, limit, (entry) => ({
            id: entry.event.id,
            event_kind: entry.event.event_kind,
            category: entry.event.category ?? null,
            title: entry.scrubbedTitle,
            date: entry.event.display_date || entry.event.edtf_date || null,
            place_id: entry.event.place_id ?? null,
            person_ids: [...entry.participantIds],
          })),
        };
      }

      const livingNamePattern = memo.getLivingNamePattern();
      const matched: ArchiveEvent[] = [];
      for (const e of memo.getVisibleEvents()) {
        if (eventType && e.category !== eventType && e.event_kind !== eventType) {
          continue;
        }
        if (placeId && e.place_id !== placeId) {
          continue;
        }
        if (personId && !e.participants.some((part) => part.person_id === personId)) {
          continue;
        }
        matched.push(e);
      }
      return {
        found: true,
        payload: paginateAndMap(matched, parsed.data.cursor, limit, (e) => ({
          id: e.id,
          event_kind: e.event_kind,
          category: e.category ?? null,
          title: scrubLivingNames(e.title, livingNamePattern),
          date: e.display_date || e.edtf_date || null,
          place_id: e.place_id ?? null,
          person_ids: e.participants.map((part) => part.person_id),
        })),
      };
    }

    case 'get_event': {
      const parsed = McpGetEventInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid get_event arguments.' } };
      }
      const memo = getMemo();
      const ev = memo.getVisibleEventsById().get(parsed.data.id);
      if (!ev) {
        return { found: true, isError: true, payload: { error: 'Event not found or redacted.' } };
      }
      const livingNamePattern = memo.getLivingNamePattern();
      const scrubbedTitle = scrubLivingNames(ev.title, livingNamePattern);
      const scrubbedSummary = scrubLivingNames(ev.summary, livingNamePattern);
      const scrubbedSources = scrubEventSourceRefs(ev.sources, livingNamePattern);
      return {
        found: true,
        payload: {
          id: ev.id,
          event_kind: ev.event_kind,
          category: ev.category ?? null,
          title: scrubbedTitle,
          date: ev.display_date || ev.edtf_date || null,
          place_id: ev.place_id ?? null,
          person_ids: ev.participants.map((part) => part.person_id),
          summary: frameUntrustedArchivalText(scrubbedSummary, 2048),
          sources: scrubbedSources,
        },
      };
    }

    case 'search_places': {
      const parsed = McpSearchPlacesInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid search_places arguments.' } };
      }
      const memo = getMemo();
      const visibleEventCountByPlaceId = memo.getVisibleEventCountByPlaceId();
      const needle = parsed.data.query.toLowerCase();
      const matched: Place[] = [];
      for (const entry of memo.getSearchablePlaces()) {
        if (entry.searchHaystack.includes(needle)) {
          matched.push(entry.place);
        }
      }
      return {
        found: true,
        payload: paginateAndMap(matched, parsed.data.cursor, parsed.data.limit ?? 20, (p) => ({
          id: p.id,
          slug: p.slug,
          name: p.name,
          full_name: p.full_name,
          place_type: p.place_type,
          event_count: visibleEventCountByPlaceId.get(p.id) ?? 0,
        })),
      };
    }

    case 'search_sources': {
      const parsed = McpSearchSourcesInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid search_sources arguments.' } };
      }
      const needle = parsed.data.query.toLowerCase();
      const matched: SourceRecord[] = [];
      for (const entry of getMemo().getSearchableSources()) {
        if (entry.searchHaystack.includes(needle)) {
          matched.push(entry.source);
        }
      }
      return {
        found: true,
        payload: paginateAndMap(matched, parsed.data.cursor, parsed.data.limit ?? 20, (s) => ({
          id: s.id,
          source_type: s.source_type,
          repository: s.repository ?? null,
          citation: frameUntrustedArchivalText(s.citation, 1024),
          resource_uri: `kinloom://source/${s.id}`,
        })),
      };
    }

    case 'get_narrative': {
      const parsed = McpGetNarrativeInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: 'Invalid get_narrative arguments.' } };
      }
      const memo = getMemo();
      const livingIds = memo.getLivingIds();
      const nar = narratives.find(
        (n) => n.id === parsed.data.id_or_slug || n.slug === parsed.data.id_or_slug
      );
      if (!nar || narrativeReferencesLivingPerson(nar, livingIds)) {
        return {
          found: true,
          isError: true,
          payload: { error: 'Narrative not found or is living/redacted.' },
        };
      }
      const livingNamePattern = memo.getLivingNamePattern();
      const scrubbedTitle = scrubLivingNames(nar.title, livingNamePattern);
      const scrubbedBody = scrubLivingNames(nar.body_md ?? '', livingNamePattern);
      return {
        found: true,
        payload: {
          id: nar.id,
          slug: nar.slug,
          title: scrubbedTitle,
          body: frameUntrustedArchivalText(scrubbedBody, 24 * 1024),
          resource_uri: `kinloom://narrative/${nar.slug}`,
        },
      };
    }

    case 'list_recent_revisions': {
      const parsed = McpListRevisionsInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          found: true,
          isError: true,
          payload: { error: 'Invalid list_recent_revisions arguments.' },
        };
      }
      const memo = getMemo();
      const livingNamePattern = memo.getLivingNamePattern();
      const allowedByType = memo.getAllowedByType();
      const isAllowedRevision = (entityType: string, entityId: string): boolean => {
        if (entityType === 'kinship_edge') {
          return false;
        }
        return allowedByType[entityType]?.has(entityId) ?? false;
      };
      const isAllowedEntityId = (entityId: string): boolean =>
        Object.values(allowedByType).some((ids) => ids.has(entityId));

      if (parsed.data.entity_id && !isAllowedEntityId(parsed.data.entity_id)) {
        return { found: true, payload: { revisions: [] } };
      }

      const requestedLimit = parsed.data.limit ?? 20;
      const revisions = await ctx.listRevisions({
        entityId: parsed.data.entity_id,
        limit: Math.min(50, requestedLimit * 2),
      });
      const filtered = revisions
        .filter((r) => isAllowedRevision(r.entity_type, r.entity_id))
        .slice(0, requestedLimit);
      return {
        found: true,
        payload: {
          revisions: filtered.map((r) => ({
            revision_id: r.revision_id,
            entity_type: r.entity_type,
            entity_id: r.entity_id,
            created_at: r.created_at,
            author_type: r.author_type,
            summary: scrubLivingNames(r.summary, livingNamePattern),
          })),
        },
      };
    }

    case 'get_evidence_gaps': {
      const parsed = McpEvidenceGapsInputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return {
          found: true,
          isError: true,
          payload: { error: 'Invalid get_evidence_gaps arguments.' },
        };
      }
      const limit = parsed.data.limit ?? 20;
      const gaps: { id: string; slug: string; full_name: string; reason: 'missing_primary_source' }[] = [];
      for (const p of getMemo().getDeceasedPeople()) {
        if (p.has_primary_source) continue;
        gaps.push({
          id: p.id,
          slug: p.slug,
          full_name: p.full_name,
          reason: 'missing_primary_source',
        });
        if (gaps.length >= limit) break;
      }
      return { found: true, payload: { gaps, count: gaps.length } };
    }

    default: {
      const sibling = collectSiblingTools(ctx.siblingPlugins).find((s) => s.namespacedName === toolName);
      if (!sibling) {
        return { found: false, payload: { error: `Unknown tool '${toolName}'.` } };
      }
      const parsed = sibling.contribution.inputSchema.safeParse(rawArgs ?? {});
      if (!parsed.success) {
        return { found: true, isError: true, payload: { error: `Invalid arguments for '${toolName}'.` } };
      }
      const toolCtx: KinloomMcpServerToolContext = {
        mode: ctx.mode,
        origin: ctx.origin,
        scope: ctx.scope,
        bundle: getMemo().cloneRedactedSiblingBundle(),
      };
      const result = await sibling.contribution.execute(parsed.data, toolCtx);
      return { found: true, payload: result };
    }
  }
}

/**
 * Reads an MCP `kinloom://` resource from the compiled archive bundle.
 *
 * Privacy boundary: `ctx.bundle` may be pre-filtered (`public`) or raw/unredacted (`private`).
 * Core resource readers enforce living-person redaction on both modes, and sibling plugin
 * resource hooks receive a deceased-only pre-filtered bundle view.
 */
export async function readMcpResource(
  uri: string,
  ctx: McpCatalogExecutionContext
): Promise<{ readonly found: boolean; readonly mimeType?: string; readonly text?: string }> {
  if (uri === 'kinloom://archive/overview') {
    const res = await executeMcpTool('archive_overview', {}, ctx);
    return { found: true, mimeType: 'application/json', text: JSON.stringify(res.payload, null, 2) };
  }
  if (uri === 'kinloom://revisions/recent') {
    const res = await executeMcpTool('list_recent_revisions', { limit: 25 }, ctx);
    return { found: true, mimeType: 'application/json', text: JSON.stringify(res.payload, null, 2) };
  }
  if (uri.startsWith('kinloom://person/')) {
    const id = uri.slice('kinloom://person/'.length);
    const res = await executeMcpTool('get_person', { id_or_slug: id }, ctx);
    if (res.isError) return { found: false };
    return { found: true, mimeType: 'application/json', text: JSON.stringify(res.payload, null, 2) };
  }
  if (uri.startsWith('kinloom://source/')) {
    const id = uri.slice('kinloom://source/'.length);
    const src = ctx.bundle.sources.find((s) => s.id === id);
    if (!src) return { found: false };
    const effectiveReferenceYear = resolveMcpReferenceYear(ctx.siteConfig, ctx.referenceYear);
    const memo = getOrCreateMcpBundlePrivacyMemo(ctx.bundle, ctx.siteConfig, effectiveReferenceYear);
    const redacted = redactSingleSource(src, memo.getLivingNamePattern(), 'public', { clone: true });
    return {
      found: true,
      mimeType: 'application/json',
      text: JSON.stringify(
        {
          id: redacted.id,
          source_type: redacted.source_type,
          repository: redacted.repository ?? null,
          citation: frameUntrustedArchivalText(redacted.citation, 2048),
        },
        null,
        2
      ),
    };
  }
  if (uri.startsWith('kinloom://narrative/')) {
    const slug = uri.slice('kinloom://narrative/'.length);
    const res = await executeMcpTool('get_narrative', { id_or_slug: slug }, ctx);
    if (res.isError) return { found: false };
    return { found: true, mimeType: 'application/json', text: JSON.stringify(res.payload, null, 2) };
  }

  for (const plugin of ctx.siblingPlugins) {
    const match: KinloomMcpResourceContribution | undefined = plugin.mcpResources?.find((r) => r.uri === uri);
    if (match) {
      const effectiveReferenceYear = resolveMcpReferenceYear(ctx.siteConfig, ctx.referenceYear);
      const memo = getOrCreateMcpBundlePrivacyMemo(ctx.bundle, ctx.siteConfig, effectiveReferenceYear);
      const text = await match.read({
        mode: ctx.mode,
        origin: ctx.origin,
        scope: ctx.scope,
        bundle: memo.cloneRedactedSiblingBundle(),
      });
      return { found: true, mimeType: match.mimeType, text };
    }
  }
  return { found: false };
}

export function getMcpPrompt(
  name: string,
  args: Readonly<Record<string, string>>,
  siblingPlugins: readonly KinloomServerPlugin[]
): { readonly found: boolean; readonly text?: string } {
  const slug = args['person_slug'] ?? '<person_slug>';
  switch (name) {
    case 'verify_person_citations':
      return {
        found: true,
        text: `Audit the historical record for deceased ancestor "${slug}". Call get_person(id_or_slug="${slug}") and search_events(person_id=...), then compare each vital fact against search_sources() and list any unsupported claims or date conflicts.`,
      };
    case 'draft_biography_from_sources':
      return {
        found: true,
        text: `Draft a calm, source-cited historical biography for "${slug}" using strictly verified facts returned by get_person and search_sources. Clearly note any gaps rather than guessing.`,
      };
    case 'resolve_fact_conflict':
      return {
        found: true,
        text: `Inspect conflicting dates or places for "${slug}" using get_person and search_events, weigh primary vs. secondary sources, and summarize the strongest documented conclusion.`,
      };
    case 'prepare_research_batch':
      return {
        found: true,
        text: `Review evidence gaps for "${args['topic'] ?? 'this archive'}" using get_evidence_gaps and search_sources, and prepare a concise, source-backed research checklist for the family steward.`,
      };
    default: {
      for (const plugin of siblingPlugins) {
        const match: KinloomMcpPromptContribution | undefined = plugin.mcpPrompts?.find(
          (p) => namespaceAgentToolName(plugin.id, p.name) === name
        );
        if (match) {
          return { found: true, text: match.render(args) };
        }
      }
      return { found: false };
    }
  }
}

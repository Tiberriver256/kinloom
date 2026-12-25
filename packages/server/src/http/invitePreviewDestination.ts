import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  type InvitePreviewDestination,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  type Narrative,
  type Place,
  parseEntityPayload,
  type RawEvent,
  type RawPerson,
  resolveEffectiveLiving,
  safeParseEntityPayload,
  sanitizeLightboxQueryParam,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore, type LivingNamePatternStore } from '../services/livingPrivacy.js';
import { resolveSafeStoryForOg } from './ogContentResolvers.js';
import { resolveSafeMediaForOg } from './ogMediaResolver.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

export { compileLivingNamePatternFromStore, type LivingNamePatternStore };

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

async function lookupActiveEntity<T>(
  repository: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  entityType: 'person' | 'place' | 'narrative',
  idOrSlug: string,
  parse: (payload: unknown) => T
): Promise<T | null> {
  try {
    if (repository.getEntityBySlug) {
      const bySlug = await repository.getEntityBySlug(entityType, idOrSlug);
      if (bySlug && !bySlug.deleted_at) {
        return parse(bySlug.data);
      }
      return null;
    }
    const byId = await repository.getEntity(entityType, idOrSlug);
    if (byId && !byId.deleted_at) {
      return parse(storedRecordToEntityPayload(byId));
    }
  } catch {
    return null;
  }
  return null;
}

function containsLivingPersonName(text: string, livingPattern: RegExp | null): boolean {
  if (!livingPattern) {
    return false;
  }
  return scrubLivingNames(text, livingPattern) !== text;
}

function formatFamilyBookTitle(siteConfig: KinloomSiteConfig): string {
  const familyName = siteConfig.site.familyName.trim();
  if (!familyName) {
    return 'Family Book';
  }
  return /family$/i.test(familyName) ? `${familyName} Book` : `${familyName} Family Book`;
}

function addPlaceWithAncestors(
  placeId: string | null | undefined,
  placesById: ReadonlyMap<string, Place>,
  target: Set<string>
): void {
  let current = placeId?.trim() || null;
  const visited = new Set<string>();
  while (current && !visited.has(current)) {
    visited.add(current);
    target.add(current);
    current = placesById.get(current)?.parent_id?.trim() || null;
  }
}

type InvitePreviewRepository = Pick<
  EntityReadStore,
  'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds' | 'loadActiveSnapshot'
> &
  Partial<Pick<EntityReadStore, 'getHeadRevisionId' | 'loadActiveEntitiesByTypes'>>;

/**
 * Verifies that `place` is not referenced exclusively by living people (via events,
 * narratives, or `person.primary_place_id`), matching Kinloom's living-only place
 * privacy fence (`filterPublicIndexablePlaces` / `collectVisiblePlaces`).
 *
 * Fails closed (`false`) if the active entity snapshot cannot be loaded or contains
 * malformed active `person`, `place`, `event`, or `narrative` rows.
 */
async function isPlacePermittedForInvitePreview(params: {
  readonly place: Place;
  readonly livingIds: ReadonlySet<string>;
  readonly repository: InvitePreviewRepository;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): Promise<boolean> {
  const { place, livingIds, repository, siteConfig, referenceYear } = params;

  let entities: readonly unknown[];
  try {
    const loaded =
      typeof repository.loadActiveEntitiesByTypes === 'function'
        ? await repository.loadActiveEntitiesByTypes(['person', 'place', 'event', 'narrative'])
        : typeof repository.loadActiveSnapshot === 'function'
          ? await repository.loadActiveSnapshot()
          : null;
    if (!loaded || !Array.isArray(loaded.entities)) {
      return false;
    }
    entities = loaded.entities;
  } catch {
    return false;
  }

  const placesById = new Map<string, Place>([[place.id, place]]);
  const effectiveLivingIds = new Set<string>(livingIds);
  const personPrimaryPlaces: Array<{ readonly personId: string; readonly primaryPlaceId: string }> = [];
  const events: RawEvent[] = [];
  const narratives: Narrative[] = [];

  for (const rawRow of entities) {
    if (!rawRow || typeof rawRow !== 'object') {
      return false;
    }
    const row = rawRow as {
      readonly entity_type?: unknown;
      readonly deleted_at?: unknown;
      readonly data?: unknown;
    };
    if (row.deleted_at !== null && row.deleted_at !== undefined) {
      continue;
    }
    if (row.entity_type === 'place') {
      const parsedPlace = safeParseEntityPayload('place', row.data);
      if (!parsedPlace.success) {
        return false;
      }
      placesById.set(parsedPlace.data.id, parsedPlace.data);
      continue;
    }
    if (row.entity_type === 'person') {
      const parsedPerson = safeParseEntityPayload('person', row.data);
      if (!parsedPerson.success) {
        return false;
      }
      const person = parsedPerson.data;
      if (resolveEffectiveLiving(person, siteConfig.privacy, referenceYear)) {
        effectiveLivingIds.add(person.id);
      }
      if (row.data && typeof row.data === 'object') {
        const rawPrimaryPlaceId = (row.data as { readonly primary_place_id?: unknown }).primary_place_id;
        if (typeof rawPrimaryPlaceId === 'string' && rawPrimaryPlaceId.trim().length > 0) {
          personPrimaryPlaces.push({
            personId: person.id,
            primaryPlaceId: rawPrimaryPlaceId.trim(),
          });
        }
      }
      continue;
    }
    if (row.entity_type === 'event') {
      const parsedEvent = safeParseEntityPayload('event', row.data);
      if (!parsedEvent.success) {
        return false;
      }
      events.push(parsedEvent.data);
      continue;
    }
    if (row.entity_type === 'narrative') {
      const parsedNarrative = safeParseEntityPayload('narrative', row.data);
      if (!parsedNarrative.success) {
        return false;
      }
      narratives.push(parsedNarrative.data);
    }
  }

  const livingReferencedPlaceIds = new Set<string>();
  const publicReferencedPlaceIds = new Set<string>();

  for (const entry of personPrimaryPlaces) {
    const target = effectiveLivingIds.has(entry.personId)
      ? livingReferencedPlaceIds
      : publicReferencedPlaceIds;
    addPlaceWithAncestors(entry.primaryPlaceId, placesById, target);
  }

  for (const ev of events) {
    const touchesLiving = ev.participants.some((participant) =>
      effectiveLivingIds.has(participant.person_id)
    );
    const target = touchesLiving ? livingReferencedPlaceIds : publicReferencedPlaceIds;
    addPlaceWithAncestors(ev.place_id, placesById, target);
    if (ev.alternate_places) {
      for (const alt of ev.alternate_places) {
        addPlaceWithAncestors(alt.place_id, placesById, target);
      }
    }
  }

  for (const narrative of narratives) {
    const touchesLiving =
      Boolean(narrative.living_redacted) ||
      Boolean(narrative.subject_person_id && effectiveLivingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, effectiveLivingIds) ||
      narrative.person_ids.some((pid) => effectiveLivingIds.has(pid));
    const target = touchesLiving ? livingReferencedPlaceIds : publicReferencedPlaceIds;
    for (const placeId of narrative.place_ids) {
      addPlaceWithAncestors(placeId, placesById, target);
    }
  }

  if (livingReferencedPlaceIds.has(place.id) && !publicReferencedPlaceIds.has(place.id)) {
    return false;
  }

  return true;
}

/**
 * Resolves redacted destination preview metadata for an active invite token's sanitized `next` path.
 *
 * Living-person privacy invariant (pre-filtered before returning):
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Redacts stories linked to any living person (`subject_person_id` or `person_ids`) or naming a living person.
 * - Redacts places referenced exclusively by living people (via events, narratives, or `primary_place_id`) or naming a living person.
 * - Redacts recipes attributed to a living person or naming a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, unreadable snapshots, or plugin errors.
 */
async function resolveInviteMediaDestination(params: {
  readonly itemId: string;
  readonly calloutParam: string | null;
  readonly repository: Pick<
    EntityReadStore,
    'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds'
  > &
    Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
}): Promise<
  | { readonly status: 'ok'; readonly destination: InvitePreviewDestination }
  | { readonly status: 'redacted' }
  | { readonly status: 'missing' }
> {
  const resolved = await resolveSafeMediaForOg({
    itemId: params.itemId,
    calloutParam: params.calloutParam,
    entityStore: params.repository,
    siteConfig: params.siteConfig,
    clock: params.clock,
    plugins: params.plugins,
    ports: params.ports,
    mode: 'private',
  });
  if (resolved.status !== 'ok') {
    return resolved;
  }
  const mediaTitle = resolved.media.caption.trim() || 'Archival Artifact';
  const calloutLabel = resolved.media.calloutLabel?.trim();
  const title = calloutLabel ? `${calloutLabel} — ${mediaTitle}` : mediaTitle;
  return {
    status: 'ok',
    destination: { kind: 'media', title },
  };
}

export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: InvitePreviewRepository;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
  readonly assetHandler?: AssetHandler | undefined;
}): Promise<InvitePreviewDestination | null> {
  const { nextPath, repository, clock, siteConfig, plugins, ports, assetHandler } = params;
  if (!nextPath || nextPath === '/') {
    return null;
  }

  let parsedUrl: URL;
  try {
    parsedUrl = new URL(nextPath, 'https://kinloom.local');
  } catch {
    return null;
  }
  const pathname = parsedUrl.pathname;
  const itemParam = sanitizeLightboxQueryParam(parsedUrl.searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM));
  const calloutParam = parsedUrl.searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM);

  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const [first, second] = segments;
  const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();

  if (segments.length === 1 && first === 'evidence' && itemParam) {
    const mediaDest = await resolveInviteMediaDestination({
      itemId: itemParam,
      calloutParam,
      repository,
      clock,
      siteConfig,
      plugins,
      ports,
    });
    return mediaDest.status === 'ok' ? mediaDest.destination : null;
  }

  if (segments.length === 2 && first === 'person' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [person, livingIds] = await Promise.all([
      lookupActiveEntity<RawPerson>(repository, 'person', slug, (payload) =>
        parseEntityPayload('person', payload)
      ),
      repository.getLivingPersonIds(),
    ]);
    if (!person) {
      return null;
    }
    if (livingIds.has(person.id) || resolveEffectiveLiving(person, siteConfig.privacy, referenceYear)) {
      return null;
    }
    if (itemParam) {
      const mediaDest = await resolveInviteMediaDestination({
        itemId: itemParam,
        calloutParam,
        repository,
        clock,
        siteConfig,
        plugins,
        ports,
      });
      if (mediaDest.status === 'redacted') {
        return null;
      }
      if (mediaDest.status === 'ok') {
        return mediaDest.destination;
      }
    }
    const title = person.full_name.trim();
    return title ? { kind: 'person', title } : null;
  }

  if (segments.length === 2 && (first === 'story' || first === 'stories') && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [narrative, livingIds] = await Promise.all([
      lookupActiveEntity<Narrative>(repository, 'narrative', slug, (payload) =>
        parseEntityPayload('narrative', payload)
      ),
      repository.getLivingPersonIds(),
    ]);
    if (!narrative) {
      const effectiveAssetHandler = assetHandler ?? ports.assetHandler;
      if (!effectiveAssetHandler) {
        return null;
      }
      const resolvedStory = await resolveSafeStoryForOg({
        slug,
        assetHandler: effectiveAssetHandler,
        origin: 'https://kinloom.local',
        entityStore: repository,
        siteConfig,
        referenceYear,
      });
      if (resolvedStory.status !== 'ok') {
        return null;
      }
      const storyTitle = resolvedStory.story.title.trim();
      return storyTitle ? { kind: 'story', title: storyTitle } : null;
    }
    if (
      (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, livingIds) ||
      narrative.person_ids.some((pid) => livingIds.has(pid))
    ) {
      return null;
    }
    const title = narrative.title.trim();
    if (!title) {
      return null;
    }
    const livingPattern = await compileLivingNamePatternFromStore(
      repository,
      siteConfig,
      referenceYear,
      livingIds
    );
    if (containsLivingPersonName(title, livingPattern)) {
      return null;
    }
    return { kind: 'story', title };
  }

  if (segments.length === 2 && first === 'place' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const [place, livingIds] = await Promise.all([
      lookupActiveEntity<Place>(repository, 'place', slug, (payload) => parseEntityPayload('place', payload)),
      repository.getLivingPersonIds(),
    ]);
    if (!place) {
      return null;
    }
    const title = (place.full_name || place.name).trim();
    if (!title) {
      return null;
    }
    if (livingIds.size > 0) {
      const [isAllowed, livingPattern] = await Promise.all([
        isPlacePermittedForInvitePreview({
          place,
          livingIds,
          repository,
          siteConfig,
          referenceYear,
        }),
        compileLivingNamePatternFromStore(repository, siteConfig, referenceYear, livingIds),
      ]);
      if (!isAllowed || containsLivingPersonName(title, livingPattern)) {
        return null;
      }
      const shortName = place.name.trim();
      if (shortName && shortName !== title && containsLivingPersonName(shortName, livingPattern)) {
        return null;
      }
    }
    return { kind: 'place', title };
  }

  if (first === 'books') {
    return { kind: 'book', title: formatFamilyBookTitle(siteConfig) };
  }

  if (segments.length === 2 && first === 'recipes' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const ogPlugins = plugins.filter((plugin) => typeof plugin.resolveOgContent === 'function');
    if (ogPlugins.length === 0) {
      return null;
    }
    const livingIds = await repository.getLivingPersonIds();
    const livingPattern =
      livingIds.size > 0
        ? await compileLivingNamePatternFromStore(repository, siteConfig, referenceYear, livingIds)
        : null;
    for (const plugin of ogPlugins) {
      try {
        const pluginDb =
          ports.pluginDatabaseFactory && plugin.databaseNamespace
            ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
            : undefined;
        const result = await plugin.resolveOgContent?.({
          kind: 'recipe',
          slug,
          ports,
          siteConfig,
          mode: 'private',
          clock,
          pluginDb,
          livingPersonIds: livingIds,
          livingNamePattern: livingPattern,
        });
        if (!result || result.attributedPersonRedacted) {
          continue;
        }
        const title = result.title.trim();
        if (!title || containsLivingPersonName(title, livingPattern)) {
          return null;
        }
        if (itemParam) {
          const mediaDest = await resolveInviteMediaDestination({
            itemId: itemParam,
            calloutParam,
            repository,
            clock,
            siteConfig,
            plugins,
            ports,
          });
          if (mediaDest.status === 'redacted') {
            return null;
          }
          if (mediaDest.status === 'ok') {
            return mediaDest.destination;
          }
        }
        return { kind: 'recipe', title };
      } catch {
        // Fail closed on plugin lookup errors.
      }
    }
  }

  return null;
}

import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  type InvitePreviewDestination,
  type InvitePreviewDestinationKind,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type Narrative,
  type Place,
  parseEntityPayload,
  type RawEvent,
  resolveBrandSpec,
  resolveEffectiveLiving,
  resolveRouteOgMetadata,
  safeParseEntityPayload,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore, type LivingNamePatternStore } from '../services/livingPrivacy.js';
import { type OgPreviewTarget, resolveOgPreviewTargetForPath } from './ogPreviewKey.js';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

export { compileLivingNamePatternFromStore, type LivingNamePatternStore };

type InvitePreviewRepository = Pick<
  EntityReadStore,
  'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds' | 'loadActiveSnapshot'
> &
  Partial<Pick<EntityReadStore, 'getHeadRevisionId' | 'loadActiveEntitiesByTypes'>>;

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

async function lookupActiveNarrative(
  repository: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Narrative | null> {
  try {
    if (repository.getEntityBySlug) {
      const bySlug = await repository.getEntityBySlug('narrative', idOrSlug);
      if (bySlug && !bySlug.deleted_at) {
        return parseEntityPayload('narrative', bySlug.data);
      }
      return null;
    }
    const byId = await repository.getEntity('narrative', idOrSlug);
    if (byId && !byId.deleted_at) {
      return parseEntityPayload('narrative', storedRecordToEntityPayload(byId));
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

function mapOgTargetKindToInviteKind(kind: OgPreviewTarget['kind']): InvitePreviewDestinationKind {
  return kind === 'books' ? 'book' : kind;
}

function stripSiteTitleSuffix(ogTitle: string, siteTitle: string): string {
  const trimmedTitle = ogTitle.trim();
  const normalizedSiteTitle = siteTitle.trim();
  if (!normalizedSiteTitle) {
    return trimmedTitle;
  }
  const suffix = ` | ${normalizedSiteTitle}`;
  if (trimmedTitle.endsWith(suffix)) {
    return trimmedTitle.slice(0, -suffix.length).trim();
  }
  return trimmedTitle;
}

async function resolveNarrativeFallbackDestination(params: {
  readonly slug: string;
  readonly repository: InvitePreviewRepository;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear: number;
}): Promise<InvitePreviewDestination | null> {
  const { slug, repository, siteConfig, referenceYear } = params;
  const [narrative, livingIds] = await Promise.all([
    lookupActiveNarrative(repository, slug),
    repository.getLivingPersonIds(),
  ]);
  if (!narrative) {
    return null;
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

/**
 * Resolves redacted destination preview metadata for an active invite token's sanitized `next` path
 * by delegating to the Open Graph target and metadata resolvers in private mode.
 *
 * Living-person privacy invariant (pre-filtered before returning):
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Fails closed to `null` whenever `resolveOgPreviewTargetForPath` returns `'living'` or `'ineligible'`,
 *   or when `resolveRouteOgMetadata` sets `redacted: true`.
 * - Redacts stories linked to any living person, places referenced exclusively by living people
 *   (via events, narratives, or `primary_place_id`), recipes attributed to a living person,
 *   reading documents or media linked to a living person, and titles naming a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, unreadable snapshots, or plugin/store errors.
 */
export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: InvitePreviewRepository;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin?: string | undefined;
}): Promise<InvitePreviewDestination | null> {
  const { nextPath, repository, clock, siteConfig, plugins, ports, assetHandler, origin } = params;
  if (!nextPath || nextPath === '/') {
    return null;
  }

  const effectiveOrigin = origin?.trim() || 'https://kinloom.local';
  let parsedUrl: URL;
  try {
    parsedUrl = new URL(nextPath, effectiveOrigin);
  } catch {
    return null;
  }

  const rawPathname = parsedUrl.pathname;
  const ogPathname = rawPathname.startsWith('/story/')
    ? `/stories/${rawPathname.slice('/story/'.length)}`
    : rawPathname;
  const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();
  const effectiveAssetHandler = assetHandler ?? ports.assetHandler;

  try {
    const resolved = await resolveOgPreviewTargetForPath({
      pathname: ogPathname,
      searchParams: parsedUrl.searchParams,
      entityStore: repository,
      siteConfig,
      clock,
      assetHandler: effectiveAssetHandler,
      origin: parsedUrl.origin,
      plugins,
      ports,
      mode: 'private',
      skipExpensiveEnrichment: true,
    });

    if (resolved.status === 'living') {
      return null;
    }

    if (resolved.status === 'ineligible') {
      const segments = ogPathname.split('/').filter(Boolean);
      if (segments.length === 2 && segments[0] === 'stories' && segments[1]) {
        const slug = safeDecodeSegment(segments[1]);
        if (!slug) {
          return null;
        }
        return resolveNarrativeFallbackDestination({
          slug,
          repository,
          siteConfig,
          referenceYear,
        });
      }
      return null;
    }

    const metadata = resolveRouteOgMetadata({
      siteConfig,
      route: resolved.target,
      person: resolved.person ?? null,
      place: resolved.place ?? null,
      focusPerson: resolved.focusPerson ?? null,
      fromPerson: resolved.fromPerson ?? null,
      toPerson: resolved.toPerson ?? null,
      kinship: resolved.kinship ?? null,
      story: resolved.story ?? null,
      recipe: resolved.recipe ?? null,
      media: resolved.media ?? null,
      readingDocument: resolved.readingDocument ?? null,
      book: resolved.book ?? null,
      referenceYear,
    });

    if (metadata.redacted) {
      return null;
    }

    const spec = resolveBrandSpec(siteConfig);
    const kind = mapOgTargetKindToInviteKind(resolved.target.kind);
    let title: string;
    if (resolved.target.kind === 'person' && resolved.person) {
      title = resolved.person.full_name.trim();
    } else if (
      resolved.target.kind === 'books' &&
      !resolved.target.format &&
      resolved.target.volume === undefined
    ) {
      title = formatFamilyBookTitle(siteConfig);
    } else {
      title = stripSiteTitleSuffix(metadata.title, spec.title);
    }

    if (!title) {
      return null;
    }

    if (resolved.place) {
      const livingIds = await repository.getLivingPersonIds();
      if (livingIds.size > 0) {
        const [isAllowed, livingPattern] = await Promise.all([
          isPlacePermittedForInvitePreview({
            place: resolved.place,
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
        const shortName = resolved.place.name.trim();
        if (shortName && shortName !== title && containsLivingPersonName(shortName, livingPattern)) {
          return null;
        }
      }
    }

    return { kind, title };
  } catch {
    return null;
  }
}

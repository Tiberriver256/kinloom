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
  type RawPerson,
  resolveEffectiveLiving,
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

/**
 * Resolves redacted destination preview metadata for an active invite token's sanitized `next` path.
 *
 * Living-person privacy invariant (pre-filtered before returning):
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Redacts stories linked to any living person (`subject_person_id` or `person_ids`) or naming a living person.
 * - Redacts recipes attributed to a living person or naming a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, or plugin errors.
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
  readonly repository: Pick<
    EntityReadStore,
    'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds'
  > &
    Partial<Pick<EntityReadStore, 'getHeadRevisionId'>>;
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
    const [place, livingPattern] = await Promise.all([
      lookupActiveEntity<Place>(repository, 'place', slug, (payload) => parseEntityPayload('place', payload)),
      compileLivingNamePatternFromStore(repository, siteConfig, referenceYear),
    ]);
    if (!place) {
      return null;
    }
    const title = (place.full_name || place.name).trim();
    if (!title) {
      return null;
    }
    if (containsLivingPersonName(title, livingPattern)) {
      return null;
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

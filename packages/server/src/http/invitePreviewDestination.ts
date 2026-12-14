import {
  type Clock,
  collectLivingNames,
  compileLivingNamePattern,
  type EntityReadStore,
  type InvitePreviewDestination,
  isLivingOnlyNarrative,
  type KinloomSiteConfig,
  type Narrative,
  type Place,
  parseEntityPayload,
  type RawPerson,
  resolveEffectiveLiving,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { KinloomServerPlugin, KinloomServerPorts } from './pluginLifecycle.js';

function safeDecodeSegment(raw: string): string | null {
  try {
    const decoded = decodeURIComponent(raw);
    return decoded.length > 0 ? decoded : null;
  } catch {
    return null;
  }
}

async function lookupActiveEntity<T>(
  repository: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug'>,
  entityType: 'person' | 'place' | 'narrative',
  idOrSlug: string,
  parse: (payload: unknown) => T
): Promise<T | null> {
  try {
    const byId = await repository.getEntity(entityType, idOrSlug);
    if (byId && !byId.deleted_at) {
      return parse(storedRecordToEntityPayload(byId));
    }
    if (repository.getEntityBySlug) {
      const bySlug = await repository.getEntityBySlug(entityType, idOrSlug);
      if (bySlug && !bySlug.deleted_at) {
        return parse(bySlug.data);
      }
    }
  } catch {
    return null;
  }
  return null;
}

/**
 * Compiles a living-person name pattern from the repository's effective living person IDs
 * so unauthenticated preview titles and OG text never leak living relatives' names.
 */
export async function compileLivingNamePatternFromStore(
  repository: Pick<EntityReadStore, 'getEntity' | 'getEntitiesBatch' | 'getLivingPersonIds'>,
  siteConfig: KinloomSiteConfig,
  referenceYear: number,
  precomputedLivingIds?: ReadonlySet<string>
): Promise<RegExp | null> {
  const livingIds = precomputedLivingIds ?? (await repository.getLivingPersonIds());
  if (livingIds.size === 0) {
    return null;
  }
  const ids = [...livingIds];
  const livingPeople: RawPerson[] = [];
  if (repository.getEntitiesBatch) {
    const rows = await repository.getEntitiesBatch(
      ids.map((entityId) => ({ entityType: 'person' as const, entityId }))
    );
    for (const record of rows.values()) {
      if (record && !record.deleted_at) {
        try {
          livingPeople.push(parseEntityPayload('person', storedRecordToEntityPayload(record)));
        } catch {
          // Ignore malformed person rows; fail-closed ID checks still apply.
        }
      }
    }
  } else {
    const records = await Promise.all(ids.map((id) => repository.getEntity('person', id)));
    for (const record of records) {
      if (record && !record.deleted_at) {
        try {
          livingPeople.push(parseEntityPayload('person', storedRecordToEntityPayload(record)));
        } catch {
          // Ignore malformed person rows; fail-closed ID checks still apply.
        }
      }
    }
  }
  if (livingPeople.length === 0) {
    return null;
  }
  const effectiveLivingPeople = livingPeople.map((person) => ({
    ...person,
    is_living: resolveEffectiveLiving(person, siteConfig.privacy, referenceYear) || livingIds.has(person.id),
  }));
  const livingNames = collectLivingNames(effectiveLivingPeople);
  return compileLivingNamePattern(livingNames);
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
export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: Pick<
    EntityReadStore,
    'getEntity' | 'getEntityBySlug' | 'getEntitiesBatch' | 'getLivingPersonIds'
  >;
  readonly clock: Clock;
  readonly siteConfig: KinloomSiteConfig;
  readonly plugins: readonly KinloomServerPlugin[];
  readonly ports: KinloomServerPorts;
}): Promise<InvitePreviewDestination | null> {
  const { nextPath, repository, clock, siteConfig, plugins, ports } = params;
  if (!nextPath || nextPath === '/') {
    return null;
  }

  let pathname: string;
  try {
    pathname = new URL(nextPath, 'https://kinloom.local').pathname;
  } catch {
    return null;
  }

  const segments = pathname.split('/').filter(Boolean);
  if (segments.length === 0) {
    return null;
  }

  const [first, second] = segments;
  const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();

  if (segments.length === 2 && first === 'person' && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const person = await lookupActiveEntity<RawPerson>(repository, 'person', slug, (payload) =>
      parseEntityPayload('person', payload)
    );
    if (!person) {
      return null;
    }
    if (resolveEffectiveLiving(person, siteConfig.privacy, referenceYear)) {
      return null;
    }
    const livingIds = await repository.getLivingPersonIds();
    if (livingIds.has(person.id)) {
      return null;
    }
    const title = person.full_name.trim();
    return title ? { kind: 'person', title } : null;
  }

  if (segments.length === 2 && (first === 'story' || first === 'stories') && second) {
    const slug = safeDecodeSegment(second);
    if (!slug) {
      return null;
    }
    const narrative = await lookupActiveEntity<Narrative>(repository, 'narrative', slug, (payload) =>
      parseEntityPayload('narrative', payload)
    );
    if (!narrative) {
      return null;
    }
    const livingIds = await repository.getLivingPersonIds();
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
    const place = await lookupActiveEntity<Place>(repository, 'place', slug, (payload) =>
      parseEntityPayload('place', payload)
    );
    if (!place) {
      return null;
    }
    const title = (place.full_name || place.name).trim();
    if (!title) {
      return null;
    }
    const livingPattern = await compileLivingNamePatternFromStore(repository, siteConfig, referenceYear);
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
    const livingPattern = await compileLivingNamePatternFromStore(repository, siteConfig, referenceYear);
    for (const plugin of plugins) {
      if (typeof plugin.resolveOgContent === 'function') {
        try {
          const pluginDb =
            ports.pluginDatabaseFactory && plugin.databaseNamespace
              ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
              : undefined;
          const result = await plugin.resolveOgContent({
            kind: 'recipe',
            slug,
            ports,
            siteConfig,
            mode: 'private',
            clock,
            pluginDb,
          });
          if (!result || result.attributedPersonRedacted) {
            continue;
          }
          const title = result.title.trim();
          if (!title || containsLivingPersonName(title, livingPattern)) {
            return null;
          }
          return { kind: 'recipe', title };
        } catch {
          // Fail closed on plugin lookup errors.
        }
      }
    }
  }

  return null;
}

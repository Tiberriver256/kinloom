import {
  type Clock,
  type EntityReadStore,
  type InvitePreviewDestination,
  type KinloomSiteConfig,
  type Narrative,
  type Place,
  parseEntityPayload,
  type RawPerson,
  resolveEffectiveLiving,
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
 * Living-person privacy invariant:
 * - Never returns a living person's name, birth details, or raw URL slug.
 * - Redacts stories whose `subject_person_id` belongs to a living person.
 * - Fails closed to `null` for unknown routes, missing/deleted records, or plugin errors.
 */
export async function resolveInvitePreviewDestination(params: {
  readonly nextPath: string;
  readonly repository: Pick<EntityReadStore, 'getEntity' | 'getEntityBySlug' | 'getLivingPersonIds'>;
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
    const referenceYear = siteConfig.privacy.referenceYear ?? clock.currentYear();
    if (resolveEffectiveLiving(person, siteConfig.privacy, referenceYear)) {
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
    if (narrative.subject_person_id) {
      const livingIds = await repository.getLivingPersonIds();
      if (livingIds.has(narrative.subject_person_id)) {
        return null;
      }
    }
    const title = narrative.title.trim();
    return title ? { kind: 'story', title } : null;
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
    return title ? { kind: 'place', title } : null;
  }

  if (first === 'books') {
    return { kind: 'book', title: formatFamilyBookTitle(siteConfig) };
  }

  for (const plugin of plugins) {
    if (typeof plugin.resolveInviteDestinationPreview === 'function') {
      try {
        const result = await plugin.resolveInviteDestinationPreview({ pathname, ports, siteConfig });
        if (result && result.title.trim()) {
          return { kind: result.kind, title: result.title.trim() };
        }
      } catch {
        // Fail closed on plugin lookup errors.
      }
    }
  }

  return null;
}

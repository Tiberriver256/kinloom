import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  formatEvidenceTabLabel,
  isLivingOnlyNarrative,
  isOgPersonRedacted,
  type KinloomSiteConfig,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  type RawPerson,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  type SpecialtyStory,
  SpecialtyStorySchema,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore } from './invitePreviewDestination.js';
import type { KinloomServerPlugin, KinloomServerPorts, ResolvedPluginOgContent } from './pluginLifecycle.js';

const MAX_OG_QUERY_PARAM_LENGTH = 128;
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const SAFE_YEAR_PATTERN = /^\d{1,4}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of ASCII control chars in query sanitization
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

export type OgEntityStore = Pick<EntityReadStore, 'getEntity'> &
  Partial<
    Pick<
      EntityReadStore,
      | 'getEntityBySlug'
      | 'getEntitiesBatch'
      | 'getLivingPersonIds'
      | 'listPortraitMediaForPerson'
      | 'loadActiveSnapshot'
    >
  >;

export function sanitizeOgQueryValue(raw: string | null | undefined): string | undefined {
  if (!raw) {
    return undefined;
  }
  const cleaned = raw.replace(CONTROL_CHAR_PATTERN, '').trim();
  if (!cleaned || cleaned.length > MAX_OG_QUERY_PARAM_LENGTH) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgYearValue(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned || !SAFE_YEAR_PATTERN.test(cleaned)) {
    return undefined;
  }
  const numericYear = Number.parseInt(cleaned, 10);
  if (!Number.isFinite(numericYear) || numericYear < 1 || numericYear > 2999) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgEvidenceTab(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw)?.toLowerCase();
  if (!cleaned || !formatEvidenceTabLabel(cleaned)) {
    return undefined;
  }
  return cleaned;
}

export function sanitizeOgBranchValue(
  raw: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'branches'>
): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned) {
    return undefined;
  }
  return resolveAllowedOgBranch(cleaned, siteConfig)?.id;
}

export function sanitizeOgEraValue(
  raw: string | null | undefined,
  siteConfig: Pick<KinloomSiteConfig, 'migrationEras'>
): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw);
  if (!cleaned) {
    return undefined;
  }
  return resolveAllowedOgEra(cleaned, siteConfig)?.id;
}

export async function lookupOgPersonEntity(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<RawPerson | null> {
  const byId = await entityStore.getEntity('person', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('person', storedRecordToEntityPayload(byId));
  }
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('person', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('person', bySlug.data);
    }
  }
  return null;
}

export async function lookupOgPlaceEntity(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Place | null> {
  const byId = await entityStore.getEntity('place', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('place', storedRecordToEntityPayload(byId));
  }
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('place', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('place', bySlug.data);
    }
  }
  return null;
}

/**
 * Loads a compiled story JSON asset from `/stories/<slug>.story.json` via `assetHandler`.
 * Validates slug format to prevent path traversal and parses with `SpecialtyStorySchema`.
 * Returns raw story metadata; callers must evaluate living-person privacy rules before
 * emitting any public OG metadata or cards.
 */
export async function loadStoryForOg(params: {
  readonly slug: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
}): Promise<SpecialtyStory | null> {
  const { slug, assetHandler, origin } = params;
  const trimmed = slug.trim();
  if (!assetHandler || !trimmed || !SAFE_STORY_SLUG_PATTERN.test(trimmed)) {
    return null;
  }

  try {
    const storyUrl = new URL(`/stories/${encodeURIComponent(trimmed)}.story.json`, origin);
    const response = await assetHandler.fetch(new Request(storyUrl.toString(), { method: 'GET' }));
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined);
      return null;
    }
    const raw: unknown = await response.json();
    const parsed = SpecialtyStorySchema.safeParse(raw);
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

export type ResolvedSafeStoryOg =
  | { readonly status: 'missing' }
  | { readonly status: 'redacted' }
  | { readonly status: 'ok'; readonly story: OgStoryMetadataInput };

/**
 * Resolves a story for Open Graph metadata/cards with full deleted-entity filtering
 * and living-person privacy enforcement (pre-filtered output: never returns living names).
 */
export async function resolveSafeStoryForOg(params: {
  readonly slug: string;
  readonly assetHandler?: AssetHandler | undefined;
  readonly origin: string;
  readonly entityStore: OgEntityStore;
  readonly siteConfig: KinloomSiteConfig;
  readonly referenceYear?: number | undefined;
}): Promise<ResolvedSafeStoryOg> {
  const { slug, assetHandler, origin, entityStore, siteConfig, referenceYear } = params;
  const loadedStory = await loadStoryForOg({ slug, assetHandler, origin });
  if (!loadedStory) {
    return { status: 'missing' };
  }

  const effectiveRefYear = referenceYear ?? siteConfig.privacy.referenceYear ?? 0;
  const livingIds = entityStore.getLivingPersonIds
    ? await entityStore.getLivingPersonIds()
    : new Set<string>();

  // Check matching narrative record in repository for soft deletion or living-person linkage.
  const narrativeById = await entityStore.getEntity('narrative', loadedStory.id);
  if (narrativeById) {
    if (narrativeById.deleted_at) {
      return { status: 'missing' };
    }
    const narrative = parseEntityPayload('narrative', storedRecordToEntityPayload(narrativeById));
    if (
      (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, livingIds) ||
      narrative.person_ids.some((pid) => livingIds.has(pid))
    ) {
      return { status: 'redacted' };
    }
  } else if (entityStore.getEntityBySlug) {
    const narrativeBySlug = await entityStore.getEntityBySlug('narrative', loadedStory.slug);
    if (narrativeBySlug) {
      if (narrativeBySlug.deleted_at) {
        return { status: 'missing' };
      }
      const narrative = parseEntityPayload('narrative', narrativeBySlug.data);
      if (
        (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
        isLivingOnlyNarrative(narrative, livingIds) ||
        narrative.person_ids.some((pid) => livingIds.has(pid))
      ) {
        return { status: 'redacted' };
      }
    }
  }

  let storyPerson: RawPerson | null = null;
  if (loadedStory.personId) {
    const rawById = await entityStore.getEntity('person', loadedStory.personId);
    if (rawById) {
      if (rawById.deleted_at) {
        return { status: 'missing' };
      }
      storyPerson = parseEntityPayload('person', storedRecordToEntityPayload(rawById));
    } else if (entityStore.getEntityBySlug) {
      const rawBySlug = await entityStore.getEntityBySlug('person', loadedStory.personId);
      if (rawBySlug) {
        if (rawBySlug.deleted_at) {
          return { status: 'missing' };
        }
        storyPerson = parseEntityPayload('person', rawBySlug.data);
      }
    }
    if (
      livingIds.has(loadedStory.personId) ||
      (storyPerson &&
        (livingIds.has(storyPerson.id) || isOgPersonRedacted(storyPerson, siteConfig.privacy, referenceYear)))
    ) {
      return { status: 'redacted' };
    }
  }

  let safeTitle = loadedStory.title.trim();
  let safeSummary = loadedStory.summary.trim();
  if (entityStore.getLivingPersonIds && livingIds.size > 0) {
    const getEntitiesBatch = entityStore.getEntitiesBatch?.bind(entityStore);
    const livingPattern = await compileLivingNamePatternFromStore(
      {
        getEntity: (t, id) => entityStore.getEntity(t, id),
        ...(getEntitiesBatch ? { getEntitiesBatch } : {}),
        getLivingPersonIds: () => Promise.resolve(livingIds),
      },
      siteConfig,
      effectiveRefYear,
      livingIds
    );
    if (livingPattern) {
      if (scrubLivingNames(safeTitle, livingPattern) !== safeTitle) {
        return { status: 'redacted' };
      }
      safeSummary = scrubLivingNames(safeSummary, livingPattern).trim();
    }
  }

  return {
    status: 'ok',
    story: {
      slug: loadedStory.slug,
      title: safeTitle,
      summary: safeSummary,
      personId: loadedStory.personId,
      person: storyPerson,
    },
  };
}

/**
 * Resolves privacy-filtered Open Graph content from mounted server plugins implementing
 * `resolveOgContent` (e.g. recipes plugin). Applies defense-in-depth living-person name
 * scrubbing and redaction checks. Plugin errors are isolated so OG resolution degrades
 * gracefully to generic route metadata.
 */
export async function resolvePluginOgContentForRoute(params: {
  readonly kind: 'recipe' | string;
  readonly slug: string;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
}): Promise<ResolvedPluginOgContent | null> {
  const { kind, slug, plugins, ports, siteConfig, mode, clock } = params;
  if (!plugins || plugins.length === 0 || !ports || !slug.trim()) {
    return null;
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const effectiveRefYear = refYear ?? 0;

  for (const plugin of plugins) {
    if (typeof plugin.resolveOgContent !== 'function') {
      continue;
    }
    try {
      const pluginDb =
        plugin.databaseNamespace && ports.pluginDatabaseFactory
          ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
          : undefined;
      const resolved = await plugin.resolveOgContent({
        kind,
        slug,
        ports,
        siteConfig,
        mode,
        clock,
        ...(pluginDb ? { pluginDb } : {}),
      });
      if (!resolved) {
        continue;
      }

      // Defense-in-depth living-person name check and scrubbing across any plugin output.
      const livingIds = await ports.repository.getLivingPersonIds();
      let attributedPersonRedacted = resolved.attributedPersonRedacted === true;
      let attributedPersonId = resolved.attributedPersonId ?? null;
      let attributedPersonName = resolved.attributedPersonName?.trim() || null;

      if (attributedPersonId) {
        const rawPerson = await ports.repository.getEntity('person', attributedPersonId);
        if (!rawPerson || rawPerson.deleted_at) {
          attributedPersonId = null;
          attributedPersonName = null;
        } else {
          const parsedPerson = parseEntityPayload('person', storedRecordToEntityPayload(rawPerson));
          if (
            livingIds.has(parsedPerson.id) ||
            isOgPersonRedacted(parsedPerson, siteConfig.privacy, refYear)
          ) {
            attributedPersonRedacted = true;
            attributedPersonId = null;
            attributedPersonName = null;
          }
        }
      }

      let safeTitle = resolved.title.trim();
      let safeSummary = resolved.summary?.trim() ?? null;
      if (livingIds.size > 0) {
        const livingPattern = await compileLivingNamePatternFromStore(
          ports.repository,
          siteConfig,
          effectiveRefYear,
          livingIds
        );
        if (livingPattern) {
          const scrubbedTitle = scrubLivingNames(safeTitle, livingPattern).trim();
          if (scrubbedTitle !== safeTitle) {
            attributedPersonRedacted = true;
          }
          safeTitle = scrubbedTitle;
          if (safeSummary) {
            safeSummary = scrubLivingNames(safeSummary, livingPattern).trim();
          }
          if (
            attributedPersonName &&
            scrubLivingNames(attributedPersonName, livingPattern) !== attributedPersonName
          ) {
            attributedPersonRedacted = true;
            attributedPersonName = null;
          }
        }
      }

      return {
        ...resolved,
        title: safeTitle,
        summary: safeSummary,
        attributedPersonId,
        attributedPersonName,
        attributedPersonRedacted,
        coverMediaKey: attributedPersonRedacted ? null : (resolved.coverMediaKey ?? null),
      };
    } catch {
      // Isolate plugin OG lookup failures so HTML/OG requests never fail.
    }
  }

  return null;
}

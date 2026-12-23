import {
  type AssetHandler,
  type BookOgFormat,
  type Clock,
  type EntityReadStore,
  formatEvidenceTabLabel,
  isLivingOnlyNarrative,
  isOgPersonRedacted,
  isSafeSameOriginRelativePath,
  type KinloomSiteConfig,
  type OgStoryMetadataInput,
  type Place,
  parseEntityPayload,
  type RawPerson,
  resolveAllowedOgBranch,
  resolveAllowedOgEra,
  type SeoRecipeIngredientInput,
  type SeoRecipeJsonLdInput,
  type SeoRecipeStepInput,
  type SpecialtyStory,
  SpecialtyStorySchema,
  sanitizeOgBookFormat,
  sanitizeOgBookVolume,
  scrubLivingNames,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import { compileLivingNamePatternFromStore } from '../services/livingPrivacy.js';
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
      | 'getHeadRevisionId'
      | 'getLivingPersonIds'
      | 'isMediaUrlLinkedToLiving'
      | 'isMediaUrlLinkedToLivingPerson'
      | 'listPortraitMediaForPerson'
      | 'loadActiveEntitiesByTypes'
      | 'loadActiveSnapshot'
    >
  >;

export { sanitizeOgBookFormat, sanitizeOgBookVolume };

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
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('person', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('person', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('person', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('person', storedRecordToEntityPayload(byId));
  }
  return null;
}

export async function lookupOgPlaceEntity(
  entityStore: Pick<EntityReadStore, 'getEntity'> & Partial<Pick<EntityReadStore, 'getEntityBySlug'>>,
  idOrSlug: string
): Promise<Place | null> {
  if (entityStore.getEntityBySlug) {
    const bySlug = await entityStore.getEntityBySlug('place', idOrSlug);
    if (bySlug && !bySlug.deleted_at) {
      return parseEntityPayload('place', bySlug.data);
    }
    return null;
  }
  const byId = await entityStore.getEntity('place', idOrSlug);
  if (byId && !byId.deleted_at) {
    return parseEntityPayload('place', storedRecordToEntityPayload(byId));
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

  // Parallelize living-ID, narrative, and subject-person lookups while preserving soft-delete detection.
  const [livingIds, narrativeResult, personResult] = await Promise.all([
    entityStore.getLivingPersonIds ? entityStore.getLivingPersonIds() : Promise.resolve(new Set<string>()),
    (async () => {
      const narrativeById = await entityStore.getEntity('narrative', loadedStory.id);
      if (narrativeById) {
        return { kind: 'byId' as const, record: narrativeById };
      }
      if (entityStore.getEntityBySlug) {
        const narrativeBySlug = await entityStore.getEntityBySlug('narrative', loadedStory.slug);
        if (narrativeBySlug) {
          return { kind: 'bySlug' as const, row: narrativeBySlug };
        }
      }
      return null;
    })(),
    loadedStory.personId
      ? (async () => {
          const personId = loadedStory.personId as string;
          const rawById = await entityStore.getEntity('person', personId);
          if (rawById) {
            return { kind: 'byId' as const, record: rawById };
          }
          if (entityStore.getEntityBySlug) {
            const rawBySlug = await entityStore.getEntityBySlug('person', personId);
            if (rawBySlug) {
              return { kind: 'bySlug' as const, row: rawBySlug };
            }
          }
          return null;
        })()
      : Promise.resolve(null),
  ]);

  // Check matching narrative record in repository for soft deletion or living-person linkage.
  if (narrativeResult) {
    const deletedAt =
      narrativeResult.kind === 'byId' ? narrativeResult.record.deleted_at : narrativeResult.row.deleted_at;
    if (deletedAt) {
      return { status: 'missing' };
    }
    const narrative = parseEntityPayload(
      'narrative',
      narrativeResult.kind === 'byId'
        ? storedRecordToEntityPayload(narrativeResult.record)
        : narrativeResult.row.data
    );
    if (
      (narrative.subject_person_id && livingIds.has(narrative.subject_person_id)) ||
      isLivingOnlyNarrative(narrative, livingIds) ||
      narrative.person_ids.some((pid) => livingIds.has(pid))
    ) {
      return { status: 'redacted' };
    }
  }

  let storyPerson: RawPerson | null = null;
  if (loadedStory.personId) {
    if (personResult) {
      const deletedAt =
        personResult.kind === 'byId' ? personResult.record.deleted_at : personResult.row.deleted_at;
      if (deletedAt) {
        return { status: 'missing' };
      }
      storyPerson = parseEntityPayload(
        'person',
        personResult.kind === 'byId'
          ? storedRecordToEntityPayload(personResult.record)
          : personResult.row.data
      );
    }
    if (
      livingIds.has(loadedStory.personId) ||
      (storyPerson &&
        (livingIds.has(storyPerson.id) || isOgPersonRedacted(storyPerson, siteConfig.privacy, referenceYear)))
    ) {
      return { status: 'redacted' };
    }
  }

  const safeTitle = loadedStory.title.trim();
  let safeSummary = loadedStory.summary.trim();
  let safeAuthor: string | null = loadedStory.author?.trim() || null;
  if (safeAuthor && safeAuthor.toLowerCase() === 'living') {
    safeAuthor = null;
  }
  if (entityStore.getLivingPersonIds && livingIds.size > 0) {
    const livingPattern = await compileLivingNamePatternFromStore(
      entityStore,
      siteConfig,
      effectiveRefYear,
      livingIds
    );
    if (livingPattern) {
      const slugSpaced = loadedStory.slug.replaceAll(/[-_]+/g, ' ');
      const caseInsensitiveLivingPattern = new RegExp(livingPattern.source, 'giu');
      if (
        caseInsensitiveLivingPattern.test(slugSpaced) ||
        scrubLivingNames(safeTitle, livingPattern) !== safeTitle
      ) {
        return { status: 'redacted' };
      }
      safeSummary = scrubLivingNames(safeSummary, livingPattern).trim();
      if (safeAuthor && scrubLivingNames(safeAuthor, livingPattern) !== safeAuthor) {
        safeAuthor = null;
      }
    }
  }

  const coverMediaCandidates: string[] = [];
  const seenAssets = new Set<string>();
  for (const beat of loadedStory.beats) {
    const asset = beat.media?.asset?.trim();
    if (asset && !seenAssets.has(asset)) {
      seenAssets.add(asset);
      coverMediaCandidates.push(asset);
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
      publishedAt: loadedStory.publishedAt?.trim() || null,
      author: safeAuthor,
      coverMediaCandidates,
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
  readonly kind: 'recipe' | 'books' | string;
  readonly slug: string;
  readonly format?: BookOgFormat | undefined;
  readonly volume?: number | undefined;
  readonly canonicalUrl?: string | undefined;
  readonly plugins?: readonly KinloomServerPlugin[] | undefined;
  readonly ports?: KinloomServerPorts | undefined;
  readonly siteConfig: KinloomSiteConfig;
  readonly mode: 'private' | 'public';
  readonly clock?: Clock | undefined;
}): Promise<ResolvedPluginOgContent | null> {
  const { kind, slug, format, volume, canonicalUrl, plugins, ports, siteConfig, mode, clock } = params;
  if (!plugins || plugins.length === 0 || !ports || (kind !== 'books' && !slug.trim())) {
    return null;
  }

  const ogPlugins = plugins.filter((plugin) => typeof plugin.resolveOgContent === 'function');
  if (ogPlugins.length === 0) {
    return null;
  }

  const refYear = siteConfig.privacy.referenceYear ?? clock?.currentYear();
  const effectiveRefYear = refYear ?? 0;

  let sharedLivingIds: ReadonlySet<string> | undefined;
  let sharedLivingPattern: RegExp | null | undefined;
  try {
    sharedLivingIds = await ports.repository.getLivingPersonIds();
    sharedLivingPattern =
      sharedLivingIds.size > 0
        ? await compileLivingNamePatternFromStore(
            ports.repository,
            siteConfig,
            effectiveRefYear,
            sharedLivingIds
          )
        : null;
  } catch {
    return null;
  }

  for (const plugin of ogPlugins) {
    try {
      const pluginDb =
        plugin.databaseNamespace && ports.pluginDatabaseFactory
          ? ports.pluginDatabaseFactory.forPlugin(plugin.id, plugin.databaseNamespace)
          : undefined;
      const resolved = await plugin.resolveOgContent?.({
        kind,
        slug,
        ...(format ? { format } : {}),
        ...(volume !== undefined ? { volume } : {}),
        ...(canonicalUrl ? { canonicalUrl } : {}),
        ports,
        siteConfig,
        mode,
        clock,
        ...(pluginDb ? { pluginDb } : {}),
        livingPersonIds: sharedLivingIds,
        livingNamePattern: sharedLivingPattern,
      });
      if (!resolved) {
        continue;
      }

      // Defense-in-depth living-person name check and scrubbing across any plugin output.
      const livingIds = sharedLivingIds;
      let attributedPersonRedacted = resolved.attributedPersonRedacted === true;
      let attributedPersonId = resolved.attributedPersonId ?? null;
      let attributedPersonName = resolved.attributedPersonName?.trim() || null;
      let attributedPerson: RawPerson | null = null;

      if (attributedPersonId) {
        let parsedPerson: RawPerson | null = null;
        if (resolved.attributedPerson && resolved.attributedPerson.id === attributedPersonId) {
          parsedPerson = resolved.attributedPerson;
        } else {
          const rawPerson = await ports.repository.getEntity('person', attributedPersonId);
          if (rawPerson && !rawPerson.deleted_at) {
            parsedPerson = parseEntityPayload('person', storedRecordToEntityPayload(rawPerson));
          }
        }
        if (!parsedPerson) {
          attributedPersonId = null;
          attributedPersonName = null;
        } else if (
          livingIds.has(parsedPerson.id) ||
          isOgPersonRedacted(parsedPerson, siteConfig.privacy, refYear)
        ) {
          attributedPersonRedacted = true;
          attributedPersonId = null;
          attributedPersonName = null;
        } else {
          attributedPerson = parsedPerson;
        }
      }

      let safeTitle = resolved.title.trim();
      let safeSummary = resolved.summary?.trim() ?? null;
      const livingPattern = sharedLivingPattern;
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

      let safeRecipeJsonLd: SeoRecipeJsonLdInput | null | undefined = resolved.recipeJsonLd;
      if (safeRecipeJsonLd) {
        const scrubText = (value: string | null | undefined): string => {
          const trimmed = value?.trim() ?? '';
          if (!trimmed) {
            return '';
          }
          return livingPattern ? scrubLivingNames(trimmed, livingPattern).trim() : trimmed;
        };
        const scrubbedIngredients: SeoRecipeIngredientInput[] | undefined = safeRecipeJsonLd.ingredients
          ? safeRecipeJsonLd.ingredients
              .map((ing): SeoRecipeIngredientInput | null => {
                if (typeof ing === 'string') {
                  const clean = scrubText(ing);
                  return clean || null;
                }
                const cleanItem = scrubText(ing.item);
                if (!cleanItem) {
                  return null;
                }
                return {
                  quantity: scrubText(ing.quantity),
                  unit: scrubText(ing.unit),
                  item: cleanItem,
                  note: scrubText(ing.note),
                  group: scrubText(ing.group),
                };
              })
              .filter((ing): ing is SeoRecipeIngredientInput => ing !== null)
          : undefined;
        const scrubbedSteps: SeoRecipeStepInput[] | undefined = safeRecipeJsonLd.steps
          ? safeRecipeJsonLd.steps
              .map((step): SeoRecipeStepInput | null => {
                if (typeof step === 'string') {
                  const clean = scrubText(step);
                  return clean || null;
                }
                const cleanInstruction = scrubText(step.instruction);
                if (!cleanInstruction) {
                  return null;
                }
                return {
                  instruction: cleanInstruction,
                  note: scrubText(step.note),
                };
              })
              .filter((step): step is SeoRecipeStepInput => step !== null)
          : undefined;
        const scrubbedTags = safeRecipeJsonLd.tags
          ? safeRecipeJsonLd.tags.map((tag) => scrubText(tag)).filter((tag) => tag.length > 0)
          : undefined;
        const recipeAuthorRedacted = attributedPersonRedacted || safeRecipeJsonLd.authorRedacted === true;
        safeRecipeJsonLd = {
          ...safeRecipeJsonLd,
          title: safeTitle || scrubText(safeRecipeJsonLd.title),
          description: safeSummary ?? (scrubText(safeRecipeJsonLd.description) || null),
          ...(scrubbedIngredients !== undefined ? { ingredients: scrubbedIngredients } : {}),
          ...(scrubbedSteps !== undefined ? { steps: scrubbedSteps } : {}),
          servings: scrubText(safeRecipeJsonLd.servings) || null,
          ...(scrubbedTags !== undefined ? { tags: scrubbedTags } : {}),
          authorPerson: recipeAuthorRedacted ? null : attributedPerson,
          authorName: recipeAuthorRedacted ? null : attributedPersonName,
          authorRedacted: recipeAuthorRedacted,
        };
      }

      const safeCoverPreviewUrl =
        !attributedPersonRedacted &&
        resolved.coverPreviewUrl &&
        isSafeSameOriginRelativePath(resolved.coverPreviewUrl)
          ? resolved.coverPreviewUrl.trim()
          : null;

      return {
        ...resolved,
        title: safeTitle,
        summary: safeSummary,
        attributedPersonId: attributedPersonRedacted ? null : attributedPersonId,
        attributedPersonName: attributedPersonRedacted ? null : attributedPersonName,
        attributedPerson: attributedPersonRedacted ? null : attributedPerson,
        attributedPersonRedacted,
        coverMediaKey: attributedPersonRedacted ? null : (resolved.coverMediaKey ?? null),
        ...(resolved.coverPreviewUrl !== undefined ? { coverPreviewUrl: safeCoverPreviewUrl } : {}),
        ...(safeRecipeJsonLd !== undefined ? { recipeJsonLd: safeRecipeJsonLd } : {}),
      };
    } catch {
      // Isolate plugin OG lookup failures so HTML/OG requests never fail.
    }
  }

  return null;
}

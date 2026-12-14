import {
  type AssetHandler,
  type Clock,
  type EntityReadStore,
  formatEvidenceTabLabel,
  type KinloomSiteConfig,
  type Place,
  parseEntityPayload,
  type RawPerson,
  type SpecialtyStory,
  SpecialtyStorySchema,
  storedRecordToEntityPayload,
} from '@kinloom/core';
import type { KinloomServerPlugin, KinloomServerPorts, ResolvedPluginOgContent } from './pluginLifecycle.js';

const MAX_OG_QUERY_PARAM_LENGTH = 128;
const SAFE_STORY_SLUG_PATTERN = /^[a-z0-9]+(?:-[a-z0-9]+)*$/i;
const SAFE_YEAR_PATTERN = /^\d{1,4}$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: intentional stripping of ASCII control chars in query sanitization
const CONTROL_CHAR_PATTERN = /[\u0000-\u001f\u007f]/g;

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
  return cleaned;
}

export function sanitizeOgEvidenceTab(raw: string | null | undefined): string | undefined {
  const cleaned = sanitizeOgQueryValue(raw)?.toLowerCase();
  if (!cleaned || !formatEvidenceTabLabel(cleaned)) {
    return undefined;
  }
  return cleaned;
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
 * Returns raw story metadata; callers must evaluate `story.personId` against living-person
 * privacy rules before emitting any public OG metadata or cards.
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

/**
 * Resolves privacy-filtered Open Graph content from mounted server plugins implementing
 * `resolveOgContent` (e.g. recipes plugin). Plugin errors are isolated so OG resolution
 * degrades gracefully to generic route metadata.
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
      if (resolved) {
        return resolved;
      }
    } catch {
      // Isolate plugin OG lookup failures so HTML/OG requests never fail.
    }
  }

  return null;
}

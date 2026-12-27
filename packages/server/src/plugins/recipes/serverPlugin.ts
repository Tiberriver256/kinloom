import type {
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginStatusContext,
} from '@kinloom/core';
import { sha256Hex } from '../../crypto.js';
import type {
  KinloomServerPlugin,
  PluginOgResolveContext,
  PluginSitemapRoutesContext,
  PluginSitemapRoutesResult,
} from '../../http/pluginLifecycle.js';
import { compileLivingNamePatternFromStore } from '../../services/livingPrivacy.js';
import { KINLOOM_SERVER_VERSION } from '../../version.js';
import { createRecipesHttpRoutes } from './httpRoutes.js';
import { RECIPES_PLUGIN_MIGRATIONS } from './migrations.js';
import { resolveRecipesOgContent } from './ogResolver.js';
import {
  buildRecipesSettingsSchema,
  getRecipesReadonlySettings,
  getRecipesStatus,
  mergeRecipesSettings,
} from './pluginSettings.js';
import {
  createRecipesRuntimeContext,
  isMissingRecipesTableError,
  type RecipesServerPluginOptions,
} from './runtimeContext.js';
import { RECIPES_DATABASE_NAMESPACE, RECIPES_PLUGIN_ID } from './schemas.js';

export {
  buildCookbookDocument,
  COOKBOOK_EXPORT_FORMATS,
  COOKBOOK_EXPORT_SCOPES,
  COOKBOOK_GROUP_BY_MODES,
  type CompiledCookbookDocument,
  type CookbookExportComment,
  type CookbookExportFilters,
  CookbookExportFiltersSchema,
  type CookbookExportFormat,
  CookbookExportFormatSchema,
  type CookbookExportGroup,
  type CookbookExportPhotoAsset,
  type CookbookExportRecipe,
  type CookbookExportRequest,
  CookbookExportRequestSchema,
  type CookbookExportScope,
  CookbookExportScopeSchema,
  type CookbookGroupByMode,
  CookbookGroupByModeSchema,
  type CookbookTypstPdfCompiler,
  emitCookbookEpubBytes,
  emitCookbookTypstSource,
  isPhotoEligibleForCookbook,
  MAX_COOKBOOK_PHOTO_BYTES,
  MAX_COOKBOOK_PHOTO_EDGE_PX,
  MAX_COOKBOOK_RECIPES,
  MAX_COOKBOOK_TOTAL_PHOTO_BYTES,
  RECIPE_COURSE_DISPLAY_LABELS,
  redactRecipeForCookbookExport,
  renderCookbookPdfBytes,
  scrubCookbookText,
  serializeCookbookJson,
} from './cookbookExporter.js';
export {
  canCommentOnRecipe,
  canCreateOrEditRecipe,
  canStarRecipe,
  computeRecipePermissions,
} from './permissions.js';
export {
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
  type RecipesCommentMinRoleSetting,
  type RecipesRuntimeSettings,
  type RecipesStarMinRoleSetting,
  type RecipesWriteMinRoleSetting,
} from './pluginSettings.js';
export {
  type PublicRecipeAncestorRef,
  type PublicRecipeDetail,
  type PublicRecipePermissions,
  type PublicRecipePhoto,
  type PublicRecipeSummary,
  RECIPES_API_PREFIX,
  resolveDeceasedAncestorRefs,
} from './presenters.js';
export type { RecipesServerPluginOptions } from './runtimeContext.js';

/**
 * Opt-in Kinloom server plugin for Family Recipe Sharing (strictly off by default).
 * Registers `/api/plugins/recipes*` read and photo endpoints, `#44` declarative admin settings,
 * and versioned `plugin_recipes_*` SQL migrations.
 */
const RECIPES_SERVER_DOCS = {
  id: 'docs-recipes-server',
  title: 'Family Recipe Sharing (Server)',
  summary:
    'SQL-backed heirloom recipe catalog with ancestor attribution, photos, stars, and threaded comments.',
  sections: [
    {
      id: 'storage-migrations',
      heading: 'Isolated Plugin SQL Namespace',
      markdown:
        'Stores recipes, photos, stars, and comments inside the isolated `plugin_recipes_*` D1 namespace via idempotent plugin migrations.',
    },
    {
      id: 'attribution-privacy',
      heading: 'Ancestor Attribution & Permissions',
      markdown:
        'Recipes can be attributed to deceased ancestors in the archive. Configure editor/viewer permissions and photo upload limits under **Plugins & Publishing**.',
    },
  ],
} as const;

export function createRecipesServerPlugin(options: RecipesServerPluginOptions = {}): KinloomServerPlugin {
  const pluginId = options.id?.trim() || RECIPES_PLUGIN_ID;

  if (options.enabled === false) {
    return {
      id: pluginId,
      name: 'Family Recipe Sharing (disabled)',
      documentation: RECIPES_SERVER_DOCS,
      version: KINLOOM_SERVER_VERSION,
      status: 'disabled',
    };
  }

  const runtime = createRecipesRuntimeContext(options);

  return {
    id: runtime.pluginId,
    name: 'Family Recipe Sharing',
    documentation: RECIPES_SERVER_DOCS,
    version: KINLOOM_SERVER_VERSION,
    status: 'active',
    databaseNamespace: RECIPES_DATABASE_NAMESPACE,
    migrations: RECIPES_PLUGIN_MIGRATIONS,
    settingsSchema: buildRecipesSettingsSchema(runtime.cachedSettings),
    routes: createRecipesHttpRoutes(runtime),
    getStatus: (ctx?: KinloomServerPluginStatusContext) => getRecipesStatus(runtime, ctx),
    getReadonlySettings: (ctx: KinloomServerPluginReadonlySettingsContext) =>
      getRecipesReadonlySettings(runtime, ctx),
    onSettingsUpdated(event) {
      runtime.cachedSettings = mergeRecipesSettings(runtime.initialSettings, event.values);
    },
    resolveOgContent: (ctx: PluginOgResolveContext) => resolveRecipesOgContent(runtime, ctx),
    async listPublicSitemapRoutes(
      ctx: PluginSitemapRoutesContext
    ): Promise<PluginSitemapRoutesResult | null> {
      if (ctx.mode !== 'public') {
        return null;
      }
      const repo = runtime.resolveOgRepository(ctx);
      const refYear =
        ctx.siteConfig.privacy.referenceYear ?? ctx.clock?.currentYear() ?? new Date().getUTCFullYear();
      try {
        const [entries, livingIds] = await Promise.all([
          repo.listActiveSitemapEntries(),
          ctx.ports.repository.getLivingPersonIds(),
        ]);
        const livingPattern =
          livingIds.size > 0
            ? await compileLivingNamePatternFromStore(
                ctx.ports.repository,
                ctx.siteConfig,
                refYear,
                livingIds
              )
            : null;
        // compileLivingNamePattern uses case-sensitive 'gu'; slugs are lowercase, so derive a case-insensitive matcher.
        const caseInsensitiveLivingPattern = livingPattern ? new RegExp(livingPattern.source, 'giu') : null;
        const matchesLivingName = (text: string): boolean => {
          if (!caseInsensitiveLivingPattern || !text) {
            return false;
          }
          caseInsensitiveLivingPattern.lastIndex = 0;
          return caseInsensitiveLivingPattern.test(text);
        };
        const safeEntries = entries.filter((entry) => {
          if (entry.attributed_person_id !== null && livingIds.has(entry.attributed_person_id)) {
            return false;
          }
          if (matchesLivingName(entry.title)) {
            return false;
          }
          if (matchesLivingName(entry.slug.replaceAll(/[-_]+/g, ' '))) {
            return false;
          }
          return true;
        });
        const routes = [
          '/recipes',
          ...safeEntries.map((entry) => `/recipes/${encodeURIComponent(entry.slug)}`),
        ];
        const watermarkRaw =
          safeEntries.length === 0
            ? '0'
            : `${safeEntries.length}:${safeEntries.map((entry) => `${entry.slug}@${entry.version}:${entry.updated_at}`).join('|')}`;
        const watermark = safeEntries.length === 0 ? '0' : (await sha256Hex(watermarkRaw)).slice(0, 16);
        return { routes, watermark };
      } catch (err) {
        if (isMissingRecipesTableError(err)) {
          return null;
        }
        throw err;
      }
    },
  };
}

import type {
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginStatusContext,
} from '@kinloom/core';
import type { KinloomServerPlugin, PluginOgResolveContext } from '../../http/pluginLifecycle.js';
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
import { createRecipesRuntimeContext, type RecipesServerPluginOptions } from './runtimeContext.js';
import { RECIPES_DATABASE_NAMESPACE, RECIPES_PLUGIN_ID } from './schemas.js';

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
  };
}

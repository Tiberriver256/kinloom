import type {
  KinloomServerPluginReadonlySettingsContext,
  KinloomServerPluginStatusContext,
  PluginSettingScalarValue,
  PluginSettingsSchema,
} from '@kinloom/core';
import type { RecipesRepository } from './recipesRepository.js';

export type RecipesWriteMinRoleSetting = 'editor' | 'admin';
export type RecipesStarMinRoleSetting = 'editor' | 'viewer';
export type RecipesCommentMinRoleSetting = 'editor' | 'admin' | 'disabled';

export interface RecipesRuntimeSettings {
  readonly create_edit_min_role: RecipesWriteMinRoleSetting;
  readonly upload_min_role: RecipesWriteMinRoleSetting;
  readonly star_min_role: RecipesStarMinRoleSetting;
  readonly comment_min_role: RecipesCommentMinRoleSetting;
  readonly max_photo_mb: number;
  readonly max_photos_per_recipe: number;
  readonly show_home_widget: boolean;
}

export const DEFAULT_RECIPES_RUNTIME_SETTINGS: RecipesRuntimeSettings = {
  create_edit_min_role: 'editor',
  upload_min_role: 'editor',
  star_min_role: 'editor',
  comment_min_role: 'editor',
  max_photo_mb: 10,
  max_photos_per_recipe: 12,
  show_home_widget: true,
};

export interface RecipesStatusProbeRuntime {
  resolveRepositoryFromFactory(
    pluginDatabaseFactory?: KinloomServerPluginStatusContext['ports']['pluginDatabaseFactory']
  ): RecipesRepository;
  isMissingTableError(error: unknown): boolean;
}

export function buildRecipesSettingsSchema(initial: RecipesRuntimeSettings): PluginSettingsSchema {
  return {
    title: 'Family Recipe Sharing',
    description:
      'Configure permissions, photo limits, and home shelf visibility for the optional Family Recipe Box plugin.',
    sections: [
      {
        id: 'runtime_status',
        title: 'Runtime Status',
        description: 'Read-only status of recipe storage and active recipe volume.',
        fields: [
          {
            key: 'storage_adapter',
            label: 'Storage Adapter',
            type: 'readonly',
            defaultValue: 'in-memory',
          },
          {
            key: 'recipe_count',
            label: 'Active Recipes',
            type: 'readonly',
            defaultValue: 0,
          },
        ],
      },
      {
        id: 'permissions',
        title: 'Permissions',
        description: 'Control which family archive roles may author recipes, upload cards, star, or comment.',
        fields: [
          {
            key: 'create_edit_min_role',
            label: 'Create & Edit Recipes',
            type: 'select',
            required: true,
            defaultValue: initial.create_edit_min_role,
            options: [
              { value: 'editor', label: 'Editors & Admins' },
              { value: 'admin', label: 'Admins only' },
            ],
          },
          {
            key: 'upload_min_role',
            label: 'Upload Recipe Card Photos',
            type: 'select',
            required: true,
            defaultValue: initial.upload_min_role,
            options: [
              { value: 'editor', label: 'Editors & Admins' },
              { value: 'admin', label: 'Admins only' },
            ],
          },
          {
            key: 'star_min_role',
            label: 'Star / Favorite Recipes',
            type: 'select',
            required: true,
            defaultValue: initial.star_min_role,
            options: [
              { value: 'editor', label: 'Signed-in members' },
              { value: 'viewer', label: 'All viewers including invite links' },
            ],
          },
          {
            key: 'comment_min_role',
            label: 'Recipe Comments',
            type: 'select',
            required: true,
            defaultValue: initial.comment_min_role,
            options: [
              { value: 'editor', label: 'Signed-in members' },
              { value: 'admin', label: 'Admins only' },
              { value: 'disabled', label: 'Comments disabled' },
            ],
          },
        ],
      },
      {
        id: 'media',
        title: 'Recipe Card Media Limits',
        description: 'Upper bounds enforced when members upload scanned recipe cards or dish photos.',
        fields: [
          {
            key: 'max_photo_mb',
            label: 'Maximum Photo Size (MB)',
            type: 'number',
            required: true,
            integer: true,
            min: 1,
            max: 25,
            defaultValue: initial.max_photo_mb,
          },
          {
            key: 'max_photos_per_recipe',
            label: 'Maximum Photos per Recipe',
            type: 'number',
            required: true,
            integer: true,
            min: 1,
            max: 30,
            defaultValue: initial.max_photos_per_recipe,
          },
        ],
      },
      {
        id: 'display',
        title: 'Display',
        description: 'Control optional Family Recipe Box integration widgets across archive pages.',
        fields: [
          {
            key: 'show_home_widget',
            label: 'Show Family Recipe Box shelf on Home page',
            type: 'boolean',
            defaultValue: initial.show_home_widget,
          },
        ],
      },
    ],
  };
}

export function mergeRecipesSettings(
  base: RecipesRuntimeSettings,
  values?: Readonly<Record<string, PluginSettingScalarValue>>
): RecipesRuntimeSettings {
  if (!values) {
    return base;
  }
  const createEdit = values['create_edit_min_role'];
  const uploadMin = values['upload_min_role'];
  const starMin = values['star_min_role'];
  const commentMin = values['comment_min_role'];
  const maxPhotoMb = values['max_photo_mb'];
  const maxPhotos = values['max_photos_per_recipe'];
  const showHomeWidget = values['show_home_widget'];

  return {
    create_edit_min_role:
      createEdit === 'editor' || createEdit === 'admin' ? createEdit : base.create_edit_min_role,
    upload_min_role: uploadMin === 'editor' || uploadMin === 'admin' ? uploadMin : base.upload_min_role,
    star_min_role: starMin === 'editor' || starMin === 'viewer' ? starMin : base.star_min_role,
    comment_min_role:
      commentMin === 'editor' || commentMin === 'admin' || commentMin === 'disabled'
        ? commentMin
        : base.comment_min_role,
    max_photo_mb:
      typeof maxPhotoMb === 'number' && Number.isInteger(maxPhotoMb) && maxPhotoMb >= 1 && maxPhotoMb <= 25
        ? maxPhotoMb
        : base.max_photo_mb,
    max_photos_per_recipe:
      typeof maxPhotos === 'number' && Number.isInteger(maxPhotos) && maxPhotos >= 1 && maxPhotos <= 30
        ? maxPhotos
        : base.max_photos_per_recipe,
    show_home_widget: typeof showHomeWidget === 'boolean' ? showHomeWidget : base.show_home_widget,
  };
}

export async function getRecipesStatus(
  runtime: RecipesStatusProbeRuntime,
  ctx?: KinloomServerPluginStatusContext
): Promise<{ readonly status: 'active' | 'degraded'; readonly detail: string }> {
  const repo = runtime.resolveRepositoryFromFactory(ctx?.ports.pluginDatabaseFactory);
  try {
    const count = await repo.countActiveRecipes();
    if (typeof repo.getCatalogFacets === 'function') {
      await repo.getCatalogFacets();
    }
    return {
      status: 'active' as const,
      detail: `storage=${repo.adapterKind}, recipes=${count}`,
    };
  } catch (err) {
    if (runtime.isMissingTableError(err)) {
      return {
        status: 'degraded' as const,
        detail:
          'Pending plugin migrations 0001_recipes_initial / 0002_recipes_search_indexes (plugin_recipes_* tables missing)',
      };
    }
    return {
      status: 'degraded' as const,
      detail: `storage=${repo.adapterKind} probe failed`,
    };
  }
}

export async function getRecipesReadonlySettings(
  runtime: RecipesStatusProbeRuntime,
  ctx: KinloomServerPluginReadonlySettingsContext
): Promise<Readonly<Record<string, PluginSettingScalarValue>>> {
  const repo = runtime.resolveRepositoryFromFactory(ctx.ports.pluginDatabaseFactory);
  try {
    const recipeCount = await repo.countActiveRecipes();
    if (typeof repo.getCatalogFacets === 'function') {
      await repo.getCatalogFacets();
    }
    return {
      storage_adapter: repo.adapterKind,
      recipe_count: recipeCount,
    };
  } catch (err) {
    if (runtime.isMissingTableError(err)) {
      return {
        storage_adapter: `${repo.adapterKind} (migration required: 0001_recipes_initial / 0002_recipes_search_indexes)`,
        recipe_count: 'migration required',
      };
    }
    return {
      storage_adapter: repo.adapterKind,
      recipe_count: 0,
    };
  }
}

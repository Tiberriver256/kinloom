import type {
  KinloomServerPluginContext,
  KinloomServerPluginStatusContext,
  PluginRouteMinRole,
  PluginSettingsStore,
} from '@kinloom/core';
import { KinloomHttpError } from '../../errors.js';
import type { PluginOgResolveContext } from '../../http/pluginLifecycle.js';
import { extensionForImageMime, PluginMediaService } from '../../services/pluginMediaService.js';
import {
  DEFAULT_PLUGIN_SETTINGS_READ_CACHE_TTL_MS,
  getPluginSettingsCacheEpoch,
  readPluginSettingsCacheClockMs,
} from '../../services/pluginSettingsCache.js';
import type { CookbookTypstPdfCompiler } from './cookbookExporter.js';
import { InMemoryRecipesRepository } from './inMemoryRecipesRepository.js';
import {
  DEFAULT_RECIPES_RUNTIME_SETTINGS,
  mergeRecipesSettings,
  type RecipesRuntimeSettings,
  type RecipesStatusProbeRuntime,
} from './pluginSettings.js';
import type { RecipesRepository } from './recipesRepository.js';
import { RECIPES_DATABASE_NAMESPACE, RECIPES_PLUGIN_ID, type RecipePhotoRecord } from './schemas.js';
import { SqlRecipesRepository } from './sqlRecipesRepository.js';

export interface RecipesServerPluginOptions {
  /**
   * When false, returns a completely inert plugin with zero routes, zero settingsSchema,
   * zero database namespace, and zero runtime footprint. Defaults to true when invoked.
   */
  readonly enabled?: boolean | undefined;
  /** Optional custom plugin ID override. Defaults to 'kinloom-recipes'. */
  readonly id?: string;
  /**
   * Optional injected RecipesRepository (used when the host does not supply `pluginDatabaseFactory`,
   * such as hermetic tests or in-memory development servers).
   */
  readonly repository?: RecipesRepository;
  /** Optional minimum role for read routes. Defaults to 'archive_read' ('public' in public mode, 'viewer' in private mode). */
  readonly readMinRole?: Extract<PluginRouteMinRole, 'public' | 'archive_read' | 'viewer'>;
  /** Optional initial runtime settings overriding defaults before admin saves settings. */
  readonly initialSettings?: Partial<RecipesRuntimeSettings>;
  /** Optional Typst-to-PDF compiler hook for standalone cookbook PDF exports. */
  readonly compileTypstPdf?: CookbookTypstPdfCompiler | undefined;
}

export function createRecipesMediaService(ctx: KinloomServerPluginContext): PluginMediaService {
  return new PluginMediaService({
    mediaStore: ctx.ports.mediaStore,
    namespace: RECIPES_DATABASE_NAMESPACE,
  });
}

export function isMissingRecipesTableError(error: unknown): boolean {
  const messages: string[] = [];
  if (error instanceof Error) {
    messages.push(error.message);
    if (error.cause instanceof Error) {
      messages.push(error.cause.message);
    } else if (typeof error.cause === 'string') {
      messages.push(error.cause);
    }
  } else if (typeof error === 'string') {
    messages.push(error);
  }
  return messages.some((msg) => /no such table:\s*plugin_recipes_/i.test(msg));
}

export function wrapRecipesRouteHandler(
  handler: (ctx: KinloomServerPluginContext) => Promise<Response>
): (ctx: KinloomServerPluginContext) => Promise<Response> {
  return async (ctx: KinloomServerPluginContext): Promise<Response> => {
    try {
      return await handler(ctx);
    } catch (err) {
      if (isMissingRecipesTableError(err)) {
        throw new KinloomHttpError(
          503,
          'PLUGIN_MIGRATION_REQUIRED',
          'Family Recipe Sharing database tables (plugin_recipes_*) are missing. Apply plugin migrations 0001_recipes_initial and 0002_recipes_search_indexes before using this endpoint.'
        );
      }
      throw err;
    }
  };
}

export interface RecipesRuntimeContext extends RecipesStatusProbeRuntime {
  readonly pluginId: string;
  readonly readMinRole: Extract<PluginRouteMinRole, 'public' | 'archive_read' | 'viewer'>;
  readonly initialSettings: RecipesRuntimeSettings;
  cachedSettings: RecipesRuntimeSettings;
  readonly fallbackRepo: RecipesRepository;
  readonly compileTypstPdf?: CookbookTypstPdfCompiler | undefined;
  resolveRepository(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): RecipesRepository;
  resolveOgRepository(ctx: Pick<PluginOgResolveContext, 'pluginDb' | 'ports'>): RecipesRepository;
  resolveRuntimeSettings(ports: KinloomServerPluginContext['ports']): Promise<RecipesRuntimeSettings>;
  createMediaService(ctx: KinloomServerPluginContext): PluginMediaService;
  servePhotoByRecord(ctx: KinloomServerPluginContext, photo: RecipePhotoRecord): Promise<Response>;
}

export function createRecipesRuntimeContext(options: RecipesServerPluginOptions = {}): RecipesRuntimeContext {
  const pluginId = options.id?.trim() || RECIPES_PLUGIN_ID;
  const fallbackRepo: RecipesRepository = options.repository ?? new InMemoryRecipesRepository();
  const readMinRole: Extract<PluginRouteMinRole, 'public' | 'archive_read' | 'viewer'> =
    options.readMinRole ?? 'archive_read';
  const initialSettings: RecipesRuntimeSettings = {
    ...DEFAULT_RECIPES_RUNTIME_SETTINGS,
    ...options.initialSettings,
  };

  let cachedSettings: RecipesRuntimeSettings = { ...initialSettings };
  let lastHydratedStore: PluginSettingsStore | null = null;
  let lastHydratedEpoch = -1;
  let lastHydratedAtMs: number | null = null;
  let lastHydratedSettings: RecipesRuntimeSettings | null = null;

  const runtime: RecipesRuntimeContext = {
    pluginId,
    readMinRole,
    initialSettings,
    get cachedSettings(): RecipesRuntimeSettings {
      return cachedSettings;
    },
    set cachedSettings(next: RecipesRuntimeSettings) {
      cachedSettings = next;
      lastHydratedSettings = null;
      lastHydratedAtMs = null;
    },
    fallbackRepo,
    ...(options.compileTypstPdf !== undefined ? { compileTypstPdf: options.compileTypstPdf } : {}),
    isMissingTableError: isMissingRecipesTableError,
    resolveRepository(ctx: Pick<KinloomServerPluginContext, 'pluginDb'>): RecipesRepository {
      if (ctx.pluginDb) {
        return new SqlRecipesRepository(ctx.pluginDb);
      }
      return fallbackRepo;
    },
    resolveRepositoryFromFactory(
      pluginDatabaseFactory?: KinloomServerPluginStatusContext['ports']['pluginDatabaseFactory']
    ): RecipesRepository {
      if (pluginDatabaseFactory) {
        return new SqlRecipesRepository(
          pluginDatabaseFactory.forPlugin(pluginId, RECIPES_DATABASE_NAMESPACE)
        );
      }
      return fallbackRepo;
    },
    resolveOgRepository(ctx: Pick<PluginOgResolveContext, 'pluginDb' | 'ports'>): RecipesRepository {
      if (ctx.pluginDb) {
        return new SqlRecipesRepository(ctx.pluginDb);
      }
      if (ctx.ports.pluginDatabaseFactory) {
        return new SqlRecipesRepository(
          ctx.ports.pluginDatabaseFactory.forPlugin(pluginId, RECIPES_DATABASE_NAMESPACE)
        );
      }
      return fallbackRepo;
    },
    async resolveRuntimeSettings(
      ports: KinloomServerPluginContext['ports']
    ): Promise<RecipesRuntimeSettings> {
      const store = ports.pluginSettingsStore;
      if (!store) {
        return cachedSettings;
      }
      const currentEpoch = getPluginSettingsCacheEpoch(store, pluginId);
      const nowMs = readPluginSettingsCacheClockMs(ports.clock);
      if (
        lastHydratedStore === store &&
        lastHydratedEpoch === currentEpoch &&
        lastHydratedAtMs !== null &&
        nowMs >= lastHydratedAtMs &&
        nowMs - lastHydratedAtMs < DEFAULT_PLUGIN_SETTINGS_READ_CACHE_TTL_MS
      ) {
        return lastHydratedSettings ?? cachedSettings;
      }
      try {
        const stored = await store.getSettings(pluginId);
        const resolved = stored ? mergeRecipesSettings(initialSettings, stored.values) : null;
        if (getPluginSettingsCacheEpoch(store, pluginId) === currentEpoch) {
          lastHydratedStore = store;
          lastHydratedEpoch = currentEpoch;
          lastHydratedAtMs = readPluginSettingsCacheClockMs(ports.clock);
          lastHydratedSettings = resolved;
        }
        return resolved ?? cachedSettings;
      } catch {
        return cachedSettings;
      }
    },
    createMediaService: createRecipesMediaService,
    async servePhotoByRecord(ctx: KinloomServerPluginContext, photo: RecipePhotoRecord): Promise<Response> {
      const mediaService = createRecipesMediaService(ctx);
      const ext = extensionForImageMime(photo.mime_type);
      return mediaService.serveImageResponse({
        key: photo.r2_key,
        expectedMimeType: photo.mime_type,
        sha256: photo.sha256,
        downloadFilename: `recipe-card-${photo.id}.${ext}`,
        ifNoneMatch: ctx.request.headers.get('if-none-match'),
      });
    },
  };

  return runtime;
}

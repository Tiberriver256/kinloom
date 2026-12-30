/**
 * Built-in `kinloom-weekly-digest` server plugin (off by default).
 * Exposes all 9 consolidated routes, fault-tolerant `onScheduled`, `onUserDeleted`,
 * admin diagnostics, Light/Dark/Plain-Text preview, and RFC 8058 one-click unsubscribe.
 */

import type {
  KinloomServerPlugin,
  KinloomServerPluginScheduledContext,
  KinloomServerPluginStatusContext,
  PluginDatabasePort,
} from '@kinloom/core';
import type { RecipesRepository } from './recipes/digestFeed.js';
import { createWeeklyDigestAdminRoutes } from './weeklyDigest/adminRoutes.js';
import { createDigestRevisionCache, type DigestCompilerDeps } from './weeklyDigest/digestCompiler.js';
import {
  WEEKLY_DIGEST_DB_NAMESPACE,
  WEEKLY_DIGEST_PLUGIN_ID,
  WEEKLY_DIGEST_PLUGIN_MIGRATIONS,
} from './weeklyDigest/migrations.js';
import {
  getWeeklyDigestStatus,
  WEEKLY_DIGEST_SETTINGS_SCHEMA,
  type WeeklyDigestSettingsOptions,
} from './weeklyDigest/pluginSettings.js';
import { handleWeeklyDigestScheduled } from './weeklyDigest/scheduledRunner.js';
import { SqlWeeklyDigestStore, type WeeklyDigestStore } from './weeklyDigest/store.js';
import { createWeeklyDigestSubscriptionRoutes } from './weeklyDigest/subscriptionRoutes.js';
import { createWeeklyDigestWebhookRoute } from './weeklyDigest/webhookRoute.js';

export { WEEKLY_DIGEST_DB_NAMESPACE, WEEKLY_DIGEST_PLUGIN_ID, WEEKLY_DIGEST_PLUGIN_MIGRATIONS };

export interface WeeklyDigestPluginOptions {
  readonly siteOrigin?: string;
  readonly resendApiKey?: string;
  readonly resendWebhookSecret?: string;
  readonly storeOverride?: WeeklyDigestStore;
  readonly recipesRepository?: RecipesRepository;
  readonly fetchImpl?: typeof fetch;
  readonly sleepImpl?: (ms: number) => Promise<void>;
}

/**
 * Creates the built-in `kinloom-weekly-digest` server plugin.
 *
 * @remarks
 * Privacy state (raw vs. pre-filtered):
 * - Revision-cached loaders in `./weeklyDigest/digestCompiler.js` read raw, unfiltered entity rows
 *   via `loadActiveFeedEntities` so `buildLivingTextGuardFast`, `extractUpcomingMilestonesFast`,
 *   and `compileWeeklyDigestFast` have complete living-person visibility before redaction.
 * - Digest compilation always passes a `'public'`-mode `ArchiveBundle` (reusing `ports.bundleCache`
 *   only when `meta.build_mode === 'public'` and the revision matches) plus raw collections so
 *   living-person records are withheld fail-closed on both `'private'` and `'public'` archives.
 */
export function createWeeklyDigestPlugin(options: WeeklyDigestPluginOptions = {}): KinloomServerPlugin {
  const settingsOptions: WeeklyDigestSettingsOptions = {
    siteOrigin: options.siteOrigin,
    resendApiKey: options.resendApiKey,
    resendWebhookSecret: options.resendWebhookSecret,
  };

  const compilerDeps: DigestCompilerDeps = {
    cache: createDigestRevisionCache(),
    settingsOptions,
    siteOrigin: options.siteOrigin,
    recipesRepository: options.recipesRepository,
  };

  function resolveStore(pluginDb?: PluginDatabasePort): WeeklyDigestStore {
    if (options.storeOverride) {
      return options.storeOverride;
    }
    if (!pluginDb) {
      throw new Error('Weekly digest plugin requires a scoped PluginDatabasePort');
    }
    return new SqlWeeklyDigestStore(pluginDb);
  }

  return {
    id: WEEKLY_DIGEST_PLUGIN_ID,
    name: 'Weekly Family Updates Email',
    databaseNamespace: WEEKLY_DIGEST_DB_NAMESPACE,
    migrations: WEEKLY_DIGEST_PLUGIN_MIGRATIONS,
    settingsSchema: WEEKLY_DIGEST_SETTINGS_SCHEMA,

    getStatus: (ctx?: KinloomServerPluginStatusContext) => getWeeklyDigestStatus(settingsOptions, ctx),

    async onUserDeleted(event) {
      if (!event.pluginDb && !options.storeOverride) return;
      const store = resolveStore(event.pluginDb);
      await store.deleteSubscriber(event.email);
    },

    onScheduled: (ctx: KinloomServerPluginScheduledContext) =>
      handleWeeklyDigestScheduled(
        {
          siteOrigin: options.siteOrigin,
          settingsOptions,
          compilerDeps,
          resolveStore,
          fetchImpl: options.fetchImpl,
          sleepImpl: options.sleepImpl,
        },
        ctx
      ),

    routes: [
      ...createWeeklyDigestAdminRoutes({
        siteOrigin: options.siteOrigin,
        settingsOptions,
        compilerDeps,
        resolveStore,
        fetchImpl: options.fetchImpl,
        sleepImpl: options.sleepImpl,
      }),
      ...createWeeklyDigestSubscriptionRoutes({
        siteOrigin: options.siteOrigin,
        settingsOptions,
        resolveStore,
      }),
      createWeeklyDigestWebhookRoute({
        settingsOptions,
        resolveStore,
      }),
    ],
  };
}

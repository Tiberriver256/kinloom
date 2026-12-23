import { Suspense } from 'react';
import { createHttpWeeklyDigestClient, type WeeklyDigestClient } from '../adapters/weeklyDigestClient.js';
import { lazyImport } from '../components/lazyImport.js';
import { KINLOOM_UI_VERSION } from '../version.js';
import type { KinloomUiPlugin, KinloomUiPluginSlotContext } from './types.js';
import { bindWeeklyDigestProvider } from './weeklyDigest/WeeklyDigestContext.js';
import { WeeklyDigestIndexBanner } from './weeklyDigest/WeeklyDigestIndexBanner.js';

const LazyTopBarWeeklyDigestSwitch = lazyImport(async () => {
  const mod = await import('./weeklyDigest/TopBarWeeklyDigestSwitch.js');
  return { default: mod.TopBarWeeklyDigestSwitch };
});

const LazyWeeklyDigestAdminSection = lazyImport(async () => {
  const mod = await import('./weeklyDigest/WeeklyDigestAdminSection.js');
  return { default: mod.WeeklyDigestAdminSection };
});

export const WEEKLY_DIGEST_UI_PLUGIN_ID = 'kinloom-weekly-digest-ui';

export interface WeeklyDigestUiPluginOptions {
  /**
   * When false, returns an inert plugin with zero provider, zero slots, and zero network requests.
   * Defaults to true when the factory is explicitly invoked.
   */
  readonly enabled?: boolean;
  /** Optional custom plugin ID override. */
  readonly id?: string;
  /** Optional API base URL passed to the default HTTP client. */
  readonly apiBaseUrl?: string;
  /** Optional fetch credentials mode passed to the default HTTP client. */
  readonly credentials?: RequestCredentials;
  /** Optional injected transport client for hermetic tests or custom backends. */
  readonly client?: WeeklyDigestClient;
}

const WEEKLY_DIGEST_UI_DOCS = {
  id: 'docs-weekly-digest-ui',
  title: 'Weekly Family Updates UI',
  summary:
    'Admin editorial preview desk for weekly family emails and self-service member enrollment controls.',
  sections: [
    {
      id: 'editorial-desk-and-enrollment',
      heading: 'Editorial Desk & Member Enrollment',
      markdown:
        'Adds the Weekly Family Updates Email editorial desk to Site Administration for site administrators, plus a dismissible home page opt-in banner and Account menu toggle for signed-in members. Living-person privacy filtering is enforced server-side before email compilation.',
    },
  ],
} as const;

/**
 * Built-in Kinloom UI plugin for `kinloom-weekly-digest`.
 * Mounts the Admin Editorial Desk in `adminSettings` (gated by `canManageSite`) and the
 * member opt-in banner in `indexWidgets` (gated to signed-in `user` sessions), while sharing
 * live subscription state with the Account menu toggle.
 *
 * Living-person privacy: all digest previews and sends are pre-filtered by the server plugin
 * before reaching the UI.
 */
export function createWeeklyDigestPlugin(options: WeeklyDigestUiPluginOptions = {}): KinloomUiPlugin {
  const id = options.id ?? WEEKLY_DIGEST_UI_PLUGIN_ID;

  if (options.enabled === false) {
    return {
      id,
      name: 'Weekly Family Updates UI (disabled)',
      documentation: WEEKLY_DIGEST_UI_DOCS,
      version: KINLOOM_UI_VERSION,
      status: 'disabled',
    };
  }

  const client =
    options.client ??
    createHttpWeeklyDigestClient({
      apiBaseUrl: options.apiBaseUrl,
      credentials: options.credentials,
    });

  const provider = bindWeeklyDigestProvider({ client });

  return {
    id,
    name: 'Weekly Family Updates',
    documentation: WEEKLY_DIGEST_UI_DOCS,
    version: KINLOOM_UI_VERSION,
    status: 'active',
    provider,
    slots: {
      adminSettings: (ctx: KinloomUiPluginSlotContext) =>
        ctx.capabilities.canManageSite ? (
          <Suspense fallback={null}>
            <LazyWeeklyDigestAdminSection />
          </Suspense>
        ) : null,
      indexWidgets: (ctx: KinloomUiPluginSlotContext) =>
        ctx.session?.authenticated && ctx.session.principal_kind === 'user' ? (
          <WeeklyDigestIndexBanner />
        ) : null,
      topBarAccountPreferences: (ctx: KinloomUiPluginSlotContext) =>
        ctx.session?.authenticated && ctx.session.principal_kind === 'user' ? (
          <Suspense fallback={null}>
            <LazyTopBarWeeklyDigestSwitch />
          </Suspense>
        ) : null,
    },
  };
}

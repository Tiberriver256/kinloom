import { Suspense } from 'react';
import { createHttpOpenFinanceClient, type OpenFinanceClient } from '../adapters/openFinanceClient.js';
import { lazyImport } from '../components/lazyImport.js';
import {
  DEFAULT_OPEN_FINANCE_ROUTE,
  normalizeUiOpenFinanceConfig,
  type UiOpenFinanceConfigInput,
} from '../lib/openFinanceModel.js';
import { KINLOOM_UI_VERSION } from '../version.js';
import {
  OpenFinanceFooterLink,
  OpenFinanceMobileMenuLink,
  OpenFinanceNavLink,
} from './openFinance/OpenFinanceChromeSlots.js';
import { bindOpenFinanceProvider } from './openFinance/OpenFinanceContext.js';
import type { KinloomUiPlugin, KinloomUiPluginSlotContext } from './types.js';

const LazyOpenFinanceAdminPanel = lazyImport(async () => {
  const mod = await import('./openFinance/OpenFinanceAdminPanel.js');
  return { default: mod.OpenFinanceAdminPanel };
});

const LazyOpenFinanceSupportPage = lazyImport(async () => {
  const mod = await import('./openFinance/OpenFinanceSupportPage.js');
  return { default: mod.OpenFinanceSupportPage };
});

export const OPEN_FINANCE_UI_PLUGIN_ID = 'kinloom-open-finance-ui';

export interface OpenFinanceUiPluginOptions {
  /**
   * When false, returns an inert plugin with zero provider, zero routes, zero slots, and zero
   * network requests. Defaults to true when the factory is explicitly invoked.
   */
  readonly enabled?: boolean;
  /** Optional custom plugin ID override. */
  readonly id?: string;
  /** Route path for the public Open Finance & Support page. Defaults to '/support'. */
  readonly routePath?: string;
  /** Optional static or fallback open-finance configuration (strictly validated on creation). */
  readonly config?: UiOpenFinanceConfigInput;
  /** Optional API base URL passed to the default HTTP client. */
  readonly apiBaseUrl?: string;
  /** Optional fetch credentials mode passed to the default HTTP client. */
  readonly credentials?: RequestCredentials;
  /** Optional injected transport client for hermetic tests or custom backends. */
  readonly client?: OpenFinanceClient;
  /**
   * Set to false for purely static archives (e.g. GitHub Pages) to render solely from `config`
   * without calling `/api/open-finance/summary`. Defaults to true when no static-only override is set.
   */
  readonly liveSync?: boolean;
}

/**
 * Optional, off-by-default Kinloom UI plugin that renders the archival-styled Open Finance & Support
 * page (`/support`), optional navigation and footer links, and the Admin Settings ledger editor.
 */
const OPEN_FINANCE_UI_DOCS = {
  id: 'docs-open-finance-ui',
  title: 'Open Finance & Support UI',
  summary: 'Public transparency ledger page, navigation links, and Admin ledger editor panel.',
  sections: [
    {
      id: 'ui-slots',
      heading: 'Registered Routes & Admin Controls',
      markdown:
        'Registers the `/support` transparency page and an Admin settings panel for editing operating costs and donation links. Requires Open Finance to be enabled on the archive server for live saves.',
    },
  ],
} as const;

export function createOpenFinancePlugin(options: OpenFinanceUiPluginOptions = {}): KinloomUiPlugin {
  const id = options.id ?? OPEN_FINANCE_UI_PLUGIN_ID;

  if (options.enabled === false) {
    return {
      id,
      name: 'Open Finance & Support UI (disabled)',
      documentation: OPEN_FINANCE_UI_DOCS,
      version: KINLOOM_UI_VERSION,
      changelog: [
        {
          version: '0.61.0',
          date: '2026-11-28',
          summary: 'Open Finance transparency ledger, support page, and admin settings sync.',
          changes: [
            {
              category: 'added',
              text: 'Open Finance transparency ledger, support page, and admin settings sync.',
            },
          ],
        },
      ],
      status: 'disabled',
    };
  }

  const routePath = options.routePath?.trim() || DEFAULT_OPEN_FINANCE_ROUTE;
  const initialConfig = options.config ? normalizeUiOpenFinanceConfig(options.config) : null;
  const shouldUseHttpClient = options.client !== undefined || options.liveSync !== false;
  const client: OpenFinanceClient | null = options.client
    ? options.client
    : shouldUseHttpClient
      ? createHttpOpenFinanceClient({
          apiBaseUrl: options.apiBaseUrl,
          credentials: options.credentials,
        })
      : null;

  const provider = bindOpenFinanceProvider({
    routePath,
    client,
    initialConfig,
  });

  return {
    id,
    name: 'Open Finance & Support',
    documentation: OPEN_FINANCE_UI_DOCS,
    version: KINLOOM_UI_VERSION,
    status: 'active',
    provider,
    routes: [
      {
        path: routePath,
        pageTitle: initialConfig?.page_title?.trim() || 'Open Finance & Support',
        component: LazyOpenFinanceSupportPage,
      },
    ],
    slots: {
      topBarNav: () => <OpenFinanceNavLink />,
      topBarMobileMenu: () => <OpenFinanceMobileMenuLink />,
      footer: () => <OpenFinanceFooterLink />,
      adminSettings: (ctx: KinloomUiPluginSlotContext) =>
        ctx.capabilities.canManageSite ? (
          <Suspense fallback={null}>
            <LazyOpenFinanceAdminPanel />
          </Suspense>
        ) : null,
    },
  };
}

import { Suspense } from 'react';
import { Link } from 'react-router-dom';
import {
  type BookPublishingClient,
  createHttpBookPublishingClient,
  createStaticBookPublishingClient,
  type StaticBookPublishingClientOptions,
} from '../adapters/bookPublishingClient.js';
import { lazyImport } from '../components/lazyImport.js';

export {
  type BookPublishingClient,
  createStaticBookPublishingClient,
  type StaticBookPublishingClientOptions,
};

import { KINLOOM_UI_VERSION } from '../version.js';
import { bindBookPublishingProvider } from './bookPublishing/BookPublishingContext.js';
import { IndexBookWidget } from './bookPublishing/IndexBookWidget.js';
import type { KinloomUiPlugin, KinloomUiPluginNavMinRole, KinloomUiPluginSlotContext } from './types.js';

const LazyBookDownloadPage = lazyImport(async () => {
  const mod = await import('./bookPublishing/BookDownloadPage.js');
  return { default: mod.BookDownloadPage };
});

const LazyBookPublishingAdminPanel = lazyImport(async () => {
  const mod = await import('./bookPublishing/BookPublishingAdminPanel.js');
  return { default: mod.BookPublishingAdminPanel };
});

export const BOOK_PUBLISHING_UI_PLUGIN_ID = 'kinloom-book-publishing-ui';

export interface BookPublishingUiPluginOptions {
  /**
   * When false, returns an inert disabled plugin with zero provider, zero routes, zero slots,
   * and zero network requests. Defaults to true when the factory is explicitly invoked.
   */
  readonly enabled?: boolean | undefined;
  /** Optional custom plugin ID override. */
  readonly id?: string | undefined;
  /** Optional API base URL passed to the default HTTP client. */
  readonly apiBaseUrl?: string | undefined;
  /** Optional injected transport client for hermetic tests or custom backends. */
  readonly client?: BookPublishingClient | undefined;
  /** Whether to show the compact Family Book strip in `indexWidgets` below the People directory. Defaults to true. */
  readonly showIndexWidget?: boolean | undefined;
  /** Minimum role required to display the Family Book navigation link in ExplorerTopBar. Defaults to `'public'`. */
  readonly navMinRole?: KinloomUiPluginNavMinRole | undefined;
}

/**
 * Optional, strictly off-by-default Kinloom UI plugin rendering the Family Book download page (`/books`),
 * top-bar/mobile/footer navigation, and admin-only Archival Book Publishing controls (`slots.adminSettings`).
 */
const BOOK_PUBLISHING_UI_DOCS = {
  id: 'docs-book-publishing-ui',
  title: 'Archival Book Publishing UI',
  summary:
    'Admin interface for configuring book editions, previewing page counts, and triggering PDF builds.',
  sections: [
    {
      id: 'admin-workflow',
      heading: 'Building & Downloading Editions',
      markdown:
        'Mounts the Book Publishing panel inside Site Administration to select branches, configure trim dimensions, and download compiled archival PDFs.',
    },
  ],
} as const;

const FamilyBookIcon = (
  <svg
    width="15"
    height="15"
    viewBox="0 0 18 18"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <path d="M3 3.5h5a2 2 0 0 1 2 2v9.5H5a2 2 0 0 0-2 2v-13.5Z" />
    <path d="M15 3.5h-5a2 2 0 0 0-2 2v9.5h5a2 2 0 0 1 2 2v-13.5Z" />
  </svg>
);

export function createBookPublishingPlugin(options: BookPublishingUiPluginOptions = {}): KinloomUiPlugin {
  const id = options.id ?? BOOK_PUBLISHING_UI_PLUGIN_ID;

  if (options.enabled === false) {
    return {
      id,
      name: 'Archival Book Publishing UI (disabled)',
      documentation: BOOK_PUBLISHING_UI_DOCS,
      version: KINLOOM_UI_VERSION,
      changelog: [
        {
          version: '0.61.0',
          date: '2026-11-28',
          summary: 'Book Publishing Admin panel, quote estimator, and preview PDF compiler.',
          changes: [
            {
              category: 'added',
              text: 'Book Publishing Admin panel, quote estimator, and preview PDF compiler.',
            },
          ],
        },
      ],
      status: 'disabled',
    };
  }

  const client = options.client ?? createHttpBookPublishingClient({ apiBaseUrl: options.apiBaseUrl });
  const provider = bindBookPublishingProvider({ client });
  const showIndexWidget = options.showIndexWidget ?? true;

  return {
    id,
    name: 'Archival Book Publishing',
    documentation: BOOK_PUBLISHING_UI_DOCS,
    version: KINLOOM_UI_VERSION,
    status: 'active',
    provider,
    routes: [
      {
        path: '/books',
        pageTitle: 'Family Book',
        navLabel: 'Family Book',
        navMatchPrefix: '/books',
        navIcon: FamilyBookIcon,
        navMinRole: options.navMinRole ?? 'public',
        component: LazyBookDownloadPage,
      },
    ],
    slots: {
      ...(showIndexWidget ? { indexWidgets: () => <IndexBookWidget /> } : {}),
      footer: () => <Link to="/books">Family Book</Link>,
      adminSettings: (ctx: KinloomUiPluginSlotContext) =>
        ctx.capabilities.canManageSite ? (
          <Suspense fallback={null}>
            <LazyBookPublishingAdminPanel />
          </Suspense>
        ) : null,
    },
  };
}

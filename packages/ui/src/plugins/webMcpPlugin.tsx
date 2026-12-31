import { Suspense } from 'react';
import type { WebMcpHostAdapter } from '../browser/webMcpAdapter.js';
import { lazyImport } from '../components/lazyImport.js';
import { KINLOOM_UI_VERSION } from '../version.js';
import type { KinloomUiPlugin, KinloomUiPluginSlotContext } from './types.js';
import { bindWebMcpProvider } from './webMcp/WebMcpContext.js';
import { WebMcpStatusPill } from './webMcp/WebMcpStatusPill.js';

export const WEBMCP_UI_PLUGIN_ID = 'kinloom-webmcp-ui';

export interface WebMcpUiPluginOptions {
  /**
   * When false, returns an inert plugin with zero provider, zero slots, and zero listeners.
   * Defaults to false so WebMCP is strictly opt-in.
   */
  readonly enabled?: boolean;
  /** Optional custom plugin ID override. */
  readonly id?: string;
  /** Optional injected host adapter for hermetic tests. */
  readonly adapter?: WebMcpHostAdapter;
}

const LazyWebMcpAdminPanel = lazyImport(async () => {
  const mod = await import('./webMcp/WebMcpAdminPanel.js');
  return { default: mod.WebMcpAdminPanel };
});

const LazyWebMcpShellBridge = lazyImport(async () => {
  const mod = await import('./webMcp/WebMcpShellBridge.js');
  return { default: mod.WebMcpShellBridge };
});

const WEBMCP_UI_DOCS = {
  id: 'docs-webmcp-ui',
  title: 'In-Browser AI Tools (WebMCP)',
  summary:
    'Exposes read-only deceased-person archival search and navigation tools to browser-native AI assistants via document.modelContext.',
  sections: [
    {
      id: 'privacy-and-scope',
      heading: 'Privacy & Read-Only Scope',
      markdown:
        'Only deceased public records are ever returned to browser assistants. Living people are strictly excluded, and visitors on unsupported browsers incur zero UI or runtime overhead.',
    },
  ],
} as const;

export function createWebMcpPlugin(options: WebMcpUiPluginOptions = {}): KinloomUiPlugin {
  const id = options.id ?? WEBMCP_UI_PLUGIN_ID;

  if (options.enabled !== true) {
    return {
      id,
      name: 'In-Browser AI Tools (WebMCP, disabled)',
      documentation: WEBMCP_UI_DOCS,
      version: KINLOOM_UI_VERSION,
      status: 'disabled',
    };
  }

  const provider = bindWebMcpProvider({ adapter: options.adapter });

  return {
    id,
    name: 'In-Browser AI Tools (WebMCP)',
    documentation: WEBMCP_UI_DOCS,
    version: KINLOOM_UI_VERSION,
    status: 'active',
    provider,
    slots: {
      appShell: () => (
        <Suspense fallback={null}>
          <LazyWebMcpShellBridge />
        </Suspense>
      ),
      footer: () => <WebMcpStatusPill />,
      adminSettings: (ctx: KinloomUiPluginSlotContext) =>
        ctx.capabilities.canManageSite ? (
          <Suspense fallback={null}>
            <LazyWebMcpAdminPanel />
          </Suspense>
        ) : null,
    },
  };
}

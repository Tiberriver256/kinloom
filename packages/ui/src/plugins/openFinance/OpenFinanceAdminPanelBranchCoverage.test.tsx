/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenFinanceClient } from '../../adapters/openFinanceClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import {
  normalizeUiOpenFinanceConfig,
  type UiOpenFinanceAdminConfigPayload,
} from '../../lib/openFinanceModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { OpenFinanceAdminPanel } from './OpenFinanceAdminPanel.js';
import { OpenFinanceProvider } from './OpenFinanceContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Open Finance Archive', familyName: 'Alder', gedcomSourceName: 'OF_ADMIN_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const INITIAL_ADMIN_RESPONSE: UiOpenFinanceAdminConfigPayload = {
  summary: {} as never,
  persistence_available: true,
  config: normalizeUiOpenFinanceConfig({
    page_title: 'Support the Archive',
    nav_label: 'Support',
    supporter_message: 'Help keep archival hosting online.',
    currency: 'USD',
    visibility: { show_support_page: true, show_in_nav: true, show_in_footer: true },
    primary_platform: 'github_sponsors',
    platforms: [
      {
        platform: 'github_sponsors',
        url: 'https://github.com/sponsors/alder',
        label: 'Sponsor on GitHub',
        description: 'Monthly sponsorship',
        enabled: true,
      },
      {
        platform: 'ko_fi',
        url: 'https://ko-fi.com/alder',
        label: 'Buy a coffee',
        enabled: true,
      },
    ],
    cost_items: [
      {
        id: 'cost-1',
        label: 'Cloudflare Workers',
        category: 'hosting',
        cadence: 'monthly',
        amount_cents: 500,
        vendor: 'Cloudflare',
        notes: 'Edge hosting',
        active: true,
      },
    ],
    funding_goal: {
      enabled: true,
      period: 'annual',
      target_cents: 12000,
      received_cents: 4500,
      label: '2026 Hosting Goal',
      as_of_date: '2026-11-01',
    },
  }),
  updated_at: '2026-11-27T12:00:00.000Z',
  updated_by: 'admin@archive.example',
};

function setValue(el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement, val: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: unknown };
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, val);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('OpenFinanceAdminPanel behavioral editing, validation, and error states', () => {
  let container: HTMLDivElement | null = null;
  let root: ReturnType<typeof createRoot> | null = null;

  afterEach(() => {
    if (root) {
      act(() => {
        root?.unmount();
      });
      root = null;
    }
    container?.remove();
    container = null;
  });

  async function mountPanel(client?: OpenFinanceClient): Promise<HTMLDivElement> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>
              <OpenFinanceProvider
                client={client ?? null}
                routePath="/finances"
                initialConfig={INITIAL_ADMIN_RESPONSE.config}
              >
                <OpenFinanceAdminPanel />
              </OpenFinanceProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });
    await act(async () => {
      await Promise.resolve();
    });
    return container;
  }

  it('handles load error, disabled endpoint (null), and clientless static mode', async () => {
    const staticDom = await mountPanel(undefined);
    expect(staticDom.textContent).toContain('Open Finance & Donations Ledger');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errClient: OpenFinanceClient = {
      getPublicSummary: async () => null,
      getAdminConfig: async () => {
        throw new Error('admin endpoint down');
      },
      saveAdminConfig: async () => INITIAL_ADMIN_RESPONSE,
    };
    const errDom = await mountPanel(errClient);
    expect(errDom.textContent).toContain('admin endpoint down');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const disabledClient: OpenFinanceClient = {
      getPublicSummary: async () => null,
      getAdminConfig: async () => null,
      saveAdminConfig: async () => INITIAL_ADMIN_RESPONSE,
    };
    const disabledDom = await mountPanel(disabledClient);
    expect(disabledDom.querySelector('[role="status"]')).not.toBeNull();
  });

  it('validates invalid fields, adds/moves/removes platforms and cost items, handles save error and save success', async () => {
    let failSave = true;
    const client: OpenFinanceClient = {
      getPublicSummary: async () => null,
      getAdminConfig: vi.fn(async () => INITIAL_ADMIN_RESPONSE),
      saveAdminConfig: vi.fn(async (payload) => {
        if (failSave) throw new Error('save rejected');
        return {
          config: normalizeUiOpenFinanceConfig(payload),
          summary: INITIAL_ADMIN_RESPONSE.summary,
          persistence_available: true,
          updated_at: '2026-11-28T12:00:00.000Z',
          updated_by: 'admin@archive.example',
        };
      }),
    };

    const dom = await mountPanel(client);
    const form = dom.querySelector<HTMLFormElement>('form')!;

    // Add a platform (with empty URL to trigger validation error) and add a cost item (with empty label)
    const addPlatformBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Platform')
    );
    const addCostBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Cost Item')
    );
    act(() => {
      addPlatformBtn?.click();
      addCostBtn?.click();
    });

    // Clear page title & nav label & set bad funding goal date to exercise validation branches
    const textInputs = [...dom.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const origTitle = textInputs[0]!.value;
    const origNav = textInputs[1]!.value;
    act(() => {
      setValue(textInputs[0]!, '');
      setValue(textInputs[1]!, '');
    });

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Support page title is required.');

    // Restore title & nav label, remove newly added empty platform & cost item, move platform down/up
    act(() => {
      setValue(textInputs[0]!, origTitle);
      setValue(textInputs[1]!, origNav);
    });
    const removePlatformButtons = [...dom.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Remove'
    );
    const removeCostButtons = [...dom.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Remove Item'
    );
    act(() => {
      removePlatformButtons[2]?.click();
      removeCostButtons[removeCostButtons.length - 1]?.click();
    });

    const moveDownBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Down')
    );
    const moveUpBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Up')
    );
    act(() => {
      moveDownBtn?.click();
      moveUpBtn?.click();
    });

    // Submit -> save error, then save success
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('save rejected');

    failSave = false;
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Open Finance settings saved.');

    // Reload ledger button
    const reloadBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Reload Ledger')
    );
    await act(async () => {
      reloadBtn?.click();
    });
    expect(client.getAdminConfig).toHaveBeenCalledTimes(2);
  });
});

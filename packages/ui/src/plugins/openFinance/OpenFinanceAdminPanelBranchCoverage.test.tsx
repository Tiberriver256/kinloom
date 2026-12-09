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
  buildUiOpenFinanceSummaryFromConfig,
  normalizeUiOpenFinanceConfig,
  type UiAllowlistedDonationUrl,
  type UiOpenFinanceAdminConfigPayload,
} from '../../lib/openFinanceModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { OpenFinanceAdminPanel } from './OpenFinanceAdminPanel.js';
import { OpenFinanceProvider } from './OpenFinanceContext.js';
import { OpenFinanceSupportPage } from './OpenFinanceSupportPage.js';
import {
  composeCostItemNotes,
  parseCostItemMetadata,
  validateSafeHttpsReceiptUrl,
} from './receiptNotesHelper.js';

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
        id: 'cost-2',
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

describe('OpenFinanceAdminPanel & OpenFinanceSupportPage behavioral branch coverage', () => {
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

  it('handles load error, string load error, disabled endpoint (null), and clientless static mode', async () => {
    const staticDom = await mountPanel(undefined);
    expect(staticDom.textContent).toContain('Open Finance & Donations Ledger');
    // Submitting in clientless mode is a safe no-op
    act(() => {
      staticDom
        .querySelector('form')
        ?.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const errClient: OpenFinanceClient = {
      getPublicSummary: async () => null,
      getAdminConfig: async () => {
        throw 'string endpoint failure';
      },
      saveAdminConfig: async () => INITIAL_ADMIN_RESPONSE,
    };
    const errDom = await mountPanel(errClient);
    expect(errDom.textContent).toContain('string endpoint failure');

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

  it('validates invalid cost/goal fields, exercises all platform/cost/goal controls, and handles save error/success', async () => {
    let failSave: 'error' | 'string' | 'none' = 'error';
    const client: OpenFinanceClient = {
      getPublicSummary: async () => null,
      getAdminConfig: vi.fn(async () => INITIAL_ADMIN_RESPONSE),
      saveAdminConfig: vi.fn(async (payload) => {
        if (failSave === 'error') throw new Error('save rejected');
        if (failSave === 'string') throw 'plain string save failure';
        return {
          config: normalizeUiOpenFinanceConfig(payload),
          summary: INITIAL_ADMIN_RESPONSE.summary,
          persistence_available: true,
          updated_at: '2026-11-28T12:00:00.000Z',
          updated_by: null,
        };
      }),
    };

    const dom = await mountPanel(client);
    const form = dom.querySelector<HTMLFormElement>('form')!;

    // Verify preview table wrapper is a keyboard-scrollable region
    const previewWrap = dom.querySelector<HTMLDivElement>('.of-admin-preview-wrap');
    expect(previewWrap).not.toBeNull();
    expect(previewWrap?.getAttribute('tabindex')).toBe('0');
    expect(previewWrap?.getAttribute('role')).toBe('region');
    expect(previewWrap?.getAttribute('aria-label')).toBe('Draft operating ledger summary');

    // Verify platform URL input references only its help text ID when no error is present
    const initialGhUrl = dom.querySelector<HTMLInputElement>(
      '[data-testid="admin-of-platform-github_sponsors"] input[type="text"]'
    )!;
    expect(initialGhUrl.getAttribute('aria-invalid')).toBe('false');
    const initialGhHelpId = `${initialGhUrl.id}-help`;
    expect(initialGhUrl.getAttribute('aria-describedby')).toBe(initialGhHelpId);
    expect(dom.querySelector(`#${CSS.escape(initialGhHelpId)}`)).not.toBeNull();
    expect(dom.querySelector(`#${CSS.escape(`${initialGhUrl.id}-error`)}`)).toBeNull();

    const switches = [...dom.querySelectorAll<HTMLInputElement>('input[role="switch"]')];
    act(() => {
      switches[0]?.click();
      switches[1]?.click();
      switches[2]?.click();
      switches[0]?.click();
    });
    const selects = [...dom.querySelectorAll<HTMLSelectElement>('select')];
    const textarea = dom.querySelector<HTMLTextAreaElement>('textarea')!;
    act(() => {
      setValue(selects[0]!, 'CAD');
      setValue(textarea, 'Updated archival stewardship note.');
    });

    const choosePlatSelect = dom.querySelector<HTMLSelectElement>(
      'select[aria-label="Choose donation platform to add"]'
    )!;
    act(() => {
      setValue(choosePlatSelect, 'open_collective');
    });
    const addPlatformBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Platform')
    );
    const addCostBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Add Cost Item')
    );
    // Initial cost item is cost-2; adding 1 item sets n=2 -> collides with cost-2 -> increments to cost-3!
    act(() => {
      addPlatformBtn?.click();
      addCostBtn?.click();
    });
    expect(dom.querySelector('[data-testid="admin-of-cost-cost-3"]')).not.toBeNull();

    // Edit cost-2 fields (category, cadence=annual & one_time, invalid amount, vendor, active switch)
    const cost2 = dom.querySelector('[data-testid="admin-of-cost-cost-2"]')!;
    const cost2Inputs = [...cost2.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    const cost2Selects = [...cost2.querySelectorAll<HTMLSelectElement>('select')];
    const cost2Switch = cost2.querySelector<HTMLInputElement>('input[role="switch"]')!;
    act(() => {
      setValue(cost2Inputs[0]!, 'Cloudflare Archive Hosting');
      setValue(cost2Selects[0]!, 'domain');
      setValue(cost2Selects[1]!, 'annual');
      setValue(cost2Selects[1]!, 'one_time');
      setValue(cost2Inputs[1]!, 'invalid-money');
      setValue(cost2Inputs[2]!, 'Cloudflare Registrar');
      cost2Switch.click();
    });
    expect(dom.textContent).toContain('Inactive');

    // Edit funding goal fields with invalid target, received, and date to cover all validation branches
    const goalFieldset = [...dom.querySelectorAll('fieldset')][3]!;
    const goalSelect = goalFieldset.querySelector<HTMLSelectElement>('select')!;
    const goalInputs = [...goalFieldset.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    act(() => {
      setValue(goalSelect, 'monthly');
      setValue(goalSelect, 'annual');
      setValue(goalInputs[0]!, 'bad-target');
      setValue(goalInputs[1]!, 'bad-received');
      setValue(goalInputs[2]!, '');
      setValue(goalInputs[3]!, '11/28/2026');
    });

    const radios = [...dom.querySelectorAll<HTMLInputElement>('input[type="radio"]')];
    act(() => {
      radios[1]?.click();
    });

    // Toggle platform Enabled switch & Button Label on github_sponsors
    const ghCard = dom.querySelector('[data-testid="admin-of-platform-github_sponsors"]')!;
    const ghEnabledSwitch = ghCard.querySelector<HTMLInputElement>('input[role="switch"]')!;
    const ghTextInputs = [...ghCard.querySelectorAll<HTMLInputElement>('input[type="text"]')];
    act(() => {
      setValue(ghTextInputs[1]!, '');
      ghEnabledSwitch.click();
      ghEnabledSwitch.click();
    });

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
    expect(dom.textContent).toContain('Enter a valid non-negative amount');
    expect(dom.textContent).toContain('Target amount must be a valid non-negative amount.');
    expect(dom.textContent).toContain('Received amount must be a valid non-negative amount.');
    expect(dom.textContent).toContain('As-of date must use YYYY-MM-DD format.');

    // Verify aria-invalid and aria-describedby associate every invalid field with its error span
    const assertInvalidDescribedBy = (input: HTMLInputElement, expectedErrorText: string): void => {
      expect(input.getAttribute('aria-invalid')).toBe('true');
      const describedBy = input.getAttribute('aria-describedby') ?? '';
      const ids = describedBy.split(/\s+/).filter(Boolean);
      expect(ids.length).toBeGreaterThan(0);
      const errorId = ids[ids.length - 1]!;
      const errorEl = dom.querySelector(`#${CSS.escape(errorId)}`);
      expect(errorEl).not.toBeNull();
      expect(errorEl?.textContent).toContain(expectedErrorText);
    };

    assertInvalidDescribedBy(textInputs[0]!, 'Support page title is required.');
    assertInvalidDescribedBy(textInputs[1]!, 'Navigation label is required.');
    assertInvalidDescribedBy(cost2Inputs[1]!, 'Enter a valid non-negative amount');
    assertInvalidDescribedBy(goalInputs[0]!, 'Target amount must be a valid non-negative amount.');
    assertInvalidDescribedBy(goalInputs[1]!, 'Received amount must be a valid non-negative amount.');
    assertInvalidDescribedBy(goalInputs[3]!, 'As-of date must use YYYY-MM-DD format.');

    // Newly added cost-3 has empty label error associated via aria-invalid & aria-describedby
    const cost3LabelInput = dom.querySelector<HTMLInputElement>(
      '[data-testid="admin-of-cost-cost-3"] input[type="text"]'
    )!;
    assertInvalidDescribedBy(cost3LabelInput, 'Cost item label is required.');

    // Newly added open_collective platform has empty URL error: aria-describedby combines help + error IDs
    const ocUrlInput = dom.querySelector<HTMLInputElement>(
      '[data-testid="admin-of-platform-open_collective"] input[type="text"]'
    )!;
    expect(ocUrlInput.getAttribute('aria-invalid')).toBe('true');
    expect(ocUrlInput.getAttribute('aria-describedby')).toBe(`${ocUrlInput.id}-help ${ocUrlInput.id}-error`);
    expect(dom.querySelector(`#${CSS.escape(`${ocUrlInput.id}-help`)}`)).not.toBeNull();
    expect(dom.querySelector(`#${CSS.escape(`${ocUrlInput.id}-error`)}`)).not.toBeNull();

    // Fix inputs & restore valid state
    act(() => {
      setValue(textInputs[0]!, origTitle);
      setValue(textInputs[1]!, origNav);
      cost2Switch.click();
      setValue(cost2Selects[1]!, 'monthly');
      setValue(cost2Inputs[1]!, '12.50');
      setValue(goalInputs[0]!, '150.00');
      setValue(goalInputs[1]!, '50.00');
      setValue(goalInputs[2]!, '2026 Fund');
      setValue(goalInputs[3]!, '2026-11-28');
    });

    const removePlatformButtons = [...dom.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Remove'
    );
    const removeCostButtons = [...dom.querySelectorAll<HTMLButtonElement>('button')].filter(
      (b) => b.textContent?.trim() === 'Remove Item'
    );
    act(() => {
      removePlatformButtons[2]?.click();
      removePlatformButtons[1]?.click();
      removeCostButtons[removeCostButtons.length - 1]?.click();
    });

    act(() => {
      addPlatformBtn?.click();
    });
    for (const card of dom.querySelectorAll('[data-testid^="admin-of-platform-"]')) {
      const urlField = card.querySelector<HTMLInputElement>('input[type="text"]');
      if (urlField && !urlField.value.trim()) {
        act(() => {
          setValue(urlField, 'alderarchive');
        });
      }
    }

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

    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('save rejected');

    failSave = 'string';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('plain string save failure');

    // Toggle goalEnabled OFF, then save success
    const goalSwitch = goalFieldset.querySelector<HTMLInputElement>('input[role="switch"]')!;
    act(() => {
      goalSwitch.click();
    });
    failSave = 'none';
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(dom.textContent).toContain('Open Finance settings saved.');

    const reloadBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Reload Ledger')
    );
    await act(async () => {
      reloadBtn?.click();
    });
    expect(client.getAdminConfig).toHaveBeenCalledTimes(2);
  });

  it('covers OpenFinanceSupportPage loading, error, and untrusted platform URL filtering', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    let rejectSummary: ((reason?: unknown) => void) | null = null;
    const pendingClient: OpenFinanceClient = {
      getPublicSummary: () =>
        new Promise((_resolve, reject) => {
          rejectSummary = reject;
        }),
      getAdminConfig: async () => null,
      saveAdminConfig: async () => INITIAL_ADMIN_RESPONSE,
    };

    await act(async () => {
      root?.render(
        <MemoryRouter initialEntries={['/support']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            session={{ authenticated: false, principal_kind: 'anonymous' }}
          >
            <KinloomPluginProvider plugins={[]}>
              <OpenFinanceProvider client={pendingClient} routePath="/support" initialConfig={null}>
                <OpenFinanceSupportPage />
              </OpenFinanceProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="open-finance-loading"]')).not.toBeNull();

    await act(async () => {
      rejectSummary?.(new Error('Summary unavailable'));
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.querySelector('[data-testid="open-finance-error"]')?.textContent ?? '').toContain(
      'Summary unavailable'
    );

    const validSummary = buildUiOpenFinanceSummaryFromConfig(INITIAL_ADMIN_RESPONSE.config);
    const badUrl = 'http://evil.example.test/phish' as UiAllowlistedDonationUrl;
    const mixedClient: OpenFinanceClient = {
      getPublicSummary: async () => ({
        ...validSummary,
        platforms: [
          ...validSummary.platforms,
          {
            ...validSummary.platforms[0]!,
            url: badUrl,
          },
        ],
      }),
      getAdminConfig: async () => null,
      saveAdminConfig: async () => INITIAL_ADMIN_RESPONSE,
    };

    await act(async () => {
      root?.render(
        <MemoryRouter initialEntries={['/support']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            session={{ authenticated: false, principal_kind: 'anonymous' }}
          >
            <KinloomPluginProvider plugins={[]}>
              <OpenFinanceProvider client={mixedClient} routePath="/support" initialConfig={null}>
                <OpenFinanceSupportPage />
              </OpenFinanceProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(container.textContent).toContain('1 line item tracked');
    expect(container.querySelector('a[href*="evil.example"]')).toBeNull();
  });

  it('disables form fieldsets and submit button until initial admin config hydration settles', async () => {
    let resolveAdminConfig!: (payload: UiOpenFinanceAdminConfigPayload | null) => void;
    const pendingAdminConfig = new Promise<UiOpenFinanceAdminConfigPayload | null>((resolve) => {
      resolveAdminConfig = resolve;
    });

    const client: OpenFinanceClient = {
      getPublicSummary: vi.fn(async () => null),
      getAdminConfig: vi.fn(() => pendingAdminConfig),
      saveAdminConfig: vi.fn(async () => INITIAL_ADMIN_RESPONSE),
    };

    const dom = await mountPanel(client);
    const form = dom.querySelector('form')!;
    const fieldsets = Array.from(form.querySelectorAll('fieldset'));
    const saveBtn = Array.from(form.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Save Open Finance Settings')
    )!;
    const addPlatformBtn = Array.from(form.querySelectorAll('button')).find(
      (b) => b.textContent?.trim() === 'Add Platform'
    )!;

    expect(form.getAttribute('aria-busy')).toBe('true');
    expect(fieldsets.length).toBe(4);
    expect(fieldsets.every((fs) => fs.disabled)).toBe(true);
    expect(saveBtn.disabled).toBe(true);

    // Submitting while loading must be ignored so empty defaults cannot overwrite server state
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(client.saveAdminConfig).not.toHaveBeenCalled();

    // Once hydration resolves, fieldsets and submit button unlock cleanly
    await act(async () => {
      resolveAdminConfig({
        ...INITIAL_ADMIN_RESPONSE,
        config: normalizeUiOpenFinanceConfig({}),
      });
      await pendingAdminConfig;
      await Promise.resolve();
    });

    expect(form.getAttribute('aria-busy')).toBe('false');
    expect(fieldsets.every((fs) => !fs.disabled)).toBe(true);
    expect(saveBtn.disabled).toBe(false);

    const platformSelect = form.querySelector<HTMLSelectElement>(
      'select[aria-label="Choose donation platform to add"]'
    )!;
    act(() => {
      setValue(platformSelect, 'github_sponsors');
    });
    act(() => {
      addPlatformBtn.click();
    });
    expect(dom.querySelector('[data-testid="admin-of-platform-github_sponsors"]')).not.toBeNull();
  });
});

describe('OpenFinance HTTPS receipt links, invoice dates, lossless notes metadata, and zero-baseline category bars', () => {
  it('validates HTTPS receipt URLs in admin editor, round-trips notes metadata, and renders category bars + receipt links on Support page', async () => {
    let savedPayload = INITIAL_ADMIN_RESPONSE.config;
    const client: OpenFinanceClient = {
      getPublicSummary: async () => buildUiOpenFinanceSummaryFromConfig(savedPayload),
      getAdminConfig: async () => ({
        ...INITIAL_ADMIN_RESPONSE,
        config: savedPayload,
        summary: buildUiOpenFinanceSummaryFromConfig(savedPayload),
      }),
      saveAdminConfig: async (input) => {
        savedPayload = normalizeUiOpenFinanceConfig(input);
        return {
          ...INITIAL_ADMIN_RESPONSE,
          config: savedPayload,
          summary: buildUiOpenFinanceSummaryFromConfig(savedPayload),
        };
      },
    };

    const c = document.createElement('div');
    document.body.appendChild(c);
    const r = createRoot(c);

    await act(async () => {
      r.render(
        <MemoryRouter initialEntries={['/admin?tab=plugins']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>
              <OpenFinanceProvider client={client} routePath="/support" initialConfig={savedPayload}>
                <OpenFinanceAdminPanel />
              </OpenFinanceProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
    });

    const costCard = c.querySelector('[data-testid="admin-of-cost-cost-2"]')!;
    const receiptInput = costCard.querySelector<HTMLInputElement>('input[type="url"]')!;
    const dateInput = costCard.querySelector<HTMLInputElement>('input[type="date"]')!;
    const notesTextarea = costCard.querySelector<HTMLTextAreaElement>('textarea')!;
    const form = c.querySelector<HTMLFormElement>('form')!;

    // Reject insecure http:// receipt URL
    act(() => {
      setValue(receiptInput, 'http://insecure.example.org/receipt.pdf');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(c.textContent).toContain('Receipt URL must start with https://.');
    expect(receiptInput.getAttribute('aria-invalid')).toBe('true');
    expect(receiptInput.getAttribute('aria-describedby')).toBe(`${receiptInput.id}-error`);
    expect(c.querySelector(`#${CSS.escape(`${receiptInput.id}-error`)}`)?.textContent).toContain(
      'Receipt URL must start with https://.'
    );

    // Accept valid https:// receipt URL + YYYY-MM-DD invoice date + human notes
    act(() => {
      setValue(receiptInput, 'https://billing.cloudflare.com/invoices/2026-11.pdf');
      setValue(dateInput, '2026-11-01');
      setValue(notesTextarea, 'Monthly Workers Paid plan');
    });
    await act(async () => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    expect(c.textContent).toContain('Open Finance settings saved.');

    // Render public Support page and verify zero-baseline category bars, tabular date, clean notes, and Receipt link
    await act(async () => {
      r.render(
        <MemoryRouter initialEntries={['/support']}>
          <ArchiveProvider
            siteConfig={SITE_CONFIG}
            initialBundle={TEST_BUNDLE}
            session={{ authenticated: false, principal_kind: 'anonymous' }}
          >
            <KinloomPluginProvider plugins={[]}>
              <OpenFinanceProvider client={client} routePath="/support" initialConfig={savedPayload}>
                <OpenFinanceSupportPage />
              </OpenFinanceProvider>
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
      await Promise.resolve();
      await Promise.resolve();
    });

    const catBars = c.querySelector('[data-testid="open-finance-category-bars"]');
    expect(catBars).not.toBeNull();
    expect(catBars?.textContent).toContain('Hosting');
    expect(catBars?.textContent).toContain('$5.00/mo · 100.0%');

    const receiptLink = c.querySelector<HTMLAnchorElement>('[data-testid="open-finance-receipt-cost-2"]');
    expect(receiptLink?.href).toBe('https://billing.cloudflare.com/invoices/2026-11.pdf');
    expect(receiptLink?.target).toBe('_blank');
    expect(receiptLink?.rel).toBe('noopener noreferrer');
    expect(c.textContent).toContain('Monthly Workers Paid plan');
    expect(c.textContent).not.toContain('[Receipt]');

    act(() => {
      r.unmount();
    });
    c.remove();
  });

  it('validates receipt URLs and round-trips embedded metadata cleanly', () => {
    expect(validateSafeHttpsReceiptUrl('   ').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl(`https://example.com/${'a'.repeat(210)}`).ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://example.com/has space.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('not a url').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('http://example.com/invoice.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://user:pass@example.com/invoice.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://example.com:8443/invoice.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://localhost/invoice.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://example.com/a%2fb.pdf').ok).toBe(false);
    expect(validateSafeHttpsReceiptUrl('https://example.com/invoices/2026.pdf')).toEqual({
      ok: true,
      url: 'https://example.com/invoices/2026.pdf',
    });

    const composed = composeCostItemNotes({
      cleanNotes: 'Annual domain renewal',
      incurredDate: '2026-10-15',
      receiptUrl: 'https://registrar.example.com/receipts/10.pdf',
    });
    expect(parseCostItemMetadata({ notes: composed })).toEqual({
      cleanNotes: 'Annual domain renewal',
      incurredDate: '2026-10-15',
      receiptUrl: 'https://registrar.example.com/receipts/10.pdf',
    });
    expect(
      parseCostItemMetadata({
        notes: 'Plain note',
        receipt_url: 'https://explicit.example.com/r.pdf',
        incurred_date: '2026-11-02',
      })
    ).toEqual({
      cleanNotes: 'Plain note',
      incurredDate: '2026-11-02',
      receiptUrl: 'https://explicit.example.com/r.pdf',
    });
  });
});

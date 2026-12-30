/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import { act, useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { describe, expect, it } from 'vitest';
import {
  type BookPublishingClient,
  createHttpBookPublishingClient,
  createStaticBookPublishingClient,
} from '../adapters/bookPublishingClient.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import {
  BOOK_PUBLISHING_SERVER_PLUGIN_ID,
  doesBookSpecMatchForm,
  formatBookByteSize,
  formatBookCurrencyCents,
  formatBookJobStatusLabel,
  formatBookTimestampLabel,
  parseUiBookCompileResponse,
  parseUiBookEstimateResponse,
  parseUiBookStatusResponse,
  parseUiBookSubmitJobResponse,
  UI_BOOK_TRIM_PRESETS,
  type UiBookCompileResponse,
  type UiBookEstimateResponse,
  type UiBookPrintJob,
  type UiBookStatusResponse,
  validateUiShippingAddress,
} from '../lib/bookPublishingModel.js';
import { PENDING_DYNAMIC_IMPORTS_KEY } from '../lib/trackedImport.js';
import { AdminSettingsShell } from '../pages/admin/AdminSettingsShell.js';
import { BOOK_PUBLISHING_UI_PLUGIN_ID, createBookPublishingPlugin } from './bookPublishingPlugin.js';
import { KinloomPluginProvider, useKinloomPlugins } from './PluginContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const BookBusTrigger: React.FC<{ onBind: (fn: () => void) => void }> = ({ onBind }) => {
  const { notifyPluginSettingsUpdated } = useKinloomPlugins();
  useLayoutEffect(() => {
    onBind(() => {
      notifyPluginSettingsUpdated({
        pluginId: BOOK_PUBLISHING_SERVER_PLUGIN_ID,
        source: 'plugin-settings-section',
      });
    });
  }, [notifyPluginSettingsUpdated, onBind]);
  return null;
};

const siteConfig: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Archival Explorer',
    familyName: 'Alder Family',
    gedcomSourceName: 'ALDER_BOOK_UI_TEST',
  },
});

const { bundle: testBundle }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const SAMPLE_STATUS: UiBookStatusResponse = {
  plugin_id: 'kinloom-book-publishing',
  active_publisher: 'mock',
  publisher_provider: 'mock',
  environment: 'sandbox',
  pdf_renderer: 'deterministic-pdf',
  lulu_credentials_configured: false,
  defaults: {
    trim_preset: 'us-letter-landscape',
    binding: 'hardcover-casewrap-glossy',
    paper_stock: '80lb-coated-white-color',
    shipping_level: 'ground',
    contact_email: 'steward@archive.example',
  },
  branches: [{ id: 'alder', label: 'Alder Branch' }],
  readiness: {
    included_people: 12,
    excluded_living_people: 3,
    included_media: 8,
    excluded_living_media: 2,
    estimated_pages: 24,
    spine_width_in: 0.25,
    allow_spine_text: false,
    provider_sku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    review_flags_detected: 1,
  },
  jobs: [],
};

const SAMPLE_COMPILED: UiBookCompileResponse = {
  renderer: 'deterministic-pdf',
  report: {
    title: 'Alder Family Hardcover',
    subtitle: 'Archival Volume',
    edition: 'public',
    colophonNotice: 'Public Archival Edition. Living relatives and private living media redacted.',
    counts: {
      includedPeople: 12,
      excludedLivingPeople: 3,
      includedMedia: 8,
      excludedLivingMedia: 2,
      rawContentPages: 20,
      paddingPages: 4,
      finalPageCount: 24,
    },
    coverDimensions: {
      totalWidthIn: 23.75,
      totalHeightIn: 10.0,
      spineWidthIn: 0.25,
      allowSpineText: false,
      providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    },
    warnings: [],
  },
  artifacts: {
    interior_pdf_url: '/api/plugins/book-publishing/artifacts/tok-int',
    cover_pdf_url: '/api/plugins/book-publishing/artifacts/tok-cov',
    interior_bytes: 28_672,
    cover_bytes: 8_192,
    expires_at: '2026-11-27T14:00:00.000Z',
  },
};

const SAMPLE_ESTIMATE: UiBookEstimateResponse = {
  quote: {
    providerId: 'mock',
    providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    currency: 'USD',
    manufacturingCostCents: 1786,
    shippingCostCents: 1199,
    fulfillmentFeeCents: 150,
    taxCents: 219,
    totalCostCents: 3354,
    sandbox: true,
  },
  cover_dimensions: {
    totalWidthIn: 23.75,
    totalHeightIn: 10.0,
    spineWidthIn: 0.25,
    allowSpineText: false,
    providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
  },
};

const SAMPLE_JOB: UiBookPrintJob = {
  providerId: 'mock',
  jobId: 'mock-job-1',
  externalId: 'kinloom-book-1',
  title: 'Alder Family Hardcover',
  status: 'ready_for_production',
  trackingUrls: [],
  sandbox: true,
  quantity: 1,
  updatedAt: '2026-11-27T12:00:00.000Z',
};

function setNativeInputValue(
  el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement | undefined,
  value: string
): void {
  if (!el) throw new Error('Expected element');
  const proto = Object.getPrototypeOf(el) as { value?: unknown };
  const desc = Object.getOwnPropertyDescriptor(proto, 'value');
  if (desc?.set) {
    desc.set.call(el, value);
  } else {
    el.value = value;
  }
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

async function drainPendingDynamicImports(): Promise<void> {
  const host = globalThis as typeof globalThis & {
    [PENDING_DYNAMIC_IMPORTS_KEY]?: Set<Promise<unknown>>;
  };
  for (let pass = 0; pass < 6; pass += 1) {
    const pending = host[PENDING_DYNAMIC_IMPORTS_KEY];
    if (pending && pending.size > 0) {
      await Promise.allSettled([...pending]);
    }
    await Promise.resolve();
  }
}

async function mountAdminShell(params: {
  readonly canManageSite: boolean;
  readonly client?: BookPublishingClient;
  readonly includePlugin?: boolean;
}) {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  const plugins =
    params.includePlugin === false ? [] : [createBookPublishingPlugin({ client: params.client })];

  await act(async () => {
    root.render(
      <MemoryRouter>
        <ArchiveProvider
          siteConfig={siteConfig}
          initialBundle={testBundle}
          capabilities={{
            canEdit: params.canManageSite,
            canManageSite: params.canManageSite,
            canUploadMedia: params.canManageSite,
          }}
        >
          <KinloomPluginProvider plugins={plugins}>
            <AdminSettingsShell
              diagnostics={null}
              diagnosticsLoading={false}
              diagnosticsError={null}
              diagnosticsSupported={false}
              onRefreshDiagnostics={async () => {}}
            />
          </KinloomPluginProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );
    await drainPendingDynamicImports();
  });
  await act(async () => {
    await drainPendingDynamicImports();
  });

  return {
    container,
    unmount: async () => {
      await act(async () => {
        root.unmount();
      });
      container.remove();
    },
  };
}

describe('bookPublishingModel pure helpers and HTTP adapter', () => {
  it('formats currency, byte sizes, statuses, and validates shipping addresses', () => {
    expect(formatBookCurrencyCents(3354, 'USD')).toBe('$33.54');
    expect(formatBookCurrencyCents(1250, 'EUR')).toBe('12.50 EUR');
    expect(formatBookByteSize(512)).toBe('512 B');
    expect(formatBookByteSize(28_672)).toBe('28.0 KB');
    expect(formatBookByteSize(2 * 1024 * 1024)).toBe('2.00 MB');

    expect(formatBookJobStatusLabel('created')).toBe('Created');
    expect(formatBookJobStatusLabel('validating')).toBe('Validating PDFs');
    expect(formatBookJobStatusLabel('ready_for_production')).toBe('Ready for Print');
    expect(formatBookJobStatusLabel('in_production')).toBe('In Production');
    expect(formatBookJobStatusLabel('shipped')).toBe('Shipped');
    expect(formatBookJobStatusLabel('rejected')).toBe('Rejected');
    expect(formatBookJobStatusLabel('canceled')).toBe('Canceled');
    expect(formatBookJobStatusLabel('custom')).toBe('custom');
    expect(formatBookTimestampLabel('')).toBe('');
    expect(formatBookTimestampLabel('not-a-date')).toBe('');
    expect(formatBookTimestampLabel('2026-11-29T18:42:00.000Z')).toContain('2026');
    expect(UI_BOOK_TRIM_PRESETS.map((p) => p.id)).toEqual(
      expect.arrayContaining(['quarto-8.5x11', 'trade-6x9', 'us-letter-landscape'])
    );

    expect(
      validateUiShippingAddress({
        name: '',
        street1: '1 Main',
        city: 'City',
        countryCode: 'US',
        postalCode: '12345',
        phoneNumber: '5551234',
      })
    ).toContain('Recipient name');
    expect(
      validateUiShippingAddress({
        name: 'Rowan',
        street1: '1 Main',
        city: 'City',
        countryCode: 'USA',
        postalCode: '12345',
        phoneNumber: '5551234',
      })
    ).toContain('2-letter ISO');
    expect(
      validateUiShippingAddress({
        name: 'Rowan',
        street1: '1 Main',
        city: 'City',
        countryCode: 'US',
        postalCode: '12345',
        phoneNumber: '5551234',
      })
    ).toBeNull();

    expect(() => parseUiBookStatusResponse({})).toThrow(/Malformed/);
    expect(() => parseUiBookCompileResponse({})).toThrow(/Malformed/);
    expect(() => parseUiBookEstimateResponse({})).toThrow(/Malformed/);
    expect(() => parseUiBookSubmitJobResponse({})).toThrow(/Malformed/);
  });

  it('routes all book-publishing HTTP calls through createHttpBookPublishingClient and handles 404/errors', async () => {
    const client = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: async (input) => {
        const url = String(input);
        if (url.endsWith('/status')) {
          return new Response(JSON.stringify(SAMPLE_STATUS), { status: 200 });
        }
        if (url.endsWith('/compile')) {
          return new Response(JSON.stringify(SAMPLE_COMPILED), { status: 200 });
        }
        if (url.endsWith('/estimate')) {
          return new Response(JSON.stringify(SAMPLE_ESTIMATE), { status: 200 });
        }
        if (url.endsWith('/jobs')) {
          return new Response(JSON.stringify({ job: SAMPLE_JOB }), { status: 201 });
        }
        if (url.endsWith('/jobs/mock-job-1')) {
          return new Response(JSON.stringify({ job: { ...SAMPLE_JOB, status: 'shipped' } }), { status: 200 });
        }
        return new Response('not found', { status: 404 });
      },
    });

    expect((await client.getStatus())?.active_publisher).toBe('mock');
    expect(
      (
        await client.compileBook({
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          edition: 'public',
        })
      ).report.counts.finalPageCount
    ).toBe(24);
    expect(
      (
        await client.estimateCost({
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          interiorPageCount: 24,
          quantity: 1,
          shippingLevel: 'ground',
          shippingAddress: {
            name: 'Rowan',
            street1: '100 Main',
            city: 'Springfield',
            countryCode: 'US',
            postalCode: '62701',
            phoneNumber: '+15555550100',
          },
        })
      ).quote.totalCostCents
    ).toBe(3354);
    expect(
      (
        await client.submitPrintJob({
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          edition: 'public',
          quantity: 1,
          shippingLevel: 'ground',
          shippingAddress: {
            name: 'Rowan',
            street1: '100 Main',
            city: 'Springfield',
            countryCode: 'US',
            postalCode: '62701',
            phoneNumber: '+15555550100',
          },
        })
      ).job.jobId
    ).toBe('mock-job-1');
    expect((await client.getJobStatus('mock-job-1')).status).toBe('shipped');

    const disabledClient = createHttpBookPublishingClient({
      fetchImpl: async () => new Response('not found', { status: 404 }),
    });
    expect(await disabledClient.getStatus()).toBeNull();
  });
});

describe('createBookPublishingPlugin Admin UI isolation and interactive flows', () => {
  it('stays off by default, supports enabled:false, and renders nothing for non-admins', async () => {
    const disabled = createBookPublishingPlugin({ enabled: false });
    expect(disabled.id).toBe(BOOK_PUBLISHING_UI_PLUGIN_ID);
    expect(disabled.status).toBe('disabled');
    expect(disabled.slots).toBeUndefined();

    const withoutPlugin = await mountAdminShell({ canManageSite: true, includePlugin: false });
    expect(withoutPlugin.container.querySelector('[data-testid="admin-book-publishing-panel"]')).toBeNull();
    await withoutPlugin.unmount();

    const fakeClient: BookPublishingClient = {
      getStatus: async () => SAMPLE_STATUS,
      compileBook: async () => SAMPLE_COMPILED,
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: SAMPLE_JOB }),
      getJobStatus: async () => SAMPLE_JOB,
    };

    const nonAdmin = await mountAdminShell({ canManageSite: false, client: fakeClient });
    expect(nonAdmin.container.querySelector('[data-testid="admin-book-publishing-panel"]')).toBeNull();
    await nonAdmin.unmount();
  });

  it('runs compile, private-edition guard, cost estimation, sandbox print submission, and job status refresh for admins', async () => {
    let refreshedCount = 0;
    const fakeClient: BookPublishingClient = {
      getStatus: async () => SAMPLE_STATUS,
      compileBook: async () => SAMPLE_COMPILED,
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: SAMPLE_JOB }),
      getJobStatus: async () => {
        refreshedCount += 1;
        return { ...SAMPLE_JOB, status: 'shipped', trackingUrls: ['https://track.example/1'] };
      },
    };

    const mounted = await mountAdminShell({ canManageSite: true, client: fakeClient });
    const { container } = mounted;

    expect(container.querySelector('[data-testid="bp-active-publisher"]')?.textContent).toBe('mock');
    expect(container.querySelector('[data-testid="bp-included-people"]')?.textContent).toContain('12 people');

    // Compile book
    const compileBtn = container.querySelector('[data-testid="bp-compile-btn"]') as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-compiled-preview"]')?.textContent).toContain('24 pages');
    expect(container.querySelector('[data-testid="bp-download-interior"]')?.getAttribute('href')).toBe(
      '/api/plugins/book-publishing/artifacts/tok-int?download=1'
    );

    // Fill shipping address & estimate cost
    const textInputs = Array.from(
      container.querySelectorAll('input[type="text"], input[type="tel"]')
    ) as HTMLInputElement[];
    // Fields order: title, subtitle, recipientName, street1, city, state, postal, country, phone
    const recipientInput = textInputs[2];
    const streetInput = textInputs[3];
    const cityInput = textInputs[4];
    const postalInput = textInputs[6];
    const phoneInput = textInputs[8];
    await act(async () => {
      setNativeInputValue(recipientInput, 'Rowan Alder');
      setNativeInputValue(streetInput, '100 Main St');
      setNativeInputValue(cityInput, 'Springfield');
      setNativeInputValue(postalInput, '62701');
      setNativeInputValue(phoneInput, '+15555550100');
    });

    const estimateBtn = container.querySelector('[data-testid="bp-estimate-btn"]') as HTMLButtonElement;
    await act(async () => {
      estimateBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-quote-total"]')?.textContent).toBe('$33.54');

    // Submit sandbox job & refresh status
    const submitBtn = container.querySelector('[data-testid="bp-submit-job-btn"]') as HTMLButtonElement;
    await act(async () => {
      submitBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-job-mock-job-1"]')?.textContent).toContain(
      'Ready for Print'
    );

    const refreshJobBtn = container.querySelector(
      '[data-testid="bp-job-mock-job-1"] button'
    ) as HTMLButtonElement;
    await act(async () => {
      refreshJobBtn.click();
    });
    expect(refreshedCount).toBe(1);
    expect(container.querySelector('[data-testid="bp-job-mock-job-1"]')?.textContent).toContain('Shipped');
    expect(container.querySelector('[data-testid="bp-job-time-mock-job-1"]')?.getAttribute('datetime')).toBe(
      '2026-11-27T12:00:00.000Z'
    );
    const trackingLink = container.querySelector(
      '[data-testid="bp-job-mock-job-1"] a[href="https://track.example/1"]'
    );
    expect(trackingLink?.textContent).toBe('Carrier Link');
    expect(postalInput?.getAttribute('spellcheck')).toBe('false');
    expect(phoneInput?.getAttribute('spellcheck')).toBe('false');

    // While render is up to date, regenerate button is not offered
    expect(container.querySelector('[data-testid="bp-compile-btn"]')).toBeNull();
    expect(container.querySelector('[data-testid="bp-cache-status-pill"]')?.textContent).toContain(
      'Up to Date'
    );

    // Switch to private edition without confirming checkbox -> Regenerate button unlocks & shows privacy error
    const selects = Array.from(container.querySelectorAll('select')) as HTMLSelectElement[];
    const editionSelect = selects[4]; // trim, binding, paper, branch, edition
    await act(async () => {
      setNativeInputValue(editionSelect, 'private');
    });
    const regenerateBtn = container.querySelector('[data-testid="bp-compile-btn"]') as HTMLButtonElement;
    expect(regenerateBtn).not.toBeNull();
    expect(regenerateBtn.textContent).toBe('Regenerate Book PDFs');
    await act(async () => {
      regenerateBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-feedback"]')?.textContent).toContain(
      'Private Family Edition'
    );

    await mounted.unmount();
  });

  it('shows disabled banner when server endpoints return 404 and gates production confirmation', async () => {
    const disabledClient: BookPublishingClient = {
      getStatus: async () => null,
      compileBook: async () => SAMPLE_COMPILED,
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: SAMPLE_JOB }),
      getJobStatus: async () => SAMPLE_JOB,
    };
    const disabledMounted = await mountAdminShell({ canManageSite: true, client: disabledClient });
    const disabledBanner = disabledMounted.container.querySelector('[data-testid="bp-disabled-banner"]');
    expect(disabledBanner).not.toBeNull();
    expect(disabledBanner?.textContent).toContain('Book publishing is not enabled on this server.');
    const disabledDetails = disabledMounted.container.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-disabled-tech-details"]'
    );
    expect(disabledDetails).not.toBeNull();
    expect(disabledDetails?.open).toBe(false);
    expect(disabledDetails?.textContent).toContain('Server book publishing endpoints are not registered');
    await disabledMounted.unmount();

    const prodClient: BookPublishingClient = {
      getStatus: async () => ({
        ...SAMPLE_STATUS,
        active_publisher: 'lulu-production',
        publisher_provider: 'lulu',
        environment: 'production',
        lulu_credentials_configured: true,
      }),
      compileBook: async () => SAMPLE_COMPILED,
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: { ...SAMPLE_JOB, sandbox: false } }),
      getJobStatus: async () => SAMPLE_JOB,
    };
    const prodMounted = await mountAdminShell({ canManageSite: true, client: prodClient });
    const submitBtn = prodMounted.container.querySelector(
      '[data-testid="bp-submit-job-btn"]'
    ) as HTMLButtonElement;
    expect(submitBtn.textContent).toBe('Submit Paid Print Order');
    await act(async () => {
      submitBtn.click();
    });
    expect(prodMounted.container.querySelector('[data-testid="bp-feedback"]')?.textContent).toContain(
      'paid production print order'
    );
    await prodMounted.unmount();
  });

  it('reloads BookPublishingAdminPanel status immediately when PluginSettingsBus emits a save event', async () => {
    let statusCalls = 0;
    const dynamicClient: BookPublishingClient = {
      getStatus: async () => {
        statusCalls += 1;
        if (statusCalls === 1) {
          return SAMPLE_STATUS;
        }
        return {
          ...SAMPLE_STATUS,
          active_publisher: 'lulu-production',
          publisher_provider: 'lulu',
          environment: 'production',
          lulu_credentials_configured: true,
        };
      },
      compileBook: async () => SAMPLE_COMPILED,
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: SAMPLE_JOB }),
      getJobStatus: async () => SAMPLE_JOB,
    };

    let triggerBus: (() => void) | null = null;
    const container = document.createElement('div');
    document.body.appendChild(container);
    const root = createRoot(container);
    const plugin = createBookPublishingPlugin({ client: dynamicClient });

    await act(async () => {
      root.render(
        <MemoryRouter>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={testBundle}
            initialReadings={{ version: 1, documents: {}, event_page_map: {} }}
            capabilities={{
              canEdit: true,
              canUploadMedia: true,
              hasRevisionHistory: true,
              hasTalk: true,
              canManageSite: true,
            }}
          >
            <KinloomPluginProvider plugins={[plugin]}>
              <BookBusTrigger
                onBind={(fn) => {
                  triggerBus = fn;
                }}
              />
              <AdminSettingsShell
                diagnostics={null}
                diagnosticsLoading={false}
                diagnosticsError={null}
                diagnosticsSupported={false}
                onRefreshDiagnostics={async () => {}}
              />
            </KinloomPluginProvider>
          </ArchiveProvider>
        </MemoryRouter>
      );
    });

    expect(container.querySelector('[data-testid="bp-active-publisher"]')?.textContent).toBe('mock');
    expect(container.querySelector('[data-testid="bp-pdf-renderer-meta"]')?.textContent).toBe(
      'Basic text-only PDF active'
    );
    const fallbackNotice = container.querySelector('[data-testid="bp-fallback-renderer-notice"]');
    expect(fallbackNotice).not.toBeNull();
    expect(fallbackNotice?.textContent).toContain('Basic text-only PDF mode is active.');
    const fallbackDetails = fallbackNotice?.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-fallback-renderer-tech-details"]'
    );
    expect(fallbackDetails).not.toBeNull();
    expect(fallbackDetails?.open).toBe(false);
    expect(fallbackDetails?.textContent).toContain('"browser": { "binding": "BROWSER" }');
    expect(fallbackDetails?.textContent).toContain('compatibility_date >= "2026-03-24"');
    expect(statusCalls).toBe(1);

    await act(async () => {
      triggerBus?.();
    });

    expect(statusCalls).toBe(2);
    expect(container.querySelector('[data-testid="bp-active-publisher"]')?.textContent).toBe(
      'lulu-production'
    );
    expect(container.querySelector('[data-testid="bp-submit-job-btn"]')?.textContent).toBe(
      'Submit Paid Print Order'
    );

    // Hide fallback renderer notice when Cloudflare Browser Rendering is active
    const browserMounted = await mountAdminShell({
      canManageSite: true,
      client: {
        ...dynamicClient,
        getStatus: async () => ({
          ...SAMPLE_STATUS,
          pdf_renderer: 'cloudflare-browser-rendering',
        }),
      },
    });
    expect(browserMounted.container.querySelector('[data-testid="bp-fallback-renderer-notice"]')).toBeNull();
    expect(
      browserMounted.container.querySelector('[data-testid="bp-native-browser-binding-notice"]')
    ).toBeNull();
    await browserMounted.unmount();

    // Hide fallback renderer notice and show native Worker Browser binding status when env.BROWSER is active
    const bindingMounted = await mountAdminShell({
      canManageSite: true,
      client: {
        ...dynamicClient,
        getStatus: async () => ({
          ...SAMPLE_STATUS,
          pdf_renderer: 'cloudflare-browser-binding',
        }),
      },
    });
    expect(bindingMounted.container.querySelector('[data-testid="bp-fallback-renderer-notice"]')).toBeNull();
    const bindingNotice = bindingMounted.container.querySelector(
      '[data-testid="bp-native-browser-binding-notice"]'
    );
    expect(bindingNotice).not.toBeNull();
    expect(bindingNotice?.textContent).toContain('Print-ready PDF rendering is active.');
    const bindingDetails = bindingNotice?.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-native-browser-tech-details"]'
    );
    expect(bindingDetails).not.toBeNull();
    expect(bindingDetails?.open).toBe(false);
    expect(bindingDetails?.textContent).toContain("env.BROWSER.quickAction('pdf', ...)");
    expect(bindingDetails?.textContent).toContain('compatibility_date >= "2026-03-24"');
    expect(bindingDetails?.textContent).toContain('no API token configuration required');
    await act(async () => {
      bindingDetails?.querySelector('summary')?.click();
    });
    expect(bindingDetails?.open).toBe(true);
    expect(bindingMounted.container.querySelector('[data-testid="bp-pdf-renderer-meta"]')?.textContent).toBe(
      'Print-ready PDF active'
    );
    await bindingMounted.unmount();

    await act(async () => {
      root.unmount();
    });
    container.remove();
  });

  it('hydrates cached renders from status, hides regenerate while up to date, and offers regenerate when content changes', async () => {
    const cachedSpec = {
      title: 'Alder Family Hardcover',
      subtitle: 'Archival Volume',
      dedication: '',
      trimPreset: 'us-letter-landscape' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    };

    // 1. Fresh cached render -> Download links visible, Up to Date pill, no Regenerate button
    const freshStatus: UiBookStatusResponse = {
      ...SAMPLE_STATUS,
      current_content_hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
      content_changed: false,
      cached_render: {
        content_hash: 'abcdef1234567890abcdef1234567890abcdef1234567890abcdef1234567890',
        compiled_at: '2026-11-29T12:00:00.000Z',
        renderer: 'cloudflare-browser-rendering',
        up_to_date: true,
        spec: cachedSpec,
        report: SAMPLE_COMPILED.report,
        artifacts: SAMPLE_COMPILED.artifacts,
      },
    };
    const freshClient: BookPublishingClient = {
      getStatus: async () => freshStatus,
      compileBook: async () => ({ ...SAMPLE_COMPILED, cached: true, spec: cachedSpec }),
      estimateCost: async () => SAMPLE_ESTIMATE,
      submitPrintJob: async () => ({ job: SAMPLE_JOB }),
      getJobStatus: async () => SAMPLE_JOB,
    };
    const freshMounted = await mountAdminShell({ canManageSite: true, client: freshClient });
    expect(freshMounted.container.querySelector('[data-testid="bp-download-interior"]')).not.toBeNull();
    expect(freshMounted.container.querySelector('[data-testid="bp-cache-status-pill"]')?.textContent).toBe(
      'Up to Date'
    );
    const freshTechDetails = freshMounted.container.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-compiled-tech-details"]'
    );
    expect(freshTechDetails).not.toBeNull();
    expect(freshTechDetails?.open).toBe(false);
    expect(freshTechDetails?.textContent).toContain('abcdef12');
    expect(freshMounted.container.querySelector('[data-testid="bp-compile-btn"]')).toBeNull();
    expect(freshMounted.container.querySelector('[data-testid="bp-cache-up-to-date-note"]')).not.toBeNull();
    await freshMounted.unmount();

    // 2. Stale cached render (content_changed: true) -> Archive Changed pill + Regenerate Book PDFs button
    const staleStatus: UiBookStatusResponse = {
      ...freshStatus,
      content_changed: true,
      cached_render: {
        ...freshStatus.cached_render!,
        up_to_date: false,
      },
    };
    const staleClient: BookPublishingClient = {
      ...freshClient,
      getStatus: async () => staleStatus,
      compileBook: async () => ({
        ...SAMPLE_COMPILED,
        cached: true,
        content_hash: '1111222233334444555566667777888811112222333344445555666677778888',
        compiled_at: '2026-11-29T13:00:00.000Z',
        spec: cachedSpec,
      }),
    };
    const staleMounted = await mountAdminShell({ canManageSite: true, client: staleClient });
    expect(staleMounted.container.querySelector('[data-testid="bp-cache-status-pill"]')?.textContent).toBe(
      'Archive Changed'
    );
    const staleTechDetails = staleMounted.container.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-compiled-tech-details"]'
    );
    expect(staleTechDetails).not.toBeNull();
    expect(staleTechDetails?.open).toBe(false);
    expect(staleTechDetails?.textContent).toContain('abcdef12');
    const regenBtn = staleMounted.container.querySelector(
      '[data-testid="bp-compile-btn"]'
    ) as HTMLButtonElement;
    expect(regenBtn).not.toBeNull();
    expect(regenBtn.textContent).toBe('Regenerate Book PDFs');
    await act(async () => {
      regenBtn.click();
    });
    expect(staleMounted.container.querySelector('[data-testid="bp-feedback"]')?.textContent).toContain(
      'Loaded cached 24-page public hardcover book PDFs'
    );
    expect(staleMounted.container.querySelector('[data-testid="bp-compile-btn"]')).toBeNull();
    await staleMounted.unmount();

    // 3. HTTP client resolves relative cached_render artifact URLs against apiBaseUrl
    const httpClient = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: async () => new Response(JSON.stringify(freshStatus), { status: 200 }),
    });
    const statusRes = await httpClient.getStatus();
    expect(statusRes?.cached_render?.artifacts.interior_pdf_url).toBe(
      'https://archive.example/api/plugins/book-publishing/artifacts/tok-int'
    );

    // 4. doesBookSpecMatchForm detects every spec/form mismatch and handles private/public includeLiving
    const baseForm = {
      title: 'Alder Family Hardcover',
      subtitle: 'Archival Volume',
      dedication: '',
      trimPreset: 'us-letter-landscape' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: true,
      branchId: '',
    };
    expect(doesBookSpecMatchForm(cachedSpec, baseForm)).toBe(true);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, title: 'Different' })).toBe(false);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, subtitle: 'Different' })).toBe(false);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, dedication: 'Note' })).toBe(false);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, trimPreset: 'a4-landscape' })).toBe(false);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, binding: 'hardcover-casewrap-matte' })).toBe(
      false
    );
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, paperStock: '60lb-uncoated-white-color' })).toBe(
      false
    );
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, edition: 'private' })).toBe(false);
    expect(doesBookSpecMatchForm(cachedSpec, { ...baseForm, branchId: 'alder' })).toBe(false);
    expect(
      doesBookSpecMatchForm(
        { ...cachedSpec, edition: 'private', includeLiving: true },
        { ...baseForm, edition: 'private', includeLiving: true }
      )
    ).toBe(true);
    expect(
      doesBookSpecMatchForm(
        { ...cachedSpec, edition: 'private', includeLiving: true },
        { ...baseForm, edition: 'private', includeLiving: false }
      )
    ).toBe(false);

    // 5. parseUiBookStatusResponse ignores malformed cached_render (missing content_hash)
    const parsedNoHash = parseUiBookStatusResponse({
      ...SAMPLE_STATUS,
      cached_render: {
        content_hash: '',
        report: SAMPLE_COMPILED.report,
        artifacts: SAMPLE_COMPILED.artifacts,
      },
    });
    expect(parsedNoHash.cached_render).toBeNull();
  });

  it('renders unconfigured renderer guidance, handles null readiness fallbacks, and surfaces non-Error string failures', async () => {
    const unconfiguredStatus: UiBookStatusResponse = {
      ...SAMPLE_STATUS,
      pdf_renderer: 'unconfigured',
      readiness: null,
      cached_render: {
        content_hash: 'fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210',
        compiled_at: '2026-11-29T12:00:00.000Z',
        renderer: 'cloudflare-browser-binding',
        up_to_date: false,
        spec: {
          title: 'Private Draft',
          subtitle: '',
          dedication: '',
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          edition: 'private',
          includeLiving: false,
          allowLivingPortraits: false,
          branchId: '',
          rootPersonId: '',
          proofMarks: false,
        },
        report: SAMPLE_COMPILED.report,
        artifacts: SAMPLE_COMPILED.artifacts,
      },
      content_changed: true,
      jobs: [SAMPLE_JOB],
    };

    const stringFailClient: BookPublishingClient = {
      getStatus: async () => unconfiguredStatus,
      compileBook: async () => {
        throw 'string compile failure';
      },
      estimateCost: async () => {
        throw 'string estimate failure';
      },
      submitPrintJob: async () => {
        throw 'string submit failure';
      },
      getJobStatus: async () => {
        throw 'string refresh failure';
      },
    };

    const mounted = await mountAdminShell({ canManageSite: true, client: stringFailClient });
    const { container } = mounted;
    const notice = container.querySelector('[data-testid="bp-fallback-renderer-notice"]');
    expect(notice?.textContent).toContain('Print-ready PDF rendering is not configured yet.');
    const noticeDetails = notice?.querySelector<HTMLDetailsElement>(
      '[data-testid="bp-fallback-renderer-tech-details"]'
    );
    expect(noticeDetails).not.toBeNull();
    expect(noticeDetails?.open).toBe(false);
    expect(noticeDetails?.textContent).toContain('compatibility_date >= "2026-03-24"');
    expect(container.querySelector('[data-testid="bp-pdf-renderer-meta"]')?.textContent).toBe(
      'PDF renderer not set up'
    );
    expect(container.querySelector('[data-testid="bp-included-people"]')?.textContent).toBe(
      'Exceeds 800-page hardcover limit'
    );

    // Confirm private checkbox so compile & submit reach client calls
    const privCb = container.querySelector('[data-testid="bp-confirm-private-checkbox"]') as HTMLInputElement;
    await act(async () => {
      privCb.click();
    });

    const compileBtn = container.querySelector('[data-testid="bp-compile-btn"]') as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-feedback"]')?.textContent).toBe(
      'string compile failure'
    );

    const textInputs = Array.from(
      container.querySelectorAll('input[type="text"], input[type="tel"]')
    ) as HTMLInputElement[];
    const qtyInput = container.querySelector('input[type="number"]') as HTMLInputElement;
    await act(async () => {
      setNativeInputValue(textInputs[2], 'Rowan Alder');
      setNativeInputValue(textInputs[3], '100 Main St');
      setNativeInputValue(textInputs[4], 'Springfield');
      setNativeInputValue(textInputs[6], '62701');
      setNativeInputValue(textInputs[8], '+15555550100');
      setNativeInputValue(qtyInput, '0');
    });

    const estBtn = container.querySelector('[data-testid="bp-estimate-btn"]') as HTMLButtonElement;
    await act(async () => {
      estBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-feedback"]')?.textContent).toBe(
      'string estimate failure'
    );

    const subBtn = container.querySelector('[data-testid="bp-submit-job-btn"]') as HTMLButtonElement;
    await act(async () => {
      subBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-feedback"]')?.textContent).toBe('string submit failure');

    const refBtn = container.querySelector('[data-testid="bp-job-mock-job-1"] button') as HTMLButtonElement;
    await act(async () => {
      refBtn.click();
    });
    expect(container.querySelector('[data-testid="bp-feedback"]')?.textContent).toBe(
      'string refresh failure'
    );

    await mounted.unmount();

    // Non-Error string failure on initial getStatus load
    const loadFailMounted = await mountAdminShell({
      canManageSite: true,
      client: {
        ...stringFailClient,
        getStatus: async () => {
          throw 'raw status string error';
        },
      },
    });
    expect(loadFailMounted.container.textContent).toContain(
      'Could not load book publishing status: raw status string error'
    );
    await loadFailMounted.unmount();
  });

  it('registers lazy BookDownloadPage route and resolves cached_renders_by_volume EPUB URLs in HTTP and static clients', async () => {
    const plugin = createBookPublishingPlugin();
    const booksRoute = plugin.routes?.find((r) => r.path === '/books');
    expect(booksRoute).toBeDefined();
    expect((booksRoute?.component as { readonly $$typeof?: symbol } | undefined)?.$$typeof).toBe(
      Symbol.for('react.lazy')
    );

    const statusPayload = {
      plugin_id: 'kinloom-book-publishing',
      pdf_available: true,
      epub_available: true,
      branches: [],
      readiness: null,
      cached_renders_by_volume: {
        'epub::::vol-1': {
          content_hash: 'sha256:e1',
          compiled_at: '2026-12-21T00:00:00.000Z',
          renderer: 'kinloom-epub3',
          format: 'epub',
          volume_number: 1,
          total_volumes: 2,
          volume_title: 'Volume 1 of 2',
          up_to_date: true,
          spec: {
            title: 'Example Archive',
            subtitle: '',
            dedication: '',
            trimPreset: 'quarto-8.5x11',
            binding: 'hardcover-casewrap-glossy',
            paperStock: '80lb-coated-white-color',
            edition: 'public',
            includeLiving: false,
            allowLivingPortraits: false,
            branchId: '',
            rootPersonId: '',
            proofMarks: false,
          },
          report: SAMPLE_COMPILED.report,
          artifacts: {
            interior_pdf_url: '',
            cover_pdf_url: '',
            interior_bytes: 0,
            cover_bytes: 0,
            epub_url: '/api/plugins/book-publishing/artifacts/tok-epub-v1',
            epub_bytes: 12_345_678,
            expires_at: '2026-12-21T02:00:00.000Z',
          },
        },
      },
    };

    const httpClient = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example.com',
      fetchImpl: async () =>
        new Response(JSON.stringify(statusPayload), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        }),
    });
    const httpMember = await httpClient.getMemberStatus?.();
    expect(httpMember?.cached_renders_by_volume?.['epub::::vol-1']?.artifacts.epub_url).toBe(
      'https://archive.example.com/api/plugins/book-publishing/artifacts/tok-epub-v1'
    );

    const staticClient = createStaticBookPublishingClient({
      baseUrl: '/kinloom/',
      fetchImpl: async () =>
        new Response(
          JSON.stringify({
            ...statusPayload,
            cached_renders_by_volume: {
              'epub::::vol-1': {
                ...statusPayload.cached_renders_by_volume['epub::::vol-1'],
                artifacts: {
                  ...statusPayload.cached_renders_by_volume['epub::::vol-1'].artifacts,
                  epub_url: 'books/book-vol-01.epub',
                },
              },
            },
          }),
          {
            status: 200,
            headers: { 'content-type': 'application/json' },
          }
        ),
    });
    const staticMember = await staticClient.getMemberStatus?.();
    expect(staticMember?.cached_renders_by_volume?.['epub::::vol-1']?.artifacts.epub_url).toBe(
      '/kinloom/books/book-vol-01.epub'
    );
  });
});

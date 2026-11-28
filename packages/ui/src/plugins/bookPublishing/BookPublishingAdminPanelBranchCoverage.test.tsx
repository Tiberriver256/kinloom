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
import type { BookPublishingClient } from '../../adapters/bookPublishingClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type {
  UiBookCompileResponse,
  UiBookEstimateResponse,
  UiBookPrintJob,
  UiBookStatusResponse,
} from '../../lib/bookPublishingModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { BookPublishingAdminPanel } from './BookPublishingAdminPanel.js';
import { BookPublishingProvider } from './BookPublishingContext.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Alder Archive', familyName: 'Alder', gedcomSourceName: 'BP_PANEL_TEST' },
});

const { bundle: TEST_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const PROD_STATUS: UiBookStatusResponse = {
  plugin_id: 'kinloom-book-publishing',
  active_publisher: 'lulu-production',
  publisher_provider: 'lulu',
  environment: 'production',
  pdf_renderer: 'deterministic-pdf',
  lulu_credentials_configured: true,
  defaults: {
    trim_preset: 'us-letter-landscape',
    binding: 'hardcover-casewrap-glossy',
    paper_stock: '80lb-coated-white-color',
    shipping_level: 'ground',
    contact_email: 'steward@archive.example',
  },
  branches: [{ id: 'alder', label: 'Alder Branch' }],
  readiness: {
    included_people: 8,
    excluded_living_people: 2,
    included_media: 4,
    excluded_living_media: 1,
    estimated_pages: 84,
    spine_width_in: 0.4375,
    allow_spine_text: true,
    provider_sku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    review_flags_detected: 2,
  },
  jobs: [
    {
      providerId: 'lulu-production',
      jobId: 'job-existing-1',
      externalId: 'ext-1',
      title: 'Alder Chronicle',
      status: 'shipped',
      statusDetail: 'Delivered',
      trackingUrls: ['https://track.example/1'],
      sandbox: false,
      quantity: 2,
      updatedAt: '2026-11-27T12:00:00.000Z',
    },
  ],
};

const COMPILED: UiBookCompileResponse = {
  renderer: 'deterministic-pdf',
  report: {
    title: 'Custom Title',
    subtitle: 'Sub',
    edition: 'private',
    colophonNotice: 'Private Family Edition.',
    counts: {
      includedPeople: 10,
      excludedLivingPeople: 0,
      includedMedia: 4,
      excludedLivingMedia: 0,
      rawContentPages: 80,
      paddingPages: 4,
      finalPageCount: 84,
    },
    coverDimensions: {
      totalWidthIn: 24,
      totalHeightIn: 10,
      spineWidthIn: 0.4375,
      allowSpineText: true,
      providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    },
    warnings: [],
  },
  artifacts: {
    interior_pdf_url: '/api/int.pdf',
    cover_pdf_url: '/api/cov.pdf',
    interior_bytes: 50_000,
    cover_bytes: 12_000,
    expires_at: '2026-11-28T12:00:00.000Z',
  },
};

const ESTIMATE: UiBookEstimateResponse = {
  quote: {
    providerId: 'lulu-production',
    providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    currency: 'USD',
    manufacturingCostCents: 2500,
    shippingCostCents: 900,
    fulfillmentFeeCents: 150,
    taxCents: 250,
    totalCostCents: 3800,
    sandbox: false,
  },
  cover_dimensions: {
    totalWidthIn: 24,
    totalHeightIn: 10,
    spineWidthIn: 0.4375,
    allowSpineText: true,
    providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
  },
};

const NEW_JOB: UiBookPrintJob = {
  providerId: 'lulu-production',
  jobId: 'job-prod-2',
  externalId: 'ext-2',
  title: 'Custom Title',
  status: 'in_production',
  trackingUrls: [],
  sandbox: false,
  quantity: 2,
  updatedAt: '2026-11-28T12:00:00.000Z',
};

function setNativeValue(el: HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement, value: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: unknown };
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('BookPublishingAdminPanel edge states and production flows', () => {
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

  async function mountPanel(client: BookPublishingClient): Promise<HTMLDivElement> {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);
    await act(async () => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={TEST_BUNDLE}>
            <KinloomPluginProvider plugins={[]}>
              <BookPublishingProvider client={client}>
                <BookPublishingAdminPanel />
              </BookPublishingProvider>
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

  it('renders error banner on load failure and disabled banner when server returns null', async () => {
    const errClient: BookPublishingClient = {
      getStatus: async () => {
        throw new Error('server unreachable');
      },
      compileBook: async () => COMPILED,
      estimateCost: async () => ESTIMATE,
      submitPrintJob: async () => ({ job: NEW_JOB }),
      getJobStatus: async () => NEW_JOB,
    };
    const errDom = await mountPanel(errClient);
    expect(errDom.textContent).toContain('Could not load book publishing status: server unreachable');

    act(() => {
      root?.unmount();
    });
    container?.remove();

    const disabledClient: BookPublishingClient = {
      ...errClient,
      getStatus: async () => null,
    };
    const disabledDom = await mountPanel(disabledClient);
    expect(disabledDom.querySelector('[data-testid="bp-disabled-banner"]')).not.toBeNull();
  });

  it('validates private/production guards, handles API errors, and submits full production order', async () => {
    let failCompile = true;
    let failEstimate = true;
    let failSubmit = true;
    let failRefresh = true;

    const client: BookPublishingClient = {
      getStatus: vi.fn(async () => PROD_STATUS),
      compileBook: vi.fn(async () => {
        if (failCompile) throw new Error('compile failed');
        return COMPILED;
      }),
      estimateCost: vi.fn(async () => {
        if (failEstimate) throw new Error('estimate failed');
        return ESTIMATE;
      }),
      submitPrintJob: vi.fn(async () => {
        if (failSubmit) throw new Error('submit failed');
        return { job: NEW_JOB };
      }),
      getJobStatus: vi.fn(async () => {
        if (failRefresh) throw new Error('refresh failed');
        return { ...PROD_STATUS.jobs[0]!, status: 'shipped' };
      }),
    };

    const dom = await mountPanel(client);
    expect(dom.textContent).toContain('lulu-production');
    expect(dom.textContent).toContain('Submit Paid Print Order');

    // Fill optional book metadata + selects
    const inputs = [
      ...dom.querySelectorAll<HTMLInputElement>(
        'input[type="text"], input[type="tel"], input[type="number"]'
      ),
    ];
    const selects = [...dom.querySelectorAll<HTMLSelectElement>('select')];
    const textarea = dom.querySelector<HTMLTextAreaElement>('textarea');
    act(() => {
      setNativeValue(inputs[0]!, 'Custom Title');
      setNativeValue(inputs[1]!, 'Custom Subtitle');
      if (textarea) setNativeValue(textarea, 'For the family');
      setNativeValue(selects[0]!, 'a4-landscape');
      setNativeValue(selects[1]!, 'hardcover-casewrap-matte');
      setNativeValue(selects[2]!, '60lb-uncoated-white-color');
      setNativeValue(selects[3]!, 'alder');
    });

    // Review flags checkbox in public mode
    const reviewCb = dom.querySelector<HTMLInputElement>('input[type="checkbox"]');
    act(() => {
      reviewCb?.click();
    });

    // Switch to private edition -> compile & submit blocked until confirmed
    act(() => {
      setNativeValue(selects[4]!, 'private');
    });
    const compileBtn = dom.querySelector<HTMLButtonElement>('[data-testid="bp-compile-btn"]');
    const submitBtn = dom.querySelector<HTMLButtonElement>('[data-testid="bp-submit-job-btn"]');
    const estimateBtn = dom.querySelector<HTMLButtonElement>('[data-testid="bp-estimate-btn"]');

    await act(async () => {
      compileBtn?.click();
    });
    expect(dom.textContent).toContain('Confirm the Private Family Edition');

    await act(async () => {
      submitBtn?.click();
    });
    expect(dom.textContent).toContain('Confirm the Private Family Edition notice before submitting.');

    // Check private confirmation
    const privateCb = dom.querySelector<HTMLInputElement>('[data-testid="bp-confirm-private-checkbox"]');
    act(() => {
      privateCb?.click();
    });

    // Compile error then compile success
    await act(async () => {
      compileBtn?.click();
    });
    expect(dom.textContent).toContain('compile failed');
    failCompile = false;
    await act(async () => {
      compileBtn?.click();
    });
    expect(dom.textContent).toContain('Compiled 84-page private hardcover book PDFs.');
    expect(dom.textContent).toContain('Spine text: Enabled');

    // Estimate fails address validation when empty
    await act(async () => {
      estimateBtn?.click();
    });
    expect(dom.textContent).toContain('Recipient name');

    // Production submit blocked until production checkbox checked
    await act(async () => {
      submitBtn?.click();
    });
    expect(dom.textContent).toContain('Confirm the paid production print order checkbox');

    const prodCb = dom.querySelector<HTMLInputElement>('[data-testid="bp-confirm-production-checkbox"]');
    act(() => {
      prodCb?.click();
    });

    // Submit fails address validation when empty
    await act(async () => {
      submitBtn?.click();
    });
    expect(dom.textContent).toContain('Recipient name');

    // Fill shipping address + quantity + shipping level
    act(() => {
      setNativeValue(inputs[2]!, 'Rowan Alder');
      setNativeValue(inputs[3]!, '100 Maple Ln');
      setNativeValue(inputs[4]!, 'Springfield');
      setNativeValue(inputs[5]!, 'IL');
      setNativeValue(inputs[6]!, '62701');
      setNativeValue(inputs[7]!, 'us');
      setNativeValue(inputs[8]!, '+15555550100');
      setNativeValue(inputs[9]!, '2');
      setNativeValue(selects[5]!, 'expedited');
    });

    // Estimate error then success
    await act(async () => {
      estimateBtn?.click();
    });
    expect(dom.textContent).toContain('estimate failed');
    failEstimate = false;
    await act(async () => {
      estimateBtn?.click();
    });
    expect(dom.textContent).toContain('$38.00');

    // Submit error then success
    await act(async () => {
      submitBtn?.click();
    });
    expect(dom.textContent).toContain('submit failed');
    failSubmit = false;
    await act(async () => {
      submitBtn?.click();
    });
    expect(dom.textContent).toContain('Submitted print job job-prod-2');

    // Refresh existing job error then success
    const refreshJobBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Refresh Status')
    );
    await act(async () => {
      refreshJobBtn?.click();
    });
    expect(dom.textContent).toContain('refresh failed');
    failRefresh = false;
    await act(async () => {
      refreshJobBtn?.click();
    });

    // Refresh Readiness header button
    const refreshReadinessBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Refresh Readiness')
    );
    await act(async () => {
      refreshReadinessBtn?.click();
    });
    expect(client.getStatus).toHaveBeenCalledTimes(2);
  });
});

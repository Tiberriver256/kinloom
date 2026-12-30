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

    // Refresh existing job error then success (button inside jobs list, not header Refresh Status)
    const jobsList = dom.querySelector('[data-testid="bp-jobs-list"]');
    expect(jobsList?.querySelector('[data-testid="bp-job-detail-job-existing-1"]')?.textContent).toBe(
      'Delivered'
    );
    const refreshJobBtn = [...(jobsList?.querySelectorAll<HTMLButtonElement>('button') ?? [])].find((b) =>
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

    // Stale quote invalidation: changing quantity marks estimate outdated and hides stale total from warning
    act(() => {
      setNativeValue(inputs[9]!, '25');
    });
    expect(dom.querySelector('[data-testid="bp-quote-stale-notice"]')?.textContent).toContain(
      'Estimate outdated. Re-estimate before submitting.'
    );
    expect(dom.textContent).toContain('25 copies');
    expect(dom.textContent).not.toContain('est. $38.00 to Rowan Alder');

    // Refresh Status header button
    const refreshHeaderBtn = [...dom.querySelectorAll<HTMLButtonElement>('button')].find((b) =>
      b.textContent?.includes('Refresh Status')
    );
    await act(async () => {
      refreshHeaderBtn?.click();
    });
    expect(client.getStatus).toHaveBeenCalledTimes(2);
  });

  it('handles >800-page null readiness, offline mock estimates, and download query links', async () => {
    const oversizedStatus: UiBookStatusResponse = {
      ...PROD_STATUS,
      active_publisher: 'mock',
      publisher_provider: 'mock',
      environment: 'sandbox',
      pdf_renderer: 'unconfigured',
      readiness: null,
      jobs: [],
    };
    const mockEstimate: UiBookEstimateResponse = {
      ...ESTIMATE,
      quote: { ...ESTIMATE.quote, providerId: 'mock', sandbox: true },
    };
    const client: BookPublishingClient = {
      getStatus: vi.fn(async () => oversizedStatus),
      compileBook: vi.fn(async () => ({
        ...COMPILED,
        report: {
          ...COMPILED.report,
          coverDimensions: { ...COMPILED.report.coverDimensions, allowSpineText: false },
        },
      })),
      estimateCost: vi.fn(async () => mockEstimate),
      submitPrintJob: vi.fn(async () => ({ job: NEW_JOB })),
      getJobStatus: vi.fn(async () => NEW_JOB),
    };

    const dom = await mountPanel(client);
    expect(dom.querySelector('[data-testid="bp-included-people"]')?.textContent).toBe(
      'Exceeds 800-page hardcover limit'
    );
    expect(dom.querySelector('[data-testid="bp-estimated-pages"]')?.textContent).toBe('> 800 pp.');
    expect(dom.querySelector('[data-testid="bp-submit-job-btn"]')?.textContent).toBe(
      'Submit Offline Mock Order'
    );
    expect(dom.querySelector('[data-testid="bp-fallback-renderer-notice"]')?.textContent).toContain(
      'Archival Book Publishing & POD'
    );

    // Compile and verify ?download=1 + download attribute on PDF links and spine rule wording
    await act(async () => {
      dom.querySelector<HTMLButtonElement>('[data-testid="bp-compile-btn"]')?.click();
    });
    const interiorLink = dom.querySelector<HTMLAnchorElement>('[data-testid="bp-download-interior"]');
    expect(interiorLink?.getAttribute('href')).toBe('/api/int.pdf?download=1');
    expect(interiorLink?.getAttribute('download')).toBe('kinloom-hardcover-interior.pdf');
    expect(dom.textContent).toContain(
      'Omitted (requires ≥\u00A080\u00A0pp. and ≥\u00A00.375\u00A0in. spine)'
    );

    // Fill shipping address & request mock estimate -> renders offline mock disclaimer
    const inputs = [
      ...dom.querySelectorAll<HTMLInputElement>(
        'input[type="text"], input[type="tel"], input[type="number"]'
      ),
    ];
    act(() => {
      setNativeValue(inputs[2]!, 'Rowan Alder');
      setNativeValue(inputs[3]!, '100 Maple Ln');
      setNativeValue(inputs[4]!, 'Springfield');
      setNativeValue(inputs[6]!, '62701');
      setNativeValue(inputs[7]!, 'us');
      setNativeValue(inputs[8]!, '+15555550100');
    });
    await act(async () => {
      dom.querySelector<HTMLButtonElement>('[data-testid="bp-estimate-btn"]')?.click();
    });
    expect(dom.querySelector('[data-testid="bp-mock-quote-notice"]')?.textContent).toContain(
      'Offline mock estimate.'
    );

    // Sandbox Lulu provider shows "Submit Lulu Sandbox Order"
    const luluSandboxClient: BookPublishingClient = {
      ...client,
      getStatus: vi.fn(async () => ({
        ...PROD_STATUS,
        active_publisher: 'lulu-sandbox',
        publisher_provider: 'lulu',
        environment: 'sandbox',
      })),
    };
    const sandboxDom = await mountPanel(luluSandboxClient);
    expect(sandboxDom.querySelector('[data-testid="bp-submit-job-btn"]')?.textContent).toBe(
      'Submit Lulu Sandbox Order'
    );

    // Exercise cached compile message + double-click guards while async compile/estimate/submit are in flight
    let resolveCompile!: (val: UiBookCompileResponse) => void;
    let resolveEstimate!: (val: UiBookEstimateResponse) => void;
    let resolveSubmit!: (val: { job: UiBookPrintJob }) => void;
    const inflightClient: BookPublishingClient = {
      getStatus: vi.fn(async () => PROD_STATUS),
      compileBook: vi.fn(
        () =>
          new Promise<UiBookCompileResponse>((resolve) => {
            resolveCompile = resolve;
          })
      ),
      estimateCost: vi.fn(
        () =>
          new Promise<UiBookEstimateResponse>((resolve) => {
            resolveEstimate = resolve;
          })
      ),
      submitPrintJob: vi.fn(
        () =>
          new Promise<{ job: UiBookPrintJob }>((resolve) => {
            resolveSubmit = resolve;
          })
      ),
      getJobStatus: vi.fn(async () => PROD_STATUS.jobs[0]!),
    };

    const inflightDom = await mountPanel(inflightClient);
    const inflightInputs = [
      ...inflightDom.querySelectorAll<HTMLInputElement>(
        'input[type="text"], input[type="tel"], input[type="number"]'
      ),
    ];
    act(() => {
      setNativeValue(inflightInputs[2]!, 'Rowan Alder');
      setNativeValue(inflightInputs[3]!, '100 Maple Ln');
      setNativeValue(inflightInputs[4]!, 'Springfield');
      setNativeValue(inflightInputs[6]!, '62701');
      setNativeValue(inflightInputs[7]!, 'us');
      setNativeValue(inflightInputs[8]!, '+15555550100');
    });
    const confirmProdCb = inflightDom.querySelector<HTMLInputElement>(
      '[data-testid="bp-confirm-production-checkbox"]'
    );
    act(() => {
      confirmProdCb?.click();
    });

    const cBtn = inflightDom.querySelector<HTMLButtonElement>('[data-testid="bp-compile-btn"]');
    const eBtn = inflightDom.querySelector<HTMLButtonElement>('[data-testid="bp-estimate-btn"]');
    const sBtn = inflightDom.querySelector<HTMLButtonElement>('[data-testid="bp-submit-job-btn"]');
    await act(async () => {
      cBtn?.click();
      eBtn?.click();
      sBtn?.click();
    });
    expect(cBtn?.disabled).toBe(true);
    expect(eBtn?.disabled).toBe(true);
    expect(sBtn?.disabled).toBe(true);
    expect(inflightClient.compileBook).toHaveBeenCalledTimes(1);
    expect(inflightClient.estimateCost).toHaveBeenCalledTimes(1);
    expect(inflightClient.submitPrintJob).toHaveBeenCalledTimes(1);
    await act(async () => {
      resolveCompile({ ...COMPILED, cached: true });
      resolveEstimate(ESTIMATE);
      resolveSubmit({ job: NEW_JOB });
      await Promise.resolve();
    });
    expect(inflightDom.textContent).toContain('Submitted print job');

    // Unmount while getStatus is in flight to cover AbortSignal cancellation branches cleanly
    let resolveAborted!: (val: UiBookPublishingStatusResponse) => void;
    let rejectAborted!: (err: Error) => void;
    const abortSuccessClient: BookPublishingClient = {
      ...client,
      getStatus: vi.fn(
        () =>
          new Promise<UiBookPublishingStatusResponse>((resolve) => {
            resolveAborted = resolve;
          })
      ),
    };
    const abortMount = document.createElement('div');
    document.body.appendChild(abortMount);
    const abortRoot = createRoot(abortMount);
    await act(async () => {
      abortRoot.render(
        <BookPublishingProvider client={abortSuccessClient}>
          <BookPublishingAdminPanel />
        </BookPublishingProvider>
      );
    });
    await act(async () => {
      abortRoot.unmount();
    });
    await act(async () => {
      resolveAborted(PROD_STATUS);
      await Promise.resolve();
    });

    const abortErrClient: BookPublishingClient = {
      ...client,
      getStatus: vi.fn(
        () =>
          new Promise<UiBookPublishingStatusResponse>((_, reject) => {
            rejectAborted = reject;
          })
      ),
    };
    const abortRoot2 = createRoot(abortMount);
    await act(async () => {
      abortRoot2.render(
        <BookPublishingProvider client={abortErrClient}>
          <BookPublishingAdminPanel />
        </BookPublishingProvider>
      );
    });
    await act(async () => {
      abortRoot2.unmount();
    });
    await act(async () => {
      rejectAborted(new Error('late error'));
      await Promise.resolve();
    });
    abortMount.remove();
  });
});

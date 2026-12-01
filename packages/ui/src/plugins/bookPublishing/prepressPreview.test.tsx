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
import { afterEach, describe, expect, it } from 'vitest';
import type { BookPublishingClient } from '../../adapters/bookPublishingClient.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import type { UiBookStatusResponse } from '../../lib/bookPublishingModel.js';
import { KinloomPluginProvider } from '../PluginContext.js';
import { BookPublishingAdminPanel } from './BookPublishingAdminPanel.js';
import { BookPublishingProvider } from './BookPublishingContext.js';
import {
  computeLivePrepressMetrics,
  computeLiveSpineWidthIn,
  normalizeHardcoverPageEstimate,
  resolveLiveLuluPodSku,
} from './prepressPreview.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: { title: 'Lincoln Archive', familyName: 'Lincoln', gedcomSourceName: 'PREPRESS_TEST' },
});

const { bundle: EMPTY_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'private',
  people: [],
  places: [],
  events: [],
  sources: [],
  kinship: [],
  narratives: [],
});

const BASE_STATUS: UiBookStatusResponse = {
  plugin_id: 'kinloom-book-publishing',
  active_publisher: 'mock',
  publisher_provider: 'mock',
  environment: 'sandbox',
  pdf_renderer: 'cloudflare-browser-binding',
  lulu_credentials_configured: false,
  defaults: {
    trim_preset: 'us-letter-landscape',
    binding: 'hardcover-casewrap-glossy',
    paper_stock: '80lb-coated-white-color',
    shipping_level: 'ground',
    contact_email: 'steward@archive.example',
  },
  branches: [
    { id: 'lincoln', label: 'Lincoln Line (1622–1985)' },
    { id: 'todd', label: 'Todd Line (1737–1882)' },
  ],
  readiness: {
    included_people: 53,
    excluded_living_people: 1,
    included_media: 29,
    excluded_living_media: 0,
    estimated_pages: 104,
    spine_width_in: 0.5,
    allow_spine_text: true,
    provider_sku: '1100X0850.FC.PRE.CW.080CW444.GXX',
    review_flags_detected: 0,
  },
  jobs: [],
};

function setNativeSelectValue(el: HTMLSelectElement, value: string): void {
  const proto = Object.getPrototypeOf(el) as { value?: unknown };
  Object.getOwnPropertyDescriptor(proto, 'value')?.set?.call(el, value);
  el.dispatchEvent(new Event('input', { bubbles: true }));
  el.dispatchEvent(new Event('change', { bubbles: true }));
}

describe('Live Lulu prepress geometry, spine width, SKU, and spread previewer', () => {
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

  it('enforces hardcover >=24 even-page counts and Lulu stepped/PPI spine widths across stocks', () => {
    expect(normalizeHardcoverPageEstimate(12)).toBe(24);
    expect(normalizeHardcoverPageEstimate(99)).toBe(100);
    expect(normalizeHardcoverPageEstimate(116)).toBe(116);

    expect(computeLiveSpineWidthIn(24, '80lb-coated-white-color')).toBe(0.25);
    expect(computeLiveSpineWidthIn(84, '80lb-coated-white-color')).toBe(0.25);
    expect(computeLiveSpineWidthIn(100, '80lb-coated-white-color')).toBe(0.5);
    expect(computeLiveSpineWidthIn(150, '80lb-coated-white-color')).toBe(0.625);
    expect(computeLiveSpineWidthIn(180, '80lb-coated-white-color')).toBe(0.6875);
    expect(computeLiveSpineWidthIn(210, '80lb-coated-white-color')).toBe(0.75);
    expect(computeLiveSpineWidthIn(260, '80lb-coated-white-color')).toBeGreaterThan(0.8);
    expect(computeLiveSpineWidthIn(116, '60lb-uncoated-white-color')).toBe(0.563);
  });

  it('computes 300 DPI bleed leaves, mirrored margins, and Lulu POD SKUs for 6x9 Trade and 8.5x11 Quarto', () => {
    const trade = computeLivePrepressMetrics({
      trimPreset: 'trade-6x9',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      edition: 'public',
      includeLiving: false,
      branchId: '',
      status: BASE_STATUS,
    });
    expect(trade.providerSku).toBe('0600X0900.FC.PRE.CW.080CW444.GXX');
    expect(trade.bleedWidthIn).toBe(6.25);
    expect(trade.bleedHeightIn).toBe(9.25);
    expect(trade.bleedWidthPx300).toBe(1875);
    expect(trade.bleedHeightPx300).toBe(2775);
    expect(trade.insideGutterIn).toBeGreaterThan(trade.outsideMarginIn);
    expect(trade.estimatedPages).toBeGreaterThan(BASE_STATUS.readiness!.estimated_pages);
    expect(trade.estimatedPages % 2).toBe(0);

    const quarto = computeLivePrepressMetrics({
      trimPreset: 'quarto-8.5x11',
      binding: 'hardcover-casewrap-matte',
      paperStock: '60lb-uncoated-white-color',
      edition: 'public',
      includeLiving: false,
      branchId: '',
      status: BASE_STATUS,
    });
    expect(quarto.providerSku).toBe('0850X1100.FC.PRE.CW.060UC444.MXX');
    expect(quarto.bleedWidthIn).toBe(8.75);
    expect(quarto.bleedHeightIn).toBe(11.25);
    expect(quarto.insideGutterIn).toBeGreaterThan(quarto.outsideMarginIn);

    expect(
      resolveLiveLuluPodSku({
        trimPreset: 'a4-landscape',
        binding: 'hardcover-casewrap-glossy',
        paperStock: '80lb-coated-white-color',
      })
    ).toBe('1169X0827.FC.PRE.CW.080CW444.GXX');
  });

  it('updates live page count, spine width, SKU, and spread/cover preview diagrams interactively in BookPublishingAdminPanel', async () => {
    const client: BookPublishingClient = {
      getStatus: async () => BASE_STATUS,
      compileBook: async () => {
        throw new Error('unused');
      },
      estimateCost: async () => {
        throw new Error('unused');
      },
      submitPrintJob: async () => {
        throw new Error('unused');
      },
      getJobStatus: async () => {
        throw new Error('unused');
      },
    };

    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    await act(async () => {
      root?.render(
        <MemoryRouter>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={EMPTY_BUNDLE}>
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

    expect(container.querySelector('[data-testid="bp-estimated-pages"]')?.textContent).toBe('104\u00A0pp.');
    expect(container.querySelector('[data-testid="bp-live-sku"]')?.textContent).toContain(
      '1100X0850.FC.PRE.CW.080CW444.GXX'
    );
    expect(container.querySelector('[data-testid="bp-preview-svg-spread"]')).not.toBeNull();

    // Switch trim to 6x9 US Trade -> live page count, spine meta, and SKU update immediately
    const selects = [...container.querySelectorAll<HTMLSelectElement>('select')];
    act(() => {
      setNativeSelectValue(selects[0]!, 'trade-6x9');
    });

    expect(container.querySelector('[data-testid="bp-live-sku"]')?.textContent).toContain(
      '0600X0900.FC.PRE.CW.080CW444.GXX'
    );
    expect(container.querySelector('[data-testid="bp-live-spine-meta"]')?.textContent).toContain(
      '6 × 9\u00A0in.'
    );
    expect(
      Number.parseInt(container.querySelector('[data-testid="bp-estimated-pages"]')?.textContent ?? '0', 10)
    ).toBeGreaterThan(104);

    // Toggle diagram mode from Interior Spread to Casewrap Cover
    const coverTab = container.querySelector<HTMLButtonElement>('[data-testid="bp-preview-tab-cover"]');
    act(() => {
      coverTab?.click();
    });
    expect(coverTab?.getAttribute('aria-selected')).toBe('true');
    const coverSvg = container.querySelector('[data-testid="bp-preview-svg-cover"]');
    expect(coverSvg).not.toBeNull();
    // Verify spine width label clears the top dashed bleed line (zero collision)
    const bleedRect = coverSvg?.querySelector('rect');
    const spineLabel = [...(coverSvg?.querySelectorAll('text') ?? [])].find((el) =>
      (el.textContent ?? '').includes('″')
    );
    expect(bleedRect).not.toBeNull();
    expect(spineLabel).not.toBeNull();
    expect(Number(spineLabel?.getAttribute('y'))).toBeLessThan(Number(bleedRect?.getAttribute('y')));

    // Switch back to Interior Spread
    const spreadTab = container.querySelector<HTMLButtonElement>('[data-testid="bp-preview-tab-spread"]');
    act(() => {
      spreadTab?.click();
    });
    expect(spreadTab?.getAttribute('aria-selected')).toBe('true');
    expect(container.querySelector('[data-testid="bp-preview-svg-spread"]')).not.toBeNull();
  });
});

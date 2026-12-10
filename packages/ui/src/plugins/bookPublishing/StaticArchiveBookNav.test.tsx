/** @vitest-environment jsdom */
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BookPublishingClient,
  createStaticBookPublishingClient,
} from '../../adapters/bookPublishingClient.js';
import { createStaticArchiveDataSource } from '../../adapters/staticDemoDataSource.js';
import { KinloomApp } from '../../KinloomApp.js';
import { createBookPublishingPlugin } from '../bookPublishingPlugin.js';
import { BookPublishingProvider } from './BookPublishingContext.js';
import { IndexBookWidget } from './IndexBookWidget.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let activeContainer: HTMLDivElement | null = null;
let activeRoot: Root | null = null;

async function waitForSelector<T extends Element>(
  container: HTMLElement,
  selector: string,
  maxAttempts = 30
): Promise<T> {
  for (let i = 0; i < maxAttempts; i += 1) {
    const found = container.querySelector<T>(selector);
    if (found) {
      return found;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  throw new Error(`Timed out waiting for selector "${selector}"`);
}

async function mount(node: React.ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  await act(async () => {
    root.render(node);
    await new Promise((resolve) => setTimeout(resolve, 20));
  });
  return container;
}

afterEach(async () => {
  if (activeRoot) {
    await act(async () => {
      activeRoot?.unmount();
    });
  }
  activeContainer?.remove();
  activeRoot = null;
  activeContainer = null;
});

function buildStaticLincolnFixture() {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Lincoln & Todd Historical Archive',
      familyName: 'Lincoln & Todd Family',
      gedcomSourceName: 'LINCOLN_TODD_DEMO',
    },
    branches: [{ id: 'lincoln', label: 'Lincoln Line (1622–1985)' }],
  });

  const { bundle } = compileArchive({
    people: [
      {
        id: 'p_abraham_lincoln_1809',
        slug: 'abraham-lincoln-1809',
        gedcom_xref: '@I1@',
        full_name: 'Abraham Lincoln',
        given_name: 'Abraham',
        surname: 'Lincoln',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        branch: 'lincoln',
        birth_edtf: '1809-02-12',
        death_edtf: '1865-04-15',
        portrait_url: null,
        extensions: {},
      },
    ],
    events: [],
    places: [],
    sources: [],
    kinship: [],
    media: [],
    narratives: [],
    siteConfig,
    mode: 'public',
    version: '0.153.1-test',
    generatedAt: '2026-12-09T00:00:00.000Z',
    referenceYear: 2026,
  });

  const baseReport = {
    title: 'Lincoln & Todd Historical Archive — Archival Family History',
    subtitle: 'A Documented Genealogy & Biographical Chronicle',
    edition: 'public' as const,
    colophonNotice: 'Public Archival Edition. Living relatives redacted.',
    counts: {
      includedPeople: 53,
      excludedLivingPeople: 1,
      includedMedia: 29,
      excludedLivingMedia: 0,
      rawContentPages: 42,
      paddingPages: 0,
      finalPageCount: 42,
    },
    coverDimensions: {
      totalWidthIn: 18.75,
      totalHeightIn: 12.5,
      spineWidthIn: 0.25,
      allowSpineText: false,
      providerSku: '0850X1100.FC.PRE.CW.080CW444.GXX',
    },
    warnings: [],
  };

  const portraitCached = {
    content_hash: 'sha256:5045ad982e038250',
    compiled_at: '2026-11-24T00:00:00.000Z',
    renderer: 'typst',
    format: 'portrait-pdf' as const,
    up_to_date: true,
    spec: {
      title: baseReport.title,
      subtitle: baseReport.subtitle,
      dedication: '',
      trimPreset: 'quarto-8.5x11',
      binding: 'hardcover-casewrap-glossy',
      paperStock: '80lb-coated-white-color',
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    },
    report: baseReport,
    artifacts: {
      interior_pdf_url: 'books/portrait-interior.pdf',
      cover_pdf_url: 'books/portrait-cover.pdf',
      interior_bytes: 4_687_104,
      cover_bytes: 30_337,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  };

  const landscapeCached = {
    ...portraitCached,
    format: 'landscape-pdf' as const,
    spec: { ...portraitCached.spec, trimPreset: 'us-letter-landscape' },
    artifacts: {
      interior_pdf_url: 'books/interior.pdf',
      cover_pdf_url: 'books/cover.pdf',
      interior_bytes: 4_697_600,
      cover_bytes: 30_310,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  };

  const epubCached = {
    ...portraitCached,
    format: 'epub' as const,
    renderer: 'kinloom-epub3',
    artifacts: {
      interior_pdf_url: '',
      cover_pdf_url: '',
      interior_bytes: 0,
      cover_bytes: 0,
      epub_url: 'books/family-book.epub',
      epub_bytes: 120_115,
      expires_at: '2099-12-31T23:59:59.000Z',
    },
  };

  const manifestJson = {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    epub_available: true,
    branches: [],
    readiness: {
      included_people: 53,
      excluded_living_people: 1,
      included_media: 29,
      excluded_living_media: 0,
      estimated_pages: 42,
    },
    content_changed: false,
    cached_render: portraitCached,
    cached_renders_by_format: {
      'portrait-pdf': portraitCached,
      'landscape-pdf': landscapeCached,
      epub: epubCached,
    },
  };

  return { siteConfig, bundle, manifestJson };
}

describe('Static & public archive Family Book navigation visibility', () => {
  it('exposes Family Book in ExplorerTopBar More menu and footer on the static Abraham Lincoln page and navigates to Typst downloads', async () => {
    const { siteConfig, bundle, manifestJson } = buildStaticLincolnFixture();

    const fetchImpl: typeof fetch = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith('/data/archive.json')) {
        return new Response(JSON.stringify(bundle), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/data/readings.json')) {
        return new Response(JSON.stringify({ schemaVersion: 1, documents: {} }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      if (url.endsWith('/books/manifest.json')) {
        return new Response(JSON.stringify(manifestJson), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }
      return new Response('Not Found', { status: 404 });
    });

    const dataSource = createStaticArchiveDataSource('/kinloom/', fetchImpl);
    const bookPlugin = createBookPublishingPlugin({
      client: createStaticBookPublishingClient({ baseUrl: '/kinloom/', fetchImpl }),
    });

    const container = await mount(
      <KinloomApp
        siteConfig={siteConfig}
        dataSource={dataSource}
        initialBundle={bundle}
        plugins={[bookPlugin]}
        baseUrl="/kinloom/"
        initialEntries={['/person/abraham-lincoln-1809']}
      />
    );

    // Wait for lazy PersonPage chunk to resolve and confirm we are on Abraham Lincoln's profile page
    const heading = await waitForSelector<HTMLHeadingElement>(container, 'h1');
    expect(heading.textContent).toContain('Abraham Lincoln');

    // Footer links to /books
    const footerLink = await waitForSelector<HTMLAnchorElement>(container, 'footer a[href="/books"]');
    expect(footerLink.textContent).toBe('Family Book');

    // ExplorerTopBar shows "More archive sections" for anonymous static visitors and contains Family Book
    const moreBtn = await waitForSelector<HTMLButtonElement>(
      container,
      'button[aria-label="More archive sections"]'
    );

    await act(async () => {
      moreBtn.click();
    });

    const navBookLink = await waitForSelector<HTMLAnchorElement>(
      container,
      '[aria-label="More archive sections"] a[href="/books"]'
    );
    expect(navBookLink.textContent).toContain('Family Book');

    // Clicking Family Book in the top bar navigates to /books and exposes Portrait PDF, Landscape PDF, and EPUB 3.0 downloads
    await act(async () => {
      navBookLink.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, button: 0 }));
      await new Promise((resolve) => setTimeout(resolve, 25));
    });

    const bookPageHeading = await waitForSelector<HTMLHeadingElement>(
      container,
      '[data-testid="member-book-download-page"] h1'
    );
    expect(bookPageHeading.textContent).toBe('Family Book');

    const portraitInterior = await waitForSelector<HTMLAnchorElement>(
      container,
      '[data-testid="member-book-download-interior"]'
    );
    expect(portraitInterior.getAttribute('href')).toBe('/kinloom/books/portrait-interior.pdf');
    expect(container.querySelector('[data-testid="member-book-compile-btn"]')).toBeNull();

    // Switch to Landscape Monograph PDF and verify URL
    const landscapeRadio = await waitForSelector<HTMLButtonElement>(
      container,
      '[data-testid="member-book-format-landscape-pdf"]'
    );
    await act(async () => {
      landscapeRadio.click();
    });
    expect(
      container.querySelector('[data-testid="member-book-download-interior"]')?.getAttribute('href')
    ).toBe('/kinloom/books/interior.pdf');

    // Switch to Kindle EPUB 3.0 and verify URL
    const epubRadio = await waitForSelector<HTMLButtonElement>(
      container,
      '[data-testid="member-book-format-epub"]'
    );
    await act(async () => {
      epubRadio.click();
    });
    expect(container.querySelector('[data-testid="member-book-download-epub"]')?.getAttribute('href')).toBe(
      '/kinloom/books/family-book.epub'
    );
  });

  it('respects explicit navMinRole override and surfaces IndexBookWidget when prebuilt Typst manifest exists without legacy pdf_available', async () => {
    const { siteConfig, bundle } = buildStaticLincolnFixture();
    const restrictedPlugin = createBookPublishingPlugin({
      navMinRole: 'viewer',
      client: createStaticBookPublishingClient({
        baseUrl: '/kinloom/',
        fetchImpl: vi.fn(async () => new Response('Not Found', { status: 404 })),
      }),
    });

    const restrictedContainer = await mount(
      <KinloomApp
        siteConfig={siteConfig}
        initialBundle={bundle}
        plugins={[restrictedPlugin]}
        initialEntries={['/']}
      />
    );
    expect(restrictedContainer.querySelector('button[aria-label="More archive sections"]')).toBeNull();

    await act(async () => {
      activeRoot?.unmount();
    });
    activeContainer?.remove();
    activeRoot = null;
    activeContainer = null;

    // Prebuilt Typst manifest client with legacy getMemberStatus returning pdf_available=false still renders IndexBookWidget
    const prebuiltClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => {
        throw new Error('unused');
      }),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getPrebuiltManifest: vi.fn(async () => ({
        isUpToDate: true,
        currentContentHash: 'sha256:abc123',
        publishedContentHash: 'sha256:abc123',
        lastBuildAt: '2026-12-09T12:00:00.000Z',
        lastBuildStatus: 'succeeded' as const,
        manifest: {
          contentHash: 'sha256:abc123',
          engineVersion: '1.0.0',
          irSchemaVersion: '1.0.0',
          publishedAt: '2026-12-09T12:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions' as const,
          totalPeople: 53,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf' as const,
              kind: 'interior' as const,
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Lincoln & Todd Historical Archive',
              filename: 'book-portrait-v1.pdf',
              contentType: 'application/pdf',
              byteLength: 1_540_000,
              pageCount: 42,
              sha256: 'sha256:def456',
              r2Key: 'books/abc123/book-portrait-v1.pdf',
              downloadUrl: '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior',
            },
          ],
        },
      })),
      getMemberStatus: vi.fn(async () => ({
        plugin_id: 'kinloom-book-publishing',
        pdf_available: false,
        epub_available: true,
        branches: [],
        readiness: null,
        content_changed: false,
        cached_render: null,
      })),
    };

    const widgetContainer = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={prebuiltClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const widget = await waitForSelector<HTMLElement>(widgetContainer, '[data-testid="index-book-widget"]');
    expect(widget.textContent).toContain('~42 pages');
    expect(
      widgetContainer.querySelector('[data-testid="index-book-widget-link"]')?.getAttribute('href')
    ).toBe('/books');
  });
});

/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { type ArchiveDataSource, compileArchive, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BookPublishingClient,
  createHttpBookPublishingClient,
  createStaticBookPublishingClient,
} from '../../adapters/bookPublishingClient.js';
import { ArchiveDataProvider } from '../../context/ArchiveDataContext.js';
import { ArchiveUiProvider } from '../../context/ArchiveUiContext.js';
import { KinloomApp } from '../../KinloomApp.js';
import { parseUiBookPrebuiltResponse, type UiBookPrebuiltResponse } from '../../lib/bookBackendModel.js';
import {
  parseUiBookMemberStatusResponse,
  type UiBookCachedRender,
  type UiBookCompileProgress,
  type UiBookCompileResponse,
  type UiBookMemberStatusResponse,
} from '../../lib/bookPublishingModel.js';
import { createBookPublishingPlugin } from '../bookPublishingPlugin.js';
import { BookDownloadPage } from './BookDownloadPage.js';
import { BookPublishingProvider } from './BookPublishingContext.js';
import { IndexBookWidget } from './IndexBookWidget.js';
import { PrebuiltBookEditionsSection } from './PrebuiltBookEditionsSection.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makeMockCompiledResponse(overrides?: Partial<UiBookCompileResponse>): UiBookCompileResponse {
  return {
    cached: false,
    content_hash: 'abc123',
    compiled_at: '2026-12-06T00:00:00.000Z',
    renderer: 'deterministic-pdf',
    report: {
      title: 'Family Archive',
      subtitle: '',
      edition: 'public',
      colophonNotice: 'Printed from Kinloom archival records.',
      counts: {
        includedPeople: 53,
        excludedLivingPeople: 1,
        includedMedia: 29,
        excludedLivingMedia: 0,
        rawContentPages: 104,
        paddingPages: 2,
        finalPageCount: 106,
      },
      coverDimensions: {
        totalWidthIn: 22.5,
        totalHeightIn: 8.75,
        spineWidthIn: 0.5,
        allowSpineText: true,
        providerSku: '1100X0850.FC.PRE.CW.080CW444.GXX',
      },
      warnings: [],
    },
    artifacts: {
      interior_pdf_url: '/api/plugins/book-publishing/artifacts/tok_interior',
      cover_pdf_url: '/api/plugins/book-publishing/artifacts/tok_cover',
      interior_bytes: 204800,
      cover_bytes: 51200,
      expires_at: '2026-12-06T02:00:00.000Z',
    },
    ...overrides,
  };
}

function makeMockMemberStatus(overrides?: Partial<UiBookMemberStatusResponse>): UiBookMemberStatusResponse {
  return {
    plugin_id: 'kinloom-book-publishing',
    pdf_available: true,
    branches: [
      { id: 'lincoln', label: 'Lincoln Line (1622–1985)' },
      { id: 'todd', label: 'Todd Line' },
    ],
    readiness: {
      included_people: 53,
      excluded_living_people: 1,
      included_media: 29,
      excluded_living_media: 0,
      estimated_pages: 106,
    },
    content_changed: true,
    cached_render: null,
    ...overrides,
  };
}

function makeMockClient(overrides?: Partial<BookPublishingClient>): BookPublishingClient {
  return {
    getStatus: vi.fn(async () => null),
    compileBook: vi.fn(async () => makeMockCompiledResponse()),
    estimateCost: vi.fn(async () => {
      throw new Error('not used');
    }),
    submitPrintJob: vi.fn(async () => {
      throw new Error('not used');
    }),
    getJobStatus: vi.fn(async () => {
      throw new Error('not used');
    }),
    getMemberStatus: vi.fn(async () => makeMockMemberStatus()),
    compileMemberBook: vi.fn(async () => makeMockCompiledResponse()),
    ...overrides,
  };
}

let activeContainer: HTMLDivElement | null = null;
let activeRoot: Root | null = null;

async function waitForSelector<T extends Element>(
  container: HTMLElement,
  selector: string,
  timeoutMs = 3000
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = container.querySelector<T>(selector);
    if (found) {
      return found;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  const finalFound = container.querySelector<T>(selector);
  if (finalFound) {
    return finalFound;
  }
  throw new Error(`Timed out waiting for selector "${selector}"`);
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (!predicate() && Date.now() < deadline) {
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
}

async function mount(node: React.ReactNode): Promise<HTMLDivElement> {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  activeContainer = container;
  activeRoot = root;
  await act(async () => {
    root.render(node);
  });
  await act(async () => {
    await Promise.resolve();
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

describe('BookDownloadPage and IndexBookWidget (member PDF book download)', () => {
  it('lets a non-admin member select a branch, compile a PDF book, and download interior & cover PDFs', async () => {
    const compileMemberBook = vi.fn(async () => makeMockCompiledResponse());
    const client = makeMockClient({ compileMemberBook });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('53');
    expect(container.textContent).toContain('106');
    expect(container.textContent).toContain('1 living redacted');

    const select = container.querySelector('select') as HTMLSelectElement;
    await act(async () => {
      select.value = 'lincoln';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });

    expect(compileMemberBook).toHaveBeenCalledWith(
      { format: 'portrait-pdf', branchId: 'lincoln' },
      expect.objectContaining({ onProgress: expect.any(Function) })
    );
    const interiorLink = container.querySelector('[data-testid="member-book-download-interior"]');
    const coverLink = container.querySelector('[data-testid="member-book-download-cover"]');
    expect(interiorLink?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_interior');
    expect(coverLink?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_cover');
  });

  it('shows immediate download links when a cached public PDF render already exists', async () => {
    const compiled = makeMockCompiledResponse();
    const client = makeMockClient({
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          content_changed: false,
          cached_render: {
            content_hash: 'abc123',
            compiled_at: '2026-12-06T00:00:00.000Z',
            renderer: 'deterministic-pdf',
            up_to_date: true,
            spec: {
              title: 'Family Archive',
              subtitle: '',
              dedication: '',
              trimPreset: 'us-letter-landscape',
              binding: 'hardcover-casewrap-glossy',
              paperStock: '80lb-coated-white-color',
              edition: 'public',
              includeLiving: false,
              allowLivingPortraits: false,
              branchId: '',
              rootPersonId: '',
              proofMarks: false,
            },
            report: compiled.report,
            artifacts: compiled.artifacts,
          },
        })
      ),
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    expect(container.querySelector('[data-testid="member-book-download-interior"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="member-book-compile-btn"]')?.textContent).toBe(
      'Refresh Download Links'
    );
  });

  it('shows a calm notice when PDF rendering is not enabled by the admin', async () => {
    const client = makeMockClient({
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ pdf_available: false })),
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toMatch(/Family Book editions are not available on this archive yet/i);
  });

  it('surfaces compile errors cleanly', async () => {
    const client = makeMockClient({
      compileMemberBook: vi.fn(async () => {
        throw new Error('Renderer timed out');
      }),
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });
    expect(container.textContent).toContain('Renderer timed out');
  });

  it('renders IndexBookWidget only when PDF book generation is available', async () => {
    const client = makeMockClient();
    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const link = container.querySelector('[data-testid="index-book-widget-link"]');
    expect(link?.getAttribute('href')).toBe('/books');
    expect(link?.textContent).toContain('Open Family Book');
    expect(container.textContent).toContain('Portrait PDF');
    expect(container.textContent).toContain('Landscape Monograph');
    expect(container.textContent).not.toContain('Family Book (PDF)');
  });

  it('parses valid and rejects malformed member book status payloads', () => {
    const parsed = parseUiBookMemberStatusResponse({
      plugin_id: 'kinloom-book-publishing',
      pdf_available: true,
      branches: [{ id: 'lincoln', label: 'Lincoln Line' }],
      readiness: {
        included_people: 10,
        excluded_living_people: 2,
        included_media: 5,
        excluded_living_media: 1,
        estimated_pages: 48,
      },
      content_changed: false,
      cached_render: null,
    });
    expect(parsed.pdf_available).toBe(true);
    expect(parsed.readiness?.estimated_pages).toBe(48);
    expect(() => parseUiBookMemberStatusResponse({})).toThrow(/Malformed member book status/);
  });

  it('serves immediate PDF downloads without rebuild controls for read-only static archives', async () => {
    const compiled = makeMockCompiledResponse({
      artifacts: {
        interior_pdf_url: 'books/interior.pdf',
        cover_pdf_url: 'books/cover.pdf',
        interior_bytes: 2097152,
        cover_bytes: 65536,
        expires_at: '2099-12-31T23:59:59.000Z',
      },
    });
    const manifestPayload = makeMockMemberStatus({
      content_changed: false,
      cached_render: {
        content_hash: 'demo-0.2.0',
        compiled_at: '2026-11-24T00:00:00.000Z',
        renderer: 'playwright-chromium',
        up_to_date: true,
        spec: {
          title: 'Abraham Lincoln Family Archive',
          subtitle: '',
          dedication: '',
          trimPreset: 'us-letter-landscape',
          binding: 'hardcover-casewrap-glossy',
          paperStock: '80lb-coated-white-color',
          edition: 'public',
          includeLiving: false,
          allowLivingPortraits: false,
          branchId: '',
          rootPersonId: '',
          proofMarks: false,
        },
        report: compiled.report,
        artifacts: compiled.artifacts,
      },
    });

    const staticClient = createStaticBookPublishingClient({
      baseUrl: '/kinloom/',
      fetchImpl: vi.fn(
        async () =>
          new Response(JSON.stringify(manifestPayload), {
            status: 200,
            headers: { 'content-type': 'application/json' },
          })
      ),
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={staticClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const interiorLink = container.querySelector('[data-testid="member-book-download-interior"]');
    const coverLink = container.querySelector('[data-testid="member-book-download-cover"]');
    expect(interiorLink?.getAttribute('href')).toBe('/kinloom/books/interior.pdf');
    expect(coverLink?.getAttribute('href')).toBe('/kinloom/books/cover.pdf');
    expect(container.querySelector('[data-testid="member-book-compile-btn"]')).toBeNull();
    expect(container.querySelector('select')).toBeNull();

    const missingClient = createStaticBookPublishingClient({
      baseUrl: '/kinloom/',
      fetchImpl: vi.fn(
        async () =>
          new Response('<!doctype html><html></html>', {
            status: 200,
            headers: { 'content-type': 'text/html' },
          })
      ),
    });
    expect(await missingClient.getMemberStatus?.()).toBeNull();
  });

  it('lets a member switch between Portrait PDF, Landscape PDF, and Kindle EPUB 3.0 and download each', async () => {
    const compileMemberBook = vi.fn(async (input?: { format?: string; branchId?: string }) => {
      if (input?.format === 'epub') {
        return {
          ...makeMockCompiledResponse(),
          format: 'epub' as const,
          renderer: 'kinloom-epub3',
          artifacts: {
            interior_pdf_url: '',
            cover_pdf_url: '',
            interior_bytes: 0,
            cover_bytes: 0,
            epub_url: '/api/plugins/book-publishing/artifacts/tok_epub',
            epub_bytes: 280_000,
            expires_at: '2026-12-08T00:00:00.000Z',
          },
        };
      }
      return {
        ...makeMockCompiledResponse(),
        format: (input?.format ?? 'portrait-pdf') as 'portrait-pdf' | 'landscape-pdf',
      };
    });
    const client = makeMockClient({
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ epub_available: true })),
      compileMemberBook,
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const epubRadio = container.querySelector('[data-testid="member-book-format-epub"]') as HTMLButtonElement;
    expect(epubRadio).toBeTruthy();
    await act(async () => {
      epubRadio.click();
    });

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    expect(compileBtn.textContent).toBe('Generate Kindle EPUB');
    await act(async () => {
      compileBtn.click();
    });

    expect(compileMemberBook).toHaveBeenCalledWith(
      { format: 'epub' },
      expect.objectContaining({ onProgress: expect.any(Function) })
    );
    const epubLink = container.querySelector('[data-testid="member-book-download-epub"]');
    expect(epubLink?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_epub');
    expect(epubLink?.textContent).toContain('Download Kindle EPUB');
  });

  it('auto-selects Kindle EPUB when PDF is unavailable, handles cached_renders_by_format switching, and renders load/compile error fallbacks', async () => {
    const baseSpec = {
      title: 'Alder Chronicle',
      subtitle: '',
      dedication: '',
      trimPreset: 'quarto-8.5x11' as const,
      binding: 'hardcover-casewrap-glossy' as const,
      paperStock: '80lb-coated-white-color' as const,
      edition: 'public' as const,
      includeLiving: false,
      allowLivingPortraits: false,
      branchId: '',
      rootPersonId: '',
      proofMarks: false,
    };
    const epubCached: UiBookCachedRender = {
      content_hash: 'h-epub',
      compiled_at: '2026-12-07T00:00:00.000Z',
      renderer: 'kinloom-epub3',
      up_to_date: true,
      spec: baseSpec,
      report: makeMockCompiledResponse().report,
      artifacts: {
        interior_pdf_url: '',
        cover_pdf_url: '',
        interior_bytes: 0,
        cover_bytes: 0,
        epub_url: '/api/plugins/book-publishing/artifacts/tok_epub_only',
        expires_at: '2026-12-08T00:00:00.000Z',
      },
    };
    const portraitCached: UiBookCachedRender = {
      content_hash: 'h-portrait',
      compiled_at: '2026-12-07T00:00:00.000Z',
      renderer: 'deterministic-pdf',
      format: 'portrait-pdf',
      up_to_date: true,
      spec: baseSpec,
      report: {
        ...makeMockCompiledResponse().report,
        counts: { ...makeMockCompiledResponse().report.counts, finalPageCount: 0 },
      },
      artifacts: makeMockCompiledResponse().artifacts,
    };

    // 1. EPUB-only mode when PDF is disabled
    const epubOnlyClient = makeMockClient({
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          pdf_available: false,
          epub_available: true,
          cached_render: epubCached,
        })
      ),
    });
    const epubOnlyEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={epubOnlyClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(epubOnlyEl.querySelector('[data-testid="member-book-download-epub"]')?.getAttribute('href')).toBe(
      '/api/plugins/book-publishing/artifacts/tok_epub_only'
    );
    expect(epubOnlyEl.querySelector('[data-testid="member-book-compile-btn"]')?.textContent).toBe(
      'Rebuild Kindle EPUB'
    );
    expect(epubOnlyEl.textContent).toContain('Download the EPUB e-book edition of');

    // 2. Read-only static multi-format cached_renders_by_format switching (portrait-pdf + epub)
    const staticMultiClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          pdf_available: true,
          epub_available: true,
          readiness: null,
          cached_render: null,
          cached_renders_by_format: {
            'portrait-pdf': portraitCached,
            epub: { ...epubCached, format: 'epub', artifacts: { ...epubCached.artifacts, epub_bytes: 2048 } },
          },
        })
      ),
    };
    const multiEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={staticMultiClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(multiEl.querySelector('[data-testid="member-book-download-interior"]')).toBeTruthy();
    expect(multiEl.querySelector('[data-testid="member-book-format-landscape-pdf"]')).toBeNull();
    const epubBtn = multiEl.querySelector('[data-testid="member-book-format-epub"]') as HTMLButtonElement;
    await act(async () => {
      epubBtn.click();
    });
    expect(multiEl.querySelector('[data-testid="member-book-download-epub"]')?.textContent).toContain('2 KB');

    // 3. Cached portrait render inferred from quarto-8.5x11 trimPreset when format omitted
    const { format: _omittedFormat, ...portraitWithoutFormat } = portraitCached;
    const quartoCachedClient = makeMockClient({
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          cached_render: portraitWithoutFormat,
        })
      ),
    });
    const quartoEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={quartoCachedClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(quartoEl.querySelector('[data-testid="member-book-compile-btn"]')?.textContent).toBe(
      'Rebuild Portrait PDF'
    );

    // 4. getMemberStatus Error and non-Error rejection show alert banners; non-Error compile rejection shows fallback
    const loadErrClient = makeMockClient({
      getMemberStatus: vi.fn(async () => {
        throw new Error('Status service down');
      }),
    });
    const loadErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={loadErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(loadErrEl.querySelector('[role="alert"]')?.textContent).toContain('Status service down');

    const loadStringErrClient = makeMockClient({
      getMemberStatus: vi.fn(async () => {
        throw 'string-failure';
      }),
    });
    const loadStringErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={loadStringErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(loadStringErrEl.querySelector('[role="alert"]')?.textContent).toContain(
      'Unable to check book availability.'
    );

    const compileStringErrClient = makeMockClient({
      compileMemberBook: vi.fn(async () => {
        throw 'non-error-compile-failure';
      }),
    });
    const compileStringErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={compileStringErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      (
        compileStringErrEl.querySelector('[data-testid="member-book-compile-btn"]') as HTMLButtonElement
      ).click();
    });
    expect(compileStringErrEl.querySelector('[role="alert"]')?.textContent).toContain(
      'Could not generate the family book.'
    );

    // 5. Client without getMemberStatus renders calm not-enabled notice
    const noMemberApiClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
    };
    const noApiEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={noMemberApiClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(noApiEl.textContent).toMatch(/Family Book editions are not available on this archive yet/i);
  });

  it('handles IndexBookWidget session gating, missing readiness, and error fallbacks', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Chronicle', familyName: 'Alder', gedcomSourceName: 'ALDER_DEMO' },
      branches: [],
    });

    // 1. Client without getMemberStatus renders null
    const noApiClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
    };
    const noApiEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={noApiClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(noApiEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();

    // 2. Rejected getMemberStatus renders null
    const errClient = makeMockClient({
      getMemberStatus: vi.fn(async () => {
        throw new Error('offline');
      }),
    });
    const errEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={errClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(errEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();

    // 3. Available PDF with null readiness renders subtitle without page count
    const noReadinessClient = makeMockClient({
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ readiness: null })),
    });
    const noReadinessEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={noReadinessClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(noReadinessEl.querySelector('[data-testid="index-book-widget"]')?.textContent).toContain(
      'Read in your browser or download Portrait PDF and Landscape Monograph (living relatives redacted).'
    );

    const { bundle: emptyBundle } = compileArchive({
      people: [],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      version: '0.1.0-test',
      generatedAt: '2026-12-07T00:00:00.000Z',
      referenceYear: 2026,
    });

    // 4. Anonymous session without canReadArchive skips getMemberStatus and renders null
    const getMemberStatusAnon = vi.fn(async () => makeMockMemberStatus());
    const anonEl = await mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          initialBundle={emptyBundle}
          dataSource={{
            loadArchive: vi.fn(async () => ({ bundle: emptyBundle, etag: null, notModified: false })),
            loadReadings: vi.fn(async () => null),
            getSession: vi.fn(async () => ({
              session: {
                authenticated: false,
                principal_kind: 'anonymous' as const,
                role: 'viewer' as const,
              },
              capabilities: {
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: false,
                hasMcp: false,
              },
            })),
          }}
          session={{
            authenticated: false,
            principal_kind: 'anonymous',
            role: 'viewer',
          }}
          capabilities={{ canReadArchive: false }}
        >
          <BookPublishingProvider client={makeMockClient({ getMemberStatus: getMemberStatusAnon })}>
            <IndexBookWidget />
          </BookPublishingProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
    expect(anonEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();
    expect(getMemberStatusAnon).not.toHaveBeenCalled();

    // 5. Authenticated session loads member status and renders widget
    const authEl = await mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          initialBundle={emptyBundle}
          dataSource={{
            loadArchive: vi.fn(async () => ({ bundle: emptyBundle, etag: null, notModified: false })),
            loadReadings: vi.fn(async () => null),
            getSession: vi.fn(async () => ({
              session: {
                authenticated: true,
                principal_kind: 'user' as const,
                email: 'alex@example.com',
                display_name: 'Alex Garcia',
                role: 'viewer' as const,
              },
              capabilities: {
                canEdit: false,
                canUploadMedia: false,
                hasRevisionHistory: false,
                hasTalk: false,
                canManageSite: false,
                canReadArchive: true,
                hasMcp: false,
              },
            })),
          }}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'alex@example.com',
            displayName: 'Alex Garcia',
            role: 'viewer',
          }}
          capabilities={{ canReadArchive: true }}
        >
          <BookPublishingProvider client={makeMockClient()}>
            <IndexBookWidget />
          </BookPublishingProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
    expect(authEl.querySelector('[data-testid="index-book-widget-link"]')?.getAttribute('href')).toBe(
      '/books'
    );
  });

  it('renders live stage progress, percentage, and progressbar while compiling', async () => {
    let resolveCompile: ((res: ReturnType<typeof makeMockCompiledResponse>) => void) | null = null;
    let emitProgress: ((p: { stage: string; percent: number; message: string }) => void) | undefined;
    const compileMemberBook = vi.fn(
      (
        _input?: { format?: string; branchId?: string },
        opts?: { onProgress?: (p: { stage: string; percent: number; message: string }) => void }
      ) => {
        emitProgress = opts?.onProgress;
        return new Promise<ReturnType<typeof makeMockCompiledResponse>>((resolve) => {
          resolveCompile = resolve;
        });
      }
    );
    const client = makeMockClient({ compileMemberBook });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });

    const progressPanel = container.querySelector('[data-testid="member-book-progress"]');
    expect(progressPanel).toBeTruthy();
    expect(progressPanel?.textContent).toContain('Preparing your book…');
    expect(progressPanel?.textContent).toContain('Checking archive');
    expect(progressPanel?.textContent).not.toContain('Cache');
    expect(progressPanel?.textContent).not.toMatch(/compilation/i);

    await act(async () => {
      emitProgress?.({
        stage: 'rendering_interior',
        percent: 62,
        message: 'Rendering 120-page Portrait Print PDF interior…',
      });
    });

    expect(progressPanel?.textContent).toContain('Rendering 120-page Portrait Print PDF interior…');
    expect(progressPanel?.textContent).toContain('62%');
    expect(container.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow')).toBe('62');

    await act(async () => {
      resolveCompile?.(makeMockCompiledResponse());
    });

    expect(container.querySelector('[data-testid="member-book-progress"]')).toBeNull();
    expect(container.querySelector('[data-testid="member-book-download-interior"]')).toBeTruthy();
  });

  it('displays the preparing_media ("Photos & scans") step in EPUB progress panel during on-demand compilation', async () => {
    let emitProgress: ((progress: UiBookCompileProgress) => void) | undefined;
    let resolveCompile: ((res: UiBookCompileResponse) => void) | undefined;

    const compileMemberBook = vi.fn(
      (
        _input?: { format?: string },
        options?: { onProgress?: (progress: UiBookCompileProgress) => void }
      ) => {
        emitProgress = options?.onProgress;
        return new Promise<UiBookCompileResponse>((resolve) => {
          resolveCompile = resolve;
        });
      }
    );

    const client = makeMockClient({
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ epub_available: true })),
      compileMemberBook,
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const epubRadio = container.querySelector('[data-testid="member-book-format-epub"]') as HTMLButtonElement;
    await act(async () => {
      epubRadio.click();
    });

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });

    const progressPanel = container.querySelector('[data-testid="member-book-progress"]');
    expect(progressPanel).toBeTruthy();
    expect(progressPanel?.textContent).toContain('Checking archive');
    expect(progressPanel?.textContent).toContain('Photos & scans');
    expect(progressPanel?.textContent).toContain('Building EPUB');
    expect(progressPanel?.textContent).toContain('Finalizing');

    await act(async () => {
      emitProgress?.({
        stage: 'preparing_media',
        percent: 24,
        message: 'Preparing archival photos & portraits (2 of 4)…',
        completed: 2,
        total: 4,
      });
    });

    expect(progressPanel?.textContent).toContain('Preparing archival photos & portraits (2 of 4)…');
    expect(progressPanel?.textContent).toContain('● Photos & scans');
    expect(progressPanel?.textContent).toContain('✓ Checking archive');

    await act(async () => {
      resolveCompile?.({
        ...makeMockCompiledResponse(),
        format: 'epub',
        renderer: 'kinloom-epub3-ir-v2',
        artifacts: {
          interior_pdf_url: '',
          cover_pdf_url: '',
          interior_bytes: 0,
          cover_bytes: 0,
          epub_url: '/api/plugins/book-publishing/artifacts/tok_epub_ir',
          epub_bytes: 180_000,
          expires_at: '2026-12-08T00:00:00.000Z',
        },
      });
    });

    expect(container.querySelector('[data-testid="member-book-progress"]')).toBeNull();
    expect(container.querySelector('[data-testid="member-book-download-epub"]')).toBeTruthy();
  });

  it('renders a multi-volume print set roster for large PDFs, generates volumes sequentially, and collapses to single e-book on EPUB', async () => {
    const compileMemberBook = vi.fn(async (input?: { format?: string; volumeNumber?: number }) => {
      const vol = input?.volumeNumber ?? 1;
      const base = makeMockCompiledResponse();
      return {
        ...base,
        volume_number: vol,
        total_volumes: 2,
        volume_title: vol === 1 ? 'Volume I of II' : 'Volume II of II',
        artifacts: {
          ...base.artifacts,
          interior_pdf_url: `/api/plugins/book-publishing/artifacts/vol-${vol}-int`,
          cover_pdf_url: `/api/plugins/book-publishing/artifacts/vol-${vol}-cov`,
        },
      };
    });

    const client = makeMockClient({
      getMemberStatus: vi.fn(async () => ({
        plugin_id: 'book-publishing',
        pdf_available: true,
        epub_available: true,
        branches: [],
        readiness: {
          included_people: 62,
          excluded_living_people: 14,
          included_media: 200,
          excluded_living_media: 0,
          estimated_pages: 380,
        },
        volume_plan: {
          is_multi_volume: true,
          total_volumes: 2,
          total_people_count: 62,
          total_estimated_pages: 380,
          max_volume_pages: 240,
          volumes: [
            {
              volume_number: 1,
              total_volumes: 2,
              roman_numeral: 'I',
              volume_key: 'vol-1',
              title: 'Volume I of II',
              subtitle: 'Garland Line (Part 1 of 2) · 1525–1784',
              people_count: 31,
              cited_sources_count: 250,
              media_count: 100,
              estimated_pages: 192,
              segments: [],
            },
            {
              volume_number: 2,
              total_volumes: 2,
              roman_numeral: 'II',
              volume_key: 'vol-2',
              title: 'Volume II of II',
              subtitle: 'Garland Line (Part 2 of 2) · 1811–1926',
              people_count: 31,
              cited_sources_count: 240,
              media_count: 100,
              estimated_pages: 188,
              segments: [],
            },
          ],
        },
      })),
      compileMemberBook,
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const roster = container.querySelector('[data-testid="member-book-volume-roster"]');
    expect(roster).toBeTruthy();
    expect(roster?.textContent).toContain('2-Volume Print Set');
    expect(roster?.textContent).toContain('Volume I of II');
    expect(roster?.textContent).toContain('Volume II of II');
    expect(container.querySelector('[data-testid="member-book-format-portrait-pdf"]')?.textContent).toContain(
      '2 volumes'
    );
    expect(container.querySelector('[data-testid="member-book-format-epub"]')?.textContent).toContain(
      'Single e-book'
    );

    const batchBtn = container.querySelector(
      '[data-testid="member-book-compile-all-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      batchBtn.click();
    });

    expect(compileMemberBook).toHaveBeenCalledTimes(2);
    expect(compileMemberBook).toHaveBeenNthCalledWith(
      1,
      { format: 'portrait-pdf', volumeNumber: 1 },
      { onProgress: expect.any(Function) }
    );
    expect(compileMemberBook).toHaveBeenNthCalledWith(
      2,
      { format: 'portrait-pdf', volumeNumber: 2 },
      { onProgress: expect.any(Function) }
    );
    expect(container.querySelector('[data-testid="member-book-volume-1-download-interior"]')).toBeTruthy();
    expect(container.querySelector('[data-testid="member-book-volume-2-download-interior"]')).toBeTruthy();

    // Switching to EPUB collapses the volume roster to a single e-book button
    const epubRadio = container.querySelector('[data-testid="member-book-format-epub"]') as HTMLButtonElement;
    await act(async () => {
      epubRadio.click();
    });
    expect(container.querySelector('[data-testid="member-book-volume-roster"]')).toBeNull();
    expect(container.querySelector('[data-testid="member-book-compile-btn"]')?.textContent).toContain(
      'Kindle EPUB'
    );
  });

  it('shows an actionable Switch to Kindle EPUB recovery CTA when PDF compilation fails', async () => {
    const client = makeMockClient({
      compileMemberBook: vi.fn(async () => {
        throw new Error('PDF rendering timed out.');
      }),
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const compileBtn = container.querySelector(
      '[data-testid="member-book-compile-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      compileBtn.click();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('PDF rendering timed out.');
    const switchBtn = Array.from(alert?.querySelectorAll('button') ?? []).find((b) =>
      b.textContent?.includes('Switch to Kindle EPUB 3.0')
    );
    expect(switchBtn).toBeTruthy();

    await act(async () => {
      switchBtn?.click();
    });

    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="member-book-format-epub"]')?.getAttribute('aria-checked')
    ).toBe('true');
  });

  it('requests fast ?lite=1 status in IndexBookWidget, supports showIndexWidget=false, and places indexWidgets below the People directory', async () => {
    const requestedUrls: string[] = [];
    const httpClient = createHttpBookPublishingClient({
      apiBaseUrl: 'https://archive.example',
      fetchImpl: (async (input: RequestInfo | URL) => {
        requestedUrls.push(String(input));
        return new Response(JSON.stringify(makeMockMemberStatus()), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        });
      }) as typeof fetch,
    });
    await httpClient.getMemberStatus?.({ lite: true });
    expect(requestedUrls).toEqual([
      'https://archive.example/api/plugins/book-publishing/member/status?lite=1',
    ]);

    const noWidgetPlugin = createBookPublishingPlugin({ client: httpClient, showIndexWidget: false });
    expect(noWidgetPlugin.slots?.indexWidgets).toBeUndefined();
    expect(noWidgetPlugin.slots?.footer).toBeDefined();

    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_TEST' },
      branches: [],
    });
    const { bundle } = compileArchive({
      people: [
        {
          id: 'p_john_1584',
          slug: 'john-alder-1584',
          gedcom_xref: '@I1@',
          full_name: 'John Alder',
          given_name: 'John',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'alder',
          birth_edtf: '1584',
          death_edtf: '1640',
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
      version: '0.133.0',
      generatedAt: '2026-12-08T00:00:00.000Z',
      referenceYear: 2026,
    });

    const getMemberStatus = vi.fn(async () => makeMockMemberStatus());
    const appContainer = await mount(
      <KinloomApp
        siteConfig={siteConfig}
        initialBundle={bundle}
        initialEntries={['/']}
        plugins={[createBookPublishingPlugin({ client: makeMockClient({ getMemberStatus }) })]}
      />
    );

    const directoryGroup = await waitForSelector(appContainer, 'details[data-directory-group]');
    const widgetSlot = await waitForSelector(appContainer, '[data-slot="indexWidgets"]');
    await waitForCondition(() => getMemberStatus.mock.calls.length > 0);

    expect(getMemberStatus).toHaveBeenCalledWith(expect.objectContaining({ lite: true }));
    expect(directoryGroup).toBeTruthy();
    expect(widgetSlot).toBeTruthy();
    act(() => {
      appContainer.querySelector<HTMLButtonElement>('.index-directory-toggle-all')?.click();
    });
    const personLink = appContainer.querySelector('a[href="/person/john-alder-1584"]');
    expect(personLink).toBeTruthy();
    // People directory card MUST precede indexWidgets in DOM order so secondary widgets never clutter above the fold
    expect((personLink!.compareDocumentPosition(widgetSlot!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(
      true
    );
  });

  it('names the specific failed volume in the error alert and silently refreshes stale volume plans on BOOK_TOO_LARGE', async () => {
    let statusCallCount = 0;
    const getMemberStatus = vi.fn(async () => {
      statusCallCount += 1;
      const totalVolumes = statusCallCount >= 2 ? 3 : 2;
      return {
        plugin_id: 'book-publishing',
        pdf_available: true,
        epub_available: true,
        branches: [],
        readiness: {
          included_people: 62,
          excluded_living_people: 14,
          included_media: 84,
          excluded_living_media: 0,
          estimated_pages: 330,
        },
        volume_plan: {
          is_multi_volume: true,
          total_volumes: totalVolumes,
          total_people_count: 62,
          total_estimated_pages: 330,
          max_volume_pages: 420,
          volumes: Array.from({ length: totalVolumes }, (_, idx) => ({
            volume_number: idx + 1,
            total_volumes: totalVolumes,
            roman_numeral: idx === 0 ? 'I' : idx === 1 ? 'II' : 'III',
            volume_key: `vol-${idx + 1}`,
            title: `Volume ${idx === 0 ? 'I' : idx === 1 ? 'II' : 'III'} of ${totalVolumes === 2 ? 'II' : 'III'}`,
            subtitle: '1525–1926 · Archival Set',
            people_count: 20,
            cited_sources_count: 80,
            media_count: 28,
            estimated_pages: 120,
            segments: [],
          })),
        },
      };
    });

    const compileMemberBook = vi.fn(async (input?: { volumeNumber?: number }) => {
      if (input?.volumeNumber === 2) {
        const err = Object.assign(
          new Error('Volume II of II exceeded the single-request PDF render limit while rendering.'),
          { code: 'BOOK_TOO_LARGE' }
        );
        throw err;
      }
      const base = makeMockCompiledResponse();
      return {
        ...base,
        volume_number: 1,
        total_volumes: 2,
        volume_title: 'Volume I of II',
      };
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={makeMockClient({ getMemberStatus, compileMemberBook })}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    expect(container.textContent).toContain('2-Volume Print Set');

    const batchBtn = container.querySelector(
      '[data-testid="member-book-compile-all-btn"]'
    ) as HTMLButtonElement;
    await act(async () => {
      batchBtn.click();
    });

    const alert = container.querySelector('[role="alert"]');
    expect(alert?.textContent).toContain('Could not generate Volume II of II (Portrait PDF)');
    // Silent background refresh updates the roster to the server's new 3-Volume Print Set
    expect(getMemberStatus).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('3-Volume Print Set');
  });

  it('renders SharePageButton in BookDownloadPage banner, opens CSP-safe iframe PDF reader modal, and enforces same-origin coverPreviewUrl', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Mercer Family Archive', familyName: 'Mercer', gedcomSourceName: 'MERCER_ARCHIVE' },
    });
    const { bundle: compiledBundle } = compileArchive({
      people: [
        {
          id: 'per_mercer_1',
          slug: 'arthur-mercer',
          full_name: 'Arthur Mercer',
          given_name: 'Arthur',
          surname: 'Mercer',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1842',
          death_edtf: '1918',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'mercer',
          has_primary_source: true,
          portrait_url: null,
          thumb_url: null,
        },
      ],
      places: [],
      sources: [],
      events: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'public',
      version: '0.1.0-test',
      generatedAt: '2026-12-10T00:00:00.000Z',
      referenceYear: 2026,
    });
    const prebuilt: UiBookPrebuiltResponse = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:a4f9c21234567890',
        publishedContentHash: 'sha256:a4f9c21234567890',
        isUpToDate: true,
        lastBuildAt: '2026-12-10T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:a4f9c21234567890',
          engineVersion: 'typst-0.15.1',
          irSchemaVersion: '1.0.0',
          edition: 'public',
          publishedAt: '2026-12-10T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 42,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Complete Family Chronicle',
              filename: 'mercer-portrait-interior.pdf',
              contentType: 'application/pdf',
              byteLength: 12_400_000,
              pageCount: 148,
              coverPreviewUrl: '/media/books/cover-preview.png',
              chapterSummaries: [
                { title: 'Origins in Yorkshire', startPage: 1 },
                { title: 'The Atlantic Crossing', startPage: 34 },
              ],
              sha256: 'sha256:1111',
              r2Key: 'books/a4f9c2/mercer-portrait-interior.pdf',
            },
            {
              artifactId: 'portrait-v1-cover',
              format: 'portrait-pdf',
              kind: 'cover',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Complete Family Chronicle',
              filename: 'mercer-portrait-cover.pdf',
              contentType: 'application/pdf',
              byteLength: 1_800_000,
              sha256: 'sha256:2222',
              r2Key: 'books/a4f9c2/mercer-portrait-cover.pdf',
            },
            {
              artifactId: 'epub-v1',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Complete Family Chronicle',
              filename: 'mercer-family-book.epub',
              contentType: 'application/epub+zip',
              byteLength: 4_200_000,
              sha256: 'sha256:3333',
              r2Key: 'books/a4f9c2/mercer-family-book.epub',
            },
          ],
        },
      },
      (id) => `/api/plugins/book-publishing/prebuilt/download/${id}`
    );

    const getMemberStatusSpy = vi.fn(async () => makeMockMemberStatus());
    const client = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => prebuilt),
      getMemberStatus: getMemberStatusSpy,
    });

    const container = await mount(
      <MemoryRouter initialEntries={['/books']}>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          initialBundle={compiledBundle}
          dataSource={{
            loadArchive: async () => ({ bundle: compiledBundle, etag: '"r1"', notModified: false }),
            loadReadings: async () => null,
          }}
        >
          <ArchiveUiProvider>
            <BookPublishingProvider client={client}>
              <BookDownloadPage />
            </BookPublishingProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    // Prebuilt manifest hit skips the fallback getMemberStatus API call completely
    expect(getMemberStatusSpy).not.toHaveBeenCalled();

    // SharePageButton in banner has Family Book aria-label
    const shareBtn = container.querySelector('[data-testid="share-page-btn"]') as HTMLButtonElement | null;
    expect(shareBtn).not.toBeNull();
    expect(shareBtn?.getAttribute('aria-label')).toBe('Share Family Book');

    // Cover image and collapsible chapter outline render on the prebuilt edition card
    const coverImg = container.querySelector('img[alt*="cover preview"]') as HTMLImageElement | null;
    expect(coverImg?.getAttribute('src')).toBe('/media/books/cover-preview.png');
    expect(container.textContent).toContain('1. Origins in Yorkshire (p. 1)');
    expect(container.textContent).toContain('2. The Atlantic Crossing (p. 34)');
    expect(container.textContent).toContain('148 pages');

    // Image error falls back to typographic archival cover card
    await act(async () => {
      coverImg?.dispatchEvent(new Event('error'));
    });
    expect(container.querySelector('[data-testid="member-prebuilt-cover-fallback"]')).not.toBeNull();
    expect(container.textContent).toContain('Archival Monograph');

    // Read in browser opens the lazy-loaded inline PDF modal with a CSP-safe same-origin <iframe>
    const readBtn = container.querySelector(
      '[data-testid="member-prebuilt-read-portrait-v1-interior"]'
    ) as HTMLButtonElement | null;
    expect(readBtn?.textContent).toBe('Read in browser');

    await act(async () => {
      readBtn?.click();
    });
    await vi.waitFor(async () => {
      await act(async () => {
        await Promise.resolve();
      });
      expect(container.querySelector('[data-testid="book-pdf-reader-modal"]')).not.toBeNull();
    });

    const modal = container.querySelector('[data-testid="book-pdf-reader-modal"]');
    expect(modal).not.toBeNull();
    expect(container.querySelector('object')).toBeNull();
    const pdfFrame = container.querySelector('[data-testid="book-pdf-reader-frame"]');
    expect(pdfFrame?.tagName).toBe('IFRAME');
    expect(pdfFrame?.getAttribute('src')).toBe(
      '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior'
    );
    expect(container.querySelector('[data-testid="book-pdf-reader-open-tab"]')?.getAttribute('href')).toBe(
      '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior'
    );
    expect(
      container.querySelector('[data-testid="book-pdf-reader-download"]')?.getAttribute('download')
    ).toBe('mercer-portrait-interior.pdf');

    // Closing the modal removes it from the DOM
    const closeBtn = container.querySelector(
      '[data-testid="book-pdf-reader-close"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      closeBtn?.click();
    });
    expect(container.querySelector('[data-testid="book-pdf-reader-modal"]')).toBeNull();
  });

  it('renders Read in browser and Preview Cover as direct new-tab links on Android Chrome (pdfViewerEnabled=false) without opening a dead-end modal', async () => {
    const origPdfDesc = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');
    Object.defineProperty(navigator, 'pdfViewerEnabled', {
      configurable: true,
      value: false,
    });
    try {
      const prebuilt = parseUiBookPrebuiltResponse(
        {
          edition: 'public',
          currentContentHash: 'sha256:abc123def456',
          publishedContentHash: 'sha256:abc123def456',
          isUpToDate: true,
          lastBuildAt: '2026-12-20T12:00:00Z',
          lastBuildStatus: 'succeeded',
          manifest: {
            version: 1,
            edition: 'public',
            contentHash: 'sha256:abc123def456',
            generatedAt: '2026-12-20T12:00:00Z',
            archiveTitle: 'Mercer Family Archive',
            artifacts: [
              {
                artifactId: 'portrait-v1-interior',
                format: 'portrait-pdf',
                kind: 'interior',
                volumeNumber: 1,
                totalVolumes: 1,
                volumeTitle: 'Complete Family Chronicle',
                filename: 'mercer-portrait-interior.pdf',
                contentType: 'application/pdf',
                byteLength: 420_000,
                pageCount: 148,
                sha256: 'sha256:1111',
                r2Key: 'books/a4f9c2/mercer-portrait-interior.pdf',
              },
              {
                artifactId: 'portrait-v1-cover',
                format: 'portrait-pdf',
                kind: 'cover',
                volumeNumber: 1,
                totalVolumes: 1,
                volumeTitle: 'Complete Family Chronicle',
                filename: 'mercer-portrait-cover.pdf',
                contentType: 'application/pdf',
                byteLength: 48_000,
                sha256: 'sha256:2222',
                r2Key: 'books/a4f9c2/mercer-portrait-cover.pdf',
              },
            ],
          },
        },
        (id) => `/api/plugins/book-publishing/prebuilt/download/${id}`
      );
      const client = makeMockClient({
        getPrebuiltManifest: vi.fn(async () => prebuilt),
      });

      const container = await mount(
        <MemoryRouter initialEntries={['/books']}>
          <BookPublishingProvider client={client}>
            <BookDownloadPage />
          </BookPublishingProvider>
        </MemoryRouter>
      );

      const readInterior = container.querySelector(
        '[data-testid="member-prebuilt-read-portrait-v1-interior"]'
      );
      expect(readInterior?.tagName).toBe('A');
      expect(readInterior?.getAttribute('href')).toBe(
        '/api/plugins/book-publishing/prebuilt/download/portrait-v1-interior'
      );
      expect(readInterior?.getAttribute('target')).toBe('_blank');
      expect(readInterior?.getAttribute('rel')).toBe('noopener noreferrer');

      const readCover = container.querySelector('[data-testid="member-prebuilt-read-portrait-v1-cover"]');
      expect(readCover?.tagName).toBe('A');
      expect(readCover?.getAttribute('href')).toBe(
        '/api/plugins/book-publishing/prebuilt/download/portrait-v1-cover'
      );
      expect(readCover?.getAttribute('target')).toBe('_blank');
      expect(container.querySelector('[data-testid="book-pdf-reader-modal"]')).toBeNull();
    } finally {
      if (origPdfDesc) {
        Object.defineProperty(navigator, 'pdfViewerEnabled', origPdfDesc);
      } else {
        Reflect.deleteProperty(navigator, 'pdfViewerEnabled');
      }
    }
  });

  it('displays Private Family Edition instead of living-redacted copy for private manifests and rejects external coverPreviewUrl values', async () => {
    const privatePrebuilt = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:priv123456',
        publishedContentHash: 'sha256:priv123456',
        isUpToDate: true,
        lastBuildAt: '2026-12-10T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:priv123456',
          engineVersion: 'typst-0.15.1',
          irSchemaVersion: '1.0.0',
          edition: 'private',
          publishedAt: '2026-12-10T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 42,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'priv-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Alder Family Chronicle',
              filename: 'alder-private.pdf',
              contentType: 'application/pdf',
              byteLength: 5_200_000,
              pageCount: 64,
              coverPreviewUrl: 'https://evil.example.com/tracker.png',
              sha256: 'sha256:aaaa',
              r2Key: 'books/priv123/alder-private.pdf',
            },
          ],
        },
      },
      (id) => `/books/${id}.pdf`
    );

    expect(privatePrebuilt.manifest?.edition).toBe('private');
    // External coverPreviewUrl is stripped at parse time
    expect(privatePrebuilt.manifest?.artifacts[0]?.coverPreviewUrl).toBeUndefined();

    // Protocol-relative //evil.example URLs are also rejected directly in PrebuiltBookEditionsSection
    const withProtocolRelative: UiBookPrebuiltResponse = {
      ...privatePrebuilt,
      manifest: privatePrebuilt.manifest
        ? {
            ...privatePrebuilt.manifest,
            artifacts: [
              {
                ...privatePrebuilt.manifest.artifacts[0]!,
                coverPreviewUrl: '//evil.example.com/tracker.png',
              },
            ],
          }
        : null,
    };

    const container = await mount(
      <PrebuiltBookEditionsSection prebuilt={withProtocolRelative} archiveTitle="Alder Archive" />
    );
    expect(container.querySelector('img')).toBeNull();
    expect(container.querySelector('[data-testid="member-prebuilt-cover-fallback"]')).not.toBeNull();
    expect(container.textContent).toContain('Private Family Edition');
    expect(container.textContent).not.toContain('Living relatives redacted');

    const privateWidgetClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => privatePrebuilt),
    });
    const widgetContainer = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={privateWidgetClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(widgetContainer.textContent).toContain('Private Family Edition');
    expect(widgetContainer.textContent).not.toContain('living relatives redacted');
  });

  it('renders typographic cover fallback when PrebuiltBookEditionsSection has no coverPreviewUrl', async () => {
    const prebuilt: UiBookPrebuiltResponse = {
      currentContentHash: 'sha256:abcdef123456',
      publishedContentHash: 'sha256:abcdef123456',
      isUpToDate: true,
      lastBuildAt: '2026-12-10T00:00:00.000Z',
      lastBuildStatus: 'succeeded',
      manifest: {
        contentHash: 'sha256:abcdef123456',
        engineVersion: 'typst-0.15.1',
        irSchemaVersion: '1.0.0',
        publishedAt: '2026-12-10T00:00:00.000Z',
        publishedBy: 'static-cli',
        backendKind: 'static',
        totalPeople: 12,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'landscape-v1-interior',
            format: 'landscape-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Alder Landscape Monograph',
            filename: 'alder-landscape.pdf',
            contentType: 'application/pdf',
            byteLength: 5_200_000,
            pageCount: 64,
            sha256: 'sha256:aaaa',
            r2Key: 'books/abcdef/alder-landscape.pdf',
            downloadUrl: '/books/alder-landscape.pdf',
          },
        ],
      },
    };

    const onReadPdf = vi.fn();
    const container = await mount(
      <PrebuiltBookEditionsSection prebuilt={prebuilt} archiveTitle="Alder Archive" onReadPdf={onReadPdf} />
    );

    expect(container.querySelector('[data-testid="member-prebuilt-cover-fallback"]')).not.toBeNull();
    expect(container.textContent).toContain('Alder Archive');
    expect(container.querySelector('[data-testid="member-prebuilt-chapters"]')).toBeNull();

    const readBtn = container.querySelector(
      '[data-testid="member-prebuilt-read-landscape-v1-interior"]'
    ) as HTMLButtonElement | null;
    await act(async () => {
      readBtn?.click();
    });
    expect(onReadPdf).toHaveBeenCalledWith(
      expect.objectContaining({
        url: '/books/alder-landscape.pdf',
        filename: 'alder-landscape.pdf',
        title: 'Alder Landscape Monograph',
      })
    );
  });

  it('displays IndexBookWidget for EPUB-only and multi-format prebuilt archives', async () => {
    const epubOnlyClient = makeMockClient({
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          pdf_available: false,
          epub_available: true,
        })
      ),
    });
    const epubContainer = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={epubOnlyClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(epubContainer.querySelector('[data-testid="index-book-widget"]')).not.toBeNull();
    expect(epubContainer.textContent).toContain('Family Book');
    expect(epubContainer.textContent).toContain('Kindle EPUB 3.0');
    expect(epubContainer.textContent).toContain('Open Family Book');
    expect(epubContainer.textContent).toContain('Download Kindle EPUB 3.0');
    expect(epubContainer.textContent).not.toContain('Read in your browser');

    const allFormatsClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => ({
        currentContentHash: 'sha256:1234',
        publishedContentHash: 'sha256:1234',
        isUpToDate: true,
        lastBuildAt: '2026-12-10T00:00:00.000Z',
        lastBuildStatus: 'succeeded' as const,
        manifest: {
          contentHash: 'sha256:1234',
          engineVersion: 'typst-0.15.1',
          irSchemaVersion: '1.0.0',
          publishedAt: '2026-12-10T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions' as const,
          totalPeople: 42,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'p1',
              format: 'portrait-pdf' as const,
              kind: 'interior' as const,
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Chronicle',
              filename: 'p.pdf',
              contentType: 'application/pdf',
              byteLength: 1000,
              pageCount: 148,
              sha256: 'sha256:1',
              r2Key: 'books/p.pdf',
              downloadUrl: '/books/p.pdf',
            },
            {
              artifactId: 'l1',
              format: 'landscape-pdf' as const,
              kind: 'interior' as const,
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Monograph',
              filename: 'l.pdf',
              contentType: 'application/pdf',
              byteLength: 1000,
              pageCount: 120,
              sha256: 'sha256:2',
              r2Key: 'books/l.pdf',
              downloadUrl: '/books/l.pdf',
            },
            {
              artifactId: 'e1',
              format: 'epub' as const,
              kind: 'epub' as const,
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Chronicle',
              filename: 'e.epub',
              contentType: 'application/epub+zip',
              byteLength: 1000,
              sha256: 'sha256:3',
              r2Key: 'books/e.epub',
              downloadUrl: '/books/e.epub',
            },
          ],
        },
      })),
    });
    const multiContainer = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={allFormatsClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(multiContainer.textContent).toContain('Portrait PDF, Landscape Monograph, and Kindle EPUB 3.0');
    expect(multiContainer.textContent).toContain('~148 pages');
  });

  it('gives mobile /book action links and buttons identical full-width centered rules and touch targets', async () => {
    const cssPath = resolve(dirname(fileURLToPath(import.meta.url)), 'BookPublishing.module.css');
    const css = readFileSync(cssPath, 'utf8');

    const coarseBlock = /@media\s*\(max-width:\s*768px\),\s*\(pointer:\s*coarse\)\s*\{[\s\S]*?\n\}/.exec(css);
    expect(coarseBlock?.[0]).toContain('.bp-actions-row :global(button)');
    expect(coarseBlock?.[0]).toContain('.bp-actions-row :global(a)');
    expect(coarseBlock?.[0]).toContain('.bp-download-links :global(button)');
    expect(coarseBlock?.[0]).toContain('.bp-download-links :global(a)');

    const mobile640Match = /@media\s*\(max-width:\s*640px\)\s*\{\s*\.bp-format-option[\s\S]*?\n\}/.exec(css);
    expect(mobile640Match?.[0]).toContain('.bp-actions-row :global(button)');
    expect(mobile640Match?.[0]).toContain('.bp-actions-row :global(a)');
    expect(mobile640Match?.[0]).toContain('.bp-download-links :global(button)');
    expect(mobile640Match?.[0]).toContain('.bp-download-links :global(a)');
    expect(mobile640Match?.[0]).toContain('width: 100%;');
    expect(mobile640Match?.[0]).toContain('box-sizing: border-box;');
    expect(mobile640Match?.[0]).toContain('justify-content: center;');
    expect(mobile640Match?.[0]).toContain('text-align: center;');

    const prebuilt: UiBookPrebuiltResponse = {
      currentContentHash: 'sha256:alder123',
      publishedContentHash: 'sha256:alder123',
      isUpToDate: true,
      lastBuildAt: '2026-12-06T00:00:00.000Z',
      lastBuildStatus: 'succeeded',
      manifest: {
        irSchemaVersion: '2.1.0',
        publishedAt: '2026-12-06T00:00:00.000Z',
        publishedBy: 'github-actions',
        backendKind: 'github-actions',
        contentHash: 'sha256:alder123',
        edition: 'public',
        engineVersion: '2.3.3',
        totalPeople: 12,
        totalVolumes: 1,
        artifacts: [
          {
            artifactId: 'portrait-v1-interior',
            format: 'portrait-pdf',
            kind: 'interior',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Alder Family Chronicle',
            filename: 'alder-chronicle.pdf',
            contentType: 'application/pdf',
            byteLength: 2_400_000,
            pageCount: 128,
            sha256: 'sha256:p1',
            r2Key: 'books/alder-chronicle.pdf',
            downloadUrl: '/books/alder-chronicle.pdf',
          },
          {
            artifactId: 'portrait-v1-cover',
            format: 'portrait-pdf',
            kind: 'cover',
            volumeNumber: 1,
            totalVolumes: 1,
            volumeTitle: 'Alder Family Chronicle',
            filename: 'alder-chronicle-cover.pdf',
            contentType: 'application/pdf',
            byteLength: 420_000,
            sha256: 'sha256:c1',
            r2Key: 'books/alder-chronicle-cover.pdf',
            downloadUrl: '/books/alder-chronicle-cover.pdf',
          },
        ],
      },
    };

    const container = await mount(
      <PrebuiltBookEditionsSection prebuilt={prebuilt} archiveTitle="Alder Archive" onReadPdf={vi.fn()} />
    );
    const readBtn = container.querySelector('[data-testid="member-prebuilt-read-portrait-v1-interior"]');
    const dlInterior = container.querySelector(
      '[data-testid="member-prebuilt-download-portrait-v1-interior"]'
    );
    const previewCoverBtn = container.querySelector('[data-testid="member-prebuilt-read-portrait-v1-cover"]');
    const dlCover = container.querySelector('[data-testid="member-prebuilt-download-portrait-v1-cover"]');

    expect(readBtn?.tagName).toBe('BUTTON');
    expect(dlInterior?.tagName).toBe('A');
    expect(previewCoverBtn?.tagName).toBe('BUTTON');
    expect(dlCover?.tagName).toBe('A');
    expect(readBtn?.parentElement).toBe(dlInterior?.parentElement);
    expect(previewCoverBtn?.parentElement).toBe(dlCover?.parentElement);
  });

  it('renders one calm primary EPUB button and Kindle/Apple Books hint for a single-volume prebuilt EPUB', async () => {
    const prebuilt: UiBookPrebuiltResponse = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:singleepub123',
        publishedContentHash: 'sha256:singleepub123',
        isUpToDate: true,
        lastBuildAt: '2026-12-21T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:singleepub123',
          engineVersion: '2.3.4',
          irSchemaVersion: '2.1.0',
          edition: 'public',
          publishedAt: '2026-12-21T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 48,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'epub-complete',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Example Family Archive',
              filename: 'book.epub',
              contentType: 'application/epub+zip',
              byteLength: Math.round(34.2 * 1024 * 1024),
              kindleCompatible: true,
              sha256: 'sha256:single',
              r2Key: 'books/single/book.epub',
            },
          ],
        },
      },
      (id) => `/api/plugins/book-publishing/prebuilt/download/${id}`
    );

    const container = await mount(
      <PrebuiltBookEditionsSection prebuilt={prebuilt} archiveTitle="Example Family Archive" />
    );

    const dlLink = container.querySelector(
      '[data-testid="member-prebuilt-download-epub-complete"]'
    ) as HTMLAnchorElement | null;
    expect(dlLink?.tagName).toBe('A');
    expect(dlLink?.getAttribute('href')).toBe('/api/plugins/book-publishing/prebuilt/download/epub-complete');
    expect(dlLink?.getAttribute('download')).toBe('book.epub');
    expect(dlLink?.getAttribute('aria-label')).toBeNull();
    expect(dlLink?.textContent).toBe('Download E-Book (EPUB, 34.2 MB)');

    const hint = container.querySelector('[data-testid="member-prebuilt-epub-kindle-tip"]');
    expect(hint?.textContent).toContain('Apple Books');
    expect(hint?.textContent).toContain('Send to Kindle');
    expect(container.querySelector('[data-testid="member-prebuilt-epub-bundle"]')).toBeNull();
    expect(container.querySelector('[data-testid="member-prebuilt-epub-multivolume"]')).toBeNull();
  });

  it('renders individual Volume 1..N EPUB buttons first, Kindle tip, and secondary .zip box-set note for multi-volume prebuilt EPUBs', async () => {
    const prebuilt: UiBookPrebuiltResponse = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:multiepub123',
        publishedContentHash: 'sha256:multiepub123',
        isUpToDate: true,
        lastBuildAt: '2026-12-21T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:multiepub123',
          engineVersion: '2.3.4',
          irSchemaVersion: '2.1.0',
          edition: 'public',
          publishedAt: '2026-12-21T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 240,
          totalVolumes: 2,
          epubTotalVolumes: 3,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Volume I of II',
              filename: 'portrait-v1.pdf',
              contentType: 'application/pdf',
              byteLength: 18_000_000,
              pageCount: 240,
              sha256: 'sha256:p1',
              r2Key: 'books/multi/portrait-v1.pdf',
            },
            {
              artifactId: 'epub-vol-01',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 3,
              volumeTitle: 'Example Family Archive, Vol. 1 of 3 (1740-1850)',
              filename: 'book-vol-01.epub',
              contentType: 'application/epub+zip',
              byteLength: Math.round(38.4 * 1024 * 1024),
              kindleCompatible: true,
              sha256: 'sha256:e1',
              r2Key: 'books/multi/book-vol-01.epub',
            },
            {
              artifactId: 'epub-vol-02',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 2,
              totalVolumes: 3,
              volumeTitle: 'Example Family Archive, Vol. 2 of 3 (1851-1920)',
              filename: 'book-vol-02.epub',
              contentType: 'application/epub+zip',
              byteLength: Math.round(36.1 * 1024 * 1024),
              kindleCompatible: true,
              sha256: 'sha256:e2',
              r2Key: 'books/multi/book-vol-02.epub',
            },
            {
              artifactId: 'epub-vol-03',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 3,
              totalVolumes: 3,
              volumeTitle: 'Example Family Archive, Vol. 3 of 3 (1921-1980)',
              filename: 'book-vol-03.epub',
              contentType: 'application/epub+zip',
              byteLength: Math.round(29.8 * 1024 * 1024),
              kindleCompatible: true,
              sha256: 'sha256:e3',
              r2Key: 'books/multi/book-vol-03.epub',
            },
            {
              artifactId: 'epub-bundle',
              format: 'epub-bundle',
              kind: 'epub-bundle',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Example Family Archive (All 3 EPUB Volumes)',
              filename: 'example-family-epub-volumes.zip',
              contentType: 'application/zip',
              byteLength: Math.round(104.3 * 1024 * 1024),
              epubVolumeCount: 3,
              kindleCompatible: true,
              sha256: 'sha256:ezip',
              r2Key: 'books/multi/example-family-epub-volumes.zip',
            },
          ],
        },
      },
      (id) => `/api/plugins/book-publishing/prebuilt/download/${id}`
    );

    const onReadPdf = vi.fn();
    const container = await mount(
      <PrebuiltBookEditionsSection
        prebuilt={prebuilt}
        archiveTitle="Example Family Archive"
        onReadPdf={onReadPdf}
      />
    );

    // Print PDF edition card and Read in browser button stay intact
    expect(container.querySelector('[data-testid="member-prebuilt-read-portrait-v1-interior"]')).toBeTruthy();

    const vol1 = container.querySelector(
      '[data-testid="member-prebuilt-download-epub-vol-01"]'
    ) as HTMLAnchorElement | null;
    const vol2 = container.querySelector(
      '[data-testid="member-prebuilt-download-epub-vol-02"]'
    ) as HTMLAnchorElement | null;
    const vol3 = container.querySelector(
      '[data-testid="member-prebuilt-download-epub-vol-03"]'
    ) as HTMLAnchorElement | null;
    const tip = container.querySelector('[data-testid="member-prebuilt-epub-kindle-tip"]');
    const zipBtn = container.querySelector(
      '[data-testid="member-prebuilt-download-epub-bundle"]'
    ) as HTMLAnchorElement | null;
    const zipNote = container.querySelector('[data-testid="member-prebuilt-epub-bundle-note"]');

    expect(vol1?.textContent).toBe('Download EPUB Vol. 1 of 3 (38.4 MB)');
    expect(vol2?.textContent).toBe('Download EPUB Vol. 2 of 3 (36.1 MB)');
    expect(vol3?.textContent).toBe('Download EPUB Vol. 3 of 3 (29.8 MB)');
    expect(vol1?.getAttribute('download')).toBe('book-vol-01.epub');
    expect(vol2?.getAttribute('download')).toBe('book-vol-02.epub');
    expect(vol3?.getAttribute('download')).toBe('book-vol-03.epub');

    // Only 3 volume cards render (the .zip box set never renders as a fake volume card)
    expect(container.querySelectorAll('[data-testid^="member-prebuilt-card-epub-v"]')).toHaveLength(3);

    expect(tip?.textContent).toContain(
      'Each volume stays under 50 MB for the Send to Kindle app and Apple Books. Send them one at a time.'
    );
    expect(zipBtn?.textContent).toBe('Download All Volumes (.zip) (104.3 MB)');
    expect(zipBtn?.getAttribute('download')).toBe('example-family-epub-volumes.zip');
    expect(zipNote?.textContent).toContain('Unzip on a computer or in Files first.');
    expect(zipNote?.textContent).toContain('Send to Kindle does not accept .zip files.');

    // Strict DOM order: Volume 1 -> Volume 2 -> Volume 3 -> Kindle tip -> Secondary .zip button
    expect((vol1!.compareDocumentPosition(vol2!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
    expect((vol2!.compareDocumentPosition(vol3!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
    expect((vol3!.compareDocumentPosition(tip!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);
    expect((tip!.compareDocumentPosition(zipBtn!) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0).toBe(true);

    // Multi-volume prebuilt EPUB without an epub-bundle omits the .zip row cleanly
    const withoutZip: UiBookPrebuiltResponse = {
      ...prebuilt,
      manifest: prebuilt.manifest
        ? {
            ...prebuilt.manifest,
            artifacts: prebuilt.manifest.artifacts.filter((a) => a.kind !== 'epub-bundle'),
          }
        : null,
    };
    const noZipContainer = await mount(
      <PrebuiltBookEditionsSection prebuilt={withoutZip} archiveTitle="Example Family Archive" />
    );
    expect(noZipContainer.querySelectorAll('[data-testid^="member-prebuilt-card-epub-v"]')).toHaveLength(3);
    expect(noZipContainer.querySelector('[data-testid="member-prebuilt-epub-bundle"]')).toBeNull();
  });

  it('supports volume-aware on-demand EPUB plans and per-volume EPUB compilation in BookDownloadPage', async () => {
    const epubPlan = {
      is_multi_volume: true,
      total_volumes: 2,
      total_people_count: 140,
      total_estimated_pages: 320,
      max_volume_pages: 240,
      volumes: [
        {
          volume_number: 1,
          total_volumes: 2,
          roman_numeral: 'I',
          volume_key: 'vol-1',
          title: 'Volume 1 of 2 (1740-1880)',
          subtitle: '70 ancestors',
          people_count: 70,
          cited_sources_count: 110,
          media_count: 95,
          estimated_pages: 160,
          segments: [],
        },
        {
          volume_number: 2,
          total_volumes: 2,
          roman_numeral: 'II',
          volume_key: 'vol-2',
          title: 'Volume 2 of 2 (1881-1960)',
          subtitle: '70 ancestors',
          people_count: 70,
          cited_sources_count: 105,
          media_count: 90,
          estimated_pages: 160,
          segments: [],
        },
      ],
    };

    const cachedEpubVol1: UiBookCachedRender = {
      content_hash: 'sha256:epubv1',
      compiled_at: '2026-12-21T00:00:00.000Z',
      renderer: 'kinloom-epub3',
      format: 'epub',
      volume_number: 1,
      total_volumes: 2,
      volume_title: 'Volume 1 of 2 (1740-1880)',
      up_to_date: true,
      spec: {
        title: 'Example Family Archive',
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
      report: makeMockCompiledResponse().report,
      artifacts: {
        interior_pdf_url: '',
        cover_pdf_url: '',
        interior_bytes: 0,
        cover_bytes: 0,
        epub_url: '/api/plugins/book-publishing/artifacts/tok_epub_v1',
        epub_bytes: Math.round(31.5 * 1024 * 1024),
        expires_at: '2026-12-21T02:00:00.000Z',
      },
    };

    const compileMemberBook = vi.fn(async (input?: { format?: string; volumeNumber?: number }) => ({
      ...makeMockCompiledResponse(),
      format: 'epub' as const,
      volume_number: input?.volumeNumber ?? 2,
      total_volumes: 2,
      volume_title: 'Volume 2 of 2 (1881-1960)',
      renderer: 'kinloom-epub3',
      artifacts: {
        interior_pdf_url: '',
        cover_pdf_url: '',
        interior_bytes: 0,
        cover_bytes: 0,
        epub_url: '/api/plugins/book-publishing/artifacts/tok_epub_v2',
        epub_bytes: Math.round(28.2 * 1024 * 1024),
        expires_at: '2026-12-21T02:00:00.000Z',
      },
    }));

    const client = makeMockClient({
      getMemberStatus: vi.fn(async () =>
        makeMockMemberStatus({
          pdf_available: true,
          epub_available: true,
          volume_plans_by_format: {
            'portrait-pdf': { '': epubPlan },
            'landscape-pdf': { '': epubPlan },
            epub: { '': epubPlan },
          },
          cached_renders_by_volume: {
            'epub::::vol-1': cachedEpubVol1,
          },
        })
      ),
      compileMemberBook,
    });

    const container = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={client}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const epubRadio = container.querySelector('[data-testid="member-book-format-epub"]') as HTMLButtonElement;
    expect(epubRadio.textContent).toContain('2 volumes');

    await act(async () => {
      epubRadio.click();
    });

    const roster = container.querySelector('[data-testid="member-book-volume-roster"]');
    expect(roster?.textContent).toContain('2-Volume E-Book Set');
    expect(roster?.textContent).toContain('Each volume stays under 50 MB for the Send to Kindle app');

    const vol1Link = container.querySelector(
      '[data-testid="member-book-volume-1-download-epub"]'
    ) as HTMLAnchorElement | null;
    expect(vol1Link?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_epub_v1');
    expect(vol1Link?.textContent).toBe('Download EPUB Vol. 1 of 2 (31.5 MB)');

    const vol2CompileBtn = container.querySelector(
      '[data-testid="member-book-volume-2-compile-btn"]'
    ) as HTMLButtonElement;
    expect(vol2CompileBtn.textContent).toBe('Generate Volume 2');

    await act(async () => {
      vol2CompileBtn.click();
    });

    expect(compileMemberBook).toHaveBeenCalledWith(
      { format: 'epub', volumeNumber: 2 },
      expect.objectContaining({ onProgress: expect.any(Function) })
    );
    const vol2Link = container.querySelector(
      '[data-testid="member-book-volume-2-download-epub"]'
    ) as HTMLAnchorElement | null;
    expect(vol2Link?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_epub_v2');
    expect(vol2Link?.textContent).toBe('Download EPUB Vol. 2 of 2 (28.2 MB)');
  });

  it('distinguishes 401/403 auth errors from unavailable, falls back to member status only when prebuilt manifest is absent, and formats EPUB KPI and branch privacy labels', async () => {
    // 1. Sequential fallback: getPrebuiltManifest runs first; getMemberStatus runs only after prebuilt resolves null
    const callOrder: string[] = [];
    let resolvePrebuilt!: (val: null) => void;
    const prebuiltPromise = new Promise<null>((resolve) => {
      resolvePrebuilt = resolve;
    });
    const sequentialClient = makeMockClient({
      getPrebuiltManifest: vi.fn(() => {
        callOrder.push('prebuilt-start');
        return prebuiltPromise;
      }),
      getMemberStatus: vi.fn(async () => {
        callOrder.push('member-start');
        return makeMockMemberStatus({ epub_available: true, pdf_available: true });
      }),
    });
    const parallelContainer = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={sequentialClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    // Member status must not fire before prebuilt manifest settles
    expect(callOrder).toEqual(['prebuilt-start']);
    await act(async () => {
      resolvePrebuilt(null);
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(callOrder).toEqual(['prebuilt-start', 'member-start']);

    // Switch to EPUB before compile -> Format Layout: Reflowable e-book; select branch -> (archive-wide)
    const epubRadio = parallelContainer.querySelector<HTMLButtonElement>(
      '[data-testid="member-book-format-epub"]'
    );
    await act(async () => {
      epubRadio?.click();
    });
    expect(parallelContainer.textContent).toContain('Format Layout');
    expect(parallelContainer.textContent).toContain('Reflowable e-book');

    const branchSelect = parallelContainer.querySelector<HTMLSelectElement>('select');
    await act(async () => {
      if (branchSelect) {
        branchSelect.value = 'lincoln';
        branchSelect.dispatchEvent(new Event('change', { bubbles: true }));
      }
    });
    expect(parallelContainer.textContent).toContain('1 living redacted (archive-wide)');

    // 2. 401 error on prebuilt + null member status renders sign-in prompt
    const authErrClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => {
        const err = Object.assign(new Error('Authentication required'), {
          status: 401,
          code: 'AUTH_REQUIRED',
        });
        throw err;
      }),
      getMemberStatus: vi.fn(async () => null),
    });
    const authEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={authErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(authEl.querySelector('[data-testid="member-book-auth-required"]')?.textContent).toContain(
      'Sign in to read or download Family Book editions from this private archive.'
    );

    // 3. 403 FORBIDDEN on member status + prebuilt rejection without getMemberStatus
    const forbiddenClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => {
        throw Object.assign(new Error('Forbidden'), { status: 403, code: 'FORBIDDEN' });
      }),
    });
    const forbiddenEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={forbiddenClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(forbiddenEl.querySelector('[data-testid="member-book-auth-required"]')).not.toBeNull();

    const prebuiltOnlyErrClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getPrebuiltManifest: vi.fn(async () => {
        throw new Error('Prebuilt service offline');
      }),
    };
    const prebuiltErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={prebuiltOnlyErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(prebuiltErrEl.querySelector('[role="alert"]')?.textContent).toContain('Prebuilt service offline');

    // 4. Private archive with privateModeShowsBirthYear: false omits "birth years" in EPUB-only and PDF-only banners
    const hideBirthConfig = parseKinloomConfig({
      site: { title: 'Hidden Birth Archive', familyName: 'Alder', gedcomSourceName: 'HB' },
      privacy: { privateModeShowsBirthYear: false },
    });
    const { bundle: emptyPrivBundle } = compileArchive({
      people: [],
      events: [],
      places: [],
      sources: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig: hideBirthConfig,
      mode: 'private',
      version: '0.1.0-test',
      generatedAt: '2026-12-07T00:00:00.000Z',
      referenceYear: 2026,
    });
    const epubPrivPrebuiltClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => ({
        currentContentHash: 'sha256:priv',
        publishedContentHash: 'sha256:priv',
        isUpToDate: true,
        lastBuildAt: '2026-12-10T00:00:00.000Z',
        lastBuildStatus: 'succeeded' as const,
        manifest: {
          contentHash: 'sha256:priv',
          engineVersion: '2.0.0',
          irSchemaVersion: '2.0.0',
          publishedAt: '2026-12-10T00:00:00.000Z',
          publishedBy: 'ci',
          backendKind: 'github-actions' as const,
          edition: 'private' as const,
          totalPeople: 10,
          totalVolumes: 1,
          artifacts: [
            {
              artifactId: 'epub-priv',
              format: 'epub' as const,
              kind: 'epub' as const,
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Private Chronicle',
              filename: 'priv.epub',
              contentType: 'application/epub+zip',
              byteLength: 100_000,
              sha256: 'sha256:e',
              r2Key: 'books/priv.epub',
              downloadUrl: '/dl/epub-priv',
            },
          ],
        },
      })),
    });
    const privEpubEl = await mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={hideBirthConfig}
          initialBundle={emptyPrivBundle}
          dataSource={{
            loadArchive: vi.fn(async () => ({ bundle: emptyPrivBundle, etag: null, notModified: false })),
            loadReadings: vi.fn(async () => null),
          }}
        >
          <ArchiveUiProvider>
            <BookPublishingProvider client={epubPrivPrebuiltClient}>
              <BookDownloadPage />
            </BookPublishingProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
    expect(privEpubEl.textContent).toContain("includes living relatives' names and family ties only");
    expect(privEpubEl.textContent).not.toContain('birth years');
  });

  it('renders per-edition Share buttons, highlights and scrolls to ?format=&volume= cards, and routes private shares through ShareInviteModal', async () => {
    const siteConfig = parseKinloomConfig({
      site: { title: 'Alder Family Archive', familyName: 'Alder', gedcomSourceName: 'ALDER_ARCHIVE' },
    });
    const { bundle: privateBundle } = compileArchive({
      people: [
        {
          id: 'per_alder_1',
          slug: 'arthur-alder',
          full_name: 'Arthur Alder',
          given_name: 'Arthur',
          surname: 'Alder',
          alt_names: [],
          sex: 'M',
          birth_edtf: '1842',
          death_edtf: '1918',
          is_living: false,
          lineage_group: 'ancestor',
          branch: 'alder',
          has_primary_source: true,
          portrait_url: null,
          thumb_url: null,
        },
      ],
      places: [],
      sources: [],
      events: [],
      kinship: [],
      media: [],
      narratives: [],
      siteConfig,
      mode: 'private',
      version: '0.1.0-test',
      generatedAt: '2026-12-10T00:00:00.000Z',
      referenceYear: 2026,
    });
    const prebuilt: UiBookPrebuiltResponse = parseUiBookPrebuiltResponse(
      {
        currentContentHash: 'sha256:a4f9c21234567890',
        publishedContentHash: 'sha256:a4f9c21234567890',
        isUpToDate: true,
        lastBuildAt: '2026-12-10T00:00:00.000Z',
        lastBuildStatus: 'succeeded',
        manifest: {
          contentHash: 'sha256:a4f9c21234567890',
          engineVersion: 'typst-0.15.1',
          irSchemaVersion: '1.0.0',
          edition: 'public',
          publishedAt: '2026-12-10T00:00:00.000Z',
          publishedBy: 'github-actions',
          backendKind: 'github-actions',
          totalPeople: 42,
          totalVolumes: 2,
          epubTotalVolumes: 2,
          artifacts: [
            {
              artifactId: 'portrait-v1-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'Volume I: Early Generations',
              filename: 'alder-portrait-v1.pdf',
              contentType: 'application/pdf',
              byteLength: 8_000_000,
              pageCount: 120,
              sha256: 'sha256:1111',
              r2Key: 'books/portrait-v1.pdf',
            },
            {
              artifactId: 'portrait-v2-interior',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'Volume II: Pacific Northwest',
              filename: 'alder-portrait-v2.pdf',
              contentType: 'application/pdf',
              byteLength: 7_200_000,
              pageCount: 115,
              sha256: 'sha256:2222',
              r2Key: 'books/portrait-v2.pdf',
            },
            {
              artifactId: 'epub-v1',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 1,
              totalVolumes: 2,
              volumeTitle: 'E-Book Volume 1',
              filename: 'alder-v1.epub',
              contentType: 'application/epub+zip',
              byteLength: 4_000_000,
              sha256: 'sha256:3333',
              r2Key: 'books/epub-v1.epub',
            },
            {
              artifactId: 'epub-v2',
              format: 'epub',
              kind: 'epub',
              volumeNumber: 2,
              totalVolumes: 2,
              volumeTitle: 'E-Book Volume 2',
              filename: 'alder-v2.epub',
              contentType: 'application/epub+zip',
              byteLength: 3_800_000,
              sha256: 'sha256:4444',
              r2Key: 'books/epub-v2.epub',
            },
          ],
        },
      },
      (artifactId) => `/api/plugins/book-publishing/artifacts/${artifactId}`
    );

    const getOrCreatePersonalShareInvite = vi.fn(async ({ next }: { next?: string } = {}) => ({
      invite: {
        token: 'inv_book_1',
        label: 'Shared by Alex',
        created_by: 'alex@example.com',
        created_at: '2026-12-10T00:00:00Z',
        expires_at: '2027-01-10T00:00:00Z',
        revoked_at: null,
        uses: 0,
        last_used_at: null,
      },
      invite_url: 'https://archive.example.com/invite/inv_book_1',
      share_url: `https://archive.example.com/invite/inv_book_1?next=${encodeURIComponent(next ?? '/')}`,
      reused: false,
    }));

    const scrollSpy = vi.fn();
    Element.prototype.scrollIntoView = scrollSpy;

    const container = await mount(
      <MemoryRouter initialEntries={['/books?format=portrait-pdf&volume=2']}>
        <ArchiveDataProvider
          siteConfig={siteConfig}
          dataSource={{
            loadArchive: async () => ({ bundle: privateBundle, etag: '"r1"', notModified: false }),
            loadReadings: async () => null,
            getOrCreatePersonalShareInvite,
          }}
          session={{
            authenticated: true,
            principal_kind: 'user',
            email: 'alex@example.com',
            displayName: 'Alex Garcia',
            role: 'editor',
          }}
          capabilities={{ canReadArchive: true }}
        >
          <ArchiveUiProvider>
            <BookPublishingProvider client={makeMockClient({ getPrebuiltManifest: async () => prebuilt })}>
              <BookDownloadPage />
            </BookPublishingProvider>
          </ArchiveUiProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );

    const highlightedPdfCard = container.querySelector(
      '[data-testid="member-prebuilt-card-portrait-pdf-v2"]'
    );
    expect(highlightedPdfCard?.getAttribute('data-highlighted')).toBe('true');
    expect(
      container
        .querySelector('[data-testid="member-prebuilt-card-portrait-pdf-v1"]')
        ?.getAttribute('data-highlighted')
    ).toBeNull();
    expect(scrollSpy).toHaveBeenCalled();

    // Every PDF volume card and EPUB volume row has its own Share button
    const sharePdfV2 = container.querySelector(
      '[data-testid="member-prebuilt-share-portrait-pdf-v2"]'
    ) as HTMLButtonElement | null;
    const shareEpubV2 = container.querySelector(
      '[data-testid="member-prebuilt-share-epub-v2"]'
    ) as HTMLButtonElement | null;
    expect(sharePdfV2).not.toBeNull();
    expect(shareEpubV2).not.toBeNull();

    // Clicking Share on EPUB Volume 2 opens ShareInviteModal with /books?format=epub&volume=2
    await act(async () => {
      shareEpubV2?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    expect(getOrCreatePersonalShareInvite).toHaveBeenCalledWith(
      expect.objectContaining({ next: '/books?format=epub&volume=2' })
    );
  });

  it('pre-selects the matching format from ?format=epub in on-demand compile mode', async () => {
    const getMemberStatus = vi.fn(async () => makeMockMemberStatus());
    const container = await mount(
      <MemoryRouter initialEntries={['/books?format=epub']}>
        <BookPublishingProvider client={makeMockClient({ getMemberStatus })}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );

    const epubBtn = container.querySelector('[data-testid="member-book-format-epub"]');
    expect(epubBtn?.getAttribute('aria-checked')).toBe('true');
  });

  it('covers IndexBookWidget EPUB-only/landscape/pending/error branches, PrebuiltBookEditionsSection statuses, and controller error/mismatch paths', async () => {
    // 1. IndexBookWidget: EPUB-only prebuilt omits page count and "Read in your browser"
    const epubWidgetClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () =>
        parseUiBookPrebuiltResponse(
          {
            edition: 'private',
            currentContentHash: 'sha256:e1',
            publishedContentHash: 'sha256:e1',
            isUpToDate: true,
            lastBuildAt: '2026-12-20T12:00:00Z',
            lastBuildStatus: 'succeeded',
            manifest: {
              version: 1,
              edition: 'private',
              contentHash: 'sha256:e1',
              generatedAt: '2026-12-20T12:00:00Z',
              archiveTitle: 'Alder Archive',
              artifacts: [
                {
                  artifactId: 'epub-1',
                  format: 'epub',
                  kind: 'epub',
                  volumeNumber: 1,
                  totalVolumes: 1,
                  volumeTitle: 'Complete E-Book',
                  filename: 'alder.epub',
                  contentType: 'application/epub+zip',
                  byteLength: 2_000_000,
                  sha256: 'sha256:1',
                  r2Key: 'books/alder.epub',
                },
              ],
            },
          },
          (id) => `/dl/${id}`
        )
      ),
    });
    const epubWidgetEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={epubWidgetClient}>
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(epubWidgetEl.textContent).toContain('Download Kindle EPUB 3.0 (Private Family Edition).');
    expect(epubWidgetEl.textContent).not.toContain('Read in your browser');
    expect(epubWidgetEl.textContent).toContain('Open Family Book →');

    // 2. IndexBookWidget: landscape-only prebuilt falls back to anyInteriorPages; empty artifacts falls back to null when no getMemberStatus
    const landscapeWidgetEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getPrebuiltManifest: vi.fn(async () =>
              parseUiBookPrebuiltResponse(
                {
                  edition: 'public',
                  currentContentHash: 'sha256:l1',
                  publishedContentHash: 'sha256:l1',
                  isUpToDate: true,
                  lastBuildAt: '2026-12-20T12:00:00Z',
                  lastBuildStatus: 'succeeded',
                  manifest: {
                    version: 1,
                    edition: 'public',
                    contentHash: 'sha256:l1',
                    generatedAt: '2026-12-20T12:00:00Z',
                    archiveTitle: 'Alder Archive',
                    artifacts: [
                      {
                        artifactId: 'land-1',
                        format: 'landscape-pdf',
                        kind: 'interior',
                        volumeNumber: 1,
                        totalVolumes: 1,
                        volumeTitle: 'Landscape Edition',
                        filename: 'alder-land.pdf',
                        contentType: 'application/pdf',
                        byteLength: 500_000,
                        pageCount: 112,
                        sha256: 'sha256:l',
                        r2Key: 'books/alder-land.pdf',
                      },
                    ],
                  },
                },
                (id) => `/dl/${id}`
              )
            ),
          })}
        >
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(landscapeWidgetEl.textContent).toContain('Landscape Monograph (~112 pages');

    const emptyPrebuiltNoMemberEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={{
            getStatus: vi.fn(async () => null),
            compileBook: vi.fn(async () => makeMockCompiledResponse()),
            estimateCost: vi.fn(async () => {
              throw new Error('unused');
            }),
            submitPrintJob: vi.fn(async () => {
              throw new Error('unused');
            }),
            getJobStatus: vi.fn(async () => {
              throw new Error('unused');
            }),
            getPrebuiltManifest: vi.fn(async () => null),
          }}
        >
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(emptyPrebuiltNoMemberEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();

    // IndexBookWidget with epub_available-only member status and with throwing member status
    const epubMemberWidgetEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getMemberStatus: vi.fn(async () =>
              makeMockMemberStatus({ pdf_available: false, epub_available: true })
            ),
          })}
        >
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(epubMemberWidgetEl.textContent).toContain('Download Kindle EPUB 3.0');

    const throwingWidgetEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getMemberStatus: vi.fn(async () => {
              throw new Error('offline');
            }),
          })}
        >
          <IndexBookWidget />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(throwingWidgetEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();

    // 3. PrebuiltBookEditionsSection: queued/failed/stale edition statuses + separate epubTotalVolumes + PDF-only private banner + outside-router BookDownloadPage
    const stalePrebuilt = parseUiBookPrebuiltResponse(
      {
        edition: 'private',
        currentContentHash: 'sha256:new',
        publishedContentHash: 'sha256:old',
        isUpToDate: false,
        lastBuildAt: '2026-12-20T12:00:00Z',
        lastBuildStatus: 'failed',
        manifest: {
          version: 1,
          edition: 'private',
          contentHash: 'sha256:old',
          generatedAt: '2026-12-20T12:00:00Z',
          archiveTitle: 'Alder Archive',
          totalPeople: 1,
          totalVolumes: 1,
          epubTotalVolumes: 2,
          artifacts: [
            {
              artifactId: 'pdf-v1',
              format: 'portrait-pdf',
              kind: 'interior',
              volumeNumber: 1,
              totalVolumes: 1,
              volumeTitle: 'Complete Chronicle',
              filename: 'alder.pdf',
              contentType: 'application/pdf',
              byteLength: 500_000,
              pageCount: 92,
              sha256: 'sha256:p',
              r2Key: 'books/alder.pdf',
            },
          ],
        },
      },
      (id) => `/dl/${id}`
    );
    const failedStatusEl = await mount(
      <BookPublishingProvider client={makeMockClient({ getPrebuiltManifest: async () => stalePrebuilt })}>
        <BookDownloadPage />
      </BookPublishingProvider>
    );
    expect(failedStatusEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Last Update Failed'
    );
    expect(failedStatusEl.textContent).toContain('1 print volume · 2 EPUB volumes');
    expect(failedStatusEl.textContent).toContain('Read in your browser or download PDF editions');

    const staleOutdatedEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getPrebuiltManifest: async () => ({
              ...stalePrebuilt,
              lastBuildStatus: 'succeeded',
            }),
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(staleOutdatedEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Archive Updated Since Last Edition'
    );

    const queuedPrebuiltEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getPrebuiltManifest: async () => ({
              ...stalePrebuilt,
              lastBuildStatus: 'queued',
            }),
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(queuedPrebuiltEl.querySelector('[data-testid="member-prebuilt-sync-status"]')?.textContent).toBe(
      'Update in Progress'
    );

    // 4. Controller auth code UNAUTHORIZED without HTTP status + non-Error compile failures + multi-volume plan mismatch + pdfViewerEnabled=false on volume roster
    const unauthCodeEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getPrebuiltManifest: vi.fn(async () => {
              throw { code: 'UNAUTHORIZED' };
            }),
            getMemberStatus: vi.fn(async () => {
              throw 'non-object-error';
            }),
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(unauthCodeEl.querySelector('[data-testid="member-book-auth-required"]')).not.toBeNull();

    const origPdfDesc = Object.getOwnPropertyDescriptor(navigator, 'pdfViewerEnabled');
    Object.defineProperty(navigator, 'pdfViewerEnabled', { configurable: true, value: false });
    try {
      const multiVolPlan = {
        is_multi_volume: true,
        total_volumes: 2,
        total_people_count: 53,
        total_estimated_pages: 900,
        max_volume_pages: 600,
        volumes: [
          {
            volume_number: 1,
            total_volumes: 2,
            roman_numeral: 'I',
            volume_key: 'vol-1',
            title: 'Volume 1: Early Line',
            subtitle: 'Generations I–II',
            estimated_pages: 450,
            people_count: 25,
            cited_sources_count: 10,
            media_count: 8,
            segments: [],
          },
          {
            volume_number: 2,
            total_volumes: 2,
            roman_numeral: 'II',
            volume_key: 'vol-2',
            title: 'Volume 2: Later Line',
            subtitle: 'Generations III–IV',
            estimated_pages: 450,
            people_count: 28,
            cited_sources_count: 12,
            media_count: 9,
            segments: [],
          },
        ],
      };
      const multiVolStatus = makeMockMemberStatus({
        volume_plans_by_format: {
          'portrait-pdf': { '': multiVolPlan },
        },
        cached_renders_by_volume: {
          'portrait-pdf::::vol-1': {
            content_hash: 'sha256:vol1',
            compiled_at: '2026-12-10T00:00:00Z',
            renderer: 'typst-pdf',
            up_to_date: true,
            spec: {
              title: 'Family Archive',
              subtitle: '',
              dedication: '',
              trimPreset: 'quarto-8.5x11',
              binding: 'hardcover-casewrap-matte',
              paperStock: '80lb-coated-white-color',
              edition: 'public',
              includeLiving: false,
              allowLivingPortraits: false,
              branchId: '',
              rootPersonId: '',
              proofMarks: true,
            },
            report: makeMockCompiledResponse().report,
            artifacts: makeMockCompiledResponse().artifacts,
          },
        },
      });
      const mismatchCompile = vi
        .fn()
        .mockRejectedValueOnce('raw-vol-err')
        .mockResolvedValueOnce({
          ...makeMockCompiledResponse(),
          volume_number: 2,
          total_volumes: 3,
        });
      const rosterEl = await mount(
        <MemoryRouter>
          <BookPublishingProvider
            client={makeMockClient({
              getMemberStatus: vi.fn(async () => multiVolStatus),
              compileMemberBook: mismatchCompile,
            })}
          >
            <BookDownloadPage />
          </BookPublishingProvider>
        </MemoryRouter>
      );
      // Direct <a> links when pdfViewerEnabled is false
      expect(rosterEl.querySelector('[data-testid="member-book-volume-1-read-interior"]')?.tagName).toBe('A');
      expect(rosterEl.querySelector('[data-testid="member-book-volume-1-read-cover"]')?.tagName).toBe('A');

      // Volume compile non-Error rejection, then batch compile with total_volumes mismatch
      await act(async () => {
        rosterEl
          .querySelector<HTMLButtonElement>('[data-testid="member-book-volume-2-compile-btn"]')
          ?.click();
      });
      expect(rosterEl.textContent).toContain('Could not generate Volume 2: Later Line.');

      await act(async () => {
        rosterEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-all-btn"]')?.click();
      });
      expect(mismatchCompile).toHaveBeenCalledTimes(2);
    } finally {
      if (origPdfDesc) {
        Object.defineProperty(navigator, 'pdfViewerEnabled', origPdfDesc);
      } else {
        delete (navigator as unknown as { pdfViewerEnabled?: boolean }).pdfViewerEnabled;
      }
    }

    // IndexBookWidget with pending session + empty artifacts prebuilt
    const pendingSessionSite = parseKinloomConfig({
      site: { title: 'Pending Session Archive', familyName: 'Alder', gedcomSourceName: 'PSA' },
    });
    const pendingSessionEl = await mount(
      <MemoryRouter>
        <ArchiveDataProvider
          siteConfig={pendingSessionSite}
          dataSource={{
            loadArchive: vi.fn(async () => ({
              bundle: compileArchive({
                people: [],
                events: [],
                places: [],
                sources: [],
                kinship: [],
                media: [],
                narratives: [],
                siteConfig: pendingSessionSite,
                mode: 'public',
                version: '0.1.0-test',
                generatedAt: '2026-12-07T00:00:00.000Z',
                referenceYear: 2026,
              }).bundle,
              etag: null,
              notModified: false,
            })),
            loadReadings: vi.fn(async () => null),
            getSession: vi.fn<NonNullable<ArchiveDataSource['getSession']>>(() => new Promise(() => {})),
          }}
        >
          <BookPublishingProvider
            client={makeMockClient({
              getPrebuiltManifest: vi.fn(async () => ({
                ...stalePrebuilt,
                manifest: { ...stalePrebuilt.manifest!, artifacts: [] },
              })),
            })}
          >
            <IndexBookWidget />
          </BookPublishingProvider>
        </ArchiveDataProvider>
      </MemoryRouter>
    );
    expect(pendingSessionEl.querySelector('[data-testid="index-book-widget"]')).toBeNull();

    // Pending prebuilt manifest (no manifest yet while build running) + ?volume=1 / ?format=portrait-pdf highlight branches
    const pendingBuildEl = await mount(
      <MemoryRouter initialEntries={['/books?volume=1']}>
        <BookPublishingProvider
          client={makeMockClient({
            getPrebuiltManifest: vi.fn(async () => ({
              currentContentHash: 'sha256:p1',
              publishedContentHash: null,
              isUpToDate: false,
              lastBuildAt: null,
              lastBuildStatus: 'running' as const,
              manifest: null,
            })),
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(pendingBuildEl.textContent).toContain('No published Family Book editions are available');

    const volumeOnlyHighlightEl = await mount(
      <MemoryRouter initialEntries={['/books?volume=1']}>
        <BookPublishingProvider client={makeMockClient({ getPrebuiltManifest: async () => stalePrebuilt })}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(
      volumeOnlyHighlightEl
        .querySelector('[data-testid="member-prebuilt-card-portrait-pdf-v1"]')
        ?.getAttribute('data-highlighted')
    ).toBe('true');

    const formatOnlyHighlightEl = await mount(
      <MemoryRouter initialEntries={['/books?format=portrait-pdf']}>
        <BookPublishingProvider client={makeMockClient({ getPrebuiltManifest: async () => stalePrebuilt })}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(
      formatOnlyHighlightEl
        .querySelector('[data-testid="member-prebuilt-card-portrait-pdf-v1"]')
        ?.getAttribute('data-highlighted')
    ).toBe('true');

    // Single-volume compile error (non-Error + INVALID_VOLUME_NUMBER) and multi-volume response from single handleCompile
    const singleCompileFn = vi
      .fn()
      .mockRejectedValueOnce('raw-single-err')
      .mockRejectedValueOnce(
        Object.assign(new Error('Volume out of range'), { code: 'INVALID_VOLUME_NUMBER' })
      )
      .mockResolvedValueOnce({
        ...makeMockCompiledResponse(),
        volume_number: 1,
        total_volumes: 2,
      });
    const singleErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            compileMemberBook: singleCompileFn,
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    const compileSingleBtn = singleErrEl.querySelector<HTMLButtonElement>(
      '[data-testid="member-book-compile-btn"]'
    );
    await act(async () => {
      compileSingleBtn?.click();
    });
    expect(singleErrEl.textContent).toContain('Could not generate the family book.');
    await act(async () => {
      compileSingleBtn?.click();
    });
    expect(singleErrEl.textContent).toContain('Volume out of range');
    await act(async () => {
      compileSingleBtn?.click();
    });
    expect(singleCompileFn).toHaveBeenCalledTimes(3);

    // Non-Error rejection in handleCompileAllVolumes
    const allErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider
          client={makeMockClient({
            getMemberStatus: vi.fn(async () =>
              makeMockMemberStatus({
                volume_plans_by_format: {
                  'portrait-pdf': {
                    '': {
                      is_multi_volume: true,
                      total_volumes: 2,
                      total_people_count: 53,
                      total_estimated_pages: 900,
                      max_volume_pages: 600,
                      volumes: [
                        {
                          volume_number: 1,
                          total_volumes: 2,
                          roman_numeral: 'I',
                          volume_key: 'vol-1',
                          title: 'Vol 1',
                          subtitle: '',
                          estimated_pages: 450,
                          people_count: 25,
                          cited_sources_count: 5,
                          media_count: 4,
                          segments: [],
                        },
                        {
                          volume_number: 2,
                          total_volumes: 2,
                          roman_numeral: 'II',
                          volume_key: 'vol-2',
                          title: 'Vol 2',
                          subtitle: '',
                          estimated_pages: 450,
                          people_count: 28,
                          cited_sources_count: 6,
                          media_count: 5,
                          segments: [],
                        },
                      ],
                    },
                  },
                },
              })
            ),
            compileMemberBook: vi.fn(async () => {
              throw 'raw-all-err';
            }),
          })}
        >
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      allErrEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-all-btn"]')?.click();
    });
    expect(allErrEl.textContent).toContain('Could not complete the volume set.');
  });

  it('handles non-Error rejections, UNAUTHORIZED codes, and mid-flight aborts cleanly across sequential manifest and member fetches', async () => {
    // 1. Non-Error member rejection + UNAUTHORIZED code auth prompt
    const stringErrClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => {
        throw 'offline-string';
      }),
    });
    const strErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={stringErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(strErrEl.querySelector('[role="alert"]')?.textContent).toContain(
      'Unable to check book availability.'
    );

    const unauthClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => {
        throw { code: 'UNAUTHORIZED' };
      }),
    });
    const unauthEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={unauthClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(unauthEl.querySelector('[data-testid="member-book-auth-required"]')).not.toBeNull();

    // 2. Non-Error prebuilt rejection when getMemberStatus is undefined
    const prebuiltNonErrClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
      getPrebuiltManifest: vi.fn(async () => {
        throw 'prebuilt-string-err';
      }),
    };
    const prebuiltNonErrEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={prebuiltNonErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(prebuiltNonErrEl.querySelector('[role="alert"]')?.textContent).toContain(
      'Unable to check book availability.'
    );

    // 3. Unmounting while getPrebuiltManifest or getMemberStatus is pending exits cleanly on abort
    let resolvePendingPrebuilt!: (val: null) => void;
    const pendingPrebuiltClient = makeMockClient({
      getPrebuiltManifest: vi.fn(
        () =>
          new Promise<null>((resolve) => {
            resolvePendingPrebuilt = resolve;
          })
      ),
    });
    await mount(
      <MemoryRouter>
        <BookPublishingProvider client={pendingPrebuiltClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      activeRoot?.unmount();
      activeRoot = null;
      resolvePendingPrebuilt(null);
      await Promise.resolve();
    });

    let rejectPendingPrebuilt!: (err: unknown) => void;
    const rejectingPrebuiltClient = makeMockClient({
      getPrebuiltManifest: vi.fn(
        () =>
          new Promise<null>((_resolve, reject) => {
            rejectPendingPrebuilt = reject;
          })
      ),
    });
    await mount(
      <MemoryRouter>
        <BookPublishingProvider client={rejectingPrebuiltClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      activeRoot?.unmount();
      activeRoot = null;
      rejectPendingPrebuilt(new Error('aborted'));
      await Promise.resolve();
    });

    let resolvePendingMember!: (val: UiBookMemberStatusResponse | null) => void;
    const pendingMemberClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(
        () =>
          new Promise<UiBookMemberStatusResponse | null>((resolve) => {
            resolvePendingMember = resolve;
          })
      ),
    });
    await mount(
      <MemoryRouter>
        <BookPublishingProvider client={pendingMemberClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      activeRoot?.unmount();
      activeRoot = null;
      resolvePendingMember(makeMockMemberStatus());
      await Promise.resolve();
    });

    let rejectPendingMember!: (err: unknown) => void;
    const rejectingMemberClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(
        () =>
          new Promise<UiBookMemberStatusResponse | null>((_resolve, reject) => {
            rejectPendingMember = reject;
          })
      ),
    });
    await mount(
      <MemoryRouter>
        <BookPublishingProvider client={rejectingMemberClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      activeRoot?.unmount();
      activeRoot = null;
      rejectPendingMember(new Error('aborted-member'));
      await Promise.resolve();
    });

    // 4. Silent refresh error recovery + fallback error on non-Error compileMemberBook + multi-volume mismatch resync
    let memberCalls = 0;
    const silentResyncErrClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => {
        memberCalls += 1;
        if (memberCalls === 1) {
          return makeMockMemberStatus({ pdf_available: true });
        }
        throw new Error('silent resync offline');
      }),
      compileMemberBook: vi.fn(async () => makeMockCompiledResponse({ total_volumes: 2, volume_number: 1 })),
    });
    const resyncEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={silentResyncErrClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      resyncEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-btn"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(memberCalls).toBe(2);

    // Non-Error compile failure triggers fallback message cleanly
    const nonErrCompileClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ pdf_available: true })),
      compileMemberBook: vi.fn(async () => {
        throw 'compile-string-failure';
      }),
    });
    const nonErrCompileEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={nonErrCompileClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    await act(async () => {
      nonErrCompileEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-btn"]')?.click();
      await Promise.resolve();
    });
    expect(nonErrCompileEl.textContent).toContain('Could not generate the family book.');

    // Selecting format then switching ?format= query param resets manual override cleanly
    const formatSwitchClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: vi.fn(async () => makeMockMemberStatus({ pdf_available: true, epub_available: true })),
    });
    const formatSwitchEl = await mount(
      <MemoryRouter initialEntries={['/books?format=epub']}>
        <BookPublishingProvider client={formatSwitchClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(formatSwitchEl.textContent).toContain('Reflowable e-book');

    // 5. Multi-volume plan mismatch on single-volume compile, all-volumes compile, and non-Error volume compile failure
    const twoVolPlan = {
      is_multi_volume: true,
      total_volumes: 2,
      total_people_count: 53,
      total_estimated_pages: 900,
      max_volume_pages: 600,
      volumes: [
        {
          volume_number: 1,
          total_volumes: 2,
          roman_numeral: 'I',
          volume_key: 'vol-1',
          title: 'Vol 1',
          subtitle: '',
          estimated_pages: 450,
          people_count: 25,
          cited_sources_count: 5,
          media_count: 4,
          segments: [],
        },
        {
          volume_number: 2,
          total_volumes: 2,
          roman_numeral: 'II',
          volume_key: 'vol-2',
          title: 'Vol 2',
          subtitle: '',
          estimated_pages: 450,
          people_count: 28,
          cited_sources_count: 6,
          media_count: 5,
          segments: [],
        },
      ],
    };
    const mismatchStatusSpy = vi.fn(async () =>
      makeMockMemberStatus({
        pdf_available: true,
        volume_plans_by_format: { 'portrait-pdf': { '': twoVolPlan } },
      })
    );
    let volCompileCount = 0;
    const mismatchClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: mismatchStatusSpy,
      compileMemberBook: vi.fn(async (_req, opts) => {
        volCompileCount += 1;
        opts?.onProgress?.({ stage: 'rendering_pdf', percent: 50, message: 'Rendering…' });
        if (volCompileCount === 2) {
          throw 'vol-raw-error';
        }
        return makeMockCompiledResponse({ total_volumes: 3, volume_number: 1 });
      }),
    });
    const mismatchEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={mismatchClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    const vol1Btn = mismatchEl.querySelector<HTMLButtonElement>(
      '[data-testid="member-book-volume-1-compile-btn"]'
    );
    await act(async () => {
      vol1Btn?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    // Mismatch total_volumes (3 vs 2) triggered silent status refresh
    expect(mismatchStatusSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

    const vol2Btn = mismatchEl.querySelector<HTMLButtonElement>(
      '[data-testid="member-book-volume-2-compile-btn"]'
    );
    await act(async () => {
      vol2Btn?.click();
      await Promise.resolve();
    });
    expect(mismatchEl.textContent).toContain('Could not generate Vol 2.');

    // Compile-all hits plan mismatch on first volume and triggers silent refresh cleanly
    const callsBeforeAll = mismatchStatusSpy.mock.calls.length;
    await act(async () => {
      mismatchEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-all-btn"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(mismatchStatusSpy.mock.calls.length).toBeGreaterThan(callsBeforeAll);

    // Volume compile INVALID_VOLUME_NUMBER triggers silent plan refresh, and compile-all when all volumes are already cached re-compiles cleanly
    const planChangedStatusSpy = vi.fn(async () =>
      makeMockMemberStatus({
        pdf_available: true,
        volume_plans_by_format: { 'portrait-pdf': { '': twoVolPlan } },
        cached_renders_by_volume: {
          'portrait-pdf::::vol-1': {
            content_hash: 'h1',
            compiled_at: '2026-12-06T00:00:00.000Z',
            renderer: 'deterministic-pdf',
            up_to_date: true,
            spec: {
              title: 'Family Archive',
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
            report: makeMockCompiledResponse().report,
            artifacts: makeMockCompiledResponse().artifacts,
          },
          'portrait-pdf::::vol-2': {
            content_hash: 'h2',
            compiled_at: '2026-12-06T00:00:00.000Z',
            renderer: 'deterministic-pdf',
            up_to_date: true,
            spec: {
              title: 'Family Archive',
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
            report: makeMockCompiledResponse().report,
            artifacts: makeMockCompiledResponse().artifacts,
          },
        },
      })
    );
    const planChangedClient = makeMockClient({
      getPrebuiltManifest: vi.fn(async () => null),
      getMemberStatus: planChangedStatusSpy,
      compileMemberBook: vi.fn(async () => {
        throw Object.assign(new Error('Plan shifted'), { code: 'INVALID_VOLUME_NUMBER' });
      }),
    });
    const planChangedEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={planChangedClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    // All volumes are already cached -> compile-all queues all volumes and refreshes on INVALID_VOLUME_NUMBER
    await act(async () => {
      planChangedEl.querySelector<HTMLButtonElement>('[data-testid="member-book-compile-all-btn"]')?.click();
      await Promise.resolve();
      await Promise.resolve();
    });
    expect(planChangedStatusSpy.mock.calls.length).toBeGreaterThanOrEqual(2);

    // Client with neither getPrebuiltManifest nor getMemberStatus degrades cleanly without errors
    const minimalClient: BookPublishingClient = {
      getStatus: vi.fn(async () => null),
      compileBook: vi.fn(async () => makeMockCompiledResponse()),
      estimateCost: vi.fn(async () => {
        throw new Error('unused');
      }),
      submitPrintJob: vi.fn(async () => {
        throw new Error('unused');
      }),
      getJobStatus: vi.fn(async () => {
        throw new Error('unused');
      }),
    };
    const minimalEl = await mount(
      <MemoryRouter>
        <BookPublishingProvider client={minimalClient}>
          <BookDownloadPage />
        </BookPublishingProvider>
      </MemoryRouter>
    );
    expect(minimalEl.querySelector('[role="alert"]')).toBeNull();
  });
});

/** @vitest-environment jsdom */
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  type BookPublishingClient,
  createStaticBookPublishingClient,
} from '../../adapters/bookPublishingClient.js';
import {
  parseUiBookMemberStatusResponse,
  type UiBookCompileResponse,
  type UiBookMemberStatusResponse,
} from '../../lib/bookPublishingModel.js';
import { BookDownloadPage } from './BookDownloadPage.js';
import { BookPublishingProvider } from './BookPublishingContext.js';
import { IndexBookWidget } from './IndexBookWidget.js';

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

    expect(compileMemberBook).toHaveBeenCalledWith({ format: 'portrait-pdf', branchId: 'lincoln' });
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
      'Rebuild Landscape PDF'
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

    expect(container.textContent).toMatch(/PDF book generation has not been enabled/i);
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
    expect(link?.textContent).toContain('Download Book (PDF)');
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

    expect(compileMemberBook).toHaveBeenCalledWith({ format: 'epub' });
    const epubLink = container.querySelector('[data-testid="member-book-download-epub"]');
    expect(epubLink?.getAttribute('href')).toBe('/api/plugins/book-publishing/artifacts/tok_epub');
    expect(epubLink?.textContent).toContain('Download Kindle EPUB');
  });
});

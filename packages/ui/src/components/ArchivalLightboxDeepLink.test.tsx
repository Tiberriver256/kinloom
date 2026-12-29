/** @vitest-environment jsdom */
import { type ArchiveBundle, parseKinloomConfig } from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { ArchiveDataContext, type ArchiveDataContextValue } from '../context/archiveDataContextCore.js';
import { EvidencePage } from '../pages/EvidencePage.js';
import { PersonPage } from '../pages/PersonPage.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from './ArchivalLightbox.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const SITE_CONFIG = parseKinloomConfig({
  schemaVersion: 1,
  site: {
    title: 'Alder Family Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_ARCHIVE',
    footerCredit: 'Built with Kinloom',
  },
  theme: { accent: '#2F5245' },
  brand: { dynamicOg: true },
});

const SAMPLE_BUNDLE: ArchiveBundle = {
  meta: {
    generated_at: '2026-01-01T00:00:00Z',
    build_mode: 'public',
    counts: {
      people: 1,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
      narratives: 0,
      media: 2,
    },
  },
  people: [
    {
      id: 'p-clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      birth_edtf: '1865',
      death_edtf: '1938',
      is_living: false,
      lineage_group: 'ancestor',
      branch: 'alder',
      portrait_url: null,
      has_primary_source: true,
      birth_year: 1865,
      death_year: 1938,
      event_count: 0,
      primary_place_id: null,
    },
  ],
  events: [],
  places: [],
  place_ancestors: {},
  sources: [],
  narratives: [],
  residence_spans: [],
  kinship: [],
  media: [
    {
      id: 'm-portrait-1',
      file: '/media/clara-portrait.jpg',
      kind: 'portrait',
      caption: 'Clara Alder studio portrait',
      date_edtf: '1890',
      person_id: 'p-clara',
      person_slug: 'clara-alder',
      person_name: 'Clara Alder',
    },
    {
      id: 'm-letter-2',
      file: '/media/clara-letter.jpg',
      kind: 'document_scan',
      caption: 'Letter from Portland Harbor',
      date_edtf: '1892',
      person_id: 'p-clara',
      person_slug: 'clara-alder',
      person_name: 'Clara Alder',
      transcription: 'Dear Sister, we arrived safely.',
      callouts: [
        { id: 'sig-top', label: 'Signature in top margin', bbox: [0.1, 0.1, 0.4, 0.2] },
        { label: 'Harbor postmark', bbox: [0.6, 0.1, 0.9, 0.3] },
      ],
    },
  ],
};

function createArchiveDataContextValue(
  overrides?: Partial<ArchiveDataContextValue>
): ArchiveDataContextValue {
  return {
    siteConfig: SITE_CONFIG,
    baseUrl: '/',
    bundle: SAMPLE_BUNDLE,
    capabilities: {
      mode: 'public',
      canEdit: false,
      canUploadMedia: false,
      canManageMembers: false,
      canContribute: false,
      hasAuth: false,
      hasInvites: false,
      hasTalk: false,
      hasRecentChanges: false,
      hasRevisions: false,
    },
    loading: false,
    error: null,
    peopleById: new Map(SAMPLE_BUNDLE.people.map((p) => [p.id, p])),
    peopleBySlug: new Map(SAMPLE_BUNDLE.people.map((p) => [p.slug, p])),
    placesById: new Map(),
    sourcesById: new Map(),
    readableSourceIds: new Set(),
    featuredDocumentId: null,
    pronunciations: {},
    dataSource: {},
    reloadArchive: vi.fn(async () => {}),
    loadMediaChecklist: vi.fn(async () => []),
    mintOgPreviewKey: vi.fn(async () => null),
    ...overrides,
  } as unknown as ArchiveDataContextValue;
}

const LocationProbe: React.FC = () => {
  const loc = useLocation();
  return <output data-testid="location-probe">{`${loc.pathname}${loc.search}`}</output>;
};

describe('ArchivalLightbox share controls and host page URL sync', () => {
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
    vi.restoreAllMocks();
  });

  it('renders Share trigger in lightbox header and copies per-callout deep links with private ?og= key', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const writeText = vi.fn<(text: string) => Promise<void>>(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const mintOgPreviewKey = vi.fn(async () => ({ key: 'v1.signedtestkey' }));
    const items: readonly ArchivalLightboxItem[] = [
      {
        id: 'm-letter-2',
        url: '/media/clara-letter.jpg',
        alt: 'Letter from Portland Harbor',
        caption: 'Letter from Portland Harbor',
        transcription: 'Dear Sister, we arrived safely.',
        callouts: [{ id: 'sig-top', label: 'Signature in top margin', bbox: [0.1, 0.1, 0.4, 0.2] }],
      },
    ];

    const dataCtx = createArchiveDataContextValue({
      bundle: {
        ...SAMPLE_BUNDLE,
        meta: { ...SAMPLE_BUNDLE.meta, build_mode: 'private' },
      },
      session: {
        authenticated: true,
        principal_kind: 'user',
        email: 'editor@example.test',
        display_name: 'Sam Birch',
        role: 'editor',
      } as ArchiveDataContextValue['session'],
      dataSource: {
        mintOgPreviewKey,
      } as unknown as ArchiveDataContextValue['dataSource'],
      capabilities: {
        mode: 'private',
        canEdit: true,
        canUploadMedia: true,
        canManageMembers: false,
        canManageSite: false,
        canContribute: true,
        hasAuth: true,
        hasInvites: true,
        hasTalk: false,
        hasRecentChanges: false,
        hasRevisionHistory: false,
      } as ArchiveDataContextValue['capabilities'],
    });

    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/person/clara-alder?item=m-letter-2']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchiveUiProvider>
              <ArchivalLightbox items={items} activeIndex={0} onClose={vi.fn()} onChangeIndex={vi.fn()} />
            </ArchiveUiProvider>
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });

    // Header share button is present
    const headerShareBtn = container.querySelector('[data-testid="lightbox-header-share-btn"]');
    expect(headerShareBtn).not.toBeNull();

    // Ensure details drawer is open to access ReadingCalloutList and per-callout copy button
    let copyCalloutBtn = container.querySelector(
      '[data-testid="callout-copy-link-0"]'
    ) as HTMLButtonElement | null;
    if (!copyCalloutBtn) {
      const detailsBtn = Array.from(container.querySelectorAll('button')).find((b) =>
        b.textContent?.includes('Details')
      );
      expect(detailsBtn).toBeDefined();
      act(() => {
        detailsBtn?.click();
      });
      copyCalloutBtn = container.querySelector(
        '[data-testid="callout-copy-link-0"]'
      ) as HTMLButtonElement | null;
    }
    expect(copyCalloutBtn).not.toBeNull();

    await act(async () => {
      copyCalloutBtn?.click();
    });

    expect(mintOgPreviewKey).toHaveBeenCalledWith({
      path: '/person/clara-alder?item=m-letter-2&callout=sig-top',
    });
    expect(writeText).toHaveBeenCalledTimes(1);
    const copiedUrl = writeText.mock.calls[0]?.[0] as string;
    expect(copiedUrl).toContain('/person/clara-alder?item=m-letter-2&callout=sig-top&og=v1.signedtestkey');
    expect(copyCalloutBtn?.textContent).toContain('Copied');
  });

  it('hydrates PersonPage lightbox from ?item=&callout= and strips params on close', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const dataCtx = createArchiveDataContextValue();

    await act(async () => {
      root?.render(
        <MemoryRouter initialEntries={['/person/clara-alder?item=m-letter-2&callout=sig-top']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchiveUiProvider>
              <Routes>
                <Route
                  path="/person/:slug"
                  element={
                    <>
                      <PersonPage />
                      <LocationProbe />
                    </>
                  }
                />
              </Routes>
            </ArchiveUiProvider>
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Letter from Portland Harbor');

    const closeBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.getAttribute('aria-label')?.includes('Close') || b.textContent?.includes('Close')
    );
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn?.click();
    });

    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe(
      '/person/clara-alder'
    );
  });

  it('hydrates EvidencePage lightbox from ?item= while preserving ?media= text search filter', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const dataCtx = createArchiveDataContextValue();

    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/evidence?tab=media&media=harbor&item=m-letter-2']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchiveUiProvider>
              <Routes>
                <Route
                  path="/evidence"
                  element={
                    <>
                      <EvidencePage />
                      <LocationProbe />
                    </>
                  }
                />
              </Routes>
            </ArchiveUiProvider>
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(dialog?.textContent).toContain('Letter from Portland Harbor');

    const closeBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.getAttribute('aria-label')?.includes('Close') || b.textContent?.includes('Close')
    );
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn?.click();
    });

    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe(
      '/evidence?tab=media&media=harbor'
    );
  });

  it('opens PersonPage lightbox from UI card click, syncs ?item=, and stays closed when dismissed', async () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const dataCtx = createArchiveDataContextValue();

    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/person/clara-alder']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchiveUiProvider>
              <Routes>
                <Route
                  path="/person/:slug"
                  element={
                    <>
                      <PersonPage />
                      <LocationProbe />
                    </>
                  }
                />
              </Routes>
            </ArchiveUiProvider>
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });

    const mediaCard = container.querySelector<HTMLButtonElement>('button.person-media-card');
    expect(mediaCard).not.toBeNull();
    await act(async () => {
      mediaCard?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });

    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe(
      '/person/clara-alder?item=m-portrait-1'
    );

    const closeBtn = Array.from(dialog?.querySelectorAll('button') ?? []).find(
      (b) => b.getAttribute('aria-label')?.includes('Close') || b.textContent?.includes('Close')
    );
    expect(closeBtn).toBeDefined();
    act(() => {
      closeBtn?.click();
    });

    expect(container.querySelector('dialog')).toBeNull();
    expect(container.querySelector('[data-testid="location-probe"]')?.textContent).toBe(
      '/person/clara-alder'
    );
  });
});

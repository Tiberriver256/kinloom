/** @vitest-environment jsdom */
import {
  type ArchiveBundle,
  type ArchiveEvent,
  deriveArchiveStatus,
  type MediaItem,
  type Person,
  type Place,
  parseKinloomConfig,
} from '@kinloom/core';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveDataContext, type ArchiveDataContextValue } from '../../context/archiveDataContextCore.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from '../ArchivalLightbox.js';
import { LightboxFolioDrawer } from './LightboxFolioDrawer.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

function makePerson(overrides: Partial<Person> = {}): Person {
  return {
    id: 'per_sidney',
    slug: 'sidney-jones',
    full_name: 'Sidney Jones',
    given_name: 'Sidney',
    surname: 'Jones',
    alt_names: [],
    sex: 'F',
    is_living: false,
    lineage_group: 'ancestor',
    birth_edtf: '1898-06-15',
    death_edtf: '1970-03-10',
    portrait_url: null,
    birth_year: 1898,
    death_year: 1970,
    event_count: 1,
    media_count: 1,
    primary_place_id: null,
    ...overrides,
  };
}

function makePlace(overrides: Partial<Place> = {}): Place {
  return {
    id: 'plc_springfield',
    slug: 'springfield-illinois',
    name: 'Springfield',
    full_name: 'Springfield, Illinois, United States',
    place_type: 'town',
    parent_id: null,
    lat: 39.7817,
    lng: -89.6501,
    ...overrides,
  };
}

function makeEvent(overrides: Partial<ArchiveEvent> = {}): ArchiveEvent {
  return {
    id: 'evt_porch',
    title: 'Family reunion',
    scope: 'family',
    event_kind: 'point_event',
    edtf_date: '1922-08-20',
    display_date: 'August 20, 1922',
    year: 1922,
    time_min: 1922,
    time_max: 1922,
    place_id: 'plc_springfield',
    summary: '',
    participants: [],
    sources: [],
    ...overrides,
  };
}

function makeMedia(overrides: Partial<MediaItem> = {}): MediaItem {
  return {
    id: 'med_1922',
    kind: 'family_photo',
    file: '/media/porch-1922.jpg',
    caption: 'Porch gathering in 1922',
    date_edtf: '1922-08-20',
    person_ids: ['per_sidney'],
    event_id: 'evt_porch',
    ...overrides,
  };
}

function makeArchiveContext(params: {
  readonly buildMode?: 'public' | 'private';
  readonly people?: readonly Person[];
  readonly places?: readonly Place[];
  readonly events?: readonly ArchiveEvent[];
  readonly media?: readonly MediaItem[];
}): ArchiveDataContextValue {
  const people = [...(params.people ?? [])];
  const places = [...(params.places ?? [])];
  const events = [...(params.events ?? [])];
  const media = [...(params.media ?? [])];
  const bundle: ArchiveBundle = {
    meta: {
      build_mode: params.buildMode ?? 'public',
      generated_at: '2026-01-01T00:00:00.000Z',
      counts: {
        people: people.length,
        living_redacted: people.filter((p) => p.is_living).length,
        events: events.length,
        residence_spans: 0,
        places: places.length,
        sources: 0,
        media: media.length,
      },
    },
    people,
    events,
    residence_spans: [],
    places,
    place_ancestors: {},
    kinship: [],
    sources: [],
    media,
  };
  const siteConfig = parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Example Archive',
      familyName: 'Example',
      gedcomSourceName: 'EXAMPLE_ARCHIVE',
      footerCredit: 'Built with Kinloom',
    },
  });
  return {
    siteConfig,
    baseUrl: '/',
    dataSource: {
      loadArchive: vi.fn(async () => ({ bundle, etag: null, notModified: false })),
      loadReadings: vi.fn(async () => null),
    },
    adminDataSource: null,
    bundle,
    etag: null,
    loading: false,
    error: null,
    status: deriveArchiveStatus({ loading: false, error: null, bundle }),
    peopleById: new Map(people.map((p) => [p.id, p])),
    peopleBySlug: new Map(people.map((p) => [p.slug, p])),
    placesById: new Map(places.map((p) => [p.id, p])),
    placesBySlug: new Map(places.map((p) => [p.slug, p])),
    sourcesById: new Map(),
    eventsById: new Map(events.map((e) => [e.id, e])),
    readings: null,
    readingsLoading: false,
    readingsError: null,
    readableSourceIds: new Set(),
    featuredDocumentId: null,
    ensureReadings: vi.fn(),
    loadMediaChecklist: vi.fn(async () => []),
    reloadArchive: vi.fn(),
    refreshSession: vi.fn(async () => {}),
    signOut: vi.fn(),
    signingOut: false,
    session: null,
    capabilities: {
      canEdit: false,
      canUploadMedia: false,
      hasRevisionHistory: false,
      hasTalk: false,
      canManageSite: false,
      hasMediaChecklist: false,
    },
    authProviders: {
      google: false,
      magicLink: false,
    },
    pronunciations: {},
    setPronunciations: vi.fn(),
  };
}

function makeDrawerProps(overrides: Partial<React.ComponentProps<typeof LightboxFolioDrawer>> = {}) {
  const item: ArchivalLightboxItem = {
    id: 'med_1922',
    url: '/media/porch-1922.jpg',
    alt: 'Porch gathering in 1922',
    caption: 'Porch gathering in 1922',
    kind: 'family_photo',
    kindLabel: 'Family Photo',
    dateLabel: 'August 20, 1922',
  };
  return {
    item,
    headerTitle: 'Porch gathering in 1922',
    isOpen: true,
    isZoomable: true,
    zoom: 1,
    rotation: 0 as const,
    opticalFilter: 'original' as const,
    rulerOn: false,
    onToggleOpen: vi.fn(),
    onClose: vi.fn(),
    onRotate: vi.fn(),
    onSetFilter: vi.fn(),
    onToggleRuler: vi.fn(),
    onSelectQuadrant: vi.fn(),
    onResetView: vi.fn(),
    ...overrides,
  };
}

describe('LightboxFolioDrawer age-at-capture badges and offline location mini-map', () => {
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

  it('renders exact and approximate age badges, suppresses living ages in public mode, and renders the offline mini-map with router links', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const sidney = makePerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      birth_edtf: '1898-06-15',
      death_edtf: '1970-03-10',
    });
    const zhang = makePerson({
      id: 'per_zhang',
      slug: 'zhang-wei',
      full_name: 'Zhang Wei',
      birth_edtf: '1895~',
      death_edtf: '1965',
      birth_year: 1895,
      death_year: 1965,
    });
    const alexLiving = makePerson({
      id: 'per_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1902-05-01',
      death_edtf: '',
      birth_year: 1902,
      death_year: null,
    });
    const redacted = makePerson({
      id: 'per_living',
      slug: 'living-1',
      full_name: 'Living',
      is_living: true,
      birth_edtf: '',
      death_edtf: '',
      birth_year: null,
      death_year: null,
    });

    const dataCtx = makeArchiveContext({
      buildMode: 'public',
      people: [sidney, zhang, alexLiving, redacted],
      places: [makePlace()],
      events: [makeEvent()],
      media: [
        makeMedia({
          id: 'med_1922',
          date_edtf: '1922-08-20',
          person_ids: ['per_sidney', 'per_zhang', 'per_alex', 'per_living'],
          event_id: 'evt_porch',
        }),
      ],
    });

    const onClose = vi.fn();
    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/evidence']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <LightboxFolioDrawer {...makeDrawerProps({ onClose })} />
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });

    const peopleSection = container.querySelector('[data-testid="lightbox-tagged-people"]');
    expect(peopleSection).not.toBeNull();
    const rows = Array.from(peopleSection?.querySelectorAll('li') ?? []);
    expect(rows).toHaveLength(4);

    // Sidney: exact age 24, clickable link to /person/sidney-jones
    expect(rows[0]?.querySelector('a')?.getAttribute('href')).toBe('/person/sidney-jones');
    expect(rows[0]?.querySelector('[data-testid="lightbox-person-age-badge"]')?.textContent).toBe('age 24');

    // Zhang Wei: approximate age ~27 with screen-reader accessible label
    const zhangBadge = rows[1]?.querySelector('[data-testid="lightbox-person-age-badge"]');
    expect(zhangBadge?.querySelector('[aria-hidden="true"]')?.textContent).toBe('age ~27');
    expect(zhangBadge?.textContent).toContain('approximately age 27');

    // Alex Garcia (living in public mode): NO age badge rendered
    expect(rows[2]?.querySelector('a')?.textContent).toBe('Alex Garcia');
    expect(rows[2]?.querySelector('[data-testid="lightbox-person-age-badge"]')).toBeNull();

    // Redacted Living placeholder: plain span (no link) and NO age badge
    expect(rows[3]?.querySelector('a')).toBeNull();
    expect(rows[3]?.textContent).toBe('Living');
    expect(rows[3]?.querySelector('[data-testid="lightbox-person-age-badge"]')).toBeNull();

    // Offline SVG mini-map card
    const miniMap = container.querySelector('[data-testid="lightbox-location-minimap"]');
    expect(miniMap).not.toBeNull();
    const svg = miniMap?.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe(
      'Offline location map showing Springfield, Illinois, United States at 39.78° N, 89.65° W'
    );
    expect(miniMap?.textContent).toContain('Springfield');
    expect(miniMap?.textContent).toContain('Illinois, United States');
    expect(miniMap?.textContent).toContain('39.78° N, 89.65° W');

    const placeLink = miniMap?.querySelector('a[href="/place/springfield-illinois"]') as HTMLAnchorElement;
    const mapLink = miniMap?.querySelector('a[href="/map?place=springfield-illinois"]') as HTMLAnchorElement;
    expect(placeLink).not.toBeNull();
    expect(mapLink).not.toBeNull();
    expect(mapLink.textContent).toBe('Open on Map');

    // Clicking place link invokes onClose cleanly
    act(() => {
      placeLink.click();
    });
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('shows living-person age in private mode, suppresses memorial/gravestone ages, and skips uncluttered sections when unlocated or untagged', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const sidney = makePerson({ id: 'per_sidney', birth_edtf: '1898-06-15', death_edtf: '1970-03-10' });
    const alexLiving = makePerson({
      id: 'per_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      is_living: true,
      birth_edtf: '1990-05-01',
      death_edtf: '',
      birth_year: 1990,
      death_year: null,
    });

    const privateCtx = makeArchiveContext({
      buildMode: 'private',
      people: [sidney, alexLiving],
      places: [],
      events: [],
      media: [
        makeMedia({
          id: 'med_private_photo',
          date_edtf: '2020-06-01',
          person_ids: ['per_alex'],
          event_id: null,
        }),
        makeMedia({
          id: 'med_gravestone',
          kind: 'headstone',
          caption: 'Sidney Jones gravestone marker',
          date_edtf: '1971',
          person_ids: ['per_sidney'],
          event_id: null,
        }),
        makeMedia({
          id: 'med_untagged_unlocated',
          kind: 'document_scan',
          caption: 'Undated deed scan',
          date_edtf: '',
          person_ids: [],
          event_id: null,
        }),
      ],
    });

    // Private mode living person gets exact age 30 and no mini-map when unlocated
    act(() => {
      root?.render(
        <ArchiveDataContext.Provider value={privateCtx}>
          <LightboxFolioDrawer
            {...makeDrawerProps({
              item: {
                id: 'med_private_photo',
                url: '/media/private.jpg',
                alt: 'Private photo',
                caption: 'Private family photo',
              },
            })}
          />
        </ArchiveDataContext.Provider>
      );
    });

    expect(container.querySelector('[data-testid="lightbox-person-age-badge"]')?.textContent).toBe('age 30');
    // Outside router: fallback <a href="/person/alex-garcia">
    expect(container.querySelector('a[href="/person/alex-garcia"]')?.textContent).toBe('Alex Garcia');
    expect(container.querySelector('[data-testid="lightbox-location-minimap"]')).toBeNull();

    // Gravestone / memorial suppresses age badge
    act(() => {
      root?.render(
        <ArchiveDataContext.Provider value={privateCtx}>
          <LightboxFolioDrawer
            {...makeDrawerProps({
              item: {
                id: 'med_gravestone',
                url: '/media/headstone.jpg',
                alt: 'Gravestone',
                caption: 'Sidney Jones gravestone marker',
                kind: 'headstone',
              },
            })}
          />
        </ArchiveDataContext.Provider>
      );
    });
    expect(container.querySelector('[data-testid="lightbox-tagged-people"]')?.textContent).toContain(
      'Sidney Jones'
    );
    expect(container.querySelector('[data-testid="lightbox-person-age-badge"]')).toBeNull();

    // Untagged & unlocated item omits both sections cleanly
    act(() => {
      root?.render(
        <ArchiveDataContext.Provider value={privateCtx}>
          <LightboxFolioDrawer
            {...makeDrawerProps({
              item: {
                id: 'med_untagged_unlocated',
                url: '/media/deed.jpg',
                alt: 'Deed scan',
                caption: 'Undated deed scan',
              },
            })}
          />
        </ArchiveDataContext.Provider>
      );
    });
    expect(container.querySelector('[data-testid="lightbox-tagged-people"]')).toBeNull();
    expect(container.querySelector('[data-testid="lightbox-location-minimap"]')).toBeNull();
  });

  it('renders Southern/Western Hemisphere mini-map outside Router inside ArchivalLightbox and omits drawer content when closed', () => {
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const items: readonly ArchivalLightboxItem[] = [
      {
        id: 'med_buenos_aires',
        url: '/media/ba-harbor.jpg',
        alt: 'Harbor postcard from Buenos Aires',
        caption: 'Harbor postcard from Buenos Aires',
        kind: 'record_scan',
        dateEdtf: '1922',
        place: {
          name: 'Buenos Aires',
          full_name: 'Buenos Aires, Argentina',
          lat: -34.6037,
          lng: -58.3816,
        },
        people: [
          {
            id: 'per_sidney',
            full_name: 'Sidney Jones',
            is_living: false,
            birth_edtf: '1898',
          },
        ],
      },
    ];

    const onClose = vi.fn();
    act(() => {
      root?.render(
        <ArchivalLightbox items={items} activeIndex={0} onClose={onClose} onChangeIndex={vi.fn()} />
      );
    });

    // record_scan opens drawer by default on wide viewport
    const miniMap = container.querySelector('[data-testid="lightbox-location-minimap"]');
    expect(miniMap).not.toBeNull();
    expect(miniMap?.textContent).toContain('Buenos Aires');
    expect(miniMap?.textContent).toContain('Argentina');
    expect(miniMap?.textContent).toContain('34.60° S, 58.38° W');

    const svg = miniMap?.querySelector('svg');
    expect(svg?.getAttribute('role')).toBe('img');
    expect(svg?.getAttribute('aria-label')).toBe(
      'Offline location map showing Buenos Aires, Argentina at 34.60° S, 58.38° W'
    );
    const pinCircles = Array.from(svg?.querySelectorAll('circle') ?? []);
    expect(pinCircles[1]?.getAttribute('cx')).toBe('81.1');
    expect(pinCircles[1]?.getAttribute('cy')).toBe('83.1');

    // No slug -> place name rendered as text span, and map link points to /map via native <a>
    expect(miniMap?.querySelector('a[href="/map"]')?.textContent).toBe('Open on Map');
    expect(container.querySelector('[data-testid="lightbox-person-age-badge"]')?.textContent).toContain(
      'age ~24'
    );

    // Closed drawer does not render tagged people or mini-map
    act(() => {
      root?.render(<LightboxFolioDrawer {...makeDrawerProps({ isOpen: false, item: items[0]! })} />);
    });
    expect(container.querySelector('[data-testid="lightbox-tagged-people"]')).toBeNull();
    expect(container.querySelector('[data-testid="lightbox-location-minimap"]')).toBeNull();
  });

  it('copies archival citations with clipboard feedback and handles ArchivalLightbox share-kind labels and callout cancel behavior', () => {
    vi.useFakeTimers();
    container = document.createElement('div');
    document.body.appendChild(container);
    root = createRoot(container);

    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: { writeText },
    });

    const citedItem: ArchivalLightboxItem = {
      id: 'med_cited',
      url: '/media/deed-1900.jpg',
      alt: 'Land deed',
      caption: 'County land deed',
      citation: 'County Recorder Vol. 4, p. 18',
      transcription: 'Recorded on this tenth day of May',
    };

    act(() => {
      root?.render(<LightboxFolioDrawer {...makeDrawerProps({ item: citedItem, isOpen: true })} />);
    });

    expect(container.textContent).toContain('County Recorder Vol. 4, p. 18');
    const copyBtn = Array.from(container.querySelectorAll('button')).find((b) =>
      b.textContent?.includes('Copy Citation')
    );
    expect(copyBtn).toBeDefined();

    act(() => {
      copyBtn?.click();
    });
    expect(writeText).toHaveBeenCalledWith('County Recorder Vol. 4, p. 18');
    expect(copyBtn?.textContent).toBe('Copied Citation');

    act(() => {
      vi.advanceTimersByTime(1900);
    });
    expect(copyBtn?.textContent).toBe('Copy Citation');

    // Clipboard unavailable fallback still toggles copied feedback cleanly
    Object.defineProperty(navigator, 'clipboard', {
      configurable: true,
      value: undefined,
    });
    act(() => {
      copyBtn?.click();
    });
    expect(copyBtn?.textContent).toBe('Copied Citation');
    act(() => {
      vi.advanceTimersByTime(1900);
    });

    // Closed drawer with transcription shows "Read the Handwriting" mobile handle CTA
    act(() => {
      root?.render(<LightboxFolioDrawer {...makeDrawerProps({ item: citedItem, isOpen: false })} />);
    });
    expect(container.textContent).toContain('Read the Handwriting');

    // ArchivalLightbox: share kind resolved from kindLabel fallback + unmatched calloutId + cancel event on custom callout
    const dataCtx = makeArchiveContext({
      buildMode: 'public',
      people: [],
      places: [],
      events: [],
      media: [],
    });
    const labelItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'med_label_portrait',
        url: '/media/p.jpg',
        alt: 'Portrait scan',
        caption: 'Studio portrait',
        kindLabel: 'Archival Portrait',
      },
      {
        id: 'med_label_doc',
        url: '/media/d.jpg',
        alt: 'Document scan',
        caption: 'Letter page',
        kindLabel: 'Historical Document',
        callouts: [{ id: 'c1', label: 'Signature', bbox: [0.1, 0.2, 0.3, 0.2] }],
      },
    ];

    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/evidence']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchivalLightbox
              items={labelItems}
              activeIndex={0}
              initialCallout={{ key: 'missing-id', calloutId: 'nonexistent' }}
              onClose={vi.fn()}
              onChangeIndex={vi.fn()}
            />
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });
    expect(container.querySelector('[data-testid="lightbox-header-share-btn"]')).not.toBeNull();

    // Switch to document item with custom bbox callout and dispatch native dialog cancel event
    act(() => {
      root?.render(
        <MemoryRouter initialEntries={['/evidence']}>
          <ArchiveDataContext.Provider value={dataCtx}>
            <ArchivalLightbox
              items={labelItems}
              activeIndex={1}
              initialCallout={{ key: 'custom-bbox', bbox: [0.1, 0.1, 0.2, 0.2] }}
              onClose={vi.fn()}
              onChangeIndex={vi.fn()}
            />
          </ArchiveDataContext.Provider>
        </MemoryRouter>
      );
    });
    const dialog = container.querySelector('dialog');
    expect(dialog).not.toBeNull();
    const cancelEvent = new Event('cancel', { cancelable: true });
    act(() => {
      dialog?.dispatchEvent(cancelEvent);
    });
    expect(cancelEvent.defaultPrevented).toBe(true);

    // Zoomed-in drawer with singleKeyShortcutsEnabled={false}
    act(() => {
      root?.render(
        <LightboxFolioDrawer
          {...makeDrawerProps({ item: citedItem, isOpen: true, zoom: 2, singleKeyShortcutsEnabled: false })}
        />
      );
    });
    expect(container.textContent).toContain('Single-key shortcuts off');

    vi.useRealTimers();
  });
});

/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, MediaItem, Person, SourceRecord } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchivalPhotoFrame } from '../../components/atoms/ArchivalPhotoFrame.js';
import { MilestoneStoryCard } from '../../components/MilestoneStoryCard.js';
import { ArchiveProvider } from '../../context/ArchiveProvider.js';
import { PersonLifeTimelineSection } from './PersonLifeTimelineSection.js';
import { PersonMediaLightbox, PersonMediaSection } from './PersonMediaSection.js';
import { formatPersonHeaderLifespan } from './PersonProfileHeader.js';
import type { PersonLightboxState } from './personViewModel.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const roots: Array<{ root: Root; container: HTMLDivElement }> = [];

afterEach(() => {
  while (roots.length > 0) {
    const entry = roots.pop();
    if (!entry) break;
    act(() => {
      entry.root.unmount();
    });
    entry.container.remove();
  }
  vi.restoreAllMocks();
});

const SITE_CONFIG = parseKinloomConfig({
  site: { title: 'Lincoln Archive', familyName: 'Lincoln', gedcomSourceName: 'LINCOLN' },
});

const SAMPLE_MEDIA: readonly MediaItem[] = [
  {
    id: 'm1',
    kind: 'portrait',
    file: '/media/abe.jpg',
    caption: 'Mathew Brady Portrait',
    date_edtf: '1860/1864',
    provenance: 'Library of Congress',
  },
  {
    id: 'm2',
    kind: 'document_scan',
    file: '/media/deed.pdf',
    caption: 'Springfield Deed PDF',
    provenance: 'County Recorder',
  },
  {
    id: 'm3',
    kind: 'audio_oral_history',
    file: '/media/story.mp3',
    caption: 'Recorded Reminiscence',
    provenance: 'Family Tape',
  },
];

const EMPTY_BUNDLE: ArchiveBundle = {
  meta: {
    build_mode: 'public',
    generated_at: '2026-01-01T00:00:00Z',
    counts: {
      people: 0,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
    },
  },
  people: [],
  places: [],
  events: [],
  residence_spans: [],
  place_ancestors: {},
  sources: [],
  kinship: [],
  narratives: [],
  media: [...SAMPLE_MEDIA],
};

function mount(el: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => {
    root.render(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={EMPTY_BUNDLE}>
          {el}
        </ArchiveProvider>
      </MemoryRouter>
    );
  });
  return container;
}

const LightboxHarness: React.FC<{
  initialState: PersonLightboxState;
  media?: readonly MediaItem[];
}> = ({ initialState, media = SAMPLE_MEDIA }) => {
  const [state, setState] = useState<PersonLightboxState>(initialState);
  const [showAll, setShowAll] = useState(false);
  return (
    <div>
      <PersonMediaSection
        personMedia={media}
        baseUrl=""
        showAllMedia={showAll}
        onToggleShowAll={() => {
          setShowAll((v) => !v);
        }}
        onOpenGalleryIndex={(index) => {
          setState({ kind: 'gallery', index });
        }}
      />
      <PersonMediaLightbox lightbox={state} personMedia={media} baseUrl="" onSetLightbox={setState} />
    </div>
  );
};

describe('PersonProfileHeader lifespan typography, PersonMediaLightbox & ArchivalPhotoFrame', () => {
  it('formats person header lifespans in calm human-readable EDTF across exact, approximate, uncertain, decade, interval, and unknown dates', () => {
    expect(formatPersonHeaderLifespan('1622', '1690')).toBe('1622–1690');
    expect(formatPersonHeaderLifespan('1809-02-12', '1865-04-15')).toBe('Feb 12, 1809 – Apr 15, 1865');
    expect(formatPersonHeaderLifespan('1615~', '1703-06-09/1705-10-05')).toBe('c. 1615 – 1703–1705');
    expect(formatPersonHeaderLifespan('1615%', '1703-06-09/1703-10-05')).toBe('c. 1615 – Jun 9–Oct 5, 1703');
    expect(formatPersonHeaderLifespan('1703-06/1703-10', '1780?')).toBe('Jun–Oct 1703 – est. 1780');
    expect(formatPersonHeaderLifespan('188X', '1950?')).toBe('1880s – est. 1950');
    expect(formatPersonHeaderLifespan('188X~', '195X')).toBe('c. 1880s – 1950s');
    expect(formatPersonHeaderLifespan('/1700', '1775/')).toBe('Bef. 1700 – Aft. 1775');
    expect(formatPersonHeaderLifespan('../1700', '1775/..')).toBe('Bef. 1700 – Aft. 1775');
    expect(formatPersonHeaderLifespan('1703-06-09~/1705-10-05', '1780')).toBe('c. 1703–1705 – 1780');
    expect(formatPersonHeaderLifespan('1703-06-09?/1705-10-05', '1780')).toBe('est. 1703–1705 – 1780');
    expect(formatPersonHeaderLifespan('../..', '')).toBe('?–?');
    expect(formatPersonHeaderLifespan('', '')).toBe('?–?');
  });

  it('supports scroll-margin-top, unified ArchivalLightbox zoom/pan/folio drawer, horizontal swipe navigation, show-all toggle, single-item mode, and non-zoomable PDF/audio guards', async () => {
    const nineMedia: readonly MediaItem[] = [
      ...SAMPLE_MEDIA,
      ...Array.from({ length: 6 }, (_, idx) => ({
        id: `extra_${idx}`,
        kind: 'family_photo' as const,
        file: `/media/extra-${idx}.jpg`,
        caption: `Extra Photo ${idx + 1}`,
        provenance: 'Family Album',
      })),
    ];
    document.body.style.overflow = '';
    const container = mount(<LightboxHarness initialState={{ kind: 'closed' }} media={nineMedia} />);
    const mediaSection = container.querySelector<HTMLElement>('#person-media');
    expect(mediaSection?.style.scrollMarginTop).toContain('--topbar-height');
    expect(document.body.style.overflow).toBe('');

    // Initially caps at 8 cards with Show All 9 toggle
    const showAllBtn = [...container.querySelectorAll<HTMLButtonElement>('#person-media button')].find((b) =>
      b.textContent?.includes('Show All 9')
    );
    expect(showAllBtn).not.toBeUndefined();
    act(() => {
      showAllBtn?.click();
    });
    expect(
      [...container.querySelectorAll<HTMLButtonElement>('#person-media button')].some((b) =>
        b.textContent?.includes('Show Fewer')
      )
    ).toBe(true);

    // Click first card in grid to open unified ArchivalLightbox at index 0 (image)
    const gridCards = container.querySelectorAll<HTMLButtonElement>(
      '#person-media [class*="person-media-card"]'
    );
    await act(async () => {
      gridCards[0]?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    expect(document.body.style.overflow).toBe('hidden');
    expect(container.textContent).toContain('1 / 9');
    expect(container.textContent).toContain('Date: 1860–1864');

    const dialog = container.querySelector<HTMLDialogElement>('dialog');
    expect(dialog).not.toBeNull();

    // Zoom via button, keyboard '-', '+', '0'
    const zoomInBtn = container.querySelector<HTMLButtonElement>('button[aria-label="Zoom in"]');
    expect(zoomInBtn?.textContent).toBe('+');
    act(() => {
      zoomInBtn?.click();
    });
    expect(container.textContent).toContain('150%');

    // While zoomed in, horizontal swipe pans instead of advancing slide
    const stage = container.querySelector<HTMLElement>('[class*="archival-lightbox-stage"]');
    act(() => {
      stage?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 250, clientY: 180, bubbles: true }));
      stage?.dispatchEvent(new MouseEvent('pointerup', { clientX: 120, clientY: 180, bubbles: true }));
    });
    expect(container.textContent).toContain('1 / 9');

    // Reset zoom via keyboard '0', zoom via '+', reset via '-'
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '0', bubbles: true }));
    });
    expect(container.textContent).toContain('100%');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '+', bubbles: true }));
    });
    expect(container.textContent).toContain('150%');
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: '-', bubbles: true }));
    });
    expect(container.textContent).toContain('100%');

    // Toggle Reverse-Side Folio drawer and verify Document & Lens tools
    const detailsBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Details — toggle archival details"]'
    );
    act(() => {
      detailsBtn?.click();
    });
    expect(container.textContent).toContain('Document & Lens Tools');
    expect(container.textContent).toContain('Copy Citation');

    // At 1x zoom, horizontal swipe left advances to item 2 (PDF — non-zoomable), swipe right steps back
    act(() => {
      stage?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 260, clientY: 180, bubbles: true }));
      stage?.dispatchEvent(new MouseEvent('pointerup', { clientX: 140, clientY: 184, bubbles: true }));
    });
    expect(container.textContent).toContain('2 / 9');
    expect(container.textContent).toContain('Springfield Deed PDF');
    expect(container.querySelector('button[aria-label="Zoom in"]')).toBeNull();

    // Swipe right goes back to item 1, ArrowRight advances to item 2, ArrowRight to item 3 (audio)
    act(() => {
      stage?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 120, clientY: 180, bubbles: true }));
      stage?.dispatchEvent(new MouseEvent('pointerup', { clientX: 250, clientY: 182, bubbles: true }));
    });
    expect(container.textContent).toContain('1 / 9');

    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowRight', bubbles: true }));
    });
    expect(container.textContent).toContain('3 / 9');
    expect(container.querySelector('button[aria-label="Zoom in"]')).toBeNull();

    // ArrowLeft steps back cleanly
    act(() => {
      dialog?.dispatchEvent(new KeyboardEvent('keydown', { key: 'ArrowLeft', bubbles: true }));
    });
    expect(container.textContent).toContain('2 / 9');

    // Cancelled swipe is a no-op; Next / Prev buttons step cleanly
    act(() => {
      stage?.dispatchEvent(new MouseEvent('pointerdown', { clientX: 260, clientY: 180, bubbles: true }));
      stage?.dispatchEvent(new MouseEvent('pointercancel', { clientX: 100, clientY: 180, bubbles: true }));
    });
    expect(container.textContent).toContain('2 / 9');

    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Next photo"]')?.click();
    });
    expect(container.textContent).toContain('3 / 9');
    act(() => {
      container.querySelector<HTMLButtonElement>('button[aria-label="Previous photo"]')?.click();
    });
    expect(container.textContent).toContain('2 / 9');

    // Close button restores body scroll
    const closeDialogBtn = [...container.querySelectorAll<HTMLButtonElement>('dialog button')].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    expect(closeDialogBtn).not.toBeUndefined();
    act(() => {
      closeDialogBtn?.click();
    });
    expect(document.body.style.overflow).toBe('');

    // Single-item lightbox mode omits counter and closes via Close
    const singleContainer = mount(
      <LightboxHarness initialState={{ kind: 'single', media: SAMPLE_MEDIA[0] as MediaItem }} />
    );
    expect(singleContainer.textContent).toContain('Mathew Brady Portrait');
    expect(singleContainer.textContent).not.toContain('1 / 3');
    const closeBtn = [...singleContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Close'
    );
    act(() => {
      closeBtn?.click();
    });
    expect(singleContainer.querySelector('dialog')).toBeNull();
  });

  it('opens and closes ArchivalPhotoFrame both with a real archival photo and as a needed-photo placeholder', () => {
    const container = mount(
      <div>
        <ArchivalPhotoFrame caption="Homestead Porch, 1885" photoUrl="/media/homestead.jpg" />
        <ArchivalPhotoFrame caption="Wedding Portrait, 1912" photoUrl={null} />
      </div>
    );

    const frameButtons = container.querySelectorAll<HTMLButtonElement>('button');
    expect(frameButtons.length).toBe(2);

    // Open real photo frame -> renders ARCHIVAL PHOTOGRAPH · ZOOM VIEW + figure caption, closes via Close [Esc]
    act(() => {
      frameButtons[0]?.click();
    });
    expect(container.textContent).toContain('ARCHIVAL PHOTOGRAPH · ZOOM VIEW');
    expect(container.querySelector('figcaption')?.textContent).toBe('Homestead Porch, 1885');

    const closeBtn = [...container.querySelectorAll<HTMLButtonElement>('dialog button')].find((b) =>
      b.textContent?.includes('Close [Esc]')
    );
    act(() => {
      closeBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();

    // Open placeholder frame -> renders ARCHIVAL PHOTOGRAPH NEEDED, closes via Escape / backdrop button
    act(() => {
      frameButtons[1]?.click();
    });
    expect(container.textContent).toContain('ARCHIVAL PHOTOGRAPH NEEDED');
    expect(container.textContent).toContain('No Photograph Archived Yet');

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('dialog')).toBeNull();

    // Re-open placeholder frame and close via backdrop button
    act(() => {
      frameButtons[1]?.click();
    });
    const backdropBtn = container.querySelector<HTMLButtonElement>(
      'button[aria-label="Close archival photograph lightbox"]'
    );
    act(() => {
      backdropBtn?.click();
    });
    expect(container.querySelector('dialog')).toBeNull();
  });

  it('renders privacy-accurate empty state for redacted living placeholders and explicit disclosure chevron in MilestoneStoryCard', () => {
    const redactedPerson: Person = {
      id: 'p_living_redacted',
      slug: 'living',
      full_name: 'Living',
      given_name: 'Living',
      surname: '',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '',
      death_edtf: '',
      portrait_url: null,
      birth_year: null,
      death_year: null,
      event_count: 0,
      media_count: 0,
      primary_place_id: null,
    };

    const cardRefs = { current: new Map<string, HTMLElement>() };
    const timelineContainer = mount(
      <PersonLifeTimelineSection
        person={redactedPerson}
        personEvents={[]}
        activeEvent={null}
        scrubberItems={[]}
        placesById={new Map()}
        sourcesById={new Map<string, SourceRecord>()}
        alsoHere={[]}
        canEdit={true}
        cardRefs={cardRefs}
        onSelectEventId={vi.fn()}
        onPivotPerson={vi.fn()}
        onOpenEdit={vi.fn()}
      />
    );
    expect(timelineContainer.textContent).toContain(
      'Timeline details are kept private for living relatives.'
    );
    expect(timelineContainer.textContent).not.toContain('No dated events recorded yet for Living.');
    expect(timelineContainer.querySelector('a')?.getAttribute('href')).toBe('/tree');

    const onPivot = vi.fn();
    const storyContainer = mount(
      <MilestoneStoryCard
        event={{
          id: 'ev_1850',
          title: 'Birth of Willie Lincoln',
          summary: 'Born in Springfield.',
          event_kind: 'point_event',
          scope: 'personal',
          category: 'birth',
          edtf_date: '1850-12-21',
          display_date: 'Dec 21, 1850',
          year: 1850,
          time_min: 1850,
          time_max: 1850,
          place_id: null,
          participants: [],
          sources: [],
        }}
        place={undefined}
        isActive={true}
        sourcesById={new Map()}
        onSelect={vi.fn()}
        alsoHere={[
          {
            person: {
              ...redactedPerson,
              id: 'p_abe',
              slug: 'abraham-lincoln',
              full_name: 'Abraham Lincoln',
              is_living: false,
            },
            kinshipLabel: 'Father',
            tier: 'Confirmed',
            distanceMiles: 0,
            sameHousehold: true,
            kinshipRank: 1,
            placeId: null,
            matchedEventId: null,
          },
        ]}
        onPivotPerson={onPivot}
      />
    );

    const summary = storyContainer.querySelector('details summary');
    expect(summary?.textContent).toContain('▸');
    expect(summary?.textContent).toContain('Also here');
  });

  it('contains long EDTF date ranges inside mobile media and recipe cards without horizontal overflow', () => {
    const longRangeMedia: readonly MediaItem[] = [
      {
        id: 'm_range',
        kind: 'record_scan',
        file: '/media/discharge-scan.jpg',
        caption: 'Service Discharge Ledger',
        date_edtf: '1945-05-27/1945-11-06',
        provenance: 'National Archives',
      },
    ];
    const container = mount(<LightboxHarness initialState={{ kind: 'closed' }} media={longRangeMedia} />);
    const card = container.querySelector<HTMLButtonElement>('#person-media [class*="person-media-card"]');
    const meta = card?.querySelector<HTMLElement>('[class*="person-media-card-meta"]');
    const year = meta?.querySelector<HTMLElement>('[class*="person-media-year"]');
    expect(meta?.textContent).toContain('Record Scan');
    expect(year?.textContent).toBe('1945-05-27–1945-11-06');

    const here = dirname(fileURLToPath(import.meta.url));
    const mediaCss = readFileSync(resolve(here, '../../components/MediaGallery.module.css'), 'utf8');
    const recipesCss = readFileSync(resolve(here, '../../plugins/recipes/Recipes.module.css'), 'utf8');

    const blockFor = (css: string, selector: string): string => {
      const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const match = css.match(new RegExp(`${escaped}\\s*\\{([^}]*)\\}`));
      return match?.[1] ?? '';
    };

    expect(blockFor(mediaCss, '.person-media-grid')).toContain('minmax(min(156px, 100%), 1fr)');
    const cardBlock = blockFor(mediaCss, '.person-media-card');
    expect(cardBlock).toContain('min-width: 0;');
    expect(cardBlock).toContain('width: 100%;');
    expect(cardBlock).toContain('max-width: 100%;');

    const metaBlock = blockFor(mediaCss, '.person-media-card-meta');
    expect(metaBlock).toContain('flex-wrap: wrap;');
    expect(metaBlock).toContain('min-width: 0;');
    expect(metaBlock).toContain('max-width: 100%;');

    const yearBlock = blockFor(mediaCss, '.person-media-year');
    expect(yearBlock).not.toContain('white-space: nowrap');
    expect(yearBlock).toContain('overflow-wrap: anywhere;');

    const recipeCardBlock = blockFor(recipesCss, '.recipe-gallery-card');
    expect(recipeCardBlock).toContain('min-width: 0;');
    expect(recipeCardBlock).toContain('max-width: 100%;');
  });
});

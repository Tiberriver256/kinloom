/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, MediaItem, Person } from '@kinloom/core';
import { parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act, useState } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { EvidenceMediaGrid } from '../pages/evidence/EvidenceMediaChecklist.js';
import { PersonMediaLightbox, PersonMediaSection } from '../pages/person/PersonMediaSection.js';
import type { PersonLightboxState } from '../pages/person/personViewModel.js';
import { resolveCitationMediaLightboxState } from '../pages/person/usePersonPageState.js';
import { ArchivalLightbox, type ArchivalLightboxItem } from './ArchivalLightbox.js';
import {
  ArchivalMarkdown,
  extractArchivalMarkdownPlainText,
  type OpenMediaOptions,
} from './ArchivalMarkdown.js';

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

const CENSUS_SCAN: MediaItem = {
  id: 'med_census_1850',
  kind: 'record_scan',
  file: '/media/census-1850.jpg',
  caption: '1850 Federal Census, Springfield, Illinois',
  person_ids: ['p_deceased'],
  transcription: 'Line 32: Abram Lincoln, age 40, Attorney at Law.',
  callouts: [
    {
      id: 'lincoln-row',
      label: 'Zoom to Lincoln household',
      note: 'Lines 32 to 35 list Abram, Mary, and Robert Lincoln.',
      bbox: [0.06, 0.745, 0.89, 0.09],
    },
  ],
};

const PATENT_DRAWING: MediaItem = {
  id: 'med_patent_drawing',
  kind: 'document_scan',
  file: '/media/patent-drawing.jpg',
  caption: 'Patent drawing for buoying river vessels',
  person_ids: ['p_deceased'],
};

const PORTRAIT_PHOTO: MediaItem = {
  id: 'med_portrait_abe',
  kind: 'portrait',
  file: '/media/portrait-abe.jpg',
  caption: 'Alexander Gardner portrait',
  person_ids: ['p_deceased'],
};

const LIVING_SCAN: MediaItem = {
  id: 'med_living_scan',
  kind: 'document_scan',
  file: '/media/living-private.jpg',
  caption: 'Private living record that must never render',
  person_ids: ['p_living'],
};

const PEOPLE_BY_ID = new Map<string, Person>([
  [
    'p_deceased',
    {
      id: 'p_deceased',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'M',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1809-02-12',
      death_edtf: '1865-04-15',
      portrait_url: null,
      birth_year: 1809,
      death_year: 1865,
      event_count: 1,
      primary_place_id: null,
    },
  ],
  [
    'p_living',
    {
      id: 'p_living',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'U',
      is_living: true,
      lineage_group: 'descendant',
      birth_edtf: '1990',
      death_edtf: '',
      portrait_url: null,
      birth_year: 1990,
      death_year: null,
      event_count: 0,
      primary_place_id: null,
    },
  ],
]);

const BUNDLE: ArchiveBundle = {
  meta: {
    build_mode: 'public',
    generated_at: '2026-01-01T00:00:00Z',
    counts: {
      people: 1,
      living_redacted: 0,
      events: 0,
      residence_spans: 0,
      places: 0,
      sources: 0,
    },
  },
  people: [...PEOPLE_BY_ID.values()],
  places: [],
  events: [],
  residence_spans: [],
  place_ancestors: {},
  sources: [],
  kinship: [],
  narratives: [],
  media: [CENSUS_SCAN, PATENT_DRAWING, PORTRAIT_PHOTO],
};

function mount(el: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  roots.push({ root, container });
  act(() => {
    root.render(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={BUNDLE}>
          {el}
        </ArchiveProvider>
      </MemoryRouter>
    );
  });
  return container;
}

const StripToLightboxHarness: React.FC<{ readonly markdown: string }> = ({ markdown }) => {
  const [lightbox, setLightbox] = useState<PersonLightboxState>({ kind: 'closed' });
  const media = [CENSUS_SCAN, PATENT_DRAWING, PORTRAIT_PHOTO];

  return (
    <div>
      <ArchivalMarkdown
        markdown={markdown}
        mediaItems={media}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
        onOpenMedia={(item: MediaItem, options?: OpenMediaOptions) => {
          setLightbox(resolveCitationMediaLightboxState(media, item, options, 1));
        }}
      />
      <PersonMediaLightbox lightbox={lightbox} personMedia={media} baseUrl="" onSetLightbox={setLightbox} />
    </div>
  );
};

describe('Natural-aspect document thumbnails and inline cropped document strips', () => {
  it('applies natural-aspect document framing to scans while preserving crisp photo framing in PersonMediaSection and EvidenceMediaGrid', () => {
    const media: readonly MediaItem[] = [PORTRAIT_PHOTO, PATENT_DRAWING, CENSUS_SCAN];
    const personContainer = mount(
      <PersonMediaSection
        personMedia={media}
        baseUrl=""
        showAllMedia={true}
        onToggleShowAll={vi.fn()}
        onOpenGalleryIndex={vi.fn()}
      />
    );

    const personWraps = [...personContainer.querySelectorAll<HTMLElement>('[data-media-framing]')].map(
      (el) => ({
        framing: el.getAttribute('data-media-framing'),
        className: el.className,
      })
    );
    expect(personWraps).toEqual([
      { framing: 'photo', className: expect.stringContaining('person-media-thumb-wrap') },
      { framing: 'natural-document', className: expect.stringContaining('person-media-thumb-wrap-scan') },
      { framing: 'natural-document', className: expect.stringContaining('person-media-thumb-wrap-scan') },
    ]);

    const evidenceContact = mount(
      <EvidenceMediaGrid
        displayedMedia={media}
        totalFilteredCount={3}
        viewMode="contact"
        baseUrl=""
        onLoadMoreMedia={vi.fn()}
        onOpenMediaItem={vi.fn()}
      />
    );
    expect(
      [...evidenceContact.querySelectorAll<HTMLElement>('[data-media-framing]')].map((el) =>
        el.getAttribute('data-media-framing')
      )
    ).toEqual(['photo', 'natural-document', 'natural-document']);

    const evidenceTable = mount(
      <EvidenceMediaGrid
        displayedMedia={media}
        totalFilteredCount={3}
        viewMode="table"
        baseUrl=""
        onLoadMoreMedia={vi.fn()}
        onOpenMediaItem={vi.fn()}
      />
    );
    const tableImgs = [...evidenceTable.querySelectorAll<HTMLImageElement>('tbody img')];
    expect(tableImgs[0]?.className).not.toContain('folio-table-thumb-scan');
    expect(tableImgs[1]?.className).toContain('folio-table-thumb-scan');
    expect(tableImgs[2]?.className).toContain('folio-table-thumb-scan');

    const here = dirname(fileURLToPath(import.meta.url));
    const css = readFileSync(resolve(here, './MediaGallery.module.css'), 'utf8');
    expect(css).toContain('aspect-ratio: auto;');
    expect(css).toContain('max-height: 280px;');
    expect(css).toContain('.person-media-thumb-wrap-scan');
  });

  it('renders cropped and uncropped inline document strips, enforces living-person privacy, and keeps plain-text offsets aligned', () => {
    const markdown = [
      'Opening paragraph.',
      '',
      '[[media:med_census_1850#lincoln-row|1850 census household entry]]',
      '',
      '[[media:med_patent_drawing|Original 1849 patent drawing]]',
      '',
      '[[media:med_living_scan|Must be suppressed]]',
      '',
      'Closing paragraph.',
    ].join('\n');

    expect(extractArchivalMarkdownPlainText(markdown, { peopleById: PEOPLE_BY_ID })).toBe(
      'Opening paragraph.\nClosing paragraph.'
    );

    const onOpenMedia = vi.fn();
    const container = mount(
      <ArchivalMarkdown
        markdown={markdown}
        mediaItems={[CENSUS_SCAN, PATENT_DRAWING, LIVING_SCAN]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
        onOpenMedia={onOpenMedia}
      />
    );

    const strips = [...container.querySelectorAll<HTMLElement>('[data-testid="inline-media-strip"]')];
    expect(strips).toHaveLength(2);
    expect(strips[0]?.getAttribute('data-media-id')).toBe('med_census_1850');
    expect(strips[0]?.getAttribute('data-callout-id')).toBe('lincoln-row');
    expect(strips[0]?.textContent).toContain('1850 census household entry');
    expect(strips[0]?.textContent).toContain('Read the handwriting');

    // Trigger onLoad with natural dimensions to verify aspect ratio recalculation
    const cropImg = strips[0]?.querySelector<HTMLImageElement>('img');
    expect(cropImg).not.toBeNull();
    Object.defineProperty(cropImg!, 'naturalWidth', { value: 1200, configurable: true });
    Object.defineProperty(cropImg!, 'naturalHeight', { value: 1600, configurable: true });
    act(() => {
      cropImg?.dispatchEvent(new Event('load'));
    });
    const cropViewport = strips[0]?.querySelector<HTMLElement>('[data-testid="inline-media-strip-crop"]');
    expect(cropViewport?.style.aspectRatio).not.toBe('');

    // Second strip has no transcription/callouts so cue says "View full scan"
    expect(strips[1]?.getAttribute('data-media-id')).toBe('med_patent_drawing');
    expect(strips[1]?.textContent).toContain('View full scan');
    expect(container.textContent).not.toContain('Must be suppressed');

    // Clicking first strip passes callout metadata to onOpenMedia
    const firstBtn = strips[0]?.querySelector<HTMLButtonElement>('button');
    act(() => {
      firstBtn?.click();
    });
    expect(onOpenMedia).toHaveBeenCalledWith(CENSUS_SCAN, {
      calloutIndex: 0,
      calloutId: 'lincoln-row',
      bbox: [0.06, 0.745, 0.89, 0.09],
    });

    // Clicking second (uncropped) strip passes undefined options to onOpenMedia
    const secondBtn = strips[1]?.querySelector<HTMLButtonElement>('button');
    act(() => {
      secondBtn?.click();
    });
    expect(onOpenMedia).toHaveBeenCalledWith(PATENT_DRAWING, undefined);

    // Fallback to ArchiveProvider media/people/baseUrl when props are omitted, plus custom resolveMediaUrl and empty-src guard
    const contextContainer = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_patent_drawing|Loaded from context]]'}
        onOpenMedia={onOpenMedia}
      />
    );
    expect(contextContainer.querySelectorAll('[data-testid="inline-media-strip"]')).toHaveLength(1);

    const customUrlMedia: MediaItem = {
      id: 'med_custom_url',
      kind: 'document_scan',
      file: '',
      thumb_file: '/media/custom-thumb.jpg',
      caption: 'Custom resolver scan',
    };
    const customUrlContainer = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_custom_url]]'}
        mediaItems={[customUrlMedia]}
        resolveMediaUrl={() => '/media/resolved-custom.jpg'}
      />
    );
    expect(customUrlContainer.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe(
      '/media/resolved-custom.jpg'
    );

    const emptyUrlContainer = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_custom_url]]'}
        mediaItems={[customUrlMedia]}
        resolveMediaUrl={() => null}
      />
    );
    expect(emptyUrlContainer.querySelectorAll('[data-testid="inline-media-strip"]')).toHaveLength(0);

    // Static rendering without onOpenMedia renders figcaption without interactive cue
    const staticContainer = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_patent_drawing|Static figure caption]]'}
        mediaItems={[PATENT_DRAWING]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    expect(staticContainer.querySelector('figcaption')?.textContent).toContain('Static figure caption');
    expect(staticContainer.querySelector('button')).toBeNull();
  });

  it('opens ArchivalLightbox pre-zoomed on the strip callout or custom bbox and resets cleanly', () => {
    const markdown = [
      'Paragraph before.',
      '',
      '[[media:med_census_1850#lincoln-row|Census household strip]]',
      '',
      'Paragraph after.',
    ].join('\n');

    const container = mount(<StripToLightboxHarness markdown={markdown} />);
    const stripBtn = container.querySelector<HTMLButtonElement>('[data-testid="inline-media-strip"] button');
    expect(stripBtn).not.toBeNull();

    act(() => {
      stripBtn?.click();
    });

    const dialog = container.querySelector<HTMLDialogElement>('dialog');
    expect(dialog).not.toBeNull();
    expect(container.querySelector('[data-testid="lightbox-callout-highlight"]')).not.toBeNull();
    const pressedCallouts = [...container.querySelectorAll<HTMLButtonElement>('button[aria-pressed="true"]')];
    expect(pressedCallouts.some((b) => b.textContent?.includes('Zoom to Lincoln household'))).toBe(true);

    // Direct calloutId matching path + ad-hoc bbox initialCallout on ArchivalLightbox
    const items: readonly ArchivalLightboxItem[] = [
      {
        id: 'med_census_1850',
        url: '/media/census-1850.jpg',
        alt: 'Census scan',
        caption: 'Census scan',
        kind: 'record_scan',
        callouts: CENSUS_SCAN.callouts,
        zoomable: true,
      },
    ];
    const calloutIdContainer = mount(
      <ArchivalLightbox
        items={items}
        activeIndex={0}
        initialCallout={{
          key: 'by-id-1',
          calloutId: 'lincoln-row',
        }}
        onClose={vi.fn()}
        onChangeIndex={vi.fn()}
      />
    );
    expect(calloutIdContainer.querySelector('[data-testid="lightbox-callout-highlight"]')).not.toBeNull();

    const bboxItems: readonly ArchivalLightboxItem[] = [
      {
        id: 'med_patent_drawing',
        url: '/media/patent-drawing.jpg',
        alt: 'Patent drawing',
        caption: 'Patent drawing',
        kind: 'document_scan',
        zoomable: true,
      },
    ];
    const bboxContainer = mount(
      <ArchivalLightbox
        items={bboxItems}
        activeIndex={0}
        initialCallout={{
          key: 'custom-bbox-1',
          bbox: [0.1, 0.2, 0.8, 0.25],
        }}
        onClose={vi.fn()}
        onChangeIndex={vi.fn()}
      />
    );
    expect(bboxContainer.querySelector('[data-testid="lightbox-callout-highlight"]')).not.toBeNull();
    const resetBtn = [...bboxContainer.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent?.trim() === 'Reset'
    );
    act(() => {
      resetBtn?.click();
    });
    expect(bboxContainer.querySelector('[data-testid="lightbox-callout-highlight"]')).toBeNull();
  });
});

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
import { InlineMediaStripFigure } from './markdown/InlineMediaStripFigure.js';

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

const StripToLightboxHarness: React.FC<{
  readonly markdown: string;
  readonly media?: readonly MediaItem[] | undefined;
}> = ({ markdown, media = [CENSUS_SCAN, PATENT_DRAWING, PORTRAIT_PHOTO] }) => {
  const [lightbox, setLightbox] = useState<PersonLightboxState>({ kind: 'closed' });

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

  it('opens ArchivalLightbox pre-zoomed on the strip callout or custom bbox and resets cleanly', async () => {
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

    await act(async () => {
      stripBtn?.click();
      await vi.dynamicImportSettled();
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

  it('lazy-loads cropped and uncropped strips, prefers thumb_file or resolveMediaUrl, and opens full-resolution media in lightbox', async () => {
    const thumbCensusScan: MediaItem = {
      ...CENSUS_SCAN,
      thumb_file: '/media/thumbs/census-1850-thumb.jpg',
    };
    const thumbPatentDrawing: MediaItem = {
      ...PATENT_DRAWING,
      thumb_file: '/media/thumbs/patent-drawing-thumb.jpg',
    };

    const markdown = [
      '[[media:med_census_1850#lincoln-row|Cropped census strip]]',
      '',
      '[[media:med_patent_drawing|Uncropped patent strip]]',
    ].join('\n');

    // 1. Without resolveMediaUrl: keeps full media.file for cropped bbox strips and prefers thumb_file for uncropped strips, with loading="lazy"
    const thumbContainer = mount(
      <ArchivalMarkdown
        markdown={markdown}
        mediaItems={[thumbCensusScan, thumbPatentDrawing]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    const thumbImgs = [...thumbContainer.querySelectorAll<HTMLImageElement>('img')];
    expect(thumbImgs).toHaveLength(2);
    expect(thumbImgs[0]?.getAttribute('src')).toBe('/media/census-1850.jpg');
    expect(thumbImgs[0]?.getAttribute('loading')).toBe('lazy');
    expect(thumbImgs[0]?.getAttribute('decoding')).toBe('async');
    expect(thumbImgs[1]?.getAttribute('src')).toBe('/media/thumbs/patent-drawing-thumb.jpg');
    expect(thumbImgs[1]?.getAttribute('loading')).toBe('lazy');
    expect(thumbImgs[1]?.getAttribute('decoding')).toBe('async');

    // 2. Without thumb_file or resolveMediaUrl: falls back to media.file with loading="lazy"
    const fallbackContainer = mount(
      <ArchivalMarkdown
        markdown={markdown}
        mediaItems={[CENSUS_SCAN, PATENT_DRAWING]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    const fallbackImgs = [...fallbackContainer.querySelectorAll<HTMLImageElement>('img')];
    expect(fallbackImgs[0]?.getAttribute('src')).toBe('/media/census-1850.jpg');
    expect(fallbackImgs[0]?.getAttribute('loading')).toBe('lazy');
    expect(fallbackImgs[1]?.getAttribute('src')).toBe('/media/patent-drawing.jpg');
    expect(fallbackImgs[1]?.getAttribute('loading')).toBe('lazy');

    // 3. Custom resolveMediaUrl takes precedence over thumb_file and file for both cropped and uncropped strips
    const customResolverContainer = mount(
      <ArchivalMarkdown
        markdown={markdown}
        mediaItems={[thumbCensusScan, thumbPatentDrawing]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
        resolveMediaUrl={(item) => `/cdn/resized/${item.id}.webp`}
      />
    );
    const customImgs = [...customResolverContainer.querySelectorAll<HTMLImageElement>('img')];
    expect(customImgs[0]?.getAttribute('src')).toBe('/cdn/resized/med_census_1850.webp');
    expect(customImgs[1]?.getAttribute('src')).toBe('/cdn/resized/med_patent_drawing.webp');

    // 4. Custom resolveMediaUrl returning null falls back to media.file (not thumb_file)
    const nullResolverContainer = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_census_1850#lincoln-row]]'}
        mediaItems={[thumbCensusScan]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
        resolveMediaUrl={() => null}
      />
    );
    expect(nullResolverContainer.querySelector<HTMLImageElement>('img')?.getAttribute('src')).toBe(
      '/media/census-1850.jpg'
    );

    // 5. Clicking a cropped strip keeps full-resolution media.file and opens PersonMediaLightbox with full-resolution media.file
    const lightboxContainer = mount(
      <StripToLightboxHarness
        markdown={'[[media:med_census_1850#lincoln-row|Census household]]'}
        media={[thumbCensusScan, thumbPatentDrawing]}
      />
    );
    const stripImg = lightboxContainer.querySelector<HTMLImageElement>(
      '[data-testid="inline-media-strip"] img'
    );
    expect(stripImg?.getAttribute('src')).toBe('/media/census-1850.jpg');

    const stripBtn = lightboxContainer.querySelector<HTMLButtonElement>(
      '[data-testid="inline-media-strip"] button'
    );
    await act(async () => {
      stripBtn?.click();
      await vi.dynamicImportSettled();
    });
    const lightboxImg = lightboxContainer.querySelector<HTMLImageElement>('dialog img');
    expect(lightboxImg?.getAttribute('src')).toBe('/media/census-1850.jpg');
  });

  it('uses an indexed mediaById map in ArchivalMarkdown and memoizes strip resolution across onLoad updates', () => {
    const mediaList: MediaItem[] = [CENSUS_SCAN, PATENT_DRAWING, PORTRAIT_PHOTO];
    const findSpy = vi.spyOn(mediaList, 'find');

    const container = mount(
      <ArchivalMarkdown
        markdown={'[[media:med_census_1850#lincoln-row|Census strip]]'}
        mediaItems={mediaList}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    expect(container.querySelectorAll('[data-testid="inline-media-strip"]')).toHaveLength(1);
    expect(findSpy).not.toHaveBeenCalled();

    const img = container.querySelector<HTMLImageElement>('[data-testid="inline-media-strip"] img');
    expect(img).not.toBeNull();
    Object.defineProperty(img!, 'naturalWidth', { value: 1200, configurable: true });
    Object.defineProperty(img!, 'naturalHeight', { value: 1600, configurable: true });
    act(() => {
      img?.dispatchEvent(new Event('load'));
    });
    expect(findSpy).not.toHaveBeenCalled();

    // Direct InlineMediaStripFigure without mediaById memoizes resolveInlineMediaStrip across onLoad re-renders
    const directMediaList: MediaItem[] = [CENSUS_SCAN, PATENT_DRAWING];
    const directFindSpy = vi.spyOn(directMediaList, 'find');
    const strip = {
      mediaId: 'med_census_1850',
      crop: { kind: 'callout' as const, calloutId: 'lincoln-row' },
      caption: 'Direct strip',
      raw: '[[media:med_census_1850#lincoln-row|Direct strip]]',
    };

    const directContainer = mount(
      <InlineMediaStripFigure
        strip={strip}
        mediaItems={directMediaList}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    expect(directFindSpy).toHaveBeenCalledTimes(1);

    const directImg = directContainer.querySelector<HTMLImageElement>('img');
    expect(directImg).not.toBeNull();
    Object.defineProperty(directImg!, 'naturalWidth', { value: 1000, configurable: true });
    Object.defineProperty(directImg!, 'naturalHeight', { value: 2000, configurable: true });
    act(() => {
      directImg?.dispatchEvent(new Event('load'));
    });
    // Repeat load with identical aspect ratio should also avoid extra resolution scans
    act(() => {
      directImg?.dispatchEvent(new Event('load'));
    });
    expect(directFindSpy).toHaveBeenCalledTimes(1);
  });

  it('uses fullSrc for bbox callout crops, switches loading to eager on beforeprint, and resets naturalRatio when src changes', () => {
    const thumbMedia: MediaItem = {
      ...CENSUS_SCAN,
      id: 'med_crop_thumb',
      file: '/media/census-full.jpg',
      thumb_file: '/media/census-thumb.jpg',
      callouts: [
        {
          id: 'row-1',
          label: 'Census row 1',
          bbox: [0.1, 0.2, 0.8, 0.09],
        },
      ],
    };
    const otherMedia: MediaItem = {
      ...CENSUS_SCAN,
      id: 'med_other_full',
      file: '/media/other-full.jpg',
      thumb_file: '/media/other-thumb.jpg',
      callouts: [
        {
          id: 'row-2',
          label: 'Census row 2',
          bbox: [0.1, 0.2, 0.8, 0.09],
        },
      ],
    };

    const container = mount(
      <InlineMediaStripFigure
        strip={{
          mediaId: 'med_crop_thumb',
          crop: { kind: 'callout', calloutId: 'row-1' },
          caption: 'Cropped strip',
          raw: '[[media:med_crop_thumb#row-1|Cropped strip]]',
        }}
        mediaItems={[thumbMedia, otherMedia]}
        peopleById={PEOPLE_BY_ID}
        baseUrl=""
      />
    );
    const img = container.querySelector<HTMLImageElement>('img');
    expect(img?.getAttribute('src')).toBe('/media/census-full.jpg');
    expect(img?.getAttribute('loading')).toBe('lazy');

    // Simulate landscape load ratio (2.0) on first src
    Object.defineProperty(img!, 'naturalWidth', { value: 2000, configurable: true });
    Object.defineProperty(img!, 'naturalHeight', { value: 1000, configurable: true });
    act(() => {
      img?.dispatchEvent(new Event('load'));
    });
    const cropBeforeSwitch = container.querySelector<HTMLElement>('[data-testid="inline-media-strip-crop"]');
    expect(Number.parseFloat(cropBeforeSwitch?.style.aspectRatio ?? '0')).toBe(12);

    // beforeprint switches loading from lazy to eager
    act(() => {
      window.dispatchEvent(new Event('beforeprint'));
    });
    expect(container.querySelector('img')?.getAttribute('loading')).toBe('eager');

    // Switching src resets naturalRatio back to default 0.78 instead of keeping stale 2.0
    act(() => {
      roots[roots.length - 1]!.root.render(
        <InlineMediaStripFigure
          strip={{
            mediaId: 'med_other_full',
            crop: { kind: 'callout', calloutId: 'row-2' },
            caption: 'Other cropped strip',
            raw: '[[media:med_other_full#row-2|Other cropped strip]]',
          }}
          mediaItems={[thumbMedia, otherMedia]}
          peopleById={PEOPLE_BY_ID}
          baseUrl=""
        />
      );
    });
    expect(container.querySelector('img')?.getAttribute('src')).toBe('/media/other-full.jpg');
    const cropDefault = container.querySelector<HTMLElement>('[data-testid="inline-media-strip-crop"]');
    expect(Number.parseFloat(cropDefault?.style.aspectRatio ?? '0')).toBeCloseTo((0.8 / 0.09) * 0.78, 3);
  });
});

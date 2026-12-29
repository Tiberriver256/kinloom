/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig, MediaItem, SourceRecord } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter, Route, Routes } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { PersonPage } from '../pages/PersonPage.js';
import { ArchivalMarkdown, formatNarrativeDateSpan } from './ArchivalMarkdown.js';
import { computeCitationPopoverPosition } from './CitationPopover.js';
import * as archivalInlineRenderer from './markdown/archivalInlineRenderer.js';
import { SourceInspectorDrawer } from './SourceInspectorDrawer.js';

function must<T>(val: T | undefined, label = 'value'): T {
  if (val === undefined) throw new Error(`Expected ${label}`);
  return val;
}

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const TEST_SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Riverdale Synthetic Archive',
    familyName: 'Aldridge Family',
    gedcomSourceName: 'RIVERDALE_TEST',
  },
});

const TEST_SOURCES: SourceRecord[] = [
  {
    id: 'src_demo_census_1880',
    citation: '1880 U.S. Federal Census, Riverdale Township, Roll 42, Sheet 9.',
    source_type: 'census',
    repository: 'National Archives (NARA)',
    url: 'https://catalog.archives.gov/id/100001',
  },
  {
    id: 'src_demo_marriage_1872',
    citation: 'Cedar County Marriage Register, Vol. 3, p. 14 (1872).',
    source_type: 'vital_record',
    repository: 'Cedar County Courthouse',
  },
  {
    id: 'src_demo_diary_1891',
    citation: 'Harriet Aldridge Farm Journal (1891).',
    source_type: 'family_memoir',
    repository: 'Family Archive',
  },
];

const TEST_MEDIA: MediaItem[] = [
  {
    id: 'med_demo_census_scan',
    kind: 'record_scan',
    source_id: 'src_demo_census_1880',
    person_ids: ['p_harriet'],
    file: '/media/demo-census-1880.jpg',
    caption: '1880 Federal Census page showing the Aldridge household',
  },
  {
    id: 'med_demo_diary_override',
    kind: 'document_scan',
    source_id: 'src_demo_diary_1891',
    person_ids: ['p_thomas'],
    file: '/media/demo-diary-1891.jpg',
    caption: 'Handwritten 1891 journal entry on Cedar Creek harvest',
  },
];

function renderIntoDom(element: React.ReactElement): {
  container: HTMLDivElement;
  unmount: () => void;
} {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  return {
    container,
    unmount: () => {
      act(() => {
        root.unmount();
      });
      container.remove();
    },
  };
}

function buildPersonBundle(): ArchiveBundle {
  const { bundle } = compileArchive({
    siteConfig: TEST_SITE_CONFIG,
    mode: 'public',
    people: [
      {
        id: 'p_harriet',
        slug: 'harriet-aldridge',
        full_name: 'Harriet Aldridge',
        given_name: 'Harriet',
        surname: 'Aldridge',
        alt_names: [],
        sex: 'F',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1851-03-14',
        death_edtf: '1926-11-02',
        portrait_url: null,
      },
      {
        id: 'p_thomas',
        slug: 'thomas-aldridge',
        full_name: 'Thomas Aldridge',
        given_name: 'Thomas',
        surname: 'Aldridge',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'pivot_ancestor',
        birth_edtf: '1848-06-10',
        death_edtf: '1918-09-20',
        portrait_url: null,
      },
    ],
    places: [],
    events: [],
    sources: TEST_SOURCES,
    kinship: [],
    media: TEST_MEDIA,
    narratives: [
      {
        id: 'nar_harriet_bio',
        slug: 'harriet-aldridge-bio',
        kind: 'biography',
        subject_person_id: 'p_harriet',
        title: 'Harriet Aldridge: Riverdale Years',
        summary: 'Farm records and federal census entries.',
        date_edtf: '1851/1926',
        person_ids: ['p_harriet', 'p_thomas'],
        place_ids: [],
        event_ids: [],
        source_ids: ['src_demo_marriage_1872', 'src_demo_census_1880', 'src_demo_diary_1891'],
        body_md: [
          'Harriet recorded the 1891 harvest in her farm journal.[^src_demo_diary_1891|med_demo_diary_override]',
          'Earlier census schedules list her household in Riverdale[^src_demo_census_1880] and confirm the same farm location.[^src_demo_census_1880]',
        ].join(' '),
      },
    ],
  });
  return bundle;
}

afterEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
});

describe('ArchivalMarkdown inline footnote citations and CitationPopover', () => {
  it('auto-numbers by first appearance, reuses repeated IDs, renders adjacent footnotes, and strips unknown IDs', () => {
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const markdown = [
      'Born before the 1872 marriage[^src_demo_marriage_1872] and missing token[^src_unknown_ghost].',
      'Later enumerated in the census[^src_demo_census_1880][^src_demo_diary_1891] and cited again.[^src_demo_marriage_1872]',
      'Code syntax `[^src_demo_census_1880]` stays literal.',
    ].join(' ');

    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown={markdown}
        sourcesById={sourcesById}
        mediaItems={TEST_MEDIA}
        subjectPersonId="p_harriet"
      />
    );

    const buttons = [...container.querySelectorAll<HTMLButtonElement>('.archival-footnote-ref')];
    expect(buttons.map((b) => b.textContent?.trim())).toEqual(['[1]', '[2]', '[3]', '[1]']);
    expect(container.textContent).not.toContain('[^src_unknown_ghost]');
    expect(container.querySelector('code')?.textContent).toBe('[^src_demo_census_1880]');

    unmount();
  });

  it('renders inline code inside archival-markdown and backs it with restrained design tokens plus pre code reset', () => {
    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown={'Entry `Riverdale 1850` appears in prose.\n\n> Quoted `Smyth` spelling in blockquote.'}
      />
    );

    const root = container.querySelector('.archival-markdown');
    expect(root).not.toBeNull();
    const codes = [...container.querySelectorAll('code')];
    expect(codes.map((el) => el.textContent)).toEqual(['Riverdale 1850', 'Smyth']);

    const cssPath = join(dirname(fileURLToPath(import.meta.url)), 'ArchivalMarkdown.module.css');
    const css = readFileSync(cssPath, 'utf8');
    expect(css).toMatch(
      /\.archival-markdown code\s*\{[\s\S]*?font-family:\s*var\(--font-mono\);[\s\S]*?background:\s*var\(--surface-linen\);[\s\S]*?border:\s*var\(--border-width-thin\)\s+solid\s+var\(--border-decorative\);[\s\S]*?border-radius:\s*var\(--radius-sm\);[\s\S]*?\}/
    );
    expect(css).toMatch(
      /\.archival-markdown pre code\s*\{[\s\S]*?background:\s*transparent;[\s\S]*?padding:\s*0;[\s\S]*?\}/
    );

    unmount();
  });

  it('opens hover popover with citation + scan thumbnail, survives grace delay onto card, and fires callbacks', () => {
    vi.useFakeTimers();
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const onInspectSource = vi.fn();
    const onOpenMedia = vi.fn();

    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown="Enumerated in 1880[^src_demo_census_1880] with explicit journal page.[^src_demo_census_1880|med_demo_diary_override]"
        sourcesById={sourcesById}
        mediaItems={TEST_MEDIA}
        subjectPersonId="p_harriet"
        onInspectSource={onInspectSource}
        onOpenMedia={onOpenMedia}
        resolveMediaUrl={(m) => `https://archive.example${m.file}`}
      />
    );

    const [firstBtn, overrideBtn] = [
      ...container.querySelectorAll<HTMLButtonElement>('.archival-footnote-ref'),
    ];
    expect(must(firstBtn).textContent?.trim()).toBe('[1]');
    expect(must(overrideBtn).textContent?.trim()).toBe('[1]');

    // Hover first footnote -> popover renders citation + resolved census scan
    act(() => {
      must(firstBtn).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const popover = document.body.querySelector<HTMLDivElement>('.citation-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('[1]');
    expect(popover?.textContent).toContain('Primary Record');
    expect(popover?.textContent).toContain('1880 U.S. Federal Census, Riverdale Township');
    expect(popover?.textContent).toContain('National Archives (NARA)');
    expect(popover?.querySelector<HTMLAnchorElement>('.citation-popover-ext-link')?.href).toBe(
      'https://catalog.archives.gov/id/100001'
    );
    const thumb = popover?.querySelector<HTMLImageElement>('.citation-popover-media-img');
    expect(thumb?.getAttribute('src')).toBe('https://archive.example/media/demo-census-1880.jpg');

    // Leaving trigger and entering popover within 150ms keeps popover open
    act(() => {
      must(firstBtn).dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      vi.advanceTimersByTime(80);
      popover?.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      vi.advanceTimersByTime(200);
    });
    expect(document.body.querySelector('.citation-popover')).not.toBeNull();

    // Clicking thumbnail calls onOpenMedia with resolved census scan and closes popover
    const mediaBtn = popover?.querySelector<HTMLButtonElement>('.citation-popover-media-btn');
    act(() => {
      mediaBtn?.click();
    });
    expect(onOpenMedia).toHaveBeenCalledTimes(1);
    expect(onOpenMedia.mock.calls[0]?.[0]?.id).toBe('med_demo_census_scan');
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    // Hover explicit override token -> shows overridden journal media
    act(() => {
      must(overrideBtn).dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    const overridePopover = document.body.querySelector<HTMLDivElement>('.citation-popover');
    expect(
      overridePopover?.querySelector<HTMLImageElement>('.citation-popover-media-img')?.getAttribute('src')
    ).toBe('https://archive.example/media/demo-diary-1891.jpg');

    // Clicking "Inspect full source" fires callback with sourceId
    const inspectBtn = overridePopover?.querySelector<HTMLButtonElement>('.citation-popover-inspect-btn');
    act(() => {
      inspectBtn?.click();
    });
    expect(onInspectSource).toHaveBeenCalledWith('src_demo_census_1880');
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    unmount();
  });

  it('renders cleanly without an image when a source has no photo and supports click toggle plus Escape dismissal', () => {
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown="Married in Cedar County.[^src_demo_marriage_1872]"
        sourcesById={sourcesById}
        mediaItems={TEST_MEDIA}
        subjectPersonId="p_harriet"
      />
    );

    const btn = container.querySelector<HTMLButtonElement>('.archival-footnote-ref');
    act(() => {
      btn?.click();
    });

    const popover = document.body.querySelector<HTMLDivElement>('.citation-popover');
    expect(popover).not.toBeNull();
    expect(popover?.textContent).toContain('Cedar County Marriage Register');
    expect(popover?.querySelector('img')).toBeNull();

    // Escape dismisses pinned popover
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    unmount();
  });

  it('clamps popover coordinates inside 390px mobile viewports and flips above when near bottom', () => {
    const mobileRightEdge = computeCitationPopoverPosition({
      anchorRect: { top: 120, bottom: 138, left: 360, right: 382, width: 22 },
      popoverSize: { width: 340, height: 220 },
      viewport: { width: 390, height: 700 },
    });
    expect(mobileRightEdge.left).toBeGreaterThanOrEqual(12);
    expect(mobileRightEdge.left + mobileRightEdge.maxWidth).toBeLessThanOrEqual(390 - 12);
    expect(mobileRightEdge.placement).toBe('below');

    const nearBottom = computeCitationPopoverPosition({
      anchorRect: { top: 610, bottom: 628, left: 200, right: 222, width: 22 },
      popoverSize: { width: 320, height: 220 },
      viewport: { width: 1024, height: 680 },
    });
    expect(nearBottom.placement).toBe('above');
    expect(nearBottom.top).toBeLessThan(610);
    expect(nearBottom.top).toBeGreaterThanOrEqual(12);
  });

  it('clamps popover below sticky header, anchors in desktop marginalia lane, omits broken scans, and formats human-readable narrative date spans (#109)', () => {
    // 1. Clamp below sticky header (headerBottom = 56 -> top >= 68)
    const clampedBelowHeader = computeCitationPopoverPosition({
      anchorRect: { top: 64, bottom: 80, left: 220, right: 244, width: 24 },
      popoverSize: { width: 320, height: 220 },
      viewport: { width: 900, height: 260 },
      headerBottom: 56,
    });
    expect(clampedBelowHeader.top).toBeGreaterThanOrEqual(56 + 12);

    // 2. Anchor in right marginalia lane on desktop (>= 1024px)
    const desktopMarginalia = computeCitationPopoverPosition({
      anchorRect: { top: 240, bottom: 256, left: 320, right: 344, width: 24 },
      popoverSize: { width: 320, height: 220 },
      viewport: { width: 1440, height: 900 },
      headerBottom: 56,
      marginaliaLane: { left: 960, right: 1240, width: 280 },
      preferRightLane: true,
    });
    expect(desktopMarginalia.placement).toBe('marginalia');
    expect(desktopMarginalia.left).toBe(960);
    expect(desktopMarginalia.top).toBeGreaterThanOrEqual(56 + 12);

    // 3. Broken scan image is cleanly omitted on error (no empty grey box)
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown="Enumerated in 1880.[^src_demo_census_1880]"
        sourcesById={sourcesById}
        mediaItems={TEST_MEDIA}
        subjectPersonId="p_harriet"
        resolveMediaUrl={(m) => `https://archive.example${m.file}`}
      />
    );
    const btn = container.querySelector<HTMLButtonElement>('.archival-footnote-ref');
    act(() => {
      btn?.click();
    });
    const popover = document.body.querySelector<HTMLDivElement>('.citation-popover');
    const img = popover?.querySelector<HTMLImageElement>('.citation-popover-media-img');
    expect(img).not.toBeNull();
    expect(popover?.querySelector('[data-image-status="loading"]')).not.toBeNull();
    act(() => {
      img?.dispatchEvent(new Event('error'));
    });
    expect(popover?.querySelector('.citation-popover-media-wrap')).toBeNull();
    unmount();

    // 4. Human-readable biography date spans (no colliding YYYY-MM-DD–YYYY-MM-DD)
    expect(formatNarrativeDateSpan('1851-03-14/1926-11-02')).toBe('Mar 14, 1851 — Nov 2, 1926');
    expect(formatNarrativeDateSpan('1851/1926')).toBe('1851–1926');
    expect(formatNarrativeDateSpan('~1851/1926')).toBe('c. 1851 — 1926');
    expect(formatNarrativeDateSpan('1851-03')).toBe('Mar 1851');
  });

  it('opens footnote on first touch tap without pre-click hover/focus flicker, switches cleanly, and dismisses on re-tap or outside pointerdown', () => {
    vi.useFakeTimers();
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown="Enumerated in 1880[^src_demo_census_1880] and married in Cedar County.[^src_demo_marriage_1872]"
        sourcesById={sourcesById}
        mediaItems={TEST_MEDIA}
        subjectPersonId="p_harriet"
      />
    );

    const [firstBtn, secondBtn] = [
      ...container.querySelectorAll<HTMLButtonElement>('.archival-footnote-ref'),
    ];
    const fn1 = must(firstBtn, 'first footnote button');
    const fn2 = must(secondBtn, 'second footnote button');

    // Touch tap #1: touchstart -> synthetic mouseover/focus must NOT mount popover before click
    act(() => {
      fn1.dispatchEvent(new Event('touchstart', { bubbles: true }));
      fn1.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      fn1.focus();
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(fn1.getAttribute('aria-expanded')).toBe('false');

    // Click pins popover on Tap #1 and survives synthetic mouseout + 300ms
    act(() => {
      fn1.click();
      fn1.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      vi.advanceTimersByTime(300);
    });
    const firstPopover = document.body.querySelector<HTMLElement>('.citation-popover');
    expect(firstPopover?.getAttribute('aria-label')).toBe('Source citation 1');
    expect(fn1.getAttribute('aria-expanded')).toBe('true');

    // Tapping footnote #2 switches cleanly on its first tap
    act(() => {
      fn2.dispatchEvent(new Event('pointerdown', { bubbles: true }));
      fn2.dispatchEvent(new Event('touchstart', { bubbles: true }));
      fn2.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      fn2.focus();
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    act(() => {
      fn2.click();
      fn2.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
      vi.advanceTimersByTime(300);
    });
    expect(document.body.querySelector<HTMLElement>('.citation-popover')?.getAttribute('aria-label')).toBe(
      'Source citation 2'
    );

    // Re-tapping open footnote #2 closes it and clears active/highlight styling
    act(() => {
      fn2.dispatchEvent(new Event('touchstart', { bubbles: true }));
      fn2.click();
      vi.advanceTimersByTime(200);
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(fn2.className).not.toContain('is-active');
    expect(fn2.className).not.toContain('is-marginalia-highlighted');

    // Re-open footnote #1, then dismiss via outside pointerdown
    act(() => {
      fn1.click();
    });
    expect(document.body.querySelector<HTMLElement>('.citation-popover')?.getAttribute('aria-label')).toBe(
      'Source citation 1'
    );
    act(() => {
      document.body.dispatchEvent(new Event('pointerdown', { bubbles: true }));
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    unmount();
  });

  it('ignores synthetic hover on coarse/no-hover viewports while keeping click-to-pin and keyboard Tab focus working', () => {
    vi.useFakeTimers();
    const origMatchMedia = window.matchMedia;
    Object.defineProperty(window, 'matchMedia', {
      configurable: true,
      writable: true,
      value: (query: string) => ({
        matches: query === '(hover: none)' || query === '(pointer: coarse)',
        media: query,
        onchange: null,
        addListener: vi.fn(),
        removeListener: vi.fn(),
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        dispatchEvent: vi.fn(),
      }),
    });

    try {
      const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
      const { container, unmount } = renderIntoDom(
        <ArchivalMarkdown
          markdown="Married in Cedar County.[^src_demo_marriage_1872]"
          sourcesById={sourcesById}
        />
      );
      const btn = must(
        container.querySelector<HTMLButtonElement>('.archival-footnote-ref') ?? undefined,
        'footnote button'
      );

      // Synthetic mouseover without prior touchstart is still ignored on coarse/no-hover devices
      act(() => {
        btn.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
      });
      expect(document.body.querySelector('.citation-popover')).toBeNull();

      // First click opens and stays open after synthetic mouseout
      act(() => {
        btn.click();
        btn.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
        vi.advanceTimersByTime(300);
      });
      expect(document.body.querySelector<HTMLElement>('.citation-popover')?.getAttribute('aria-label')).toBe(
        'Source citation 1'
      );

      // Escape dismisses; keyboard focus without pointerdown still opens preview
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
      });
      expect(document.body.querySelector('.citation-popover')).toBeNull();

      act(() => {
        btn.focus();
      });
      expect(document.body.querySelector<HTMLElement>('.citation-popover')?.getAttribute('aria-label')).toBe(
        'Source citation 1'
      );

      unmount();
    } finally {
      Object.defineProperty(window, 'matchMedia', {
        configurable: true,
        writable: true,
        value: origMatchMedia,
      });
    }
  });

  it('bridges keyboard Tab, Shift+Tab, Enter/Space pinning, and Escape/close focus restoration for CitationPopover', () => {
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const onInspectSource = vi.fn();
    const onOpenMedia = vi.fn();

    const { container, unmount } = renderIntoDom(
      <div>
        <ArchivalMarkdown
          markdown="Enumerated in 1880[^src_demo_census_1880] and married in Cedar County.[^src_demo_marriage_1872]"
          sourcesById={sourcesById}
          mediaItems={TEST_MEDIA}
          subjectPersonId="p_harriet"
          onInspectSource={onInspectSource}
          onOpenMedia={onOpenMedia}
          resolveMediaUrl={(m) => `https://archive.example${m.file}`}
        />
        <a href="#next-section" data-testid="after-markdown-link">
          Next section
        </a>
      </div>
    );

    const [fn1, fn2] = [...container.querySelectorAll<HTMLButtonElement>('.archival-footnote-ref')];
    const firstBtn = must(fn1, 'first footnote button');
    const secondBtn = must(fn2, 'second footnote button');

    // 1. Focusing inline citation opens preview without stealing focus; pressing Tab moves focus to close button
    act(() => {
      firstBtn.focus();
    });
    const focusPopover = document.body.querySelector<HTMLElement>('.citation-popover');
    expect(focusPopover).not.toBeNull();
    expect(document.activeElement).toBe(firstBtn);

    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    const closeBtn = focusPopover?.querySelector<HTMLButtonElement>('.citation-popover-close');
    expect(closeBtn).not.toBeNull();
    expect(document.activeElement).toBe(closeBtn);
    expect(document.body.querySelector('.citation-popover')).not.toBeNull();

    // 2. Shift+Tab from first control returns focus to inline trigger
    act(() => {
      window.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', shiftKey: true, bubbles: true, cancelable: true })
      );
    });
    expect(document.activeElement).toBe(firstBtn);
    expect(document.body.querySelector('.citation-popover')).not.toBeNull();

    // 3. Tab past last control ("Inspect full source") closes popover and moves focus to next control after trigger (fn2)
    const inspectBtn = focusPopover?.querySelector<HTMLButtonElement>('.citation-popover-inspect-btn');
    expect(inspectBtn).not.toBeNull();
    act(() => {
      inspectBtn!.focus();
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }));
    });
    expect(document.activeElement).toBe(secondBtn);
    // Focusing secondBtn opens citation 2 preview in focus mode; dismiss with Escape first
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();

    // 4. Activating citation button with Enter pins CitationPopover and moves focus to first focusable control
    act(() => {
      firstBtn.focus();
    });
    act(() => {
      firstBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const pinnedByEnter = document.body.querySelector<HTMLElement>('.citation-popover');
    expect(pinnedByEnter).not.toBeNull();
    const pinnedCloseBtn = pinnedByEnter?.querySelector<HTMLButtonElement>('.citation-popover-close');
    expect(document.activeElement).toBe(pinnedCloseBtn);

    // 5. Activating close button closes dialog and restores focus to anchorEl without re-opening
    act(() => {
      pinnedCloseBtn!.click();
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(document.activeElement).toBe(firstBtn);

    // 6. Activating citation button with Space pins CitationPopover and moves focus to first focusable control
    act(() => {
      firstBtn.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true, cancelable: true }));
    });
    const pinnedBySpace = document.body.querySelector<HTMLElement>('.citation-popover');
    expect(pinnedBySpace).not.toBeNull();
    expect(document.activeElement).toBe(
      pinnedBySpace?.querySelector<HTMLButtonElement>('.citation-popover-close')
    );

    // 7. Pressing Escape inside popover closes dialog and restores focus to anchorEl without re-opening
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    });
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(document.activeElement).toBe(firstBtn);

    // 8. Activating media preview or Inspect full source closes popover without restoring focus to trigger
    act(() => {
      firstBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const mediaBtn = document.body.querySelector<HTMLButtonElement>('.citation-popover-media-btn')!;
    act(() => {
      mediaBtn.focus();
      mediaBtn.click();
    });
    expect(onOpenMedia).toHaveBeenCalledTimes(1);
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(document.activeElement).not.toBe(firstBtn);

    act(() => {
      firstBtn.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true }));
    });
    const inspectAction = document.body.querySelector<HTMLButtonElement>('.citation-popover-inspect-btn')!;
    act(() => {
      inspectAction.focus();
      inspectAction.click();
    });
    expect(onInspectSource).toHaveBeenCalledWith('src_demo_census_1880');
    expect(document.body.querySelector('.citation-popover')).toBeNull();
    expect(document.activeElement).not.toBe(firstBtn);

    unmount();
  });

  it('decouples inline citation and marginalia hover highlighting from full-document re-parsing', () => {
    const sourcesById = new Map(TEST_SOURCES.map((s) => [s.id, s]));
    const renderInlineSpy = vi.spyOn(archivalInlineRenderer, 'renderInlineMarkdownNodes');

    const { container, unmount } = renderIntoDom(
      <ArchivalMarkdown
        markdown={[
          'First paragraph cites the census.[^src_demo_census_1880]',
          '',
          'Second paragraph cites the marriage register.[^src_demo_marriage_1872]',
        ].join('\n')}
        sourcesById={sourcesById}
        narrativeSourceIds={['src_demo_census_1880', 'src_demo_marriage_1872']}
        marginaliaMode="folio"
      />
    );

    const mountParseCalls = renderInlineSpy.mock.calls.length;
    expect(mountParseCalls).toBeGreaterThan(0);

    const firstMarginalia = must(
      container.querySelector<HTMLElement>('[data-marginalia-source-id="src_demo_census_1880"]') ?? undefined,
      'first marginalia item'
    );
    const firstCitation = must(
      container.querySelector<HTMLButtonElement>('button[data-citation-source-id="src_demo_census_1880"]') ??
        undefined,
      'first citation button'
    );

    // Hover and leave marginalia item: highlights both elements with 0 inline markdown re-parses
    act(() => {
      firstMarginalia.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(firstMarginalia.classList.contains('is-highlighted')).toBe(true);
    expect(firstCitation.classList.contains('is-marginalia-highlighted')).toBe(true);
    expect(renderInlineSpy.mock.calls.length).toBe(mountParseCalls);

    act(() => {
      firstMarginalia.dispatchEvent(new MouseEvent('mouseout', { bubbles: true }));
    });
    expect(firstMarginalia.classList.contains('is-highlighted')).toBe(false);
    expect(firstCitation.classList.contains('is-marginalia-highlighted')).toBe(false);
    expect(renderInlineSpy.mock.calls.length).toBe(mountParseCalls);

    // Hover inline citation to open CitationPopover: activates trigger with 0 inline markdown re-parses
    act(() => {
      firstCitation.dispatchEvent(new MouseEvent('mouseover', { bubbles: true }));
    });
    expect(firstCitation.classList.contains('is-active')).toBe(true);
    expect(document.body.querySelector('.citation-popover')).not.toBeNull();
    expect(renderInlineSpy.mock.calls.length).toBe(mountParseCalls);

    renderInlineSpy.mockRestore();
    unmount();
  });
});

describe('PersonPage synced footnote Sources (N), lightbox, and SourceInspectorDrawer integration', () => {
  it('syncs Sources (N) order to inline footnotes, opens lightbox for both person and bundle media, and opens SourceInspectorDrawer', async () => {
    const bundle = buildPersonBundle();
    const { container, unmount } = renderIntoDom(
      <MemoryRouter initialEntries={['/person/harriet-aldridge']}>
        <ArchiveProvider siteConfig={TEST_SITE_CONFIG} initialBundle={bundle}>
          <Routes>
            <Route path="/person/:slug" element={<PersonPage />} />
          </Routes>
          <SourceInspectorDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const bioSection = container.querySelector('section[aria-label="Biography"]');
    expect(bioSection).not.toBeNull();

    const footnoteBtns = [
      ...(bioSection?.querySelectorAll<HTMLButtonElement>('.archival-footnote-ref') ?? []),
    ];
    expect(footnoteBtns.map((b) => b.textContent?.trim())).toEqual(['[1]', '[2]', '[2]']);

    // Expand Sources (3) and verify [1] diary, [2] census, then uncited marriage register
    const sourcesToggle = [...(bioSection?.querySelectorAll('button') ?? [])].find((b) =>
      b.textContent?.includes('Sources (3)')
    );
    act(() => {
      sourcesToggle?.click();
    });

    const sourceItems = [...(bioSection?.querySelectorAll('.person-biography-source-list li') ?? [])];
    expect(sourceItems.length).toBe(3);
    expect(sourceItems[0]?.querySelector('.person-biography-source-num')?.textContent).toBe('[1]');
    expect(sourceItems[0]?.textContent).toContain('Harriet Aldridge Farm Journal (1891).');
    expect(sourceItems[1]?.querySelector('.person-biography-source-num')?.textContent).toBe('[2]');
    expect(sourceItems[1]?.textContent).toContain('1880 U.S. Federal Census, Riverdale Township');
    expect(sourceItems[2]?.querySelector('.person-biography-source-num')).toBeNull();
    expect(sourceItems[2]?.textContent).toContain('Cedar County Marriage Register');

    // Footnote [1] pins med_demo_diary_override (linked to p_thomas, NOT in Harriet's personMedia):
    // clicking its thumbnail still opens the archival lightbox cleanly!
    act(() => {
      footnoteBtns[0]?.click();
    });
    const mediaThumbBtn = document.body.querySelector<HTMLButtonElement>('.citation-popover-media-btn');
    expect(mediaThumbBtn).not.toBeNull();
    await act(async () => {
      mediaThumbBtn?.click();
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    await act(async () => {
      await vi.dynamicImportSettled();
      await Promise.resolve();
    });
    const lightbox = container.querySelector('dialog[aria-label="Photo and document lightbox"]');
    expect(lightbox).not.toBeNull();
    expect(lightbox?.textContent).toContain('Handwritten 1891 journal entry on Cedar Creek harvest');

    // Close lightbox and inspect full source from footnote [2]
    act(() => {
      window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }));
    });
    expect(container.querySelector('dialog[aria-label="Photo and document lightbox"]')).toBeNull();

    act(() => {
      footnoteBtns[1]?.click();
    });
    const inspectBtn = document.body.querySelector<HTMLButtonElement>('.citation-popover-inspect-btn');
    act(() => {
      inspectBtn?.click();
    });
    const inspector = container.querySelector('dialog[aria-label="Source Inspector"]');
    expect(inspector).not.toBeNull();
    expect(inspector?.textContent).toContain('1880 U.S. Federal Census, Riverdale Township');

    unmount();
  });
});

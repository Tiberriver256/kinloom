/** @vitest-environment jsdom */
import { readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { ArchiveBundle, KinloomSiteConfig, SourceRecord } from '@kinloom/core';
import { compileArchive, parseKinloomConfig } from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { PersonLifeTimelineSection } from '../pages/person/PersonLifeTimelineSection.js';
import { SourceCitationTag } from './atoms/SourceCitationTag.js';
import { ExplorerTopBar } from './ExplorerTopBar.js';
import { SourceInspectorDrawer } from './SourceInspectorDrawer.js';

declare global {
  var IS_REACT_ACT_ENVIRONMENT: boolean | undefined;
}

globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const HERE = dirname(fileURLToPath(import.meta.url));
const UI_SRC = resolve(HERE, '..');

const LONG_HANDLE_CITATION =
  'Regional Civil Register, hdl 21.12113/2376FEBC188D4479B8E3CEC8CE129447: Archival census entry https://archive.example.test/ark:/61903/1:1:Q234-5678-LONG-UNBROKEN';

const SITE_CONFIG: KinloomSiteConfig = parseKinloomConfig({
  site: {
    title: 'Alder Synthetic Archive',
    familyName: 'Alder',
    gedcomSourceName: 'ALDER_MOBILE_LAYOUT_TEST',
  },
});

const { bundle: SAMPLE_BUNDLE }: { bundle: ArchiveBundle } = compileArchive({
  siteConfig: SITE_CONFIG,
  mode: 'public',
  places: [],
  sources: [
    {
      id: 'src_handle',
      citation: LONG_HANDLE_CITATION,
      source_type: 'vital_record',
      has_primary_source: true,
    },
  ],
  people: [
    {
      id: 'per_clara',
      slug: 'clara-alder',
      full_name: 'Clara Alder',
      given_name: 'Clara',
      surname: 'Alder',
      alt_names: [],
      sex: 'F',
      is_living: false,
      lineage_group: 'ancestor',
      birth_edtf: '1858-07-22',
      death_edtf: '1938-04-09',
      portrait_url: null,
    },
  ],
  events: [],
  kinship: [],
});

const cleanups: Array<() => void> = [];

function mountEl(element: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.append(container);
  const root = createRoot(container);
  act(() => {
    root.render(element);
  });
  cleanups.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return container;
}

afterEach(() => {
  while (cleanups.length > 0) {
    cleanups.pop()?.();
  }
  Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });
  document.documentElement.style.removeProperty('--topbar-height');
  document.documentElement.style.removeProperty('--topbar-visible-offset');
  delete document.documentElement.dataset['topbarHidden'];
  vi.restoreAllMocks();
});

function readCssBlock(css: string, selector: string): string {
  const idx = css.indexOf(selector);
  if (idx === -1) {
    return '';
  }
  const openBrace = css.indexOf('{', idx);
  if (openBrace === -1) {
    return '';
  }
  const closeBrace = css.indexOf('}', openBrace);
  return closeBrace === -1 ? '' : css.slice(openBrace + 1, closeBrace);
}

describe('Mobile discrepancy citation wrapping and sticky header seam', () => {
  it('renders long unbroken archival handles inside all three discrepancy boxes and opens SourceInspectorDrawer', () => {
    const sourcesById = new Map<string, SourceRecord>(SAMPLE_BUNDLE.sources.map((s) => [s.id, s]));

    const container = mountEl(
      <MemoryRouter>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <SourceCitationTag
            eventId="evt_1858_birth"
            sources={[{ source_id: 'src_handle', confidence: 'high' }]}
            alternateDates={[
              {
                edtf_date: '1858-07-23',
                source_id: 'src_handle',
                note: 'Parish roll reference hdl:21.12113/2376FEBC188D4479B8E3CEC8CE129447',
              },
            ]}
            alternatePlaces={[
              {
                place_name: 'District/Subdivision-2376FEBC188D4479B8E3CEC8CE129447',
                source_id: 'src_handle',
                note: 'Boundary ledger uses alternate parish name',
              },
            ]}
            factConflicts={[
              {
                claim: 'Witness register ref 21.12113/2376FEBC188D4479B8E3CEC8CE129447',
                source_id: 'src_handle',
                note: 'Duplicate entry swaps witness order',
              },
            ]}
            sourcesById={sourcesById}
          />
          <SourceInspectorDrawer />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const toggleBtn = container.querySelector<HTMLButtonElement>('.source-toggle');
    expect(toggleBtn).not.toBeNull();
    act(() => {
      toggleBtn?.click();
    });

    const conflictBoxes = [...container.querySelectorAll('.citation-conflicts-box')];
    expect(conflictBoxes).toHaveLength(3);
    expect(conflictBoxes.map((box) => box.querySelector('strong')?.textContent)).toEqual([
      'Preserved Date Discrepancies',
      'Preserved Place Discrepancies',
      'Preserved Fact Discrepancies',
    ]);

    for (const box of conflictBoxes) {
      const inlineBtn = box.querySelector<HTMLButtonElement>('.source-read-inline');
      expect(inlineBtn).not.toBeNull();
      expect(inlineBtn?.textContent).toContain('21.12113/2376FEBC188D4479B8E3CEC8CE129447');
    }

    const placeInlineBtn = conflictBoxes[1]?.querySelector<HTMLButtonElement>('.source-read-inline');
    act(() => {
      placeInlineBtn?.click();
    });
    expect(container.querySelector('dialog[aria-label="Source Inspector"]')).not.toBeNull();
  });

  it('enforces mobile wrapping rules on discrepancy boxes, inline citation buttons, and source details CSS', () => {
    const citationsCss = readFileSync(resolve(UI_SRC, 'styles/Citations.module.css'), 'utf8');
    const controlsCss = readFileSync(resolve(UI_SRC, 'styles/Controls.module.css'), 'utf8');
    const atomsCss = readFileSync(resolve(UI_SRC, 'components/Atoms.module.css'), 'utf8');

    const conflictBoxRule = readCssBlock(citationsCss, '.citation-conflicts-box {');
    expect(conflictBoxRule).toContain('min-width: 0;');
    expect(conflictBoxRule).toContain('max-width: 100%;');
    expect(conflictBoxRule).toContain('box-sizing: border-box;');
    expect(conflictBoxRule).toContain('overflow-wrap: anywhere;');
    expect(conflictBoxRule).toContain('word-break: break-word;');

    const conflictInlineBtnRule = readCssBlock(
      citationsCss,
      '.citation-conflicts-box :global(.source-read-inline) {'
    );
    expect(conflictInlineBtnRule).toContain('min-width: 0;');
    expect(conflictInlineBtnRule).toContain('max-width: 100%;');
    expect(conflictInlineBtnRule).toContain('white-space: normal;');
    expect(conflictInlineBtnRule).toContain('overflow-wrap: anywhere;');
    expect(conflictInlineBtnRule).toContain('word-break: break-word;');

    const controlsInlineRule = readCssBlock(controlsCss, '.source-read-inline {');
    expect(controlsInlineRule).toContain('min-width: 0;');
    expect(controlsInlineRule).toContain('max-width: 100%;');
    expect(controlsInlineRule).toContain('overflow-wrap: anywhere;');
    expect(controlsInlineRule).toContain('word-break: break-word;');

    const sourceDetailsRule = readCssBlock(atomsCss, '.source-details {');
    expect(sourceDetailsRule).toContain('min-width: 0;');
    expect(sourceDetailsRule).toContain('overflow-wrap: anywhere;');
    expect(sourceDetailsRule).toContain('word-break: break-word;');
  });

  it('floors fractional ExplorerTopBar height into --topbar-height and seals the PersonPage sticky decade bar seam', () => {
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.tagName === 'HEADER') {
        return {
          x: 0,
          y: 0,
          width: 390,
          height: 97.6,
          top: 0,
          right: 390,
          bottom: 97.6,
          left: 0,
          toJSON: () => ({}),
        };
      }
      return {
        x: 0,
        y: 0,
        width: 0,
        height: 0,
        top: 0,
        right: 0,
        bottom: 0,
        left: 0,
        toJSON: () => ({}),
      };
    });

    mountEl(
      <MemoryRouter initialEntries={['/person/clara-alder']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <ExplorerTopBar />
        </ArchiveProvider>
      </MemoryRouter>
    );

    expect(document.documentElement.style.getPropertyValue('--topbar-height')).toBe('97px');

    const personCss = readFileSync(resolve(UI_SRC, 'pages/PersonPage.module.css'), 'utf8');
    const mobileIdx = personCss.indexOf('@media (max-width: 768px)');
    expect(mobileIdx).toBeGreaterThan(-1);
    const mobileCss = personCss.slice(mobileIdx);
    const mobileSpineRule = readCssBlock(mobileCss, '.timeline-spine {');
    expect(mobileSpineRule).toContain('top: calc(var(--topbar-height) - 1px);');
    expect(mobileSpineRule).toContain('will-change: transform;');
    expect(mobileSpineRule).toContain('transition: transform 220ms cubic-bezier(0.22, 1, 0.36, 1);');
    expect(mobileSpineRule).toContain('z-index: 30;');
    expect(mobileSpineRule).toContain('background: var(--surface-canvas);');
    expect(mobileSpineRule).toContain('box-shadow: 0 -4px 0 var(--surface-canvas);');
    expect(mobileCss).toContain(
      ':global(html[data-topbar-hidden="true"]) .timeline-spine[data-stuck="true"]'
    );
    expect(mobileCss).toContain('transform: translateY(calc(-1 * var(--topbar-height)));');
  });

  it('tracks data-stuck on PersonLifeTimelineSection decade bar via sentinel scroll geometry', () => {
    const rafCallbacks: FrameRequestCallback[] = [];
    const cancelSpy = vi.spyOn(window, 'cancelAnimationFrame').mockImplementation(() => {});
    vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });

    const { bundle: spineBundle } = compileArchive({
      siteConfig: SITE_CONFIG,
      mode: 'public',
      places: [],
      sources: [],
      people: [
        {
          id: 'per_clara',
          slug: 'clara-alder',
          full_name: 'Clara Alder',
          given_name: 'Clara',
          surname: 'Alder',
          alt_names: [],
          sex: 'F',
          is_living: false,
          lineage_group: 'ancestor',
          birth_edtf: '1858-07-22',
          death_edtf: '1938-04-09',
          portrait_url: null,
        },
      ],
      events: Array.from({ length: 26 }, (_, idx) => ({
        id: `evt_alder_${idx}`,
        title: `Milestone ${idx}`,
        scope: 'personal' as const,
        event_kind: 'point_event' as const,
        edtf_date: `${1860 + idx}`,
        place_id: null,
        summary: `Archival entry ${idx}.`,
        participants: [{ person_id: 'per_clara', role: 'subject' as const }],
        sources: [],
      })),
      kinship: [],
    });
    const events = spineBundle.events;
    const scrubberItems = [
      { decade: 1860, eventId: 'evt_alder_0' },
      { decade: 1870, eventId: 'evt_alder_10' },
    ];
    let sentinelTop = 240;
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      if (this.className.includes('timeline-spine-sentinel')) {
        return {
          x: 0,
          y: sentinelTop,
          width: 390,
          height: 0,
          top: sentinelTop,
          right: 390,
          bottom: sentinelTop,
          left: 0,
          toJSON: () => ({}),
        };
      }
      return {
        x: 0,
        y: 0,
        width: 390,
        height: 44,
        top: 0,
        right: 390,
        bottom: 44,
        left: 0,
        toJSON: () => ({}),
      };
    });
    vi.spyOn(window, 'getComputedStyle').mockReturnValue({ top: '96px' } as CSSStyleDeclaration);
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 0 });

    const container = mountEl(
      <MemoryRouter initialEntries={['/person/clara-alder']}>
        <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
          <PersonLifeTimelineSection
            person={SAMPLE_BUNDLE.people[0]!}
            personEvents={events}
            activeEvent={events[0]!}
            scrubberItems={scrubberItems}
            placesById={new Map()}
            sourcesById={new Map()}
            alsoHere={[]}
            canEdit={false}
            cardRefs={{ current: new Map() }}
            onSelectEventId={() => {}}
            onPivotPerson={() => {}}
            onOpenEdit={() => {}}
          />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const spine = container.querySelector<HTMLElement>('nav[aria-label="Jump to decade"]');
    expect(spine?.getAttribute('data-stuck')).toBe('false');

    // Scroll past sentinel -> coalesced rAF updates data-stuck to "true"
    Object.defineProperty(window, 'scrollY', { configurable: true, writable: true, value: 500 });
    sentinelTop = 40;
    act(() => {
      window.dispatchEvent(new Event('scroll'));
      window.dispatchEvent(new Event('scroll'));
      while (rafCallbacks.length > 0) {
        rafCallbacks.shift()?.(16);
      }
    });
    expect(spine?.getAttribute('data-stuck')).toBe('true');

    // Pending rAF on unmount cancels cleanly
    act(() => {
      window.dispatchEvent(new Event('resize'));
    });
    cleanups.pop()?.();
    expect(cancelSpy).toHaveBeenCalled();
  });
});

describe('WCAG 2.2 AA mobile touch targets, WCAG 1.4.12 text-spacing, and horizontal edge fades (#110)', () => {
  it('scrolls active ExplorerTopBar nav link into view with inline: center and wires non-stuck edge-fade CSS', () => {
    const originalScrollIntoView = Element.prototype.scrollIntoView;
    const scrollIntoViewMock = vi.fn();
    const rafCallbacks: FrameRequestCallback[] = [];
    const rafSpy = vi.spyOn(window, 'requestAnimationFrame').mockImplementation((cb) => {
      rafCallbacks.push(cb);
      return rafCallbacks.length;
    });
    Element.prototype.scrollIntoView = scrollIntoViewMock;

    try {
      mountEl(
        <MemoryRouter initialEntries={['/time']}>
          <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
            <ExplorerTopBar />
          </ArchiveProvider>
        </MemoryRouter>
      );

      expect(scrollIntoViewMock).not.toHaveBeenCalled();
      act(() => {
        while (rafCallbacks.length > 0) {
          rafCallbacks.shift()?.(16);
        }
      });

      expect(scrollIntoViewMock).toHaveBeenCalledWith(
        expect.objectContaining({ block: 'nearest', inline: 'center' })
      );
    } finally {
      rafSpy.mockRestore();
      Element.prototype.scrollIntoView = originalScrollIntoView;
    }

    const topBarCss = readFileSync(resolve(UI_SRC, 'components/ExplorerTopBar.module.css'), 'utf8');
    expect(topBarCss).toContain('@property --nav-fade-start');
    expect(topBarCss).toContain('@property --nav-fade-end');
    expect(topBarCss).toContain('.nav-links:not([data-overflowing="false"])');
    expect(topBarCss).toContain('animation-duration: auto, auto;');

    const controlsCss = readFileSync(resolve(UI_SRC, 'styles/Controls.module.css'), 'utf8');
    expect(controlsCss).toContain('@property --tabs-fade-start');
    expect(controlsCss).toContain('@property --tabs-fade-end');
    expect(controlsCss).toContain(':global(.evidence-tabs):not([data-overflowing="false"])');
  });

  it('allows .person-card-hook to grow under WCAG 1.4.12 text-spacing and enforces >=44px mobile touch targets', () => {
    const indexCss = readFileSync(resolve(UI_SRC, 'pages/IndexPage.module.css'), 'utf8');
    const hookRule = readCssBlock(indexCss, '.person-card-hook {');
    expect(hookRule).not.toContain('-webkit-line-clamp');
    expect(hookRule).not.toContain('line-clamp');
    expect(hookRule).not.toContain('overflow: hidden');
    const indexMobile640 = indexCss.slice(indexCss.indexOf('@media (max-width: 640px)'));
    expect(readCssBlock(indexMobile640, '.index-about-toggle {')).toContain(
      'min-height: var(--control-height-touch);'
    );
    const indexMobile768 = indexCss.slice(indexCss.lastIndexOf('@media (max-width: 768px)'));
    expect(readCssBlock(indexMobile768, '.index-era-snapshot-link {')).toContain(
      'min-height: var(--control-height-touch);'
    );

    const wikiPanelsCss = readFileSync(resolve(UI_SRC, 'components/wiki/WikiPanels.module.css'), 'utf8');
    const wikiMobile = wikiPanelsCss.slice(wikiPanelsCss.lastIndexOf('@media (max-width: 768px)'));
    expect(readCssBlock(wikiMobile, '.wiki-entity-link {')).toContain(
      'min-height: var(--control-height-touch);'
    );

    const onboardingCss = readFileSync(
      resolve(UI_SRC, 'components/OnboardingChecklistCard.module.css'),
      'utf8'
    );
    expect(onboardingCss).toContain('min-block-size: var(--control-height-touch);');
    expect(onboardingCss).not.toContain('min-block-size: 42px;');

    const placeCss = readFileSync(resolve(UI_SRC, 'pages/PlacePage.module.css'), 'utf8');
    const placeMobile = placeCss.slice(placeCss.lastIndexOf('@media (max-width: 768px)'));
    expect(readCssBlock(placeMobile, '.place-breadcrumb a {')).toContain(
      'min-height: var(--control-height-touch);'
    );
    const placeScopeRule = readCssBlock(placeMobile, '.place-scope-bar {');
    expect(placeScopeRule).toContain('flex-wrap: wrap;');
    expect(placeScopeRule).toContain('max-width: 100%;');

    const timeCss = readFileSync(resolve(UI_SRC, 'pages/TimePage.module.css'), 'utf8');
    const timeMobile = timeCss.slice(timeCss.lastIndexOf('@media (max-width: 768px)'));
    expect(readCssBlock(timeMobile, '.time-lane-place a {')).toContain(
      'min-height: var(--control-height-touch);'
    );

    const markdownCss = readFileSync(resolve(UI_SRC, 'components/ArchivalMarkdown.module.css'), 'utf8');
    const mdMobile = markdownCss.slice(markdownCss.lastIndexOf('@media (pointer: coarse)'));
    const footnoteRule = readCssBlock(mdMobile, '.archival-footnote-ref::after {');
    expect(footnoteRule).toContain('min-width: var(--control-height-touch);');
    expect(footnoteRule).toContain('min-height: var(--control-height-touch);');

    const pronCss = readFileSync(resolve(UI_SRC, 'components/PronunciationBadge.module.css'), 'utf8');
    expect(pronCss).toContain('.pronunciation-badge:global(.is-compact) .pronunciation-play-btn');
    const pronMobile = pronCss.slice(pronCss.lastIndexOf('@media (max-width: 768px)'));
    const pronPrimaryRow = readCssBlock(pronMobile, '.pronunciation-primary-row {');
    expect(pronPrimaryRow).toContain('flex-wrap: wrap;');
    expect(pronPrimaryRow).not.toContain('flex-wrap: nowrap;');
    const pronMobileGuide = readCssBlock(pronMobile, '.pronunciation-guide {');
    expect(pronMobileGuide).toContain('white-space: normal;');
    expect(pronMobileGuide).toContain('overflow: visible;');
    expect(pronMobileGuide).toContain('overflow-wrap: break-word;');
    expect(pronMobileGuide).not.toContain('text-overflow: ellipsis');
    expect(pronMobileGuide).not.toContain('overflow: hidden');

    const topBarCss = readFileSync(resolve(UI_SRC, 'components/ExplorerTopBar.module.css'), 'utf8');
    const baseBrandLink = readCssBlock(topBarCss, '.brand-link {');
    expect(baseBrandLink).toContain('white-space: normal;');
    expect(baseBrandLink).toContain('overflow: visible;');
    expect(baseBrandLink).toContain('overflow-wrap: break-word;');
    expect(baseBrandLink).not.toContain('white-space: nowrap');

    const compactDesktopTopBar = topBarCss.slice(
      topBarCss.indexOf('@media (min-width: 1024px) and (max-width: 1380px)')
    );
    const compactBrandLink = readCssBlock(compactDesktopTopBar, '.brand-link {');
    expect(compactBrandLink).toContain('overflow: visible;');
    expect(compactBrandLink).toContain('white-space: normal;');
    expect(compactBrandLink).not.toContain('text-overflow: ellipsis');
    expect(compactBrandLink).not.toContain('overflow: hidden');

    const mobileTopBar = topBarCss.slice(topBarCss.indexOf('@media (max-width: 1023px)'));
    const mobileBrandLink = readCssBlock(mobileTopBar, '.brand-link {');
    expect(mobileBrandLink).toContain('white-space: normal;');
    expect(mobileBrandLink).toContain('overflow: visible;');
    expect(mobileBrandLink).toContain('overflow-wrap: break-word;');
    expect(mobileBrandLink).toContain('min-height: var(--control-height-touch);');
    expect(mobileBrandLink).toContain('line-height: 1.25;');
    expect(mobileBrandLink).not.toContain('line-height: 44px');
    expect(mobileBrandLink).not.toContain('text-overflow: ellipsis');
    expect(mobileBrandLink).not.toContain('overflow: hidden');

    const mobileNavPill = readCssBlock(mobileTopBar, '.nav-pill {');
    expect(mobileNavPill).toContain('min-height: var(--control-height-touch);');
    expect(mobileNavPill).toContain('min-width: var(--control-height-touch);');
    expect(mobileNavPill).toContain('flex-shrink: 0;');

    const compactMobileTopBar = topBarCss.slice(topBarCss.indexOf('@media (max-width: 420px)'));
    const compactMobileNavLinks = readCssBlock(compactMobileTopBar, '.nav-links {');
    expect(compactMobileNavLinks).toContain('gap: 6px 4px;');
    expect(compactMobileNavLinks).toContain('padding: 0;');
    const compactMobileNavPill = readCssBlock(compactMobileTopBar, '.nav-pill {');
    expect(compactMobileNavPill).toContain('padding: 4px 6px;');
    expect(compactMobileNavPill).toContain('font-size: 0.875rem;');

    const topBarNavTsx = readFileSync(resolve(UI_SRC, 'components/topBar/TopBarPrimaryNav.tsx'), 'utf8');
    expect(topBarNavTsx).not.toContain('title={siteTitle}');
  });

  it('sets data-overflowing synchronously on mount before ResizeObserver fires and defaults mobile .nav-links to space-between', () => {
    const callbacks = new Map<Element, ResizeObserverCallback>();
    class DeferredResizeObserver implements ResizeObserver {
      private readonly cb: ResizeObserverCallback;
      constructor(cb: ResizeObserverCallback) {
        this.cb = cb;
      }
      observe(target: Element): void {
        callbacks.set(target, this.cb);
      }
      unobserve(target: Element): void {
        callbacks.delete(target);
      }
      disconnect(): void {
        callbacks.clear();
      }
    }

    const originalRO = globalThis.ResizeObserver;
    const originalIO = globalThis.IntersectionObserver;
    const originalCss = globalThis.CSS;
    Object.defineProperty(globalThis, 'ResizeObserver', {
      configurable: true,
      writable: true,
      value: DeferredResizeObserver,
    });
    Object.defineProperty(globalThis, 'IntersectionObserver', {
      configurable: true,
      writable: true,
      value: class NoopIntersectionObserver {
        observe(): void {}
        unobserve(): void {}
        disconnect(): void {}
      },
    });

    try {
      for (const supportsScrollTimeline of [true, false]) {
        callbacks.clear();
        Object.defineProperty(globalThis, 'CSS', {
          configurable: true,
          writable: true,
          value: { supports: () => supportsScrollTimeline },
        });

        const container = mountEl(
          <MemoryRouter initialEntries={['/map']}>
            <ArchiveProvider siteConfig={SITE_CONFIG} initialBundle={SAMPLE_BUNDLE}>
              <ExplorerTopBar />
            </ArchiveProvider>
          </MemoryRouter>
        );

        const primaryNav = container.querySelector<HTMLElement>('nav[aria-label="Primary"]');
        expect(primaryNav).not.toBeNull();
        expect(primaryNav?.getAttribute('data-overflowing')).toBe('false');

        if (primaryNav) {
          let mockScrollWidth = 460;
          const mockClientWidth = 360;
          Object.defineProperty(primaryNav, 'scrollWidth', {
            configurable: true,
            get: () => mockScrollWidth,
          });
          Object.defineProperty(primaryNav, 'clientWidth', {
            configurable: true,
            get: () => mockClientWidth,
          });

          act(() => {
            callbacks.get(primaryNav)?.([], {} as ResizeObserver);
          });
          expect(primaryNav.getAttribute('data-overflowing')).toBe('true');

          mockScrollWidth = 360;
          act(() => {
            callbacks.get(primaryNav)?.([], {} as ResizeObserver);
          });
          expect(primaryNav.getAttribute('data-overflowing')).toBe('false');
        }
      }
    } finally {
      Object.defineProperty(globalThis, 'ResizeObserver', {
        configurable: true,
        writable: true,
        value: originalRO,
      });
      Object.defineProperty(globalThis, 'IntersectionObserver', {
        configurable: true,
        writable: true,
        value: originalIO,
      });
      Object.defineProperty(globalThis, 'CSS', {
        configurable: true,
        writable: true,
        value: originalCss,
      });
    }

    const topBarCss = readFileSync(resolve(UI_SRC, 'components/ExplorerTopBar.module.css'), 'utf8');
    const mobileTopBar = topBarCss.slice(topBarCss.indexOf('@media (max-width: 1023px)'));
    const mobileNavLinks = readCssBlock(mobileTopBar, '.nav-links {');
    expect(mobileNavLinks).toContain('justify-content: space-between;');
    const overflowingMobileNavLinks = readCssBlock(mobileTopBar, '.nav-links[data-overflowing="true"] {');
    expect(overflowingMobileNavLinks).toContain('justify-content: flex-start;');
    expect(mobileTopBar).not.toContain('.nav-links[data-overflowing="false"]');

    const mapCss = readFileSync(resolve(UI_SRC, 'pages/MapPage.module.css'), 'utf8');
    const mapMobile = mapCss.slice(mapCss.indexOf('@media (max-width: 1023px)'));
    expect(readCssBlock(mapMobile, '.map-shell :global(.topbar) {')).toContain(
      'top: var(--auth-banner-height, 0px);'
    );

    const treeCss = readFileSync(resolve(UI_SRC, 'pages/TreePage.module.css'), 'utf8');
    const treeMobile = treeCss.slice(treeCss.indexOf('@media (max-width: 1023px)'));
    expect(readCssBlock(treeMobile, '.tree-shell-diagram :global(.topbar) {')).toContain(
      'top: var(--auth-banner-height, 0px);'
    );
  });
});

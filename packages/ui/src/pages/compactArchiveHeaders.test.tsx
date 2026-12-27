import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import {
  type ArchiveBundle,
  compileArchive,
  type KinloomSiteConfig,
  parseKinloomConfig,
} from '@kinloom/core';
import type React from 'react';
import { act } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, describe, expect, it } from 'vitest';
import { ExplorerTopBar } from '../components/ExplorerTopBar.js';
import { ArchiveDataProvider } from '../context/ArchiveDataContext.js';
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { ArchiveUiProvider } from '../context/ArchiveUiContext.js';
import { OnboardingProvider } from '../context/OnboardingContext.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { BookDownloadPage } from '../plugins/bookPublishing/BookDownloadPage.js';
import { BookPublishingProvider } from '../plugins/bookPublishing/BookPublishingContext.js';
import { AiAssistantsPage } from './AiAssistantsPage.js';
import { EvidencePage } from './EvidencePage.js';
import { KinshipPage } from './KinshipPage.js';
import { PlacesIndexPage } from './PlacesIndexPage.js';
import { PrivacyPage } from './PrivacyPage.js';
import { TimePage } from './TimePage.js';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const UI_SRC = resolve(import.meta.dirname, '..');
const roots: Root[] = [];

function mountEl(el: React.ReactElement): HTMLDivElement {
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  roots.push(root);
  act(() => {
    root.render(el);
  });
  return container;
}

afterEach(() => {
  while (roots.length > 0) {
    const root = roots.pop();
    act(() => {
      root?.unmount();
    });
  }
  document.body.innerHTML = '';
  document.documentElement.style.overflow = '';
  document.body.style.overflow = '';
});

function createFixture(): { siteConfig: KinloomSiteConfig; bundle: ArchiveBundle } {
  const siteConfig = parseKinloomConfig({
    site: {
      title: 'Alder Historical Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_COMPACT_TEST',
    },
    anchorYears: [
      { year: 1860, label: '1860' },
      { year: 1880, label: '1880' },
    ],
  });

  const { bundle } = compileArchive({
    siteConfig,
    mode: 'public',
    places: [
      {
        id: 'pl_springfield',
        slug: 'springfield-il',
        name: 'Springfield',
        full_name: 'Springfield, Sangamon County, Illinois, USA',
        place_type: 'town',
        parent_id: null,
        lat: 39.78,
        lng: -89.65,
      },
      {
        id: 'pl_boston',
        slug: 'boston-ma',
        name: 'Boston',
        full_name: 'Boston, Suffolk County, Massachusetts, USA',
        place_type: 'town',
        parent_id: null,
        lat: 42.36,
        lng: -71.06,
      },
    ],
    sources: [
      {
        id: 'src_1880',
        citation: '1880 U.S. Census, Sangamon County, Illinois',
        source_type: 'census',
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
        birth_edtf: '1840',
        death_edtf: '1905',
        portrait_url: null,
      },
    ],
    events: [
      {
        id: 'evt_1880',
        title: 'Resided in Springfield',
        summary: 'Recorded in the 1880 census.',
        event_kind: 'residence_anchor',
        scope: 'family',
        edtf_date: '1880',
        place_id: 'pl_springfield',
        participants: [{ person_id: 'per_clara', role: 'head' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
      {
        id: 'evt_1860',
        title: 'Resided in Boston',
        summary: 'Recorded in Boston.',
        event_kind: 'residence_anchor',
        scope: 'family',
        edtf_date: '1860',
        place_id: 'pl_boston',
        participants: [{ person_id: 'per_clara', role: 'head' }],
        sources: [{ source_id: 'src_1880', confidence: 'high' }],
      },
    ],
    kinship: [],
  });

  return { siteConfig, bundle };
}

describe('Compact archive headers and top bar disclosures', () => {
  it('inlines EvidenceLegend trigger inside /time and /evidence headers without standalone legend rows', () => {
    const { siteConfig, bundle } = createFixture();

    // 1. /time page
    const timeContainer = mountEl(
      <MemoryRouter initialEntries={['/time?year=1880']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <TimePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(timeContainer.querySelector('.time-legend-wrap')).toBeNull();
    const timeHeader = timeContainer.querySelector('header.time-folio-header');
    const timeTrigger = timeHeader?.querySelector<HTMLButtonElement>('button.evidence-legend-toggle');
    expect(timeTrigger).not.toBeNull();
    expect(timeTrigger?.getAttribute('aria-expanded')).toBe('false');
    expect(timeContainer.querySelector('.evidence-legend-panel')).toBeNull();

    act(() => {
      timeTrigger?.click();
    });
    expect(timeTrigger?.getAttribute('aria-expanded')).toBe('true');
    const timePanel = timeContainer.querySelector('.evidence-legend-panel');
    expect(timePanel).not.toBeNull();
    expect(timePanel?.textContent).toContain('Inspect full Source Registry');

    act(() => {
      timeTrigger?.click();
    });
    expect(timeContainer.querySelector('.evidence-legend-panel')).toBeNull();

    // 2. /evidence page
    const evidenceContainer = mountEl(
      <MemoryRouter initialEntries={['/evidence']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    expect(evidenceContainer.querySelector('.evidence-legend-bar')).toBeNull();
    const evidenceBanner = evidenceContainer.querySelector('.evidence-banner');
    const evidenceTrigger = evidenceBanner?.querySelector<HTMLButtonElement>('button.evidence-legend-toggle');
    expect(evidenceTrigger).not.toBeNull();
    expect(evidenceTrigger?.getAttribute('aria-expanded')).toBe('false');
    expect(evidenceContainer.querySelector('.evidence-legend-panel')).toBeNull();

    act(() => {
      evidenceTrigger?.click();
    });
    expect(evidenceTrigger?.getAttribute('aria-expanded')).toBe('true');
    expect(evidenceContainer.querySelector('.evidence-legend-panel')).not.toBeNull();
  });

  it('shortens time and kinship lead copy to <= 10 words and keeps desktop About toggle & scrim CSS rules synced', () => {
    const timeWords = KINLOOM_VOCABULARY.time.lead.trim().split(/\s+/);
    const kinshipWords = KINLOOM_VOCABULARY.kinship.lead.trim().split(/\s+/);
    expect(timeWords.length).toBeLessThanOrEqual(10);
    expect(kinshipWords.length).toBeLessThanOrEqual(10);

    const indexCss = readFileSync(resolve(UI_SRC, 'pages/IndexPage.module.css'), 'utf8');
    const desktopSection = indexCss.slice(0, indexCss.indexOf('@media (max-width: 960px)'));
    expect(desktopSection).toMatch(/\.index-about-toggle\s*\{[^}]*display:\s*inline-flex;/);
    expect(desktopSection).toMatch(/\.index-banner-about\s*\{[^}]*display:\s*none;/);

    const mobile768Start = indexCss.indexOf('@media (max-width: 768px)');
    const mobile640Start = indexCss.indexOf('@media (max-width: 640px)');
    expect(mobile768Start).toBeGreaterThan(-1);
    expect(mobile640Start).toBeGreaterThan(mobile768Start);
    const mobile768Block = indexCss.slice(mobile768Start, mobile640Start);
    const mobile640Block = indexCss.slice(mobile640Start);

    expect(mobile768Block).toMatch(/\.index-banner-actions\s*\{[^}]*margin-top:\s*[1-9]\d*px;/);
    expect(mobile768Block).not.toMatch(/\.index-banner-actions\s*\{[^}]*margin-top:\s*-/);
    expect(mobile768Block).toMatch(/\.index-banner\s*\{[^}]*margin-bottom:\s*[1-9]\d*px;/);
    expect(mobile768Block).toMatch(/\.index-frontispiece\s*\{[^}]*margin-bottom:\s*[1-9]\d*px;/);
    expect(mobile768Block).toContain('min-height: var(--control-height-touch);');

    expect(mobile640Block).toMatch(/\.index-banner-actions\s*\{[^}]*margin-top:\s*[1-9]\d*px;/);
    expect(mobile640Block).not.toMatch(/\.index-banner-actions\s*\{[^}]*margin-top:\s*-/);
    expect(mobile640Block).toMatch(/\.index-banner\s*\{[^}]*margin-bottom:\s*[1-9]\d*px;/);
    expect(mobile640Block).toMatch(/\.index-frontispiece\s*\{[^}]*margin-bottom:\s*[1-9]\d*px;/);
    expect(mobile640Block).toContain('min-height: var(--control-height-touch);');

    const mobile420Start = indexCss.indexOf('@media (max-width: 420px)');
    expect(mobile420Start).toBeGreaterThan(mobile640Start);
    const mobile420Block = indexCss.slice(mobile420Start, indexCss.lastIndexOf('@media (max-width: 768px)'));
    expect(mobile420Block).toContain('padding-inline: 12px;');
    expect(mobile420Block).toContain('font-size: clamp(var(--text-2xs), 3.3vw, var(--text-xs));');

    const topBarCss = readFileSync(resolve(UI_SRC, 'components/ExplorerTopBar.module.css'), 'utf8');
    expect(topBarCss).toContain('inset: var(--topbar-height, 52px) 0 0 0;');
    expect(topBarCss).not.toContain('inset: 52px 0 0 0;');
  });

  it('omits persistent badge on desktop Guide trigger while retaining completion count inside Archive Guide menu item', () => {
    const { siteConfig, bundle } = createFixture();
    const container = mountEl(
      <MemoryRouter initialEntries={['/']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <OnboardingProvider>
            <ExplorerTopBar />
          </OnboardingProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const guideBtn = container.querySelector<HTMLButtonElement>('button.nav-guide-btn');
    expect(guideBtn).not.toBeNull();
    expect(guideBtn?.querySelector('.topbar-guide-badge')).toBeNull();
    expect(guideBtn?.textContent?.trim()).toBe('Guide');

    act(() => {
      guideBtn?.click();
    });
    const tutorialsItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')
    ).find((el) => el.textContent?.includes('Archive Guide'));
    expect(tutorialsItem).toBeDefined();
    expect(tutorialsItem?.querySelector('.topbar-guide-badge')?.textContent?.trim()).toMatch(
      /^\d+\/\d+ chapters?$/
    );
  });

  it('supports mobile filter sheet interactions, focus/Escape/backdrop dismiss, and active filter count on /places', () => {
    const { siteConfig, bundle } = createFixture();
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/places']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <PlacesIndexPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const trigger = container.querySelector<HTMLButtonElement>('button.places-filters-toggle-btn');
      const panel = container.querySelector<HTMLDivElement>('.places-toolbar-controls');
      expect(trigger).not.toBeNull();
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(panel?.getAttribute('data-filters-open')).toBe('false');
      expect(trigger?.querySelector('.places-filters-badge')).toBeNull();

      // Open filter sheet on mobile viewport (locks scroll)
      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      expect(panel?.getAttribute('data-filters-open')).toBe('true');
      expect(panel?.getAttribute('role')).toBe('dialog');
      expect(document.documentElement.style.overflow).toBe('hidden');

      // Resizing past 768px closes the mobile sheet, unlocks scroll, and disengages modal dialog semantics
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(document.documentElement.style.overflow).toBe('');
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(panel?.getAttribute('data-filters-open')).toBe('false');
      expect(panel?.getAttribute('role')).toBeNull();
      expect(panel?.getAttribute('aria-modal')).toBeNull();
      expect(container.querySelector('[data-places-filters-backdrop="true"]')).toBeNull();

      // Resizing back to mobile keeps sheet closed until reopened
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(document.documentElement.style.overflow).toBe('');

      // Reopen on mobile viewport
      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      expect(document.documentElement.style.overflow).toBe('hidden');

      // Switch view to A–Z -> active badge shows 1
      const azBtn = [...container.querySelectorAll<HTMLButtonElement>('.places-view-btn')].find(
        (b) => b.textContent?.trim() === 'A–Z'
      );
      act(() => {
        azBtn?.click();
      });
      expect(trigger?.querySelector('.places-filters-badge')?.textContent).toBe('1');
      expect(trigger?.getAttribute('aria-label')).toBe('Filters (1 active)');

      // Close via Done button
      const closeBtn = container.querySelector<HTMLButtonElement>('.places-filters-sheet-close');
      act(() => {
        closeBtn?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(document.documentElement.style.overflow).toBe('');

      // Reopen and close via Escape
      act(() => {
        trigger?.click();
      });
      act(() => {
        document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');

      // Reopen and close via backdrop click
      act(() => {
        trigger?.click();
      });
      const backdrop = container.querySelector<HTMLDivElement>('[data-places-filters-backdrop="true"]');
      expect(backdrop).not.toBeNull();
      act(() => {
        backdrop?.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
        backdrop?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');

      // Reopen and close via outside mousedown
      act(() => {
        trigger?.click();
      });
      act(() => {
        document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }));
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
    }
  });

  it('collapses /kinship selectors into a pair summary bar on mobile and expands on Change or Filter', () => {
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });

    const siteConfig = parseKinloomConfig({
      site: {
        title: 'Alder Historical Archive',
        familyName: 'Alder',
        gedcomSourceName: 'ALDER_KINSHIP_MOBILE_TEST',
      },
    });
    const people = Array.from({ length: 14 }, (_, i) => ({
      id: `per_${i + 1}`,
      slug: `alder-person-${i + 1}`,
      full_name: `Relative ${i + 1} Alder`,
      given_name: `Relative ${i + 1}`,
      surname: 'Alder',
      alt_names: [],
      sex: (i % 2 === 0 ? 'F' : 'M') as 'F' | 'M',
      is_living: false,
      lineage_group: 'ancestor' as const,
      birth_edtf: String(1800 + i * 5),
      death_edtf: String(1865 + i * 5),
      portrait_url: null,
    }));
    const { bundle } = compileArchive({
      siteConfig,
      mode: 'public',
      places: [],
      sources: [],
      people,
      events: [],
      kinship: [
        { from: 'per_1', to: 'per_2', relation: 'parent' },
        { from: 'per_2', to: 'per_1', relation: 'child' },
      ],
    });

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/kinship?from=alder-person-1&to=alder-person-2']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
            <KinshipPage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      // Collapsed by default on mobile (<= 768px) when a valid pair is selected
      const summary = container.querySelector('.kinship-pair-summary');
      expect(summary).not.toBeNull();
      expect(summary?.textContent).toContain('Relative 1 Alder');
      expect(summary?.textContent).toContain('Relative 2 Alder');
      expect(container.querySelector('.kinship-selector-grid')).toBeNull();
      expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).toBeNull();

      // Swap inside collapsed summary bar updates the pair
      const swapBtn = summary?.querySelector<HTMLButtonElement>('button[aria-label="Swap relatives"]');
      expect(swapBtn).not.toBeNull();
      act(() => {
        swapBtn?.click();
      });
      expect(summary?.querySelector('.kinship-pair-summary-names')?.textContent).toMatch(
        /Relative 2 Alder\s*⇄\s*Relative 1 Alder/
      );

      // Tapping Change reveals both selects and the filter input
      const changeBtn = summary?.querySelector<HTMLButtonElement>('button.kinship-pair-toggle-btn');
      const summaryNames = summary?.querySelector<HTMLElement>('.kinship-pair-summary-names');
      expect(changeBtn?.textContent?.trim()).toBe('Change');
      expect(changeBtn?.getAttribute('aria-expanded')).toBe('false');
      expect(changeBtn?.getAttribute('aria-describedby')).toBe(summaryNames?.id);
      const controlledPanelId = changeBtn?.getAttribute('aria-controls');
      expect(controlledPanelId).toBeTruthy();
      act(() => {
        changeBtn?.click();
      });
      expect(changeBtn?.textContent?.trim()).toBe('Done');
      expect(changeBtn?.getAttribute('aria-expanded')).toBe('true');
      expect(container.querySelector('.kinship-selector-drawer')?.id).toBe(controlledPanelId);
      expect(container.querySelector('.kinship-field-a select')).not.toBeNull();
      expect(container.querySelector('.kinship-field-b select')).not.toBeNull();
      expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).not.toBeNull();
      expect(container.querySelectorAll('button[aria-label="Swap relatives"]')).toHaveLength(1);

      // Tapping Done collapses again
      act(() => {
        changeBtn?.click();
      });
      expect(container.querySelector('.kinship-selector-grid')).toBeNull();

      // Tapping Filter in banner expands both filter input and selects
      const filterBtn = container.querySelector<HTMLButtonElement>('button.kinship-filter-toggle-btn');
      expect(filterBtn).not.toBeNull();
      act(() => {
        filterBtn?.click();
      });
      expect(container.querySelector('.kinship-selector-grid')).not.toBeNull();
      expect(container.querySelector('input[aria-label="Filter relatives by name or year"]')).not.toBeNull();

      // Resizing to desktop restores expanded selector layout without summary bar
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      expect(container.querySelector('.kinship-pair-summary')).toBeNull();
      expect(container.querySelector('.kinship-selector-grid')).not.toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
    }
  });

  it('hides duplicate tab counts in mobile /evidence banner and opens legend as a dismissible overlay sheet', () => {
    const { siteConfig, bundle } = createFixture();
    const originalWidth = window.innerWidth;
    Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 390 });

    try {
      const container = mountEl(
        <MemoryRouter initialEntries={['/evidence']}>
          <ArchiveProvider
            siteConfig={siteConfig}
            initialBundle={bundle}
            initialReadings={{
              version: 1,
              documents: {
                src_1850: {
                  source_id: 'src_1850',
                  title: '1850 Census Extract',
                  author: 'Census Clerk',
                  provenance: 'Public Archive',
                  pages: [{ page: 1, label: 'Page 1', file: 'p1.txt', text: 'Sample line.' }],
                },
              },
              event_page_map: {},
            }}
          >
            <EvidencePage />
          </ArchiveProvider>
        </MemoryRouter>
      );

      expect(container.querySelector('.evidence-legend-bar')).toBeNull();
      const banner = container.querySelector('.evidence-banner');
      const mobileBar = banner?.querySelector('.evidence-banner-mobile-bar');
      expect(mobileBar).not.toBeNull();
      const mobileReaderBtn = mobileBar?.querySelector<HTMLButtonElement>('.evidence-source-reader-btn');
      expect(mobileReaderBtn?.textContent?.trim()).toBe('Open Source Reader');
      const metrics = mobileBar?.querySelector('.evidence-banner-metrics');
      expect(metrics).not.toBeNull();
      expect(metrics?.textContent).toContain('page/roll citation');
      expect(metrics?.textContent).toContain('linked record scan');
      expect(metrics?.textContent).not.toContain('cataloged source');
      expect(metrics?.textContent).not.toContain('photo');
      expect(metrics?.textContent).not.toContain('needing citation');

      const trigger = banner?.querySelector<HTMLButtonElement>('button.evidence-legend-toggle');
      expect(trigger).not.toBeNull();
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');

      // Open mobile overlay sheet
      act(() => {
        trigger?.click();
      });
      expect(trigger?.getAttribute('aria-expanded')).toBe('true');
      const panel = container.querySelector<HTMLElement>('.evidence-legend-panel');
      expect(panel).not.toBeNull();
      expect(panel?.tagName).toBe('DIALOG');
      expect(panel?.getAttribute('aria-modal')).toBe('true');
      expect(container.querySelector('[data-evidence-legend-backdrop="true"]')).not.toBeNull();
      expect(document.documentElement.style.overflow).toBe('hidden');

      // Close via Close button
      const closeBtn = panel?.querySelector<HTMLButtonElement>('button.evidence-legend-sheet-close');
      expect(closeBtn?.textContent?.trim()).toBe('Close');
      act(() => {
        closeBtn?.click();
      });
      expect(container.querySelector('.evidence-legend-panel')).toBeNull();
      expect(trigger?.getAttribute('aria-expanded')).toBe('false');
      expect(document.documentElement.style.overflow).toBe('');

      // Reopen and close via Escape key
      act(() => {
        trigger?.click();
      });
      expect(container.querySelector('.evidence-legend-panel')).not.toBeNull();
      act(() => {
        window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
      });
      expect(container.querySelector('.evidence-legend-panel')).toBeNull();

      // Reopen and close via backdrop click
      act(() => {
        trigger?.click();
      });
      const backdrop = container.querySelector<HTMLDivElement>('[data-evidence-legend-backdrop="true"]');
      act(() => {
        backdrop?.click();
      });
      expect(container.querySelector('.evidence-legend-panel')).toBeNull();

      // Resizing to desktop keeps the single citation metrics line with inline legend toggle and inline panel semantics
      Object.defineProperty(window, 'innerWidth', { configurable: true, writable: true, value: 1280 });
      act(() => {
        window.dispatchEvent(new Event('resize'));
      });
      const desktopMetrics = banner?.querySelector('.evidence-banner-metrics');
      expect(desktopMetrics).not.toBeNull();
      expect(desktopMetrics?.textContent).toContain('page/roll citation');
      expect(desktopMetrics?.textContent).toContain('linked record scan');
      expect(desktopMetrics?.textContent).not.toContain('cataloged source');
      expect(desktopMetrics?.textContent).not.toContain('photo');
      expect(desktopMetrics?.textContent).not.toContain('needing citation');
      expect(desktopMetrics?.querySelector('button.evidence-legend-toggle')).not.toBeNull();
      expect(banner?.querySelector('.evidence-banner-mobile-bar')).toBeNull();
      expect(
        banner?.querySelector('.evidence-banner-side .evidence-source-reader-btn')?.textContent?.trim()
      ).toBe('Open Source Reader');
      act(() => {
        banner?.querySelector<HTMLButtonElement>('button.evidence-legend-toggle')?.click();
      });
      const desktopPanel = container.querySelector<HTMLElement>('.evidence-legend-panel');
      expect(desktopPanel).not.toBeNull();
      expect(desktopPanel?.getAttribute('role')).toBeNull();
      expect(container.querySelector('[data-evidence-legend-backdrop="true"]')).toBeNull();
    } finally {
      Object.defineProperty(window, 'innerWidth', {
        configurable: true,
        writable: true,
        value: originalWidth,
      });
    }
  });

  it('compacts desktop headers and controls on /time, /places, and /changes while preserving 44px touch targets', () => {
    const timeScrubberCss = readFileSync(resolve(UI_SRC, 'pages/time/TimeScrubber.module.css'), 'utf8');
    expect(timeScrubberCss).toMatch(/\.ink-range-slider\s*\{[^}]*height:\s*28px;/);
    expect(timeScrubberCss).toMatch(/\.time-anchor-block\s*\{[^}]*flex-direction:\s*row;/);
    const timeCoarseStart = timeScrubberCss.indexOf('@media (pointer: coarse)');
    const timeMobileStart = timeScrubberCss.indexOf('@media (max-width: 768px)');
    expect(timeCoarseStart).toBeGreaterThan(-1);
    expect(timeMobileStart).toBeGreaterThan(timeCoarseStart);
    expect(timeScrubberCss.slice(timeCoarseStart, timeMobileStart)).toContain(
      'height: var(--control-height-touch);'
    );
    expect(timeScrubberCss.slice(timeMobileStart)).toContain('height: var(--control-height-touch);');

    const placesCss = readFileSync(resolve(UI_SRC, 'pages/PlacesIndexPage.module.css'), 'utf8');
    expect(placesCss).toMatch(/\.places-index-page\s*\{[^}]*padding:\s*10px\s+26px\s+56px;/);

    const changesCss = readFileSync(resolve(UI_SRC, 'pages/RecentChangesPage.module.css'), 'utf8');
    expect(changesCss).toMatch(/\.changes-page\s*\{[^}]*padding-top:\s*10px;/);
    expect(changesCss).toMatch(/\.changes-banner h1\s*\{[^}]*font-size:\s*var\(--text-2xl\);/);
    expect(changesCss).toMatch(/\.changes-kind-select\s*\{[^}]*min-height:\s*var\(--control-height-sm\);/);
    expect(changesCss).toMatch(
      /\.changes-maintenance-toggle\s*\{[^}]*min-height:\s*var\(--control-height-sm\);/
    );
    const changesCoarseStart = changesCss.indexOf('@media (pointer: coarse)');
    const changesMobileStart = changesCss.indexOf('@media (max-width: 768px)');
    expect(changesCoarseStart).toBeGreaterThan(-1);
    expect(changesMobileStart).toBeGreaterThan(changesCoarseStart);
    const changesCoarseBlock = changesCss.slice(changesCoarseStart, changesMobileStart);
    expect(changesCoarseBlock).toContain('.changes-kind-select');
    expect(changesCoarseBlock).toContain('.changes-maintenance-toggle');
    expect(changesCoarseBlock).toContain('min-height: var(--control-height-touch);');
    const changesMobileBlock = changesCss.slice(changesMobileStart);
    expect(changesMobileBlock).toContain('.changes-kind-select');
    expect(changesMobileBlock).toContain('.changes-maintenance-toggle');
    expect(changesMobileBlock).toContain('min-height: var(--control-height-touch);');

    const podcastCss = readFileSync(resolve(UI_SRC, 'pages/PodcastPage.module.css'), 'utf8');
    expect(podcastCss).toMatch(/\.podcast-page\s*\{[^}]*padding:\s*10px\s+20px\s+48px;/);
    expect(podcastCss).not.toMatch(/\.podcast-header\s*\{/);
    expect(podcastCss).toMatch(/\.podcast-header-top\s*\{[^}]*align-items:\s*center;/);
    expect(podcastCss).toMatch(/\.podcast-header-copy\s*\{[^}]*flex:\s*1\s+1\s+280px;[^}]*min-width:\s*0;/);
    expect(podcastCss).toMatch(/\.podcast-primary-action\s*\{[^}]*min-height:\s*var\(--control-height-sm\);/);
    expect(podcastCss).toMatch(/\.podcast-filters\s*\{[^}]*margin-bottom:\s*10px;/);
    expect(podcastCss).toMatch(/\.podcast-filter-btn\s*\{[^}]*min-height:\s*var\(--control-height-sm\);/);
    const podcastCoarseStart = podcastCss.indexOf('@media (pointer: coarse)');
    const podcastMobileStart = podcastCss.indexOf('@media (max-width: 768px)');
    expect(podcastCoarseStart).toBeGreaterThan(-1);
    expect(podcastMobileStart).toBeGreaterThan(podcastCoarseStart);
    const podcastCoarseBlock = podcastCss.slice(podcastCoarseStart, podcastMobileStart);
    expect(podcastCoarseBlock).toContain('.podcast-primary-action');
    expect(podcastCoarseBlock).toContain('.podcast-filter-btn');
    expect(podcastCoarseBlock).toContain('min-height: var(--control-height-touch);');
    const podcastMobileBlock = podcastCss.slice(podcastMobileStart);
    expect(podcastMobileBlock).toContain('.podcast-primary-action');
    expect(podcastMobileBlock).toContain('.podcast-filter-btn');
    expect(podcastMobileBlock).toContain('min-height: var(--control-height-touch);');
  });

  it('defines shared compact shell and banner rhythm in Layout.module.css', () => {
    const layoutCss = readFileSync(resolve(UI_SRC, 'styles/Layout.module.css'), 'utf8');
    const mobileStart = layoutCss.indexOf('@media (max-width: 768px)');
    expect(mobileStart).toBeGreaterThan(-1);

    const desktopCss = layoutCss.slice(0, mobileStart);
    expect(desktopCss).toMatch(/\.page-compact\s*\{[^}]*padding-top:\s*10px;/);
    expect(desktopCss).toMatch(/\.wire-banner-compact\s*\{[^}]*padding:\s*0\s+0\s+10px;/);
    expect(desktopCss).toMatch(/\.wire-banner-compact h1\s*\{[^}]*font-size:\s*var\(--text-2xl\);/);

    const mobileCss = layoutCss.slice(mobileStart);
    expect(mobileCss).toMatch(/\.page-compact\s*\{[^}]*padding:\s*(8|10|12)px\s+16px\s+36px;/);
    expect(mobileCss).toMatch(/\.wire-banner-compact\s*\{[^}]*padding:\s*0\s+0\s+8px;/);
  });

  it('uses compact header, concise lead, inline privacy disclosure, and 44px touch targets on /ai-assistants', () => {
    const { siteConfig, bundle } = createFixture();

    const renderPath = (hasMcp: boolean): HTMLDivElement =>
      mountEl(
        <MemoryRouter initialEntries={['/ai-assistants']}>
          <ArchiveDataProvider
            siteConfig={siteConfig}
            initialBundle={bundle}
            session={{ authenticated: true, principal_kind: 'user', role: 'viewer' }}
            capabilities={{
              canEdit: false,
              canUploadMedia: false,
              hasRevisionHistory: false,
              hasTalk: false,
              canManageSite: false,
              canReadArchive: true,
              hasMcp,
              ...(hasMcp ? { mcpAuthMode: 'oauth' as const } : {}),
            }}
          >
            <ArchiveUiProvider>
              <AiAssistantsPage />
            </ArchiveUiProvider>
          </ArchiveDataProvider>
        </MemoryRouter>
      );

    for (const hasMcp of [false, true]) {
      const container = renderPath(hasMcp);
      const main = container.querySelector('main#main-content');
      expect(main?.className).toContain('page-compact');
      const banner = main?.querySelector('section.wire-banner-compact');
      expect(banner).not.toBeNull();

      const lead = banner?.querySelector('p');
      expect(lead?.textContent).toBeTruthy();
      expect(lead?.textContent).not.toContain('ChatGPT');
      expect(lead?.textContent).not.toContain('Meta Muse');

      const toggle = banner?.querySelector<HTMLButtonElement>('button[aria-expanded]');
      expect(toggle).not.toBeNull();
      expect(toggle?.textContent?.trim()).toBe('Privacy guarantee');
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      const panelId = toggle?.getAttribute('aria-controls');
      expect(panelId).toBeTruthy();
      const panel = panelId ? document.getElementById(panelId) : null;
      expect(panel).not.toBeNull();
      expect(panel?.hidden).toBe(true);

      act(() => {
        toggle?.click();
      });
      expect(toggle?.getAttribute('aria-expanded')).toBe('true');
      expect(panel?.hidden).toBe(false);
      expect(panel?.textContent).toContain('Only deceased historical records are shared.');

      act(() => {
        toggle?.click();
      });
      expect(toggle?.getAttribute('aria-expanded')).toBe('false');
      expect(panel?.hidden).toBe(true);
    }

    const aiCss = readFileSync(resolve(UI_SRC, 'pages/AiAssistantsPage.module.css'), 'utf8');
    const aiMobileStart = aiCss.indexOf('@media (max-width: 768px)');
    const aiCoarseStart = aiCss.indexOf('@media (pointer: coarse)');
    expect(aiMobileStart).toBeGreaterThan(-1);
    expect(aiCoarseStart).toBeGreaterThan(aiMobileStart);
    const aiDesktopBlock = aiCss.slice(0, aiMobileStart);
    expect(aiDesktopBlock).toMatch(/main\.page\s*\{[^}]*max-width:\s*48rem;/);
    expect(aiDesktopBlock).toMatch(/\.page \.banner\s*\{[^}]*grid-template-columns:\s*1fr;/);
    expect(aiDesktopBlock).toMatch(
      /\.privacyToggle\s*\{[^}]*min-height:\s*var\(--control-height-(?:min-pointer|sm)\);/
    );
    expect(aiDesktopBlock).toContain('.page .guideSummary');
    expect(aiDesktopBlock).toContain('max-width: none;');
    const aiMobileBlock = aiCss.slice(aiMobileStart, aiCoarseStart);
    expect(aiMobileBlock).toContain('.privacyToggle');
    expect(aiMobileBlock).toContain('min-height: var(--control-height-touch);');
    expect(aiMobileBlock).not.toMatch(/margin-bottom:\s*-/);
    const aiCoarseBlock = aiCss.slice(aiCoarseStart);
    expect(aiCoarseBlock).toContain('.privacyToggle');
    expect(aiCoarseBlock).toContain('min-height: var(--control-height-touch);');
  });

  it('uses compact shell, omits duplicate site title kicker, and preserves touch targets on /privacy', () => {
    const { siteConfig, bundle } = createFixture();
    const title = siteConfig.site.title;

    for (const gated of [false, true]) {
      const container = mountEl(
        <MemoryRouter initialEntries={['/privacy']}>
          <ArchiveProvider siteConfig={siteConfig} initialBundle={gated ? null : bundle}>
            <PrivacyPage gated={gated} />
          </ArchiveProvider>
        </MemoryRouter>
      );

      const main = container.querySelector('main#main-content');
      expect(main?.className).toContain('page-compact');
      expect(container.querySelector('.privacy-kicker')).toBeNull();

      const h1 = main?.querySelector('h1');
      expect(h1?.textContent).toBe('Privacy Policy');
      const cardHeader = main?.querySelector('.privacy-header');
      const textBeforeHeading = cardHeader?.textContent?.split('Privacy Policy')[0] ?? '';
      expect(textBeforeHeading).not.toContain(title);
      expect(container.querySelector('header')?.textContent).toContain(title);
    }

    const privacyCss = readFileSync(resolve(UI_SRC, 'pages/PrivacyPage.module.css'), 'utf8');
    expect(privacyCss).not.toContain('.privacy-kicker');
    expect(privacyCss).toMatch(/\.privacy-card\s*\{[^}]*padding:\s*20px\s+36px\s+32px;/);
    expect(privacyCss).toMatch(
      /\.privacy-card \.privacy-lead,\s*\.privacy-card \.privacy-copy\s*\{[^}]*max-width:\s*none;/
    );
    const privacyMobileStart = privacyCss.indexOf('@media (max-width: 768px)');
    const privacyCoarseStart = privacyCss.indexOf('@media (pointer: coarse)');
    expect(privacyMobileStart).toBeGreaterThan(-1);
    expect(privacyCoarseStart).toBeGreaterThan(privacyMobileStart);
    expect(privacyCss.slice(privacyMobileStart, privacyCoarseStart)).toContain(
      'min-height: var(--control-height-touch);'
    );
    expect(privacyCss.slice(privacyCoarseStart)).toContain('min-height: var(--control-height-touch);');
  });

  it('uses shared compact shell and banner with single-sentence lead and aligned share button on /books', () => {
    const { siteConfig, bundle } = createFixture();
    const bookClient = {
      getStatus: async () => null,
      compileBook: async () => {
        throw new Error('unused');
      },
      estimateCost: async () => {
        throw new Error('unused');
      },
      submitPrintJob: async () => {
        throw new Error('unused');
      },
      getJobStatus: async () => {
        throw new Error('unused');
      },
      getMemberStatus: async () => null,
      compileMemberBook: async () => {
        throw new Error('unused');
      },
    };
    const container = mountEl(
      <MemoryRouter initialEntries={['/books']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundle}>
          <BookPublishingProvider client={bookClient}>
            <BookDownloadPage />
          </BookPublishingProvider>
        </ArchiveProvider>
      </MemoryRouter>
    );

    const main = container.querySelector('main[data-testid="member-book-download-page"]');
    expect(main?.className).toContain('page-compact');
    const banner = main?.querySelector('section.wire-banner-compact');
    expect(banner).not.toBeNull();
    expect(banner?.querySelector('h1')?.textContent).toBe('Family Book');

    const leadText = banner?.querySelector('p')?.textContent?.trim() ?? '';
    expect(leadText.length).toBeGreaterThan(0);
    // Single-sentence lead (ends with one period, no multi-sentence split).
    expect(leadText.match(/\.\s+/g)).toBeNull();
    expect(banner?.querySelector('[data-testid="share-page-btn"]')).not.toBeNull();

    const bookCss = readFileSync(resolve(UI_SRC, 'plugins/bookPublishing/BookPublishing.module.css'), 'utf8');
    expect(bookCss).not.toContain('.bp-banner-row');
  });

  it('compacts mobile /evidence?tab=media toolbar onto one row and hides only the gallery duplicate heading', () => {
    const { siteConfig, bundle } = createFixture();
    const bundleWithMedia: ArchiveBundle = {
      ...bundle,
      media: [
        {
          id: 'med_clara_portrait',
          file: 'media/clara-portrait.jpg',
          caption: 'Studio portrait of Clara Alder',
          kind: 'portrait',
          date_edtf: '1880',
          person_id: 'per_clara',
          person_slug: 'clara-alder',
          person_name: 'Clara Alder',
        },
      ],
    };

    const container = mountEl(
      <MemoryRouter initialEntries={['/evidence?tab=media']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundleWithMedia}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );

    const gallerySection = container.querySelector<HTMLElement>(
      `section[aria-label="${KINLOOM_VOCABULARY.evidence.mediaGalleryHeading}"]`
    );
    expect(gallerySection).not.toBeNull();

    const toolbar = gallerySection?.querySelector<HTMLDivElement>('.evidence-media-toolbar');
    expect(toolbar).not.toBeNull();
    expect(toolbar?.className).toContain('person-media-controls');

    const searchInput = toolbar?.querySelector<HTMLInputElement>('input[type="search"]');
    const viewToggle = toolbar?.querySelector<HTMLDivElement>('.folio-view-toggle[role="group"]');
    expect(searchInput).not.toBeNull();
    expect(viewToggle).not.toBeNull();
    expect(
      searchInput &&
        viewToggle &&
        (searchInput.compareDocumentPosition(viewToggle) & Node.DOCUMENT_POSITION_FOLLOWING) !== 0
    ).toBe(true);

    const toggleButtons = Array.from(
      viewToggle?.querySelectorAll<HTMLButtonElement>('.folio-view-btn') ?? []
    );
    expect(toggleButtons).toHaveLength(2);
    expect(toggleButtons[0]?.textContent?.trim()).toBe('Contact Sheet');
    expect(toggleButtons[0]?.getAttribute('aria-pressed')).toBe('true');
    expect(toggleButtons[0]?.querySelector('.evidence-media-view-label')?.textContent).toBe('Contact Sheet');
    expect(toggleButtons[0]?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();
    expect(toggleButtons[1]?.textContent?.trim()).toBe('Folio Table');
    expect(toggleButtons[1]?.getAttribute('aria-pressed')).toBe('false');
    expect(toggleButtons[1]?.querySelector('.evidence-media-view-label')?.textContent).toBe('Folio Table');
    expect(toggleButtons[1]?.querySelector('svg[aria-hidden="true"]')).not.toBeNull();

    act(() => {
      toggleButtons[1]?.click();
    });
    expect(toggleButtons[0]?.getAttribute('aria-pressed')).toBe('false');
    expect(toggleButtons[1]?.getAttribute('aria-pressed')).toBe('true');

    // Empty filteredMedia unmounts the view toggle while keeping the search input inside the toolbar
    const emptyContainer = mountEl(
      <MemoryRouter initialEntries={['/evidence?tab=media&media=nonexistent-query']}>
        <ArchiveProvider siteConfig={siteConfig} initialBundle={bundleWithMedia}>
          <EvidencePage />
        </ArchiveProvider>
      </MemoryRouter>
    );
    const emptyToolbar = emptyContainer.querySelector<HTMLDivElement>('.evidence-media-toolbar');
    expect(emptyToolbar?.querySelector('input[type="search"]')).not.toBeNull();
    expect(emptyToolbar?.querySelector('.folio-view-toggle')).toBeNull();

    // Verify mobile CSS hides only the gallery header heading (not checklist heading) and keeps toolbar single-row
    const evidenceCss = readFileSync(resolve(UI_SRC, 'pages/EvidencePage.module.css'), 'utf8');
    const mobileStart = evidenceCss.indexOf('@media (max-width: 768px)');
    expect(mobileStart).toBeGreaterThan(-1);
    const mobileBlock = evidenceCss.slice(mobileStart);

    expect(mobileBlock).toMatch(
      /\.evidence-media-header\s+\.evidence-media-heading\s*\{[^}]*position:\s*absolute;/
    );
    expect(mobileBlock).not.toMatch(/(?:^|\n)\s*\.evidence-media-heading\s*\{/);
    expect(mobileBlock).toMatch(/\.evidence-media-toolbar\s*\{[^}]*flex-wrap:\s*nowrap;/);
    expect(mobileBlock).toMatch(
      /\.evidence-media-toolbar\s+:global\(\.search-input\)\s*\{[^}]*flex:\s*1\s+1\s+0;[^}]*min-width:\s*0;/
    );
    expect(mobileBlock).toMatch(
      /\.evidence-media-toolbar\s+:global\(\.folio-view-btn\)\s*\{[^}]*min-width:\s*var\(--control-height-touch\);[^}]*min-height:\s*var\(--control-height-touch\);/
    );
    expect(mobileBlock).toMatch(/\.evidence-media-view-label\s*\{[^}]*position:\s*absolute;/);
  });
});

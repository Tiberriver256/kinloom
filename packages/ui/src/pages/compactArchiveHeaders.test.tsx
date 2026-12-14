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
import { ArchiveProvider } from '../context/ArchiveProvider.js';
import { OnboardingProvider } from '../context/OnboardingContext.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import { EvidencePage } from './EvidencePage.js';
import { PlacesIndexPage } from './PlacesIndexPage.js';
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

async function waitForLazySelector(
  parent: ParentNode,
  selector: string,
  timeoutMs = 2000
): Promise<Element | null> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const found = parent.querySelector(selector);
    if (found) {
      return found;
    }
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 15));
    });
  }
  return parent.querySelector(selector);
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

    const topBarCss = readFileSync(resolve(UI_SRC, 'components/ExplorerTopBar.module.css'), 'utf8');
    expect(topBarCss).toContain('inset: var(--topbar-height, 52px) 0 0 0;');
    expect(topBarCss).not.toContain('inset: 52px 0 0 0;');
  });

  it('omits persistent badge on desktop Guide trigger while retaining completion count inside Interactive Tutorials menu item', async () => {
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
    await waitForLazySelector(container, '[role="menu"] [role="menuitem"]');
    const tutorialsItem = Array.from(
      container.querySelectorAll<HTMLButtonElement>('[role="menu"] [role="menuitem"]')
    ).find((el) => el.textContent?.includes('Interactive Tutorials'));
    expect(tutorialsItem).toBeDefined();
    expect(tutorialsItem?.querySelector('.topbar-guide-badge')?.textContent?.trim()).toMatch(/^\d+\/\d+$/);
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
});

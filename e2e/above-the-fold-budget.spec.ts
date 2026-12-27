import { getSessionCookieName, signSessionToken } from '@kinloom/server';
import { expect, type Page, test } from '@playwright/test';
import { stubExternalMapTiles } from './helpers/stubExternalMapTiles.js';
import { type LiveWikiTestHarness, startLiveWikiTestServer } from './helpers/wikiTestServer.js';

const SESSION_SECRET = 'kinloom-e2e-test-session-secret-0123456789abcdef';

const MOBILE_390 = { width: 390, height: 844 } as const;
const MOBILE_360 = { width: 360, height: 800 } as const;

/**
 * Tight mobile (390x844) above-the-fold pixel budgets (measured + <= 20px buffer).
 * Adding even one extra 36px+ toolbar row, banner, or pill above primary content fails CI.
 */
const BUDGET_390 = {
  homeViewerFirstGroupTop: 254,
  homeEditorFirstGroupTop: 258,
  homeFilterBarMaxHeight: 56,
  placesFirstSectionTop: 230,
  placesFirstCardTop: 280,
  timeFirstLaneTop: 262,
  personBiographyTop: 410,
  personHeaderMaxHeight: 240,
  treeCanvasTop: 20,
  treeToolbarBottom: 165,
  treeFanCanvasTop: 165,
  mapCanvasTop: 20,
  mapToolbarBottom: 186,
} as const;

interface BandRect {
  readonly label: string;
  readonly top: number;
  readonly bottom: number;
  readonly height: number;
  readonly width: number;
}

interface HomeAuditReport {
  readonly viewport: string;
  readonly overflowX: number;
  readonly guideTriggerCount: number;
  readonly genJumpStripCount: number;
  readonly dirToolbarCount: number;
  readonly filterBarHeight: number;
  readonly firstGroupTop: number;
  readonly bands: readonly BandRect[];
  readonly controlButtons: readonly {
    readonly text: string;
    readonly top: number;
    readonly height: number;
  }[];
}

function formatBandsDiagnostic(
  routeLabel: string,
  actualTop: number,
  ceiling: number,
  bands: readonly BandRect[]
): string {
  const lines = [
    `[${routeLabel}] primary content top=${actualTop}px exceeded ceiling=${ceiling}px`,
    ...bands.map(
      (band) => `  - ${band.label}: top=${band.top}px bottom=${band.bottom}px height=${band.height}px`
    ),
  ];
  return lines.join('\n');
}

async function auditHomePage(page: Page, viewportLabel: string): Promise<HomeAuditReport> {
  await page.waitForSelector('details[data-directory-group]', { state: 'visible' });
  return page.evaluate((vpLabel) => {
    const measureBand = (label: string, selector: string): BandRect | null => {
      const el = document.querySelector(selector);
      if (!el) {
        return null;
      }
      const rect = el.getBoundingClientRect();
      return {
        label,
        top: Math.round(rect.top),
        bottom: Math.round(rect.bottom),
        height: Math.round(rect.height),
        width: Math.round(rect.width),
      };
    };

    const bands = [
      measureBand('header (topbar + nav)', 'header'),
      measureBand('.index-banner (frontispiece)', '.index-banner'),
      measureBand('.index-banner-head (row 1)', '.index-banner-head'),
      measureBand('.index-banner-meta-row (row 2)', '.index-banner-meta-row'),
      measureBand('.index-filter-bar (controls)', '.index-filter-bar'),
      measureBand('.jump-strip-wrap (jump strip)', '.jump-strip-wrap'),
      measureBand('first details[data-directory-group]', 'details[data-directory-group]'),
    ].filter((entry): entry is BandRect => entry !== null);

    const filterBar = document.querySelector('.index-filter-bar');
    const firstGroup = document.querySelector('details[data-directory-group]');
    const controlButtons = [...document.querySelectorAll('.index-toolbar-primary button')]
      .filter((btn) => window.getComputedStyle(btn).display !== 'none')
      .map((btn) => {
        const rect = btn.getBoundingClientRect();
        return {
          text: (btn.textContent ?? '').trim(),
          top: Math.round(rect.top),
          height: Math.round(rect.height),
        };
      });

    return {
      viewport: vpLabel,
      overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
      guideTriggerCount: document.querySelectorAll('[data-testid="frontispiece-guide-trigger"]').length,
      genJumpStripCount: document.querySelectorAll('nav[aria-label="Jump to generation"]').length,
      dirToolbarCount: document.querySelectorAll('.index-directory-toolbar').length,
      filterBarHeight: filterBar ? Math.round(filterBar.getBoundingClientRect().height) : 9999,
      firstGroupTop: firstGroup ? Math.round(firstGroup.getBoundingClientRect().top) : 9999,
      bands,
      controlButtons,
    };
  }, viewportLabel);
}

function assertHomeControlBarSingleRow(report: HomeAuditReport, routeLabel: string): void {
  expect(report.overflowX, `${routeLabel} (${report.viewport}) horizontal overflow`).toBeLessThanOrEqual(0);
  expect(report.guideTriggerCount, `${routeLabel}: no frontispiece checklist pill`).toBe(0);
  expect(report.genJumpStripCount, `${routeLabel}: no duplicate generation jump strip`).toBe(0);
  expect(report.dirToolbarCount, `${routeLabel}: no separate directory toolbar band`).toBe(0);
  expect(
    report.filterBarHeight,
    `${routeLabel} (${report.viewport}) single-row filter bar height`
  ).toBeLessThanOrEqual(BUDGET_390.homeFilterBarMaxHeight);
  expect(report.controlButtons.length, `${routeLabel}: visible toolbar controls`).toBeGreaterThanOrEqual(4);

  const tops = report.controlButtons.map((btn) => btn.top);
  expect(
    Math.max(...tops) - Math.min(...tops),
    `${routeLabel} (${report.viewport}) filter bar controls stayed on one row: ${JSON.stringify(report.controlButtons)}`
  ).toBeLessThanOrEqual(4);
  for (const btn of report.controlButtons) {
    expect(
      btn.height,
      `${routeLabel} (${report.viewport}) "${btn.text}" touch height`
    ).toBeGreaterThanOrEqual(44);
  }
}

test.describe('Mobile Above-the-Fold Chrome Budget (Poka-yoke)', () => {
  test('static demo / meets 390x844 fold budget and 360x800 single-row zero-overflow invariants', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: MOBILE_390, isMobile: true });
    try {
      const page = await context.newPage();
      await page.goto('/', { waitUntil: 'networkidle' });

      const report390 = await auditHomePage(page, '390x844');
      assertHomeControlBarSingleRow(report390, 'static / viewer');
      expect(
        report390.firstGroupTop,
        formatBandsDiagnostic(
          'static / viewer (390x844)',
          report390.firstGroupTop,
          BUDGET_390.homeViewerFirstGroupTop,
          report390.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.homeViewerFirstGroupTop);

      await page.setViewportSize(MOBILE_360);
      const report360 = await auditHomePage(page, '360x800');
      assertHomeControlBarSingleRow(report360, 'static / viewer');
      expect(
        report360.firstGroupTop,
        formatBandsDiagnostic(
          'static / viewer (360x800)',
          report360.firstGroupTop,
          BUDGET_390.homeViewerFirstGroupTop,
          report360.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.homeViewerFirstGroupTop);

      // Worst-case 360x800 width: "Collapse all" + active filter badge on "Filters"
      await page.locator('.index-directory-toggle-all').click();
      await page.locator('.index-filters-toggle-btn').click();
      await page.locator('.index-media-filter-btn').click();
      await page.locator('.index-filters-sheet-close').click();
      const worstCase360 = await auditHomePage(page, '360x800 (Collapse all + Filters 1)');
      assertHomeControlBarSingleRow(worstCase360, 'static / viewer worst-case');
    } finally {
      await context.close();
    }
  });

  test('live authenticated editor / with + Add Person meets 390x844 fold budget and 360x800 invariants', async ({
    browser,
  }) => {
    const wiki: LiveWikiTestHarness = await startLiveWikiTestServer();
    const context = await browser.newContext({ viewport: MOBILE_390, isMobile: true });
    try {
      const cookieName = getSessionCookieName(false);
      const token = await signSessionToken({
        secret: SESSION_SECRET,
        clock: wiki.ports.clock,
        ttlSeconds: 3600,
        payload: {
          kind: 'user',
          email: wiki.adminEmail,
          display_name: 'Archive Editor',
          role: 'editor',
        },
      });
      await context.addCookies([
        { name: cookieName, value: token, url: wiki.baseUrl, httpOnly: true, sameSite: 'Lax' },
      ]);

      const page = await context.newPage();
      await page.goto(`${wiki.baseUrl}/`, { waitUntil: 'networkidle' });
      await expect(page.getByRole('button', { name: '+ Add Person' })).toBeVisible();

      const report390 = await auditHomePage(page, '390x844');
      assertHomeControlBarSingleRow(report390, 'live / editor');
      expect(
        report390.firstGroupTop,
        formatBandsDiagnostic(
          'live / editor (390x844)',
          report390.firstGroupTop,
          BUDGET_390.homeEditorFirstGroupTop,
          report390.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.homeEditorFirstGroupTop);

      await page.setViewportSize(MOBILE_360);
      const report360 = await auditHomePage(page, '360x800');
      assertHomeControlBarSingleRow(report360, 'live / editor');
      expect(
        report360.firstGroupTop,
        formatBandsDiagnostic(
          'live / editor (360x800)',
          report360.firstGroupTop,
          BUDGET_390.homeEditorFirstGroupTop,
          report360.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.homeEditorFirstGroupTop);
    } finally {
      await context.close();
      await wiki.close();
    }
  });

  test('core routes (/places, /time, /person/:slug, /tree, /map) meet tight 390x844 above-the-fold ceilings', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: MOBILE_390, isMobile: true });
    try {
      const page = await context.newPage();
      await stubExternalMapTiles(page);

      const measureBands = (selectors: readonly (readonly [string, string])[]) =>
        page.evaluate((entries) => {
          const bands: BandRect[] = [];
          for (const [label, sel] of entries) {
            const el = document.querySelector(sel);
            if (!el) {
              continue;
            }
            const rect = el.getBoundingClientRect();
            bands.push({
              label,
              top: Math.round(rect.top),
              bottom: Math.round(rect.bottom),
              height: Math.round(rect.height),
              width: Math.round(rect.width),
            });
          }
          return {
            overflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            bands,
          };
        }, selectors);

      // 1. /places
      await page.goto('/places', { waitUntil: 'networkidle' });
      await page.waitForSelector('.place-ledger-row', { state: 'visible' });
      const places = await measureBands([
        ['header', 'header'],
        ['.places-header', '.places-header'],
        ['.places-toolbar', '.places-toolbar'],
        ['first .places-directory-section', '.places-directory-section'],
        ['first .place-ledger-row', '.place-ledger-row'],
      ]);
      const placesSec = places.bands.find((b) => b.label === 'first .places-directory-section');
      const placesCard = places.bands.find((b) => b.label === 'first .place-ledger-row');
      expect(places.overflowX, '/places overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(placesSec, '/places first section found').toBeDefined();
      expect(placesCard, '/places first card found').toBeDefined();
      expect(
        placesSec?.top ?? 9999,
        formatBandsDiagnostic(
          '/places section (390x844)',
          placesSec?.top ?? 9999,
          BUDGET_390.placesFirstSectionTop,
          places.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.placesFirstSectionTop);
      expect(
        placesCard?.top ?? 9999,
        formatBandsDiagnostic(
          '/places first card (390x844)',
          placesCard?.top ?? 9999,
          BUDGET_390.placesFirstCardTop,
          places.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.placesFirstCardTop);

      // 2. /time
      await page.goto('/time', { waitUntil: 'networkidle' });
      await page.waitForSelector('.time-lane', { state: 'visible' });
      const time = await measureBands([
        ['header', 'header'],
        ['.time-folio-header', '.time-folio-header'],
        ['.time-scrubber', '[class*="time-scrubber"]'],
        ['first .time-lane', '.time-lane'],
      ]);
      const timeLane = time.bands.find((b) => b.label === 'first .time-lane');
      expect(time.overflowX, '/time overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(timeLane, '/time first lane found').toBeDefined();
      expect(
        timeLane?.top ?? 9999,
        formatBandsDiagnostic(
          '/time first lane (390x844)',
          timeLane?.top ?? 9999,
          BUDGET_390.timeFirstLaneTop,
          time.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.timeFirstLaneTop);

      // 3. /person/:slug
      await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'networkidle' });
      await page.waitForSelector('section[aria-label="Biography"]', { state: 'visible' });
      const person = await measureBands([
        ['header', 'header'],
        ['.person-header', '.person-header'],
        ['.person-family-disclosure-toggle', '.person-family-disclosure-toggle'],
        ['Biography section', 'section[aria-label="Biography"]'],
      ]);
      const personHeader = person.bands.find((b) => b.label === '.person-header');
      const personBio = person.bands.find((b) => b.label === 'Biography section');
      expect(person.overflowX, '/person overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(personHeader, '/person header found').toBeDefined();
      expect(personBio, '/person Biography found').toBeDefined();
      expect(
        personHeader?.height ?? 9999,
        formatBandsDiagnostic(
          '/person header height (390x844)',
          personHeader?.height ?? 9999,
          BUDGET_390.personHeaderMaxHeight,
          person.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.personHeaderMaxHeight);
      expect(
        personBio?.top ?? 9999,
        formatBandsDiagnostic(
          '/person Biography (390x844)',
          personBio?.top ?? 9999,
          BUDGET_390.personBiographyTop,
          person.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.personBiographyTop);

      // 4. /tree (diagram + fan)
      await page.goto('/tree', { waitUntil: 'networkidle' });
      await page.waitForSelector('svg.tree-canvas', { state: 'visible' });
      const tree = await measureBands([
        ['header', 'header'],
        ['main#main-content', 'main#main-content'],
        ['tree toolbar', '[class*="tree-toolbar"]'],
      ]);
      const treeMain = tree.bands.find((b) => b.label === 'main#main-content');
      const treeToolbar = tree.bands.find((b) => b.label === 'tree toolbar');
      expect(tree.overflowX, '/tree overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(
        treeMain?.top ?? 9999,
        formatBandsDiagnostic(
          '/tree canvas container (390x844)',
          treeMain?.top ?? 9999,
          BUDGET_390.treeCanvasTop,
          tree.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.treeCanvasTop);
      expect(
        treeToolbar?.bottom ?? 9999,
        formatBandsDiagnostic(
          '/tree toolbar bottom (390x844)',
          treeToolbar?.bottom ?? 9999,
          BUDGET_390.treeToolbarBottom,
          tree.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.treeToolbarBottom);

      await page.goto('/tree?surface=fan', { waitUntil: 'networkidle' });
      await page.waitForSelector('.fan-chart-shell', { state: 'visible' });
      const fan = await measureBands([
        ['header', 'header'],
        ['tree toolbar', '[class*="tree-toolbar"]'],
        ['.fan-chart-shell', '.fan-chart-shell'],
      ]);
      const fanShell = fan.bands.find((b) => b.label === '.fan-chart-shell');
      expect(fan.overflowX, '/tree?surface=fan overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(
        fanShell?.top ?? 9999,
        formatBandsDiagnostic(
          '/tree?surface=fan canvas (390x844)',
          fanShell?.top ?? 9999,
          BUDGET_390.treeFanCanvasTop,
          fan.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.treeFanCanvasTop);

      // 5. /map
      await page.goto('/map', { waitUntil: 'networkidle' });
      await page.waitForSelector('.map-canvas', { state: 'visible' });
      const map = await measureBands([
        ['header', 'header'],
        ['.map-canvas', '.map-canvas'],
        ['map toolbar', '[class*="map-toolbar"]'],
      ]);
      const mapCanvas = map.bands.find((b) => b.label === '.map-canvas');
      const mapToolbar = map.bands.find((b) => b.label === 'map toolbar');
      expect(map.overflowX, '/map overflowX @ 390x844').toBeLessThanOrEqual(0);
      expect(
        mapCanvas?.top ?? 9999,
        formatBandsDiagnostic(
          '/map canvas (390x844)',
          mapCanvas?.top ?? 9999,
          BUDGET_390.mapCanvasTop,
          map.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.mapCanvasTop);
      expect(
        mapToolbar?.bottom ?? 9999,
        formatBandsDiagnostic(
          '/map toolbar bottom (390x844)',
          mapToolbar?.bottom ?? 9999,
          BUDGET_390.mapToolbarBottom,
          map.bands
        )
      ).toBeLessThanOrEqual(BUDGET_390.mapToolbarBottom);
    } finally {
      await context.close();
    }
  });
});

import type { Route } from '@playwright/test';
import { expect, test } from '@playwright/test';
import { waitForLayoutSettled } from './helpers/deterministicWait.js';
import { stubExternalMapTiles } from './helpers/stubExternalMapTiles.js';

const MOBILE_ROUTES = [
  '/',
  '/person/abraham-lincoln-1809',
  '/places',
  '/place/springfield-illinois',
  '/time',
  '/tree',
  '/map',
  '/kinship',
  '/evidence',
];

test('mobile viewports (390px and 360px) render every route without horizontal overflow', async ({
  page,
}) => {
  await stubExternalMapTiles(page, 'abort');

  for (const width of [390, 360]) {
    await page.setViewportSize({ width, height: 844 });
    for (const url of MOBILE_ROUTES) {
      await page.goto(url);
      await expect(page.locator('main')).toBeVisible();
      const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
      expect(overflow, `Horizontal overflow on ${url} at ${width}px`).toBeLessThanOrEqual(0);
    }
  }
});

test('mobile PersonPage wraps long archival handles in discrepancy boxes and keeps zero sticky gap between top bar and decade bar', async ({
  page,
}) => {
  await page.route('**/data/archive.json', async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    const longSourceId = 'src_e2e_long_handle';
    data.sources.push({
      id: longSourceId,
      citation:
        'Regional Archival Register, hdl 21.12113/2376FEBC188D4479B8E3CEC8CE129447: Civil birth index entry https://archive.example.test/ark:/61903/1:1:Q234-5678-LONG-UNBROKEN',
      source_type: 'vital_record',
      has_primary_source: true,
    });
    const person = data.people.find((p: { slug: string }) => p.slug === 'abraham-lincoln-1809');
    const evt = data.events.find((e: { participants: Array<{ person_id: string }> }) =>
      e.participants.some((pt) => pt.person_id === person.id)
    );
    if (evt) {
      evt.alternate_dates = [
        {
          edtf_date: '1809-02-12',
          source_id: longSourceId,
          note: 'Parish roll reference hdl:21.12113/2376FEBC188D4479B8E3CEC8CE129447',
        },
      ];
      evt.alternate_places = [
        {
          place_name: 'HardinCountyDistrict/Subdivision-2376FEBC188D4479B8E3CEC8CE129447',
          source_id: longSourceId,
          note: 'Township boundary ledger lists alternate parish name',
        },
      ];
      evt.fact_conflicts = [
        {
          claim: 'Witness ledger ref 21.12113/2376FEBC188D4479B8E3CEC8CE129447',
          source_id: longSourceId,
          note: 'Secondary transcript differs on witness order',
        },
      ];
    }
    await route.fulfill({
      response,
      contentType: 'application/json',
      body: JSON.stringify(data),
    });
  });

  for (const width of [390, 360, 412]) {
    await page.setViewportSize({ width, height: 844 });
    await page.goto('/person/abraham-lincoln-1809');
    await expect(page.locator('main')).toBeVisible();

    await page.locator('.source-toggle').first().click();
    await expect(page.locator('.citation-conflicts-box')).toHaveCount(3);

    const overflowMetrics = await page.evaluate(() => {
      const docOverflow = document.documentElement.scrollWidth - window.innerWidth;
      const boxes = [...document.querySelectorAll('.citation-conflicts-box')].map((box) => {
        const boxRect = box.getBoundingClientRect();
        const btn = box.querySelector('.source-read-inline');
        const btnRect = btn?.getBoundingClientRect();
        return {
          heading: box.querySelector('strong')?.textContent ?? '',
          boxScrollOverflow: box.scrollWidth - box.clientWidth,
          btnOverflowPastBox: btnRect ? btnRect.right - boxRect.right : 0,
          btnHeight: btnRect ? btnRect.height : 0,
        };
      });
      return { docOverflow, boxes };
    });

    expect(overflowMetrics.docOverflow, `Page overflow at ${width}px`).toBeLessThanOrEqual(0);
    for (const box of overflowMetrics.boxes) {
      expect(box.boxScrollOverflow, `${box.heading} scroll overflow at ${width}px`).toBeLessThanOrEqual(0);
      expect(
        box.btnOverflowPastBox,
        `${box.heading} citation button overflows box border at ${width}px`
      ).toBeLessThanOrEqual(0.5);
      expect(box.btnHeight, `${box.heading} touch target height at ${width}px`).toBeGreaterThanOrEqual(44);
    }

    const stickyMetrics = await page.evaluate(async () => {
      const header = document.querySelector('header');
      const spine = document.querySelector('nav[aria-label="Jump to decade"]');
      if (!header || !spine) {
        return { maxHideGap: 999, maxRevealGap: 999, phaseMismatches: 1 };
      }
      const naturalTop = spine.getBoundingClientRect().top + window.scrollY;
      let phaseMismatches = 0;

      const sampleGapDuring = async (ms: number): Promise<number> => {
        const start = performance.now();
        let maxGap = Number.NEGATIVE_INFINITY;
        const measure = (): void => {
          if (header.getAttribute('data-hidden') !== document.documentElement.dataset['topbarHidden']) {
            phaseMismatches += 1;
          }
          const gap = spine.getBoundingClientRect().top - header.getBoundingClientRect().bottom;
          if (gap > maxGap) {
            maxGap = gap;
          }
        };
        measure();
        await new Promise<void>((resolve) => {
          const tick = (): void => {
            measure();
            if (performance.now() - start < ms) {
              window.requestAnimationFrame(tick);
            } else {
              resolve();
            }
          };
          window.requestAnimationFrame(tick);
        });
        return maxGap;
      };

      window.scrollTo(0, naturalTop + 300);
      const maxHideGap = await sampleGapDuring(320);

      window.scrollTo(0, naturalTop + 240);
      const maxRevealGap = await sampleGapDuring(320);

      return { maxHideGap, maxRevealGap, phaseMismatches };
    });

    expect(stickyMetrics.phaseMismatches, `Top bar and root hidden state out of phase at ${width}px`).toBe(0);
    expect(
      stickyMetrics.maxHideGap,
      `Sticky gap between top bar and decade bar while hiding at ${width}px`
    ).toBeLessThanOrEqual(0);
    expect(
      stickyMetrics.maxRevealGap,
      `Sticky gap between top bar and decade bar while revealing at ${width}px`
    ).toBeLessThanOrEqual(0);
  }
});

test('error boundary catches a broken lazy route chunk and posts client telemetry', async ({ page }) => {
  await page.addInitScript(() => {
    // Prevent guarded auto-reload loop so the recovery card stays visible for assertions.
    window.sessionStorage.setItem('kinloom_chunk_reload_at', String(Date.now()));
    Object.defineProperty(navigator, 'sendBeacon', {
      configurable: true,
      value: undefined,
    });
  });

  // Opt in to client telemetry via host meta tag (default static deployments emit zero telemetry POSTs).
  await page.route('**/person/abraham-lincoln-1809', async (route) => {
    const response = await route.fetch();
    const html = await response.text();
    const injected = html.replace(
      '</head>',
      '<meta name="kinloom-telemetry-endpoint" content="/telemetry/client-error" /></head>'
    );
    await route.fulfill({ response, body: injected });
  });

  const telemetryPosted = page.waitForRequest(
    (req) => req.url().includes('/telemetry/client-error') && req.method() === 'POST'
  );

  await page.route('**/telemetry/client-error', async (route) => {
    await route.fulfill({ status: 204, body: '' });
  });

  const breakChunk = async (route: Route): Promise<void> => {
    await route.fulfill({
      status: 404,
      contentType: 'text/html; charset=utf-8',
      body: '<!doctype html><title>missing</title>',
    });
  };
  await page.route('**/assets/*PersonPage*.js', breakChunk);

  await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'domcontentloaded' });

  const recovery = page.getByRole('alert');
  await expect(recovery).toBeVisible({ timeout: 20_000 });
  await expect(recovery).toContainText(/LINCOLN & TODD HISTORICAL ARCHIVE/i);
  await expect(recovery).toContainText(/could not be displayed|newer archive version/i);
  await expect(page.getByRole('button', { name: 'Reload page' })).toBeVisible();

  await telemetryPosted;
});

test('Mobile 360px/390px Dark Mode & Desktop 1280px: zero title truncation, Trunk Test indicator, uniform nav weight, calm utility chrome, and Revision History (#88, #96)', async ({
  page,
}) => {
  for (const vp of [
    { name: '360x800', width: 360, height: 800 },
    { name: '375x667', width: 375, height: 667 },
    { name: '390x844', width: 390, height: 844 },
  ]) {
    await page.setViewportSize({ width: vp.width, height: vp.height });
    await page.emulateMedia({ colorScheme: 'dark' });
    await page.goto('/', { waitUntil: 'networkidle' });

    // 1. Desktop Guide and theme buttons are hidden at <= 420px; site title fits without truncation
    const desktopGuideBtn = page.locator('header button:has-text("Guide")');
    for (const btn of await desktopGuideBtn.all()) {
      await expect(btn).toBeHidden();
    }

    const brandMetrics = await page
      .locator('header a')
      .first()
      .evaluate((el) => ({
        scrollWidth: el.scrollWidth,
        clientWidth: el.clientWidth,
        overflowX: document.documentElement.scrollWidth - window.innerWidth,
      }));
    expect(brandMetrics.scrollWidth, `Brand truncated at ${vp.name}`).toBeLessThanOrEqual(
      brandMetrics.clientWidth + 1
    );
    expect(brandMetrics.overflowX, `Horizontal overflow at ${vp.name}`).toBeLessThanOrEqual(1);

    // 2. Visible right-side mobile topbar triggers are >= 44px with unified 4px border-radius and quiet borderless chrome
    const rightControls = await page.locator('header button').evaluateAll((buttons) =>
      buttons
        .filter((btn) => {
          const style = window.getComputedStyle(btn);
          const rect = btn.getBoundingClientRect();
          return (
            style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          );
        })
        .map((btn) => {
          const style = window.getComputedStyle(btn);
          const rect = btn.getBoundingClientRect();
          return {
            label: btn.getAttribute('aria-label') || btn.textContent?.trim() || '',
            radius: style.borderRadius,
            width: Math.round(rect.width),
            height: Math.round(rect.height),
          };
        })
    );
    expect(rightControls.length, `Mobile topbar triggers at ${vp.name}`).toBeGreaterThanOrEqual(2);
    for (const item of rightControls) {
      expect(item.radius, `${item.label} radius at ${vp.name}`).toBe('4px');
      expect(item.width, `${item.label} width at ${vp.name}`).toBeGreaterThanOrEqual(44);
      expect(item.height, `${item.label} height at ${vp.name}`).toBeGreaterThanOrEqual(44);
    }

    // 2b. Primary mobile nav tabs fit without horizontal overflow or right-edge clipping on Map
    const primaryNav = page.locator('nav[aria-label="Primary"]');
    await expect(primaryNav).toHaveAttribute('data-overflowing', 'false');
    const navMetrics = await primaryNav.evaluate((nav) => {
      const navRect = nav.getBoundingClientRect();
      const visibleTabs = Array.from(nav.querySelectorAll('a'))
        .filter((a) => {
          const style = window.getComputedStyle(a);
          const rect = a.getBoundingClientRect();
          return (
            style.display !== 'none' && style.visibility !== 'hidden' && rect.width > 0 && rect.height > 0
          );
        })
        .map((a) => {
          const rect = a.getBoundingClientRect();
          return {
            label: a.textContent?.trim() || '',
            width: rect.width,
            height: rect.height,
            right: rect.right,
          };
        });
      return {
        scrollWidth: nav.scrollWidth,
        clientWidth: nav.clientWidth,
        navRight: navRect.right,
        visibleTabs,
      };
    });
    expect(navMetrics.scrollWidth, `Primary nav overflow at ${vp.name}`).toBeLessThanOrEqual(
      navMetrics.clientWidth
    );
    expect(
      navMetrics.visibleTabs.map((tab) => tab.label),
      `Visible mobile nav tabs at ${vp.name}`
    ).toEqual(['People', 'Places', 'Time', 'Tree', 'Map']);
    for (const tab of navMetrics.visibleTabs) {
      expect(tab.width, `${tab.label} width at ${vp.name}`).toBeGreaterThanOrEqual(44);
      expect(tab.height, `${tab.label} height at ${vp.name}`).toBeGreaterThanOrEqual(44);
    }
    const mapTab = navMetrics.visibleTabs.find((tab) => tab.label === 'Map');
    expect(mapTab, `Map tab visible at ${vp.name}`).toBeDefined();
    if (mapTab) {
      expect(mapTab.right, `Map tab right-edge clipping at ${vp.name}`).toBeLessThanOrEqual(
        navMetrics.navRight + 0.5
      );
    }

    // Appearance controls remain accessible inside Archive menu at <= 420px
    const archiveBtn = page.getByRole('button', { name: 'Archive menu' });
    await archiveBtn.click();
    await expect(page.getByRole('radiogroup', { name: 'Appearance' })).toBeVisible();
    await page.keyboard.press('Escape');
  }

  // 3. Mobile Trunk Test orientation on overflow routes (/kinship, /evidence, /changes)
  await page.setViewportSize({ width: 360, height: 800 });
  for (const routeCase of [
    { path: '/kinship', expectedSection: 'Kinship' },
    { path: '/evidence', expectedSection: 'Evidence' },
    { path: '/changes', expectedSection: 'Revision History', expectedH1: 'Revision History' },
  ]) {
    await page.goto(routeCase.path, { waitUntil: 'networkidle' });
    const archiveBtn = page.getByRole('button', { name: 'Archive menu' });
    await expect(archiveBtn).toHaveAttribute('data-active-section', routeCase.expectedSection);
    const activeVisual = await archiveBtn.evaluate((el) => ({
      className: el.className,
      boxShadow: window.getComputedStyle(el).boxShadow,
    }));
    expect(activeVisual.className).toContain('topbar-menu-active-mobile');
    expect(activeVisual.boxShadow).not.toBe('none');
    if (routeCase.expectedH1) {
      await expect(page.locator('main h1')).toHaveText(routeCase.expectedH1);
    }
  }

  // 4. Directory toolbar buttons & selects use UI sans-serif, never IBM Plex Mono; active Jump Strip high-contrast
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'networkidle' });
  const controlFonts = await page.locator('main button, main select').evaluateAll((els) =>
    els
      .filter((el) => {
        const rect = el.getBoundingClientRect();
        return rect.width > 0 && rect.height > 0;
      })
      .slice(0, 8)
      .map((el) => window.getComputedStyle(el).fontFamily)
  );
  expect(controlFonts.length).toBeGreaterThan(0);
  for (const family of controlFonts) {
    expect(family).not.toContain('IBM Plex Mono');
  }

  // Dark-mode active DirectoryJumpStrip link (A-Z view) uses bright amber ink (#f6d191 -> rgb(246, 209, 145)) on transparent fill
  await page.getByRole('button', { name: 'A-Z' }).click();
  const activeJump = page.locator('a[aria-current="location"]').first();
  await expect(activeJump).toBeVisible();
  const jumpStyle = await activeJump.evaluate((el) => {
    const cs = window.getComputedStyle(el);
    return {
      color: cs.color,
      backgroundColor: cs.backgroundColor,
      borderBottomWidth: cs.borderBottomWidth,
    };
  });
  expect(jumpStyle.color).toBe('rgb(246, 209, 145)');
  expect(jumpStyle.backgroundColor).toBe('rgba(0, 0, 0, 0)');
  expect(jumpStyle.borderBottomWidth).toBe('2px');

  // 5. Desktop 1280x800: uniform 500 weight on all inactive nav links, 600 on active, Reading Room in UI sans, and zero year-readout crowding
  await page.setViewportSize({ width: 1280, height: 800 });
  await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'networkidle' });
  const desktopTopbar = await page.evaluate(() => {
    const navLinks = [...document.querySelectorAll('nav[aria-label="Primary"] a')].map((a) => {
      const cs = window.getComputedStyle(a);
      const rect = a.getBoundingClientRect();
      return {
        text: a.textContent?.trim() ?? '',
        active: a.getAttribute('aria-current') === 'page',
        fontWeight: cs.fontWeight,
        color: cs.color,
        right: Math.round(rect.right),
      };
    });
    const desktopSources = [...document.querySelectorAll('header button')].find(
      (b) => b.textContent?.trim() === 'Sources'
    );
    const yearEl = document.querySelector('header a[href^="/time?year="]');
    const yearRect = yearEl ? yearEl.getBoundingClientRect() : null;
    const lastNavRight = navLinks.at(-1)?.right ?? 0;
    return {
      navLinks,
      hasDesktopSources: Boolean(desktopSources),
      yearVisible: Boolean(yearRect && yearRect.width > 0),
      navToYearGap: yearRect ? Math.round(yearRect.left - lastNavRight) : null,
      headerHeight: Math.round(document.querySelector('header.topbar')?.getBoundingClientRect().height ?? 0),
    };
  });
  const activeNavs = desktopTopbar.navLinks.filter((n) => n.active);
  const inactiveNavs = desktopTopbar.navLinks.filter((n) => !n.active);
  expect(activeNavs).toHaveLength(1);
  expect(activeNavs[0]?.fontWeight).toBe('600');
  expect(inactiveNavs.length).toBeGreaterThanOrEqual(6);
  const firstInactiveColor = inactiveNavs[0]?.color;
  for (const link of inactiveNavs) {
    expect(link.fontWeight, `Inactive nav ${link.text} weight`).toBe('500');
    expect(link.color, `Inactive nav ${link.text} color matches peers`).toBe(firstInactiveColor);
  }
  expect(desktopTopbar.hasDesktopSources).toBe(false);
  expect(desktopTopbar.headerHeight).toBeLessThanOrEqual(64);
  if (desktopTopbar.yearVisible) {
    expect(desktopTopbar.navToYearGap ?? 0).toBeGreaterThanOrEqual(24);
  }
});

test('mobile touch tap opens footnote popover on first tap without flicker, switches cleanly, and dismisses on re-tap or outside tap', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    ...(baseURL ? { baseURL } : {}),
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    isMobile: true,
  });
  const page = await context.newPage();

  try {
    await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'networkidle' });

    const footnotes = page.locator('button[data-citation-source-id]');
    const firstFootnote = footnotes.first();
    const secondFootnote = footnotes.nth(1);
    await firstFootnote.scrollIntoViewIfNeeded();

    // Record exact event + DOM mutation timeline around Tap #1 to ensure no pre-click hover/focus dialog mount
    await page.evaluate(() => {
      const target = document.querySelector('button[data-citation-source-id]');
      const log: Array<{ ev: string; dialogCount: number }> = [];
      (window as unknown as { __tapTimeline?: typeof log }).__tapTimeline = log;
      if (target) {
        for (const ev of ['pointerdown', 'mouseenter', 'focus', 'click', 'mouseleave']) {
          target.addEventListener(
            ev,
            () => {
              log.push({
                ev,
                dialogCount: document.querySelectorAll('dialog[aria-label^="Source citation"]').length,
              });
            },
            true
          );
        }
      }
      const observer = new MutationObserver((mutations) => {
        for (const mutation of mutations) {
          for (const node of mutation.addedNodes) {
            if (node instanceof HTMLElement && node.tagName === 'DIALOG') {
              log.push({ ev: 'DIALOG_ADDED', dialogCount: 1 });
            }
          }
          for (const node of mutation.removedNodes) {
            if (node instanceof HTMLElement && node.tagName === 'DIALOG') {
              log.push({ ev: 'DIALOG_REMOVED', dialogCount: 0 });
            }
          }
        }
      });
      observer.observe(document.body, { childList: true });
    });

    // Tap #1 opens footnote [1] and keeps it visible well past synthetic mouseleave/150ms close delay
    await firstFootnote.tap();
    // anti-flake-allow: verifies 150ms hover-close timer does not dismiss tap-opened footnote dialog
    await page.waitForTimeout(300);

    const dialog = page.locator('dialog[aria-label^="Source citation"]');
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toBeVisible();
    await expect(dialog).toHaveAttribute('aria-label', 'Source citation 1');
    await expect(firstFootnote).toHaveAttribute('aria-expanded', 'true');

    const timeline = await page.evaluate(
      () =>
        (window as unknown as { __tapTimeline?: Array<{ ev: string; dialogCount: number }> }).__tapTimeline ??
        []
    );
    const clickIdx = timeline.findIndex((entry) => entry.ev === 'click');
    const addedIdx = timeline.findIndex((entry) => entry.ev === 'DIALOG_ADDED');
    expect(clickIdx).toBeGreaterThanOrEqual(0);
    expect(addedIdx).toBeGreaterThan(clickIdx);
    expect(timeline.some((entry) => entry.ev === 'DIALOG_REMOVED')).toBe(false);

    // Tapping a second footnote switches cleanly on its first tap and stays open past 150ms hover-close window
    await secondFootnote.tap();
    // anti-flake-allow: verifies 150ms hover-close timer does not dismiss switched footnote dialog
    await page.waitForTimeout(300);
    await expect(dialog).toHaveCount(1);
    await expect(dialog).toHaveAttribute('aria-label', 'Source citation 2');

    // Tapping the open footnote again closes it cleanly
    await secondFootnote.tap();
    await expect(dialog).toHaveCount(0);
    await expect(secondFootnote).toHaveAttribute('aria-expanded', 'false');

    // Re-opening footnote [1] and tapping outside dismisses it cleanly
    await firstFootnote.tap();
    await expect(dialog).toHaveAttribute('aria-label', 'Source citation 1');
    await page.touchscreen.tap(24, 180);
    await expect(dialog).toHaveCount(0);
  } finally {
    await context.close();
  }
});

test('mobile topbar primary nav renders without 1-frame layout shift across People -> Places -> Time -> Tree -> Map -> Tree', async ({
  page,
}) => {
  await stubExternalMapTiles(page, 'abort');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/', { waitUntil: 'networkidle' });

  const primaryNav = page.locator('nav[aria-label="Primary"]');
  await expect(primaryNav).toHaveAttribute('data-overflowing', 'false');
  await waitForLayoutSettled(page);

  interface NavLinkMetric {
    readonly label: string;
    readonly left: number;
  }
  interface NavSnapshot {
    readonly overflowing: string | null;
    readonly justifyContent: string;
    readonly headerTop: number;
    readonly headerWidth: number;
    readonly links: readonly NavLinkMetric[];
  }

  const readSnapshot = (): Promise<NavSnapshot> =>
    page.evaluate(() => {
      const nav = document.querySelector<HTMLElement>('nav[aria-label="Primary"]');
      const header = document.querySelector<HTMLElement>('header');
      const headerRect = header?.getBoundingClientRect();
      const links = nav
        ? [...nav.querySelectorAll<HTMLAnchorElement>('a')]
            .filter((a) => window.getComputedStyle(a).display !== 'none')
            .map((a) => ({
              label: (a.textContent ?? '').trim(),
              left: a.getBoundingClientRect().left,
            }))
        : [];
      return {
        overflowing: nav?.getAttribute('data-overflowing') ?? null,
        justifyContent: nav ? window.getComputedStyle(nav).justifyContent : '',
        headerTop: headerRect?.top ?? -1,
        headerWidth: headerRect?.width ?? -1,
        links,
      };
    });

  const baseline = await readSnapshot();
  expect(baseline.justifyContent).toBe('space-between');
  expect(baseline.links.map((link) => link.label)).toEqual(['People', 'Places', 'Time', 'Tree', 'Map']);

  const transitions = [
    { label: 'Places', path: '/places' },
    { label: 'Time', path: '/time' },
    { label: 'Tree', path: '/tree' },
    { label: 'Map', path: '/map' },
    { label: 'Tree', path: '/tree' },
  ] as const;

  for (const step of transitions) {
    await page.evaluate(() => {
      const win = window as unknown as {
        __kinloomNavRemountCount?: number;
        __kinloomFrameSamples?: NavSnapshot[];
        __kinloomLastPrimaryNav?: Element | null;
        __kinloomNavMountObserver?: MutationObserver;
        __kinloomFrameLoopActive?: boolean;
      };
      win.__kinloomNavRemountCount = 0;
      win.__kinloomFrameSamples = [];
      win.__kinloomLastPrimaryNav = document.querySelector('nav[aria-label="Primary"]');
      win.__kinloomNavMountObserver?.disconnect();
      const captureFrame = (): void => {
        const nav = document.querySelector<HTMLElement>('nav[aria-label="Primary"]');
        if (!nav) {
          return;
        }
        const header = document.querySelector<HTMLElement>('header');
        const headerRect = header?.getBoundingClientRect();
        const links = [...nav.querySelectorAll<HTMLAnchorElement>('a')]
          .filter((a) => window.getComputedStyle(a).display !== 'none')
          .map((a) => ({
            label: (a.textContent ?? '').trim(),
            left: a.getBoundingClientRect().left,
          }));
        win.__kinloomFrameSamples?.push({
          overflowing: nav.getAttribute('data-overflowing'),
          justifyContent: window.getComputedStyle(nav).justifyContent,
          headerTop: headerRect?.top ?? -1,
          headerWidth: headerRect?.width ?? -1,
          links,
        });
      };
      const observer = new MutationObserver(() => {
        const nav = document.querySelector<HTMLElement>('nav[aria-label="Primary"]');
        if (nav && nav !== win.__kinloomLastPrimaryNav) {
          win.__kinloomNavRemountCount = (win.__kinloomNavRemountCount ?? 0) + 1;
          win.__kinloomLastPrimaryNav = nav;
        }
        captureFrame();
      });
      win.__kinloomNavMountObserver = observer;
      observer.observe(document.body, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['aria-current', 'data-overflowing'],
      });
      win.__kinloomFrameLoopActive = true;
      const tick = (): void => {
        captureFrame();
        if (win.__kinloomFrameLoopActive) {
          window.requestAnimationFrame(tick);
        }
      };
      window.requestAnimationFrame(tick);
    });

    await primaryNav.getByRole('link', { name: step.label, exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`${step.path}(?:\\?|$)`));
    await expect(primaryNav.getByRole('link', { name: step.label, exact: true })).toHaveAttribute(
      'aria-current',
      'page'
    );
    await waitForLayoutSettled(page);

    const { remountCount, frameSamples } = await page.evaluate(() => {
      const win = window as unknown as {
        __kinloomNavRemountCount?: number;
        __kinloomFrameSamples?: NavSnapshot[];
        __kinloomNavMountObserver?: MutationObserver;
        __kinloomFrameLoopActive?: boolean;
      };
      win.__kinloomFrameLoopActive = false;
      win.__kinloomNavMountObserver?.disconnect();
      return {
        remountCount: win.__kinloomNavRemountCount ?? 0,
        frameSamples: win.__kinloomFrameSamples ?? [],
      };
    });
    const settled = await readSnapshot();

    // Persistent shell topbar must never unmount/remount across primary route transitions.
    expect(remountCount, `Unexpected primary nav remount on -> ${step.label}`).toBe(0);
    expect(frameSamples.length, `Transition frame samples on -> ${step.label}`).toBeGreaterThanOrEqual(1);
    expect(settled.overflowing, `Settled data-overflowing on -> ${step.label}`).toBe('false');
    expect(settled.justifyContent, `Settled justify-content on -> ${step.label}`).toBe('space-between');

    for (const sample of frameSamples) {
      expect(sample.overflowing, `Transition data-overflowing on -> ${step.label}`).toBe('false');
      expect(sample.justifyContent, `Transition justify-content on -> ${step.label}`).toBe('space-between');
      expect(
        Math.abs(sample.headerTop - baseline.headerTop),
        `Header vertical shift on -> ${step.label}`
      ).toBeLessThanOrEqual(0.5);
      expect(
        Math.abs(sample.headerWidth - baseline.headerWidth),
        `Header width shift on -> ${step.label}`
      ).toBeLessThanOrEqual(0.5);

      for (let i = 0; i < baseline.links.length; i += 1) {
        const baseLink = baseline.links[i];
        const sampleLink = sample.links[i];
        const settledLink = settled.links[i];
        expect(sampleLink?.label).toBe(baseLink?.label);
        expect(settledLink?.label).toBe(baseLink?.label);
        expect(
          Math.abs((sampleLink?.left ?? -999) - (settledLink?.left ?? 999)),
          `Transition to settled shift for ${baseLink?.label} on -> ${step.label}`
        ).toBeLessThanOrEqual(0.5);
        expect(
          Math.abs((sampleLink?.left ?? -999) - (baseLink?.left ?? 999)),
          `Cross-route shift for ${baseLink?.label} on -> ${step.label}`
        ).toBeLessThanOrEqual(0.5);
      }
    }
  }
});

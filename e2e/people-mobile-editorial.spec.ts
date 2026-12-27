import { expect, type Page, test } from '@playwright/test';

test.describe('People landing mobile editorial layout (#89, #90)', () => {
  test('renders frontispiece Reader guide trigger and above-the-fold ancestors on fresh 390x844 and 360x800 visits with zero pre-dismissal', async ({
    browser,
  }) => {
    for (const vp of [
      { name: '390x844', width: 390, height: 844 },
      { name: '360x800', width: 360, height: 800 },
    ]) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: true,
      });
      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.waitForSelector('details[data-directory-group]', { state: 'visible' });

        const storageLen = await page.evaluate(() => window.localStorage.length);
        expect(storageLen, `fresh visitor localStorage at ${vp.name}`).toBe(0);

        const guideTrigger = page.getByTestId('frontispiece-guide-trigger');
        await expect(guideTrigger).toBeVisible();
        await expect(guideTrigger).toContainText('Getting Started Checklist');
        await expect(page.getByTestId('onboarding-checklist-card')).toHaveCount(0);

        const metrics = await page.evaluate(() => {
          const trigger = document.querySelector('[data-testid="frontispiece-guide-trigger"]');
          const directoryShell = document.querySelector('.index-directory-shell');
          const groups = [...document.querySelectorAll<HTMLDetailsElement>('details[data-directory-group]')];
          const firstGroup = groups[0];
          const visibleGroupsAboveFold = groups.filter((group) => {
            const rect = group.getBoundingClientRect();
            return rect.top < window.innerHeight && rect.bottom > 0;
          }).length;
          const allStartCollapsed = groups.length > 0 && groups.every((group) => !group.open);
          const firstGroupTitle = firstGroup?.querySelector('.index-group-title')?.textContent?.trim() ?? '';
          const lastGroupTitle =
            groups.at(-1)?.querySelector('.index-group-title')?.textContent?.trim() ?? '';
          const filtersPanel = document.querySelector('.index-filters-panel');
          const aboutBody = document.querySelector('.index-banner-about');
          return {
            docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            guideTriggerHeight: trigger ? Math.round(trigger.getBoundingClientRect().height) : 0,
            directoryShellTop: directoryShell ? Math.round(directoryShell.getBoundingClientRect().top) : 9999,
            firstGroupTop: firstGroup ? Math.round(firstGroup.getBoundingClientRect().top) : 9999,
            visibleGroupsAboveFold,
            allStartCollapsed,
            firstGroupTitle,
            lastGroupTitle,
            filtersPanelHidden: filtersPanel
              ? window.getComputedStyle(filtersPanel).display === 'none'
              : false,
            aboutBodyHidden: aboutBody ? window.getComputedStyle(aboutBody).display === 'none' : false,
          };
        });

        expect(metrics.docOverflowX, `docOverflowX at ${vp.name}`).toBeLessThanOrEqual(0);
        expect(
          metrics.guideTriggerHeight,
          `guideTrigger >= 44px touch height on fresh landing at ${vp.name}`
        ).toBeGreaterThanOrEqual(44);
        expect(
          metrics.directoryShellTop,
          `directoryShellTop within compact budget at ${vp.name}`
        ).toBeLessThanOrEqual(270);
        expect(metrics.firstGroupTop, `firstGroupTop at ${vp.name}`).toBeLessThan(420);
        expect(metrics.visibleGroupsAboveFold, `visibleGroupsAboveFold at ${vp.name}`).toBeGreaterThanOrEqual(
          3
        );
        expect(metrics.allStartCollapsed, `groups start collapsed at ${vp.name}`).toBe(true);
        expect(metrics.firstGroupTitle).toMatch(/^Generation\s+[IVXLCDM]+$/);
        expect(metrics.lastGroupTitle).toBe('Generation I');
        expect(metrics.filtersPanelHidden).toBe(true);
        expect(metrics.aboutBodyHidden).toBe(true);

        // Expand all generation groups and verify cards, story hooks, and era snapshot links render cleanly
        const expandAllBtn = page.locator('.index-directory-toggle-all');
        await expandAllBtn.click();
        await page.waitForSelector('.person-card', { state: 'visible' });
        const expandedMetrics = await page.evaluate(() => {
          const hooks = [...document.querySelectorAll('.person-card-hook')].map((el) =>
            (el.textContent ?? '').trim()
          );
          const snapshotLinks = [...document.querySelectorAll('.index-era-snapshot-link')].map((el) =>
            (el.textContent ?? '').trim()
          );
          return {
            docOverflowX: document.documentElement.scrollWidth - document.documentElement.clientWidth,
            longestHookLen: hooks.reduce((max, h) => Math.max(max, h.length), 0),
            hasSnapshotLink: snapshotLinks.some((t) => /^\d{4} snapshot →$/.test(t)),
          };
        });
        expect(expandedMetrics.docOverflowX, `overflow expanded at ${vp.name}`).toBeLessThanOrEqual(0);
        expect(expandedMetrics.longestHookLen, `story hook rendered at ${vp.name}`).toBeGreaterThan(10);
        expect(expandedMetrics.hasSnapshotLink, `snapshot link rendered at ${vp.name}`).toBe(true);
        await expandAllBtn.click();

        // Expand About this archive disclosure and verify zero overflow
        await page.locator('.index-about-toggle').click();
        await expect(page.locator('.index-banner-about.is-open')).toBeVisible();
        const overflowWithAbout = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflowWithAbout, `overflow with About open at ${vp.name}`).toBeLessThanOrEqual(0);
        await page.locator('.index-about-toggle').click();

        // Open Filters popover, apply photo filter, verify active badge, and clear cleanly
        const filtersBtn = page.locator('.index-filters-toggle-btn');
        await filtersBtn.click();
        await expect(page.locator('.index-filters-panel.is-open')).toBeVisible();
        await page.locator('.index-media-filter-btn').click();
        await expect(filtersBtn.locator('.index-filters-badge')).toHaveText('1');
        const overflowWithFilters = await page.evaluate(
          () => document.documentElement.scrollWidth - document.documentElement.clientWidth
        );
        expect(overflowWithFilters, `overflow with Filters open at ${vp.name}`).toBeLessThanOrEqual(0);
        await page.locator('.index-clear-btn').click();
        await expect(filtersBtn.locator('.index-filters-badge')).toHaveCount(0);
      } finally {
        await context.close();
      }
    }
  });

  test('clears DirectoryJumpStrip edge fades when switching jump modes or widening past overflow (#103)', async ({
    browser,
  }) => {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 } });
    try {
      const page = await context.newPage();
      await page.goto('/');
      const eraNav = page.locator('nav[aria-label="Jump to generation"]');
      await expect(eraNav).toBeVisible();

      const readFadeState = async (selector: string) =>
        page.evaluate(async (sel) => {
          await new Promise<void>((resolve) => {
            requestAnimationFrame(() => {
              requestAnimationFrame(() => resolve());
            });
          });
          const nav = document.querySelector<HTMLElement>(sel);
          if (!nav) {
            return null;
          }
          const cs = window.getComputedStyle(nav);
          return {
            scrollWidth: nav.scrollWidth,
            clientWidth: nav.clientWidth,
            scrollLeft: Math.round(nav.scrollLeft),
            fadeStart: cs.getPropertyValue('--jump-fade-start').trim(),
            fadeEnd: cs.getPropertyValue('--jump-fade-end').trim(),
            animationDuration: cs.animationDuration,
          };
        }, selector);

      const eraStart = await readFadeState('nav[aria-label="Jump to generation"]');
      expect(eraStart).not.toBeNull();
      expect(eraStart?.scrollWidth).toBeGreaterThan(eraStart?.clientWidth ?? 0);
      expect(eraStart?.fadeStart).toBe('0px');
      expect(eraStart?.fadeEnd).not.toBe('0px');
      expect(eraStart?.animationDuration).toBe('auto, auto');

      await eraNav.evaluate((el) => {
        el.scrollLeft = 40;
      });
      const eraMid = await readFadeState('nav[aria-label="Jump to generation"]');
      expect(eraMid?.fadeStart).not.toBe('0px');
      expect(eraMid?.fadeEnd).not.toBe('0px');

      await eraNav.evaluate((el) => {
        el.scrollLeft = el.scrollWidth - el.clientWidth;
      });
      const eraEnd = await readFadeState('nav[aria-label="Jump to generation"]');
      expect(eraEnd?.fadeStart).not.toBe('0px');
      expect(eraEnd?.fadeEnd).toBe('0px');

      await page.getByRole('button', { name: 'A-Z' }).click();
      const azNav = page.locator('nav[aria-label="Jump to surname letter"]');
      await expect(azNav).toBeVisible();
      const azState = await readFadeState('nav[aria-label="Jump to surname letter"]');
      expect(azState).not.toBeNull();
      expect(azState?.fadeStart).toBe('0px');
      const azOverflows = (azState?.scrollWidth ?? 0) > (azState?.clientWidth ?? 0);
      if (azOverflows) {
        expect(azState?.fadeEnd).not.toBe('0px');
        await azNav.evaluate((el) => {
          el.scrollLeft = 40;
        });
        const azScrolled = await readFadeState('nav[aria-label="Jump to surname letter"]');
        expect(azScrolled?.fadeStart).not.toBe('0px');

        await page.setViewportSize({ width: 640, height: 844 });
        await expect
          .poll(async () => readFadeState('nav[aria-label="Jump to surname letter"]'))
          .toMatchObject({ fadeStart: '0px', fadeEnd: '0px' });
        const azWideState = await readFadeState('nav[aria-label="Jump to surname letter"]');
        expect(azWideState?.scrollWidth).toBeLessThanOrEqual(azWideState?.clientWidth ?? 0);
        await page.setViewportSize({ width: 390, height: 844 });
      } else {
        expect(azState?.fadeEnd).toBe('0px');
      }

      await page.getByRole('button', { name: 'By Generation' }).click();
      await expect(eraNav).toBeVisible();
      await eraNav.evaluate((el) => {
        el.scrollLeft = 40;
      });
      const eraScrolledAgain = await readFadeState('nav[aria-label="Jump to generation"]');
      expect(eraScrolledAgain?.fadeStart).not.toBe('0px');

      await page.setViewportSize({ width: 1280, height: 800 });
      await expect
        .poll(async () => readFadeState('nav[aria-label="Jump to generation"]'))
        .toMatchObject({ fadeStart: '0px', fadeEnd: '0px' });
      const desktopState = await readFadeState('nav[aria-label="Jump to generation"]');
      expect(desktopState?.scrollWidth).toBeLessThanOrEqual(desktopState?.clientWidth ?? 0);

      await page.setViewportSize({ width: 390, height: 844 });
      await expect
        .poll(async () => {
          const state = await readFadeState('nav[aria-label="Jump to generation"]');
          return state ? { fadeStart: state.fadeStart, hasEndFade: state.fadeEnd !== '0px' } : null;
        })
        .toEqual({ fadeStart: '0px', hasEndFade: true });
    } finally {
      await context.close();
    }
  });

  test('keeps zero horizontal overflow and flush jump strip bleed across mobile widths in By Generation and A-Z views', async ({
    browser,
  }) => {
    const viewports = [
      { name: '360x667', width: 360, height: 667 },
      { name: '375x667', width: 375, height: 667 },
      { name: '390x844', width: 390, height: 844 },
      { name: '414x896', width: 414, height: 896 },
      { name: '430x932', width: 430, height: 932 },
    ];

    const measureOverflowAndBleed = async (page: Page) =>
      page.evaluate(() => {
        const doc = document.documentElement;
        const wrap = document.querySelector<HTMLElement>('.jump-strip-wrap');
        const rect = wrap?.getBoundingClientRect();
        return {
          scrollWidth: doc.scrollWidth,
          clientWidth: doc.clientWidth,
          overflowX: doc.scrollWidth - doc.clientWidth,
          jumpLeft: rect ? Math.round(rect.left) : null,
          jumpRight: rect ? Math.round(rect.right) : null,
        };
      });

    for (const vp of viewports) {
      const context = await browser.newContext({
        viewport: { width: vp.width, height: vp.height },
        isMobile: true,
      });
      try {
        const page = await context.newPage();
        await page.goto('/');
        await page.waitForSelector('nav[aria-label="Jump to generation"]', { state: 'visible' });

        const genMetrics = await measureOverflowAndBleed(page);
        expect(genMetrics.overflowX, `By Generation overflow at ${vp.name}`).toBe(0);
        expect(genMetrics.jumpLeft, `By Generation jump strip left at ${vp.name}`).toBe(0);
        expect(genMetrics.jumpRight, `By Generation jump strip right at ${vp.name}`).toBe(
          genMetrics.clientWidth
        );

        await page.getByRole('button', { name: 'A-Z' }).click();
        await page.waitForSelector('nav[aria-label="Jump to surname letter"]', { state: 'visible' });

        const azMetrics = await measureOverflowAndBleed(page);
        expect(azMetrics.overflowX, `A-Z overflow at ${vp.name}`).toBe(0);
        expect(azMetrics.jumpLeft, `A-Z jump strip left at ${vp.name}`).toBe(0);
        expect(azMetrics.jumpRight, `A-Z jump strip right at ${vp.name}`).toBe(azMetrics.clientWidth);
      } finally {
        await context.close();
      }
    }
  });
});

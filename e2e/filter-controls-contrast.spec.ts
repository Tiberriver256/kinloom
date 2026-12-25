import { expect, type Page, test } from '@playwright/test';

type ThemeMode = 'light' | 'dark-explicit' | 'dark-os';

interface ControlContrastResult {
  selector: string;
  found: boolean;
  borderColor: string;
  backgroundColor: string;
  outerBackgroundColor: string;
  contrastVsFill: number;
  contrastVsOuter: number;
  minBoundaryContrast: number;
}

async function waitForThemeSettled(page: Page): Promise<void> {
  await page.evaluate(
    () =>
      new Promise<void>((resolve) => {
        for (const anim of document.getAnimations()) {
          anim.finish();
        }
        requestAnimationFrame(() => {
          for (const anim of document.getAnimations()) {
            anim.finish();
          }
          requestAnimationFrame(() => resolve());
        });
      })
  );
}

async function applyThemeMode(page: Page, mode: ThemeMode): Promise<void> {
  if (mode === 'dark-os') {
    await page.emulateMedia({ colorScheme: 'dark', reducedMotion: 'reduce' });
    await page.evaluate(() => {
      window.localStorage.removeItem('kinloom-theme');
      document.documentElement.removeAttribute('data-theme');
    });
    await waitForThemeSettled(page);
    return;
  }

  await page.emulateMedia({ colorScheme: 'light', reducedMotion: 'reduce' });
  const explicitTheme = mode === 'dark-explicit' ? 'dark' : 'light';
  await page.evaluate((theme) => {
    window.localStorage.setItem('kinloom-theme', theme);
    document.documentElement.setAttribute('data-theme', theme);
  }, explicitTheme);
  await waitForThemeSettled(page);
}

async function measureControlsContrast(page: Page, selectors: string[]): Promise<ControlContrastResult[]> {
  return page.evaluate((targetSelectors) => {
    const parseRgba = (raw: string): [number, number, number, number] => {
      const m = raw.match(/[\d.]+/g);
      return [
        Number(m?.[0] ?? 0),
        Number(m?.[1] ?? 0),
        Number(m?.[2] ?? 0),
        m?.[3] === undefined ? 1 : Number(m[3]),
      ];
    };

    const blendOver = (
      fg: [number, number, number, number],
      bg: [number, number, number]
    ): [number, number, number] => {
      const alpha = fg[3];
      if (alpha >= 1) {
        return [fg[0], fg[1], fg[2]];
      }
      return [
        Math.round(fg[0] * alpha + bg[0] * (1 - alpha)),
        Math.round(fg[1] * alpha + bg[1] * (1 - alpha)),
        Math.round(fg[2] * alpha + bg[2] * (1 - alpha)),
      ];
    };

    const resolveEffectiveBg = (el: Element | null): [number, number, number] => {
      const layers: Array<[number, number, number, number]> = [];
      let cur: Element | null = el;
      while (cur) {
        const bg = parseRgba(window.getComputedStyle(cur).backgroundColor);
        if (bg[3] > 0) {
          layers.push(bg);
          if (bg[3] >= 1) {
            break;
          }
        }
        cur = cur.parentElement;
      }
      let acc: [number, number, number] = [255, 255, 255];
      for (let i = layers.length - 1; i >= 0; i -= 1) {
        const layer = layers[i];
        if (layer) {
          acc = blendOver(layer, acc);
        }
      }
      return acc;
    };

    const luminance = ([r, g, b]: [number, number, number]): number => {
      const lin = [r, g, b].map((c) => {
        const s = c / 255;
        return s <= 0.04045 ? s / 12.92 : ((s + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * (lin[0] ?? 0) + 0.7152 * (lin[1] ?? 0) + 0.0722 * (lin[2] ?? 0);
    };

    const contrastRatio = (a: [number, number, number], b: [number, number, number]): number => {
      const l1 = Math.max(luminance(a), luminance(b));
      const l2 = Math.min(luminance(a), luminance(b));
      return Number(((l1 + 0.05) / (l2 + 0.05)).toFixed(2));
    };

    return targetSelectors.map((selector) => {
      const el = document.querySelector(selector);
      if (!el) {
        return {
          selector,
          found: false,
          borderColor: '',
          backgroundColor: '',
          outerBackgroundColor: '',
          contrastVsFill: 0,
          contrastVsOuter: 0,
          minBoundaryContrast: 0,
        };
      }
      const style = window.getComputedStyle(el);
      const outerRgb = resolveEffectiveBg(el.parentElement);
      const fillRgb = blendOver(parseRgba(style.backgroundColor), outerRgb);
      const borderRgb = blendOver(parseRgba(style.borderTopColor), outerRgb);
      const contrastVsFill = contrastRatio(borderRgb, fillRgb);
      const contrastVsOuter = contrastRatio(borderRgb, outerRgb);
      return {
        selector,
        found: true,
        borderColor: style.borderTopColor,
        backgroundColor: style.backgroundColor,
        outerBackgroundColor: `rgb(${outerRgb.join(', ')})`,
        contrastVsFill,
        contrastVsOuter,
        minBoundaryContrast: Math.min(contrastVsFill, contrastVsOuter),
      };
    });
  }, selectors);
}

const ROUTE_CONTROLS: ReadonlyArray<{ route: string; readySelector: string; controls: string[] }> = [
  {
    route: '/',
    readySelector: '.index-view-segmented',
    controls: [
      '.index-search-input',
      '.index-view-segmented',
      'select.index-branch-select',
      '.index-media-filter-btn',
    ],
  },
  {
    route: '/places',
    readySelector: '.places-view-segmented',
    controls: ['.places-search-wrap .search-input', '.places-view-segmented', '.places-stage-select'],
  },
  {
    route: '/tree',
    readySelector: 'select.tree-branch-select',
    controls: ['.tree-search-input', 'select.tree-branch-select'],
  },
  {
    route: '/tree?surface=fan',
    readySelector: '.tree-anchor-control',
    controls: ['.tree-anchor-control'],
  },
  {
    route: '/map',
    readySelector: '.map-route-mode',
    controls: ['.map-trace-select', '.map-stage-select', '.map-route-mode'],
  },
];

test.describe('Filter controls WCAG 2.2 SC 1.4.11 non-text contrast', () => {
  const modes: ThemeMode[] = ['light', 'dark-explicit', 'dark-os'];

  for (const mode of modes) {
    test(`all audited filter controls achieve >= 3.0:1 boundary contrast in ${mode} mode`, async ({
      page,
    }) => {
      await page.setViewportSize({ width: 1280, height: 800 });

      for (const { route, readySelector, controls } of ROUTE_CONTROLS) {
        await page.goto(route);
        await expect(page.locator(readySelector).first()).toBeVisible();
        await applyThemeMode(page, mode);

        const results = await measureControlsContrast(page, controls);
        for (const item of results) {
          expect(item.found, `Expected ${item.selector} on ${route}`).toBe(true);
          expect(
            item.minBoundaryContrast,
            `${mode} ${route} ${item.selector}: border=${item.borderColor} fill=${item.backgroundColor} outer=${item.outerBackgroundColor} (vsFill=${item.contrastVsFill}, vsOuter=${item.contrastVsOuter})`
          ).toBeGreaterThanOrEqual(3.0);
        }
      }
    });
  }

  test('tree branch select chevron renders light ink in both explicit dark and OS dark modes', async ({
    page,
  }) => {
    await page.setViewportSize({ width: 1280, height: 800 });
    await page.goto('/tree');
    const branchSelect = page.locator('select.tree-branch-select').first();
    await expect(branchSelect).toBeVisible();

    const readChevronBg = async (): Promise<string> =>
      branchSelect.evaluate((el) => {
        const direct = window.getComputedStyle(el).backgroundImage;
        return direct !== 'none' ? direct : window.getComputedStyle(el, '::picker-icon').backgroundImage;
      });

    await applyThemeMode(page, 'light');
    expect(await readChevronBg()).toContain('rgb(92,82,70)');

    await applyThemeMode(page, 'dark-explicit');
    expect(await readChevronBg()).toContain('rgb(184,174,160)');

    await applyThemeMode(page, 'dark-os');
    const hasDataTheme = await page.evaluate(() => document.documentElement.hasAttribute('data-theme'));
    expect(hasDataTheme).toBe(false);
    expect(await readChevronBg()).toContain('rgb(184,174,160)');
  });
});

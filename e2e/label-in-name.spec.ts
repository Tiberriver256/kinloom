import AxeBuilder from '@axe-core/playwright';
import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

const CORE_ROUTES: ReadonlyArray<{
  readonly path: string;
  readonly waitForReady: (page: Page) => Promise<void>;
}> = [
  {
    path: '/',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Lincoln & Todd Family' })).toBeVisible();
    },
  },
  {
    path: '/person/abraham-lincoln-1809',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Abraham Lincoln', exact: true })).toBeVisible();
    },
  },
  {
    path: '/places',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Places' })).toBeVisible();
    },
  },
  {
    path: '/place/springfield-illinois',
    waitForReady: async (page) => {
      await expect(
        page.getByRole('heading', { name: 'Springfield, Sangamon County, Illinois, USA' })
      ).toBeVisible();
    },
  },
  {
    path: '/time',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: /Historical Snapshot \d{4}/ })).toBeVisible();
    },
  },
  {
    path: '/tree',
    waitForReady: async (page) => {
      await expect(page.locator('.tree-node-card').first()).toBeVisible();
    },
  },
  {
    path: '/map',
    waitForReady: async (page) => {
      await expect(page.locator('.map-canvas')).toBeVisible();
    },
  },
  {
    path: '/kinship',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Kinship Finder' })).toBeVisible();
    },
  },
  {
    path: '/evidence',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Evidence & Sources' })).toBeVisible();
    },
  },
  {
    path: '/evidence?tab=sources',
    waitForReady: async (page) => {
      await expect(page.getByRole('heading', { name: 'Evidence & Sources' })).toBeVisible();
    },
  },
  {
    path: '/changes',
    waitForReady: async (page) => {
      await expect(page.locator('main')).toBeVisible();
    },
  },
  {
    path: '/admin',
    waitForReady: async (page) => {
      await expect(page.locator('main')).toBeVisible();
    },
  },
];

async function stubMapTiles(page: Page): Promise<void> {
  await page.route('https://www.openhistoricalmap.org/map-styles/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({
        version: 8,
        sources: {},
        layers: [{ id: 'background', type: 'background', paint: { 'background-color': '#ece4d2' } }],
      }),
    })
  );
  await page.route('https://vtiles.openhistoricalmap.org/**', (route) =>
    route.fulfill({ status: 204, body: '' })
  );
}

async function assertZeroLabelInNameViolations(page: Page, contextLabel: string): Promise<void> {
  const results = await new AxeBuilder({ page }).withRules(['label-content-name-mismatch']).analyze();
  const formatted = results.violations.flatMap((violation) =>
    violation.nodes.map((node) => ({
      context: contextLabel,
      target: node.target.join(' '),
      html: node.html,
      summary: node.failureSummary ?? violation.help,
    }))
  );
  expect(formatted, `label-content-name-mismatch violations on ${contextLabel}`).toEqual([]);
}

test.describe('WCAG 2.2 SC 2.5.3 Label in Name gate (axe-core)', () => {
  test('zero label-content-name-mismatch violations across all 12 core routes (desktop)', async ({
    page,
  }) => {
    await stubMapTiles(page);
    await page.setViewportSize({ width: 1440, height: 900 });

    for (const route of CORE_ROUTES) {
      await page.goto(route.path);
      await route.waitForReady(page);
      await assertZeroLabelInNameViolations(page, `desktop ${route.path}`);
    }

    // Also verify interactive chrome overlays (Global Search modal, Archive menu)
    await page.goto('/');
    await expect(page.getByRole('heading', { name: 'Lincoln & Todd Family' })).toBeVisible();

    const archiveMenuBtn = page.getByRole('button', { name: 'Archive menu' });
    if (await archiveMenuBtn.isVisible()) {
      await archiveMenuBtn.click();
      await assertZeroLabelInNameViolations(page, 'desktop archive menu');
      await page.keyboard.press('Escape');
    }

    await page.keyboard.press('/');
    await expect(page.getByRole('dialog')).toBeVisible();
    await assertZeroLabelInNameViolations(page, 'desktop global search modal');
    await page.keyboard.press('Escape');
  });

  test('zero label-content-name-mismatch violations across all 12 core routes (mobile)', async ({ page }) => {
    await stubMapTiles(page);
    await page.setViewportSize({ width: 390, height: 844 });

    for (const route of CORE_ROUTES) {
      await page.goto(route.path);
      await route.waitForReady(page);
      await assertZeroLabelInNameViolations(page, `mobile ${route.path}`);
    }
  });
});

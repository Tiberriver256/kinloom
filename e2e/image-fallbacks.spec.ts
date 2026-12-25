import type { Page } from '@playwright/test';
import { expect, test } from '@playwright/test';

function mentionsOpenHistoricalMapUrl(text: string): boolean {
  const matches = text.match(/https?:\/\/[^\s"'<>)]+/gi) ?? [];
  return matches.some((rawUrl) => {
    try {
      const host = new URL(rawUrl).hostname.toLowerCase();
      return host === 'openhistoricalmap.org' || host.endsWith('.openhistoricalmap.org');
    } catch {
      return false;
    }
  });
}

function attachRuntimeErrorCollector(page: Page, allowExpected404 = false): string[] {
  const errors: string[] = [];
  page.on('pageerror', (err) => {
    errors.push(`pageerror: ${err.message}`);
  });
  page.on('console', (msg) => {
    if (msg.type() === 'error') {
      const text = msg.text();
      const locUrl = msg.location().url;
      if (mentionsOpenHistoricalMapUrl(text) || mentionsOpenHistoricalMapUrl(locUrl)) {
        return;
      }
      if (allowExpected404 && text.includes('status of 404')) {
        return;
      }
      errors.push(`console.error: ${text}`);
    }
  });
  return errors;
}

const IMAGE_SETTLE_DEADLINE_MS = 8_000;

async function stubExternalAssets(page: Page): Promise<void> {
  await page.route('https://fonts.googleapis.com/**', (route) =>
    route.fulfill({ status: 200, contentType: 'text/css', body: '' })
  );
  await page.route('https://fonts.gstatic.com/**', (route) => route.fulfill({ status: 204, body: '' }));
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

async function scrollAndWaitForImages(page: Page): Promise<{ total: number; broken: string[] }> {
  return page.evaluate(async (deadlineMs: number) => {
    const waitFrame = (): Promise<void> =>
      new Promise((resolve) => {
        window.requestAnimationFrame(() => {
          resolve();
        });
      });

    const isInViewport = (rect: DOMRect): boolean =>
      rect.bottom >= 0 && rect.top <= window.innerHeight && rect.right >= 0 && rect.left <= window.innerWidth;

    const initialImgs = [...document.querySelectorAll<HTMLImageElement>('img')];

    // Bring unloaded lazy images into view with a frame yield so Chromium's lazy-load observer starts all fetches before we await them in parallel.
    for (const img of initialImgs) {
      if (!img.isConnected || img.complete) {
        continue;
      }
      if (!isInViewport(img.getBoundingClientRect())) {
        img.scrollIntoView({ behavior: 'instant', block: 'center', inline: 'center' });
        await waitFrame();
      }
    }

    const deadline = performance.now() + deadlineMs;
    await Promise.all(
      initialImgs.map(async (img) => {
        if (!img.isConnected) {
          return;
        }
        if (!img.complete) {
          await new Promise<void>((resolve) => {
            const remaining = Math.max(0, deadline - performance.now());
            if (remaining === 0) {
              resolve();
              return;
            }
            let settled = false;
            const finish = (): void => {
              if (settled) {
                return;
              }
              settled = true;
              window.clearTimeout(timer);
              img.removeEventListener('load', finish);
              img.removeEventListener('error', finish);
              resolve();
            };
            const timer = window.setTimeout(finish, remaining);
            img.addEventListener('load', finish, { once: true });
            img.addEventListener('error', finish, { once: true });
            if (img.complete) {
              finish();
            }
          });
        }
        if (img.isConnected && img.complete && img.naturalWidth > 0 && typeof img.decode === 'function') {
          const remaining = Math.max(0, deadline - performance.now());
          if (remaining > 0) {
            let decodeTimer = 0;
            try {
              await Promise.race([
                img.decode().catch(() => undefined),
                new Promise<void>((resolve) => {
                  decodeTimer = window.setTimeout(resolve, remaining);
                }),
              ]);
            } finally {
              window.clearTimeout(decodeTimer);
            }
          }
        }
      })
    );

    // Yield two frames so React commits any onLoad/onError state updates (such as unmounting 404 fallback images).
    await waitFrame();
    await waitFrame();

    const finalImgs = [...document.querySelectorAll<HTMLImageElement>('img')];
    const broken = finalImgs
      .filter((img) => !img.complete || img.naturalWidth === 0)
      .map((img) => img.getAttribute('src') || '<missing-src>');
    return { total: finalImgs.length, broken };
  }, IMAGE_SETTLE_DEADLINE_MS);
}

async function auditRouteImages(page: Page, routePath: string): Promise<void> {
  await page.goto(routePath, { waitUntil: 'domcontentloaded' });
  if (routePath === '/') {
    const expandAllBtn = page.locator('.index-directory-toggle-all');
    await expect(expandAllBtn).toBeVisible();
    await expandAllBtn.click();
  }
  await expect(page.locator('main img').first()).toBeAttached();
  const imgAudit = await scrollAndWaitForImages(page);
  expect(imgAudit.total, `expected rendered images on ${routePath}`).toBeGreaterThan(0);
  expect(imgAudit.broken, `expected zero broken images on ${routePath}`).toEqual([]);
}

test('directory and dossier routes load all archival portraits and photos with eager hero priority', async ({
  page,
}) => {
  const errors = attachRuntimeErrorCollector(page);
  await stubExternalAssets(page);

  await auditRouteImages(page, '/');

  await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'domcontentloaded' });
  await expect(page.locator('main img').first()).toBeAttached();
  const heroImg = page.locator('.person-portrait-btn [data-portrait-status="loaded"] img');
  await expect(heroImg).toHaveCount(1);
  await expect(heroImg).toHaveAttribute('loading', 'eager');
  await expect(heroImg).toHaveAttribute('fetchpriority', 'high');
  const readFullBio = page.getByRole('button', { name: 'Read full biography' });
  if (await readFullBio.isVisible()) {
    await readFullBio.click();
  }
  const personAudit = await scrollAndWaitForImages(page);
  expect(personAudit.total, 'expected rendered images on /person/abraham-lincoln-1809').toBeGreaterThan(0);
  expect(personAudit.broken, 'expected zero broken images on /person/abraham-lincoln-1809').toEqual([]);

  await auditRouteImages(page, '/place/springfield-illinois');

  expect(errors).toEqual([]);
});

test('timeline, kinship, and evidence media routes load all images with warm linen portrait underlays', async ({
  page,
}) => {
  const errors = attachRuntimeErrorCollector(page);
  await stubExternalAssets(page);

  await auditRouteImages(page, '/time');

  await auditRouteImages(page, '/kinship');
  await page.getByRole('button', { name: 'Abraham Lincoln ↔ Mary Ann Todd' }).click();
  const kinshipPortraits = page.locator('.kinship-node-pill [data-portrait-status="loaded"] img');
  await expect(kinshipPortraits).toHaveCount(2);
  // Warm --surface-linen (#eae1ce = rgb(234, 225, 206)) backing avoids stark white flash.
  await expect(page.locator('.kinship-node-pill [data-portrait-status] > span').first()).toHaveCSS(
    'background-color',
    'rgb(234, 225, 206)'
  );

  await auditRouteImages(page, '/evidence?tab=media');

  expect(errors).toEqual([]);
});

test('404 portrait and place photo responses degrade gracefully to archival monograms and plates with zero broken imgs', async ({
  page,
}) => {
  const errors = attachRuntimeErrorCollector(page, true);
  await stubExternalAssets(page);
  await page.route(/\/media\/(?:thumbs\/)?portrait-[^/]+\.jpg$/i, (route) =>
    route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
  );
  await page.route(/\/media\/(?:thumbs\/)?place-[^/]+\.jpg$/i, (route) =>
    route.fulfill({ status: 404, contentType: 'text/plain', body: 'Not Found' })
  );

  await page.goto('/', { waitUntil: 'domcontentloaded' });
  await page.locator('.index-directory-toggle-all').click();
  await expect(page.locator('[data-portrait-status="error"]').first()).toBeVisible();
  const indexAudit = await scrollAndWaitForImages(page);
  expect(indexAudit.broken).toEqual([]);

  await page.goto('/person/abraham-lincoln-1809', { waitUntil: 'domcontentloaded' });
  const headerPortrait = page.locator('.person-portrait-btn [data-portrait-status="error"]');
  await expect(headerPortrait).toBeVisible();
  await expect(headerPortrait).toContainText('AL');
  await expect(page.locator('.person-portrait-btn img')).toHaveCount(0);

  await page.goto('/kinship', { waitUntil: 'domcontentloaded' });
  await page.getByRole('button', { name: 'Abraham Lincoln ↔ Mary Ann Todd' }).click();
  const kinshipFallbacks = page.locator('.kinship-node-pill [data-portrait-status="error"]');
  await expect(kinshipFallbacks).toHaveCount(2);
  await expect(page.locator('.kinship-node-pill img')).toHaveCount(0);

  await page.goto('/place/springfield-illinois', { waitUntil: 'domcontentloaded' });
  const placeFallback = page.locator('.place-history-figure [data-image-status="error"]');
  await expect(placeFallback).toBeVisible();
  await expect(page.locator('.place-history-figure img')).toHaveCount(0);

  expect(errors).toEqual([]);
});

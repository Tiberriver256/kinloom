import type { Page } from '@playwright/test';

const CORS_HEADERS = {
  'access-control-allow-origin': '*',
} as const;

const OFFLINE_OHM_STYLE_BODY = JSON.stringify({
  version: 8,
  name: 'offline-test-paper',
  sources: {},
  layers: [{ id: 'paper', type: 'background', paint: { 'background-color': '#F5EFE2' } }],
});

const OFFLINE_OPENFREEMAP_TILEJSON_BODY = JSON.stringify({
  tilejson: '3.0.0',
  name: 'offline-test-openfreemap',
  tiles: ['https://tiles.openfreemap.org/tiles/{z}/{x}/{y}.pbf'],
  minzoom: 0,
  maxzoom: 14,
  bounds: [-180, -85.051129, 180, 85.051129],
});

/**
 * Intercepts external map basemap hosts (`tiles.openfreemap.org` and OpenHistoricalMap)
 * so E2E tests never depend on live third-party tile/font servers or fail on upstream
 * rate-limiting/CORS errors.
 */
export async function stubExternalMapTiles(page: Page, mode: 'fulfill' | 'abort' = 'fulfill'): Promise<void> {
  if (mode === 'abort') {
    await page.route('https://tiles.openfreemap.org/**', (route) => route.abort());
    await page.route('https://www.openhistoricalmap.org/**', (route) => route.abort());
    await page.route('https://vtiles.openhistoricalmap.org/**', (route) => route.abort());
    return;
  }

  await page.route('https://tiles.openfreemap.org/**', (route) => {
    const { pathname } = new URL(route.request().url());
    if (pathname === '/planet') {
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: CORS_HEADERS,
        body: OFFLINE_OPENFREEMAP_TILEJSON_BODY,
      });
    }
    return route.fulfill({
      status: 204,
      headers: CORS_HEADERS,
      body: '',
    });
  });

  await page.route('https://www.openhistoricalmap.org/**', (route) =>
    route.fulfill({
      status: 200,
      contentType: 'application/json',
      headers: CORS_HEADERS,
      body: OFFLINE_OHM_STYLE_BODY,
    })
  );

  await page.route('https://vtiles.openhistoricalmap.org/**', (route) =>
    route.fulfill({
      status: 204,
      headers: CORS_HEADERS,
      body: '',
    })
  );
}

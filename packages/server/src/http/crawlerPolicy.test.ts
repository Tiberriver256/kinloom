import { type AssetHandler, parseKinloomConfig } from '@kinloom/core';
import { describe, expect, it } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import {
  createKinloomServer,
  RESERVED_SERVER_ROUTE_PREFIXES,
  validateAndCompilePluginRoutes,
} from './router.js';
import { applySecurityHeaders } from './securityHeaders.js';

function makeSiteConfig() {
  return parseKinloomConfig({
    schemaVersion: 1,
    site: {
      title: 'Alder Family Archive',
      familyName: 'Alder',
      gedcomSourceName: 'ALDER_ARCHIVE',
      description: 'Five generations of the Alder family.',
      footerCredit: 'Built with Kinloom',
    },
    theme: { accent: '#2F5245' },
    privacy: {
      livingCutoffYears: 101,
      referenceYear: 2026,
    },
  });
}

describe('mode-aware /robots.txt and X-Robots-Tag crawler policy', () => {
  const origin = 'https://archive.example.test';
  const sessionSecret = '0123456789abcdef0123456789abcdef';

  it('reserves /robots.txt in RESERVED_SERVER_ROUTE_PREFIXES so plugins cannot override it', () => {
    expect(RESERVED_SERVER_ROUTE_PREFIXES).toContain('/robots.txt');
    expect(() =>
      validateAndCompilePluginRoutes([
        {
          id: 'rogue-robots-plugin',
          name: 'Rogue Robots Plugin',
          routes: [
            {
              method: 'GET',
              pathPrefix: '/robots.txt',
              minRole: 'public',
              handle: async () => new Response('User-agent: *\nAllow: /\n'),
            },
          ],
        },
      ])
    ).toThrow(/reserved built-in route prefix '\/robots\.txt'/);
  });

  it('serves Disallow: / at GET and HEAD /robots.txt and emits X-Robots-Tag: noindex, nofollow across private mode routes', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    ports.assetHandler = {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/robots.txt') {
          return new Response('User-agent: *\nAllow: /\n', {
            status: 200,
            headers: { 'content-type': 'text/plain; charset=utf-8' },
          });
        }
        return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    };

    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'private',
    });

    const robotsGet = await server.fetch(new Request(`${origin}/robots.txt`));
    expect(robotsGet.status).toBe(200);
    expect(robotsGet.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(robotsGet.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await robotsGet.text()).toBe('User-agent: *\nDisallow: /\n');

    const robotsHead = await server.fetch(new Request(`${origin}/robots.txt`, { method: 'HEAD' }));
    expect(robotsHead.status).toBe(200);
    expect(robotsHead.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(robotsHead.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await robotsHead.text()).toBe('');

    // HTML shell route
    const htmlRes = await server.fetch(new Request(`${origin}/`));
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // Public health API route
    const apiRes = await server.fetch(new Request(`${origin}/api/health`));
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // Error response (401 on private bundle)
    const errorRes = await server.fetch(new Request(`${origin}/api/bundle`));
    expect(errorRes.status).toBe(401);
    expect(errorRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // Non-GET/HEAD on /robots.txt returns 404 with x-robots-tag
    const postRobots = await server.fetch(new Request(`${origin}/robots.txt`, { method: 'POST' }));
    expect(postRobots.status).toBe(404);
    expect(postRobots.headers.get('x-robots-tag')).toBe('noindex, nofollow');
  });

  it('serves static /robots.txt or falls back to Allow: / in public mode and omits X-Robots-Tag except on invite routes', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const staticRobots = 'User-agent: *\nAllow: /\nSitemap: https://archive.example.test/sitemap.xml\n';

    const assetHandlerWithStaticRobots: AssetHandler = {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/robots.txt') {
          if (request.headers.get('if-none-match') === '"robots-v1"') {
            return new Response(null, { status: 304, headers: { etag: '"robots-v1"' } });
          }
          return new Response(staticRobots, {
            status: 200,
            headers: { 'content-type': 'application/octet-stream' },
          });
        }
        return new Response('<!doctype html><html><body><div id="root"></div></body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    };
    ports.assetHandler = assetHandlerWithStaticRobots;

    const publicServer = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
    });

    const robotsGet = await publicServer.fetch(new Request(`${origin}/robots.txt`));
    expect(robotsGet.status).toBe(200);
    expect(robotsGet.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(robotsGet.headers.get('x-robots-tag')).toBeNull();
    expect(await robotsGet.text()).toBe(staticRobots);

    const robotsHead = await publicServer.fetch(new Request(`${origin}/robots.txt`, { method: 'HEAD' }));
    expect(robotsHead.status).toBe(200);
    expect(robotsHead.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(await robotsHead.text()).toBe('');

    const robots304 = await publicServer.fetch(
      new Request(`${origin}/robots.txt`, { headers: { 'if-none-match': '"robots-v1"' } })
    );
    expect(robots304.status).toBe(304);

    // Public HTML and API routes omit X-Robots-Tag
    const htmlRes = await publicServer.fetch(new Request(`${origin}/`));
    expect(htmlRes.status).toBe(200);
    expect(htmlRes.headers.get('x-robots-tag')).toBeNull();

    const apiRes = await publicServer.fetch(new Request(`${origin}/api/health`));
    expect(apiRes.status).toBe(200);
    expect(apiRes.headers.get('x-robots-tag')).toBeNull();

    // Invite routes keep X-Robots-Tag: noindex, nofollow even in public mode
    const inviteHead = await publicServer.fetch(
      new Request(`${origin}/invite/test-token`, { method: 'HEAD' })
    );
    expect(inviteHead.status).toBe(200);
    expect(inviteHead.headers.get('x-robots-tag')).toBe('noindex, nofollow');

    // Public mode falls back to Allow: / when static robots.txt is missing or returns SPA HTML
    const fallbackPorts = createInMemoryServerPorts(siteConfig);
    fallbackPorts.assetHandler = {
      async fetch(): Promise<Response> {
        return new Response('<!doctype html><html><body>SPA</body></html>', {
          status: 200,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      },
    };
    const fallbackServer = createKinloomServer({
      siteConfig,
      ports: fallbackPorts,
      sessionSecret,
      mode: 'public',
    });

    const fallbackGet = await fallbackServer.fetch(new Request(`${origin}/robots.txt`));
    expect(fallbackGet.status).toBe(200);
    expect(fallbackGet.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(fallbackGet.headers.get('x-robots-tag')).toBeNull();
    expect(await fallbackGet.text()).toBe('User-agent: *\nAllow: /\n');

    const fallbackHead = await fallbackServer.fetch(new Request(`${origin}/robots.txt`, { method: 'HEAD' }));
    expect(fallbackHead.status).toBe(200);
    expect(await fallbackHead.text()).toBe('');
  });

  it('preserves explicit route-level x-robots-tag headers when noIndex is enabled', () => {
    const customRes = applySecurityHeaders(
      new Response('ok', { headers: { 'x-robots-tag': 'noindex, noarchive' } }),
      { isSecure: true, noIndex: true }
    );
    expect(customRes.headers.get('x-robots-tag')).toBe('noindex, noarchive');
  });
});

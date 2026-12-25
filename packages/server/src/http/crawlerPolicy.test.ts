import {
  type AssetHandler,
  type Place,
  parseKinloomConfig,
  type RawEvent,
  type RawPerson,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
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
    expect(await fallbackGet.text()).toBe(`User-agent: *\nAllow: /\nSitemap: ${origin}/sitemap.xml\n`);

    const fallbackHead = await fallbackServer.fetch(new Request(`${origin}/robots.txt`, { method: 'HEAD' }));
    expect(fallbackHead.status).toBe(200);
    expect(await fallbackHead.text()).toBe('');
  });

  it('reserves /sitemap.xml in RESERVED_SERVER_ROUTE_PREFIXES so plugins cannot override it', () => {
    expect(RESERVED_SERVER_ROUTE_PREFIXES).toContain('/sitemap.xml');
    expect(() =>
      validateAndCompilePluginRoutes([
        {
          id: 'rogue-sitemap-plugin',
          name: 'Rogue Sitemap Plugin',
          routes: [
            {
              method: 'GET',
              pathPrefix: '/sitemap.xml',
              minRole: 'public',
              handle: async () => new Response('<urlset/>'),
            },
          ],
        },
      ])
    ).toThrow(/reserved built-in route prefix '\/sitemap\.xml'/);
  });

  it('returns 404 with X-Robots-Tag: noindex, nofollow for GET and HEAD /sitemap.xml in private mode', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'private',
    });

    const getRes = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(getRes.status).toBe(404);
    expect(getRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    const headRes = await server.fetch(new Request(`${origin}/sitemap.xml`, { method: 'HEAD' }));
    expect(headRes.status).toBe(404);
    expect(headRes.headers.get('x-robots-tag')).toBe('noindex, nofollow');
    expect(await headRes.text()).toBe('');
  });

  it('serves revision-cached /sitemap.xml in public mode using canonical slugs, /books when enabled, and excluding living people and living-only places', async () => {
    const siteConfig = parseKinloomConfig({
      ...makeSiteConfig(),
      book: { strategy: 'progenitor' },
    });
    const ports = createInMemoryServerPorts(siteConfig);
    const deceased: RawPerson = {
      id: 'per_arthur_alder',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      birth_edtf: '1842',
      death_edtf: '1918',
      is_living: false,
      lineage_group: 'ancestor',
      portrait_url: null,
    };
    const living: RawPerson = {
      id: 'per_sidney_jones',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      birth_edtf: '1990',
      death_edtf: '',
      is_living: true,
      lineage_group: 'descendant',
      portrait_url: null,
    };
    const undated: RawPerson = {
      id: 'per_undated_relative',
      slug: 'undated-relative',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
      alt_names: [],
      sex: 'U',
      birth_edtf: '',
      death_edtf: '',
      is_living: false,
      lineage_group: 'extended',
      portrait_url: null,
    };
    const place: Place = {
      id: 'plc_harbor_ohio',
      slug: 'harbor-ohio',
      name: 'Harbor',
      full_name: 'Harbor, Ohio',
      place_type: 'town',
      parent_id: null,
      lat: 41.5,
      lng: -81.7,
    };
    const livingOnlyPlace: Place = {
      id: 'plc_living_home',
      slug: 'sidney-private-suburb',
      name: 'Private Suburb',
      full_name: 'Private Suburb, Oregon',
      place_type: 'town',
      parent_id: null,
      lat: 45.5,
      lng: -122.6,
    };
    const livingResidenceEvent: RawEvent = {
      id: 'ev_living_res',
      title: 'Current residence',
      scope: 'personal',
      event_kind: 'residence_anchor',
      category: 'residence',
      edtf_date: '2024',
      place_id: livingOnlyPlace.id,
      summary: 'Current residence',
      participants: [{ person_id: living.id, role: 'subject' }],
      sources: [],
    };

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deceased.id,
          slug: deceased.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(deceased),
        },
        {
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(living),
        },
        {
          entity_type: 'person',
          entity_id: undated.id,
          slug: undated.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed undated',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(undated),
        },
        {
          entity_type: 'place',
          entity_id: place.id,
          slug: place.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed place',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(place),
        },
        {
          entity_type: 'place',
          entity_id: livingOnlyPlace.id,
          slug: livingOnlyPlace.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-only place',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(livingOnlyPlace),
        },
        {
          entity_type: 'event',
          entity_id: livingResidenceEvent.id,
          slug: null,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living residence event',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(livingResidenceEvent),
        },
      ],
    });

    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');
    const loadByTypesSpy = vi.spyOn(ports.repository, 'loadActiveEntitiesByTypes');
    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
    });

    const res1 = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(res1.status).toBe(200);
    expect(res1.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(res1.headers.get('cache-control')).toContain('public');
    expect(res1.headers.get('x-robots-tag')).toBeNull();
    const etag = res1.headers.get('etag');
    expect(etag).toBeTruthy();
    const xml = await res1.text();
    expect(xml).toContain('<?xml version="1.0" encoding="UTF-8"?>');
    expect(xml).toContain(`<loc>${origin}/</loc>`);
    expect(xml).toContain(`<loc>${origin}/places</loc>`);
    expect(xml).toContain(`<loc>${origin}/tree</loc>`);
    expect(xml).toContain(`<loc>${origin}/books</loc>`);
    expect(xml).toContain(`<loc>${origin}/person/${deceased.slug}</loc>`);
    expect(xml).toContain(`<loc>${origin}/place/${place.slug}</loc>`);
    expect(xml).not.toContain(`/person/${deceased.id}`);
    expect(xml).not.toContain(`/place/${place.id}`);
    expect(xml).not.toContain(living.id);
    expect(xml).not.toContain(living.slug);
    expect(xml).not.toContain(undated.id);
    expect(xml).not.toContain(undated.slug);
    expect(xml).not.toContain(livingOnlyPlace.id);
    expect(xml).not.toContain(livingOnlyPlace.slug);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
    expect(loadByTypesSpy).toHaveBeenCalledWith(['person', 'place', 'event', 'narrative']);

    // Second request at same revision hits in-memory cache
    const res2 = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(res2.status).toBe(200);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // HEAD request returns empty body with headers
    const headRes = await server.fetch(new Request(`${origin}/sitemap.xml`, { method: 'HEAD' }));
    expect(headRes.status).toBe(200);
    expect(headRes.headers.get('content-type')).toBe('application/xml; charset=utf-8');
    expect(headRes.headers.get('etag')).toBe(etag);
    expect(await headRes.text()).toBe('');

    // Conditional If-None-Match returns 304 Not Modified
    const notModRes = await server.fetch(
      new Request(`${origin}/sitemap.xml`, { headers: { 'if-none-match': etag ?? '' } })
    );
    expect(notModRes.status).toBe(304);
    expect(notModRes.headers.get('etag')).toBe(etag);
  });

  it('isolates concurrent cold /sitemap.xml builds per request, caches warm responses, recovers from transient errors, and falls back when loadActiveEntitiesByTypes is omitted', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const originalLoadByTypes = ports.repository.loadActiveEntitiesByTypes!.bind(ports.repository);

    let callCount = 0;
    let notifyFirstEntered!: () => void;
    const firstEntered = new Promise<void>((resolve) => {
      notifyFirstEntered = resolve;
    });
    let rejectFirst!: (err: Error) => void;
    const firstBlocked = new Promise<never>((_resolve, reject) => {
      rejectFirst = reject;
    });
    const loadByTypesSpy = vi
      .spyOn(ports.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        callCount += 1;
        if (callCount === 1) {
          notifyFirstEntered();
          return firstBlocked;
        }
        return originalLoadByTypes(types);
      });
    const loadSnapshotSpy = vi.spyOn(ports.repository, 'loadActiveSnapshot');

    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
    });

    // Request 1 enters loadActiveEntitiesByTypes and stalls; Request 2 MUST NOT await Request 1's Promise.
    const p1 = server.fetch(new Request(`${origin}/sitemap.xml`));
    await firstEntered;
    const r2 = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(r2.status).toBe(200);
    const xml2 = await r2.text();
    expect(callCount).toBe(2);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);
    expect(loadSnapshotSpy).not.toHaveBeenCalled();

    // Rejecting stalled Request 1 isolates the failure to Request 1 only.
    rejectFirst(new Error('Simulated terminated request I/O'));
    const r1 = await p1;
    expect(r1.status).toBe(500);

    // Subsequent warm request hits synchronous cachedSitemap with zero entity loads.
    const warmRes = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(warmRes.status).toBe(200);
    expect(await warmRes.text()).toBe(xml2);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(2);

    // Transient failure does not poison cache or in-flight map
    const failingPorts = createInMemoryServerPorts(siteConfig);
    const origFailLoad = failingPorts.repository.loadActiveEntitiesByTypes!.bind(failingPorts.repository);
    let failOnce = true;
    vi.spyOn(failingPorts.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
      if (failOnce) {
        failOnce = false;
        throw new Error('transient D1 error');
      }
      return origFailLoad(types);
    });
    const failingServer = createKinloomServer({
      siteConfig,
      ports: failingPorts,
      sessionSecret,
      mode: 'public',
    });
    const errRes = await failingServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(errRes.status).toBe(500);
    const retryRes = await failingServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(retryRes.status).toBe(200);

    // Fallback to loadActiveSnapshot when repository omits loadActiveEntitiesByTypes
    const fallbackPorts = createInMemoryServerPorts(siteConfig);
    const fallbackSnapshotSpy = vi.spyOn(fallbackPorts.repository, 'loadActiveSnapshot');
    const legacyRepo = Object.assign(
      Object.create(Object.getPrototypeOf(fallbackPorts.repository) as object),
      fallbackPorts.repository,
      { loadActiveEntitiesByTypes: undefined }
    );
    const fallbackServer = createKinloomServer({
      siteConfig,
      ports: { ...fallbackPorts, repository: legacyRepo },
      sessionSecret,
      mode: 'public',
    });
    const fallbackRes = await fallbackServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(fallbackRes.status).toBe(200);
    expect(fallbackSnapshotSpy).toHaveBeenCalledTimes(1);
  });

  it('recovers from synchronous loader throws, preserves monotonic revision caching and ETag parity, and bounds distinct in-flight origins', async () => {
    const siteConfig = makeSiteConfig();

    // 1. Synchronous throw from loadActiveEntitiesByTypes never poisons in-flight map
    const syncThrowPorts = createInMemoryServerPorts(siteConfig);
    const origSyncLoad = syncThrowPorts.repository.loadActiveEntitiesByTypes!.bind(syncThrowPorts.repository);
    let throwSyncOnce = true;
    vi.spyOn(syncThrowPorts.repository, 'loadActiveEntitiesByTypes').mockImplementation((types) => {
      if (throwSyncOnce) {
        throwSyncOnce = false;
        throw new Error('sync loader crash');
      }
      return origSyncLoad(types);
    });
    const syncThrowServer = createKinloomServer({
      siteConfig,
      ports: syncThrowPorts,
      sessionSecret,
      mode: 'public',
    });
    expect((await syncThrowServer.fetch(new Request(`${origin}/sitemap.xml`))).status).toBe(500);
    expect((await syncThrowServer.fetch(new Request(`${origin}/sitemap.xml`))).status).toBe(200);

    // 2. Mid-load revision advance updates ETag to loaded revision and prevents older slow load from clobbering newer cache
    const racePorts = createInMemoryServerPorts(siteConfig);
    const origRaceLoad = racePorts.repository.loadActiveEntitiesByTypes!.bind(racePorts.repository);
    let releaseRev1!: () => void;
    const rev1Gate = new Promise<void>((resolve) => {
      releaseRev1 = resolve;
    });
    let markRev1Started!: () => void;
    const rev1Started = new Promise<void>((resolve) => {
      markRev1Started = resolve;
    });
    let headCall = 0;
    let loadCall = 0;
    vi.spyOn(racePorts.repository, 'getHeadRevisionId').mockImplementation(async () => {
      headCall += 1;
      return (headCall === 1 ? 1 : 2) as unknown as Awaited<
        ReturnType<typeof racePorts.repository.getHeadRevisionId>
      >;
    });
    const raceLoadSpy = vi
      .spyOn(racePorts.repository, 'loadActiveEntitiesByTypes')
      .mockImplementation(async (types) => {
        const callNum = ++loadCall;
        const base = await origRaceLoad(types);
        if (callNum === 1) {
          markRev1Started();
          await rev1Gate;
          return { ...base, head_revision_id: 1 as typeof base.head_revision_id };
        }
        return { ...base, head_revision_id: 2 as typeof base.head_revision_id };
      });
    const raceServer = createKinloomServer({
      siteConfig,
      ports: racePorts,
      sessionSecret,
      mode: 'public',
    });
    const slowRev1Promise = raceServer.fetch(new Request(`${origin}/sitemap.xml`));
    await rev1Started;
    const fastRev2Res = await raceServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(fastRev2Res.status).toBe(200);
    expect(fastRev2Res.headers.get('etag')).toContain('sitemap-r2-');
    releaseRev1();
    const slowRev1Res = await slowRev1Promise;
    expect(slowRev1Res.status).toBe(200);
    expect(slowRev1Res.headers.get('etag')).toContain('sitemap-r1-');
    // Subsequent rev-2 request still hits the rev-2 cache without reloading
    const cachedRev2Res = await raceServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(cachedRev2Res.status).toBe(200);
    expect(cachedRev2Res.headers.get('etag')).toBe(fastRev2Res.headers.get('etag'));
    expect(raceLoadSpy).toHaveBeenCalledTimes(2);

    // 3. Revision advancing between getHeadRevisionId() and loadActiveEntitiesByTypes() returns loaded revision ETag
    const advancePorts = createInMemoryServerPorts(siteConfig);
    const origAdvanceLoad = advancePorts.repository.loadActiveEntitiesByTypes!.bind(advancePorts.repository);
    vi.spyOn(advancePorts.repository, 'getHeadRevisionId').mockResolvedValue(
      1 as unknown as Awaited<ReturnType<typeof advancePorts.repository.getHeadRevisionId>>
    );
    vi.spyOn(advancePorts.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
      const base = await origAdvanceLoad(types);
      return { ...base, head_revision_id: 3 as typeof base.head_revision_id };
    });
    const advanceServer = createKinloomServer({
      siteConfig,
      ports: advancePorts,
      sessionSecret,
      mode: 'public',
    });
    const advanceRes = await advanceServer.fetch(new Request(`${origin}/sitemap.xml`));
    expect(advanceRes.status).toBe(200);
    expect(advanceRes.headers.get('etag')).toContain('sitemap-r3-');

    // 4. Exceeding MAX_IN_FLIGHT_SITEMAPS (16) with distinct origins still succeeds cleanly without unbounded map growth
    const floodPorts = createInMemoryServerPorts(siteConfig);
    const origFloodLoad = floodPorts.repository.loadActiveEntitiesByTypes!.bind(floodPorts.repository);
    let releaseFlood!: () => void;
    const floodGate = new Promise<void>((resolve) => {
      releaseFlood = resolve;
    });
    vi.spyOn(floodPorts.repository, 'loadActiveEntitiesByTypes').mockImplementation(async (types) => {
      await floodGate;
      return origFloodLoad(types);
    });
    const floodServer = createKinloomServer({
      siteConfig,
      ports: floodPorts,
      sessionSecret,
      mode: 'public',
    });
    const requests = Array.from({ length: 18 }, (_, i) =>
      floodServer.fetch(new Request(`https://host-${i}.example.com/sitemap.xml`))
    );
    releaseFlood();
    const responses = await Promise.all(requests);
    expect(responses.every((res) => res.status === 200)).toBe(true);
  });

  it('preserves explicit route-level x-robots-tag headers when noIndex is enabled', () => {
    const customRes = applySecurityHeaders(
      new Response('ok', { headers: { 'x-robots-tag': 'noindex, noarchive' } }),
      { isSecure: true, noIndex: true }
    );
    expect(customRes.headers.get('x-robots-tag')).toBe('noindex, noarchive');
  });

  it('merges plugin sitemap routes, updates ETag on plugin watermark change, and isolates plugin sitemap errors', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    let watermark = 'v1';
    let pluginRoutes = ['/recipes', '/recipes/apple-pie'];
    const reportedErrors: Array<{ pluginId: string; error: unknown }> = [];

    ports.plugins = [
      {
        id: 'test-sitemap-plugin',
        name: 'Test Sitemap Plugin',
        version: '1.0.0',
        routes: [],
        listPublicSitemapRoutes: () => ({
          routes: pluginRoutes,
          watermark,
        }),
      },
      {
        id: 'failing-sitemap-plugin',
        name: 'Failing Sitemap Plugin',
        version: '1.0.0',
        routes: [],
        listPublicSitemapRoutes: () => {
          throw new Error('simulated plugin sitemap failure');
        },
      },
    ];

    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
      onPluginError: (pluginId, error) => {
        reportedErrors.push({ pluginId, error });
      },
    });

    const res1 = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(res1.status).toBe(200);
    const etag1 = res1.headers.get('etag');
    const xml1 = await res1.text();
    expect(xml1).toContain(`<loc>${origin}/recipes</loc>`);
    expect(xml1).toContain(`<loc>${origin}/recipes/apple-pie</loc>`);
    expect(reportedErrors.some((e) => e.pluginId === 'failing-sitemap-plugin')).toBe(true);

    // Updating plugin watermark and routes busts cache, produces a new ETag, and drops protocol-relative / traversal routes
    watermark = 'v2';
    pluginRoutes = [
      '/recipes',
      '/recipes/apple-pie',
      '/recipes/plum-jam',
      '//evil.example/phish',
      '/recipes/../admin',
    ];
    const res2 = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(res2.status).toBe(200);
    const etag2 = res2.headers.get('etag');
    const xml2 = await res2.text();
    expect(etag2).not.toBe(etag1);
    expect(xml2).toContain(`<loc>${origin}/recipes/plum-jam</loc>`);
    expect(xml2).not.toContain('evil.example');
    expect(xml2).not.toContain('/admin');
  });

  it('conditionally includes /podcast in public /sitemap.xml only when public non-living podcast episodes exist', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);

    const arthur: RawPerson = {
      id: 'per_arthur_1850',
      slug: 'arthur-alder-1850',
      full_name: 'Arthur Alder',
      given_name: 'Arthur',
      surname: 'Alder',
      alt_names: [],
      sex: 'M',
      is_living: false,
      birth_edtf: '1850',
      death_edtf: '1920',
      lineage_group: 'ancestor',
      portrait_url: null,
    };
    const sidney: RawPerson = {
      id: 'per_sidney_living',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
      alt_names: [],
      sex: 'U',
      is_living: true,
      birth_edtf: '1992',
      death_edtf: '',
      lineage_group: 'descendant',
      portrait_url: null,
    };

    // 1. Living-only audio narrative -> /podcast must be omitted
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: arthur.id,
          slug: arthur.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload(arthur),
        },
        {
          entity_type: 'person',
          entity_id: sidney.id,
          slug: sidney.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload(sidney),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar_sidney_audio',
          slug: 'sidney-audio',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-only audio narrative',
          has_primary_source: false,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar_sidney_audio',
            slug: 'sidney-audio',
            title: 'Sidney Audio',
            kind: 'biography',
            subject_person_id: sidney.id,
            summary: 'Living biography',
            person_ids: [sidney.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            body_md: 'Private living biography.',
            extensions: {
              narrative_audio: {
                file: '/media/audio/sidney.mp3',
                duration_seconds: 60,
              },
            },
          }),
        },
      ],
    });

    const server = createKinloomServer({
      siteConfig,
      ports,
      sessionSecret,
      mode: 'public',
    });

    const resLivingOnly = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(resLivingOnly.status).toBe(200);
    const xmlLivingOnly = await resLivingOnly.text();
    expect(xmlLivingOnly).not.toContain(`<loc>${origin}/podcast</loc>`);

    // 2. Public documentary story with audio in stories manifest -> /podcast must be included
    ports.assetHandler = {
      async fetch(request: Request): Promise<Response> {
        const pathname = new URL(request.url).pathname;
        if (pathname === '/stories/stories-manifest.json') {
          return new Response(
            JSON.stringify({
              version: 1,
              updatedAt: '2026-01-01T00:00:00.000Z',
              stories: [
                {
                  id: 'story_alder_doc',
                  slug: 'alder-homestead',
                  title: 'The Alder Homestead',
                  summary: 'Documentary on Arthur Alder.',
                  format: 'documentary',
                  personId: arthur.id,
                  beatCount: 1,
                  durationMs: 60_000,
                  citationCount: 0,
                  publishedAt: '2026-01-01',
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        if (pathname === '/stories/alder-homestead.story.json') {
          return new Response(
            JSON.stringify({
              schemaVersion: 1,
              format: 'documentary',
              id: 'story_alder_doc',
              slug: 'alder-homestead',
              personId: arthur.id,
              title: 'The Alder Homestead',
              summary: 'Documentary on Arthur Alder.',
              audio: {
                asset: '/media/audio/alder-doc.mp3',
                durationMs: 60_000,
              },
              citations: [],
              beats: [
                {
                  id: 'b1',
                  title: 'Opening',
                  startMs: 0,
                  durationMs: 60_000,
                  narration: 'Arthur Alder settled here.',
                  caption: 'Opening',
                  media: { asset: '/media/arthur.jpg', alt: 'Arthur' },
                  citationIds: [],
                },
              ],
            }),
            { status: 200, headers: { 'content-type': 'application/json' } }
          );
        }
        return new Response('Not Found', { status: 404 });
      },
    };

    const resWithDocStory = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(resWithDocStory.status).toBe(200);
    const xmlWithDocStory = await resWithDocStory.text();
    expect(xmlWithDocStory).toContain(`<loc>${origin}/podcast</loc>`);
    expect(xmlWithDocStory.match(/\/podcast<\/loc>/g)).toHaveLength(1);

    // 3. Remove stories manifest and add deceased narrative audio -> /podcast must still be included
    delete ports.assetHandler;
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: ports.clock.nowIso(),
      operations: [
        {
          entity_type: 'narrative',
          entity_id: 'nar_arthur_audio',
          slug: 'arthur-audio',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Add deceased narrative audio',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar_arthur_audio',
            slug: 'arthur-audio',
            title: 'Life of Arthur Alder',
            kind: 'biography',
            subject_person_id: arthur.id,
            summary: 'Historical biography',
            person_ids: [arthur.id],
            place_ids: [],
            event_ids: [],
            source_ids: [],
            body_md: 'Arthur Alder lived in Springfield.',
            extensions: {
              narrative_audio: {
                file: '/media/audio/arthur.mp3',
                duration_seconds: 120,
              },
            },
          }),
        },
      ],
    });

    const resWithNarrativeAudio = await server.fetch(new Request(`${origin}/sitemap.xml`));
    expect(resWithNarrativeAudio.status).toBe(200);
    const xmlWithNarrativeAudio = await resWithNarrativeAudio.text();
    expect(xmlWithNarrativeAudio).toContain(`<loc>${origin}/podcast</loc>`);
    expect(xmlWithNarrativeAudio.match(/\/podcast<\/loc>/g)).toHaveLength(1);
  });
});

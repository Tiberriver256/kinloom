import type { ArchiveRepository, Narrative, Place, RawEvent } from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { FixedClock } from '../adapters/systemClock.js';
import { hasRequestLifecyclePlugins } from '../http/pluginLifecycle.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import {
  createSyntheticHistoricalPerson,
  createSyntheticLivingPerson,
  createSyntheticSiteConfig,
} from '../testing/adapterContractSuite.js';
import {
  AdminObservabilityStatsResponseSchema,
  buildContiguousUtcDays,
  createPageVisitStatsPlugin,
  formatUtcDayBucket,
  InMemoryPageVisitStatsStore,
  isBotUserAgent,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_BEACON_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PAGE_VISIT_STATS_PRIVACY_SUMMARY,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
  type PageVisitStatsStore,
  PublicObservabilityConfigResponseSchema,
  PublicPageVisitCountResponseSchema,
  parseVisitRouteCandidate,
  staticRouteLabel,
} from './pageVisitStats.js';
import { createWorkersObservabilityPlugin } from './workersObservability.js';

const ORIGIN = 'https://alder.example.test';
const SECRET = 'kinloom-page-visit-stats-test-secret-0123456789';

async function createUserCookie(clock: FixedClock, role: 'admin' | 'editor', email: string): Promise<string> {
  const token = await signSessionToken({
    secret: SECRET,
    clock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email,
      display_name: role === 'admin' ? 'Archive Steward' : 'Archive Editor',
      role,
    },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

function createHtmlAssetHandler() {
  const html = '<!doctype html><html><body><main id="app"></main></body></html>';
  return {
    async fetch(req: Request): Promise<Response> {
      const pathname = new URL(req.url).pathname;
      if (pathname === '/assets/app.js') {
        return new Response('export const ok = true;', {
          status: 200,
          headers: { 'content-type': 'text/javascript; charset=utf-8' },
        });
      }
      if (pathname === '/missing-page') {
        return new Response('Not Found', {
          status: 404,
          headers: { 'content-type': 'text/html; charset=utf-8' },
        });
      }
      return new Response(req.method === 'HEAD' ? null : html, {
        status: 200,
        headers: { 'content-type': 'text/html; charset=utf-8' },
      });
    },
  };
}

function createSyntheticPlace(): Place {
  return {
    id: 'plc_oakridge_1850',
    slug: 'oakridge-ohio',
    name: 'Oakridge',
    full_name: 'Oakridge, Ohio, USA',
    place_type: 'town',
    lat: 40.1,
    lng: -82.9,
    parent_id: null,
  };
}

function createSyntheticNarrative(overrides: Partial<Narrative> = {}): Narrative {
  return {
    id: 'nar_mill_chronicle',
    slug: 'oakridge-mill-chronicle',
    title: 'The Oakridge Mill Chronicle',
    kind: 'family_story',
    body_md: 'Synthetic archival story text.',
    person_ids: ['per_arthur_alder'],
    place_ids: ['plc_oakridge_1850'],
    event_ids: [],
    source_ids: [],
    ...overrides,
  };
}

describe('Privacy-first Page Visit Stats plugin (Issue #39)', () => {
  it('stays completely off by default and inert when { enabled: false }: zero writes, 404 endpoints, unchanged /privacy', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const store = new InMemoryPageVisitStatsStore();
    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: ports.clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await createUserCookie(ports.clock, 'admin', 'admin@archive.example');

    const disabledPlugin = createPageVisitStatsPlugin({ enabled: false, store });
    expect(disabledPlugin.id).toBe(PAGE_VISIT_STATS_PLUGIN_ID);
    expect(disabledPlugin.status).toBe('disabled');
    expect(disabledPlugin.routes).toBeUndefined();
    expect(hasRequestLifecyclePlugins([disabledPlugin])).toBe(false);
    expect(await disabledPlugin.getStatus?.()).toMatchObject({ status: 'disabled' });

    for (const plugins of [[], [disabledPlugin]]) {
      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...ports,
          assetHandler: createHtmlAssetHandler(),
          pageVisitStatsStore: store,
          plugins,
        },
        sessionSecret: SECRET,
      });

      const homeRes = await server.fetch(new Request(`${ORIGIN}/`));
      expect(homeRes.status).toBe(200);
      expect(await store.getTotalViews()).toBe(0);

      // Admin stats endpoint returns 404 for both unauthenticated and admin callers when disabled.
      const unauthStats = await server.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}`));
      expect(unauthStats.status).toBe(404);

      const adminStats = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}`, { headers: { cookie: adminCookie } })
      );
      expect(adminStats.status).toBe(404);

      const publicCount = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=arthur-alder`)
      );
      expect(publicCount.status).toBe(404);

      const privacyHtml = await (await server.fetch(new Request(`${ORIGIN}/privacy`))).text();
      expect(privacyHtml).not.toContain(PAGE_VISIT_STATS_PRIVACY_SUMMARY);
    }
  });

  it('records aggregate visits per UTC day, excludes bots/prefetch/non-GET/living people, enforces admin RBAC, and integrates with #30 and #44', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-20T12:00:00.000Z' });
    const clock = ports.clock;

    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });
    await ports.repository.upsertUser({
      email: 'editor@archive.example',
      display_name: 'Archive Editor',
      role: 'editor',
      added_by: 'admin@archive.example',
      added_at: clock.nowIso(),
      last_login_at: null,
    });

    const deceased = createSyntheticHistoricalPerson({
      id: 'per_arthur_alder',
      slug: 'arthur-alder',
      full_name: 'Arthur Alder',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_clara_living',
      slug: 'clara-living-alder',
      full_name: 'Clara Living Alder',
    });
    const place = createSyntheticPlace();
    const publicNarrative = createSyntheticNarrative();
    const livingNarrative = createSyntheticNarrative({
      id: 'nar_living_memoir',
      slug: 'clara-private-memoir',
      title: 'Private Living Memoir',
      person_ids: ['per_clara_living'],
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deceased.id,
          slug: deceased.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deceased person',
          has_primary_source: true,
          before_json: null,
          after_json: { ...deceased },
        },
        {
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living person',
          has_primary_source: true,
          before_json: null,
          after_json: { ...living },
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
          after_json: { ...place },
        },
        {
          entity_type: 'narrative',
          entity_id: publicNarrative.id,
          slug: publicNarrative.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed public narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...publicNarrative },
        },
        {
          entity_type: 'narrative',
          entity_id: livingNarrative.id,
          slug: livingNarrative.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living-linked narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...livingNarrative },
        },
      ],
    });

    const store = new InMemoryPageVisitStatsStore();
    const visitPlugin = createPageVisitStatsPlugin({ store, clock });
    const obsPlugin = createWorkersObservabilityPlugin({ clock, sink: () => undefined });

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      ports: {
        ...ports,
        assetHandler: createHtmlAssetHandler(),
        plugins: [obsPlugin, visitPlugin],
      },
      sessionSecret: SECRET,
    });

    // Day 1 (2026-11-20, outside 7d window when today is 2026-11-27, inside 30d window):
    await server.fetch(new Request(`${ORIGIN}/person/arthur-alder`));
    await server.fetch(new Request(`${ORIGIN}/people/arthur-alder`));

    // Advance 7 days to 2026-11-27 before issuing fresh session tokens:
    clock.advanceMs(7 * 24 * 60 * 60 * 1000);
    const adminCookie = await createUserCookie(clock, 'admin', 'admin@archive.example');
    const editorCookie = await createUserCookie(clock, 'editor', 'editor@archive.example');

    // Valid visits on 2026-11-27:
    await server.fetch(new Request(`${ORIGIN}/`));
    await server.fetch(new Request(`${ORIGIN}/people`)); // normalizes to '/'
    await server.fetch(new Request(`${ORIGIN}/person/arthur-alder`));
    await server.fetch(new Request(`${ORIGIN}/place/oakridge-ohio`));
    await server.fetch(new Request(`${ORIGIN}/narrative/oakridge-mill-chronicle`));

    // Excluded visits (must record ZERO rows):
    await server.fetch(new Request(`${ORIGIN}/person/clara-living-alder`));
    await server.fetch(new Request(`${ORIGIN}/narrative/clara-private-memoir`));
    await server.fetch(new Request(`${ORIGIN}/person/does-not-exist-slug`));
    await server.fetch(new Request(`${ORIGIN}/place/unknown-place`));
    await server.fetch(new Request(`${ORIGIN}/narrative/unknown-narrative`));
    await server.fetch(
      new Request(`${ORIGIN}/person/arthur-alder`, {
        headers: { 'user-agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' },
      })
    );
    await server.fetch(
      new Request(`${ORIGIN}/person/arthur-alder`, {
        headers: { 'user-agent': 'curl/8.7.1' },
      })
    );
    await server.fetch(
      new Request(`${ORIGIN}/person/arthur-alder`, {
        headers: { purpose: 'prefetch' },
      })
    );
    await server.fetch(
      new Request(`${ORIGIN}/person/arthur-alder`, {
        headers: { 'sec-purpose': 'prefetch' },
      })
    );
    await server.fetch(new Request(`${ORIGIN}/person/arthur-alder`, { method: 'HEAD' }));
    await server.fetch(new Request(`${ORIGIN}/assets/app.js`));
    await server.fetch(new Request(`${ORIGIN}/missing-page`));
    await server.fetch(new Request(`${ORIGIN}/admin`));

    // Trigger bundle cache telemetry (miss -> hit -> not_modified) while paired with #30:
    const bundle1 = await server.fetch(
      new Request(`${ORIGIN}/api/bundle`, { headers: { cookie: adminCookie } })
    );
    expect(bundle1.status).toBe(200);
    const etag = bundle1.headers.get('etag') ?? '';
    const bundle2 = await server.fetch(
      new Request(`${ORIGIN}/api/bundle`, { headers: { cookie: adminCookie } })
    );
    expect(bundle2.status).toBe(200);
    const bundle3 = await server.fetch(
      new Request(`${ORIGIN}/api/bundle`, { headers: { cookie: adminCookie, 'if-none-match': etag } })
    );
    expect(bundle3.status).toBe(304);

    // RBAC checks on GET /api/admin/observability/stats:
    const unauthRes = await server.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}`));
    expect(unauthRes.status).toBe(401);

    const editorRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}`, { headers: { cookie: editorCookie } })
    );
    expect(editorRes.status).toBe(403);
    expect(((await editorRes.json()) as { error: { code: string } }).error.code).toBe('ADMIN_REQUIRED');

    const badWindowRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=999d`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(badWindowRes.status).toBe(400);

    const badSubpathRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}/extra`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(badSubpathRes.status).toBe(404);

    // Manually poison the store with a living-person row to verify defense-in-depth read filtering!
    await store.incrementVisit({
      routeKey: '/person/clara-living-alder',
      entityKind: 'person',
      entitySlug: 'clara-living-alder',
      dayUtc: '2026-11-27',
      delta: 99,
    });

    const statsRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=30d`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statsRes.status).toBe(200);
    expect(statsRes.headers.get('cache-control')).toBe('no-store');
    const rawStatsText = await statsRes.text();
    expect(rawStatsText).not.toContain('clara-living-alder');
    expect(rawStatsText).not.toContain('Clara Living Alder');
    expect(rawStatsText).not.toContain('clara-private-memoir');

    const stats = AdminObservabilityStatsResponseSchema.parse(JSON.parse(rawStatsText));
    expect(stats.window).toBe('30d');
    expect(stats.privacy_mode).toBe('aggregate-cookie-free');
    expect(stats.public_badges_enabled).toBe(false);
    expect(stats.bundle_revision).toBe(5);
    expect(stats.workers_observability_paired).toBe(true);
    expect(stats.cache).toEqual({
      hits: 1,
      misses: 1,
      not_modified: 1,
      total_requests: 3,
      hit_ratio: 0.667,
    });
    expect(stats.daily_trend).toHaveLength(30);
    expect(stats.top_by_kind.people).toEqual([
      {
        route_key: '/person/arthur-alder',
        entity_kind: 'person',
        entity_slug: 'arthur-alder',
        title: 'Arthur Alder',
        views: 3,
      },
    ]);
    expect(stats.top_by_kind.places).toEqual([
      {
        route_key: '/place/oakridge-ohio',
        entity_kind: 'place',
        entity_slug: 'oakridge-ohio',
        title: 'Oakridge, Ohio, USA',
        views: 1,
      },
    ]);
    expect(stats.top_by_kind.narratives).toEqual([
      {
        route_key: '/narrative/oakridge-mill-chronicle',
        entity_kind: 'narrative',
        entity_slug: 'oakridge-mill-chronicle',
        title: 'The Oakridge Mill Chronicle',
        views: 1,
      },
    ]);

    // 7d window excludes the 2 views from 2026-11-20 (7 days earlier):
    const stats7d = AdminObservabilityStatsResponseSchema.parse(
      await (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=7d`, {
            headers: { cookie: adminCookie },
          })
        )
      ).json()
    );
    expect(stats7d.daily_trend).toHaveLength(7);
    expect(stats7d.top_by_kind.people[0]?.views).toBe(1);

    // Public single-page count endpoint is 404 while badges are disabled:
    const disabledBadgeRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=arthur-alder`)
    );
    expect(disabledBadgeRes.status).toBe(404);

    // Toggle public badges ON via #44 plugin settings endpoint:
    const enableRes = await server.fetch(
      new Request(`${ORIGIN}/api/admin/plugin-settings/${PAGE_VISIT_STATS_PLUGIN_ID}`, {
        method: 'PUT',
        headers: {
          'content-type': 'application/json',
          origin: ORIGIN,
          cookie: adminCookie,
        },
        body: JSON.stringify({
          values: {
            show_public_visit_badges: true,
            default_window: '7d',
          },
        }),
      })
    );
    expect(enableRes.status).toBe(200);
    expect(await visitPlugin.getStatus?.()).toMatchObject({
      status: 'active',
      detail: 'aggregate-counts, public-badges',
    });

    // Public single-page count now works for deceased person, place, and public narrative (via kind+slug or path):
    const personBadge = PublicPageVisitCountResponseSchema.parse(
      await (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=arthur-alder`)
        )
      ).json()
    );
    expect(personBadge).toEqual({
      route_key: '/person/arthur-alder',
      entity_kind: 'person',
      entity_slug: 'arthur-alder',
      total_views: 3,
    });

    const placeBadge = PublicPageVisitCountResponseSchema.parse(
      await (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?path=/place/oakridge-ohio`)
        )
      ).json()
    );
    expect(placeBadge.total_views).toBe(1);

    const narrativeBadge = PublicPageVisitCountResponseSchema.parse(
      await (
        await server.fetch(
          new Request(
            `${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=oakridge-mill-chronicle`
          )
        )
      ).json()
    );
    expect(narrativeBadge.total_views).toBe(1);

    // Living person, living-linked narrative, unknown slug, bad query, and extra path still return 404/400:
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=clara-living-alder`)
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(
            `${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=clara-private-memoir`
          )
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=missing-slug`)
        )
      ).status
    ).toBe(404);
    expect((await server.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}`))).status).toBe(
      400
    );
    expect(
      (await server.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}/extra`))).status
    ).toBe(404);

    // /privacy includes truthful disclosure while keeping zero-ads bullet:
    const privacyHtml = await (await server.fetch(new Request(`${ORIGIN}/privacy`))).text();
    expect(privacyHtml).toContain(PAGE_VISIT_STATS_PRIVACY_SUMMARY);
    expect(privacyHtml).toContain('This archive serves zero advertisements.');
  });

  it('uses waitUntil without blocking responses and fault-isolates storage and reporter failures', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const reported: Array<{ pluginId: string; message: string }> = [];

    const brokenStore: PageVisitStatsStore = {
      adapterKind: 'broken-test',
      async incrementVisit() {
        throw new Error('D1 write timeout');
      },
      async getDailySeries() {
        return [];
      },
      async getTopPages() {
        return [];
      },
      async getTotalViews() {
        return 0;
      },
      async getPageTotalViews() {
        return 0;
      },
    };

    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      ports: {
        ...ports,
        assetHandler: createHtmlAssetHandler(),
        plugins: [createPageVisitStatsPlugin({ store: brokenStore, clock: ports.clock })],
      },
      sessionSecret: SECRET,
      onPluginError: (pluginId, error) => {
        reported.push({ pluginId, message: error instanceof Error ? error.message : String(error) });
      },
    });

    const waitUntilTasks: Promise<unknown>[] = [];
    const res = await server.fetch(new Request(`${ORIGIN}/`), {
      waitUntil: (promise) => {
        waitUntilTasks.push(promise);
      },
    });
    expect(res.status).toBe(200);
    expect(waitUntilTasks).toHaveLength(1);
    await Promise.all(waitUntilTasks);
    expect(reported).toEqual([{ pluginId: PAGE_VISIT_STATS_PLUGIN_ID, message: 'D1 write timeout' }]);

    // Even when onPluginError itself throws, response stays 200.
    const throwingReporterServer = createKinloomServer({
      siteConfig,
      ports: {
        ...ports,
        assetHandler: createHtmlAssetHandler(),
        plugins: [createPageVisitStatsPlugin({ store: brokenStore })],
      },
      sessionSecret: SECRET,
      onPluginError: () => {
        throw new Error('reporter exploded');
      },
    });
    const safeRes = await throwingReporterServer.fetch(new Request(`${ORIGIN}/`));
    expect(safeRes.status).toBe(200);
  });

  it('covers pure rule helpers and InMemoryPageVisitStatsStore edge cases', async () => {
    expect(formatUtcDayBucket('2026-11-27T08:15:00Z')).toBe('2026-11-27');
    expect(formatUtcDayBucket('Nov 27, 2026 UTC')).toBe('2026-11-27');
    expect(formatUtcDayBucket('not-a-date')).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(buildContiguousUtcDays('2026-11-27', 3)).toEqual(['2026-11-25', '2026-11-26', '2026-11-27']);
    expect(isBotUserAgent(null)).toBe(false);
    expect(isBotUserAgent('   ')).toBe(false);
    expect(isBotUserAgent('Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36')).toBe(false);
    expect(isBotUserAgent('GPTBot/1.2')).toBe(true);
    expect(parseVisitRouteCandidate('/timeline')).toEqual({
      kind: 'route',
      routeKey: '/time',
      label: 'Historical Timeline',
    });
    expect(parseVisitRouteCandidate('/person/%E0%A4%A')).toBeNull();
    expect(parseVisitRouteCandidate('/person/bad slug!')).toBeNull();
    expect(parseVisitRouteCandidate('/a/b/c')).toBeNull();
    expect(parseVisitRouteCandidate('/unknown/slug')).toBeNull();
    expect(staticRouteLabel('/tree')).toBe('Family Tree');
    expect(staticRouteLabel('/custom')).toBe('/custom');

    const mem = new InMemoryPageVisitStatsStore();
    await mem.incrementVisit({
      routeKey: '/',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-27',
      delta: 0,
    });
    expect(await mem.getTotalViews()).toBe(0);
    await mem.incrementVisit({
      routeKey: '/',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-27',
      delta: 2,
    });
    await mem.recordCacheEvent({ dayUtc: '2026-11-27', outcome: 'hit' });
    await mem.recordCacheEvent({ dayUtc: '2026-11-20', outcome: 'miss' });
    expect(await mem.getCacheTotals({ sinceDayUtc: '2026-11-25' })).toEqual({
      hits: 1,
      misses: 0,
      not_modified: 0,
    });
    mem.clear();
    expect(await mem.getTotalViews()).toBe(0);
  });

  it('enforces archive_read, private-mode unauthenticated suppression, config endpoint, SPA beacon, and read_backup media access', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const clock = ports.clock;

    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Admin',
      role: 'admin',
      added_by: 'system:bootstrap',
      added_at: '2026-01-01T00:00:00.000Z',
      last_login_at: null,
    });
    const rawBackupToken = 'kinloom_read_backup_media_probe_token';
    const { sha256Hex } = await import('../crypto.js');
    await ports.repository.createAgentToken({
      token_id: 'tok_probe_read',
      label: 'Read Backup Probe',
      scope: 'read_backup',
      token_hash: await sha256Hex(rawBackupToken),
      created_by: 'admin@archive.example',
      created_at: '2026-01-01T00:00:00.000Z',
      revoked_at: null,
    });

    const deceased = createSyntheticHistoricalPerson({
      id: 'per_ada',
      slug: 'ada-alder',
      full_name: 'Ada Alder',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_priv',
      slug: 'living-private',
      full_name: 'Living Private',
    });
    const place: Place = {
      ...createSyntheticPlace(),
      id: 'plc_harbor',
      slug: 'harbor-town',
      name: 'Harbor Town',
      full_name: 'Harbor Town, Maine',
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@archive.example', author_name: 'Archive Admin', author_type: 'human' },
      nowIso: '2026-11-27T11:00:00.000Z',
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
          after_json: { ...deceased },
        },
        {
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living',
          has_primary_source: true,
          before_json: null,
          after_json: { ...living },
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
          after_json: { ...place },
        },
      ],
    });

    // Seed one media object to verify read_backup agent scope on GET /media/*
    const mediaBytes = new Uint8Array([1, 2, 3, 4]);
    await ports.mediaStore.put({
      key: 'media/sample.bin',
      body: mediaBytes.buffer,
      contentType: 'application/octet-stream',
      sha256: await sha256Hex('sample'),
    });

    let snapshotLoads = 0;
    const origLoadSnapshot = ports.repository.loadActiveSnapshot.bind(ports.repository);
    ports.repository.loadActiveSnapshot = async () => {
      snapshotLoads += 1;
      return origLoadSnapshot();
    };

    const store = new InMemoryPageVisitStatsStore();
    const visitPlugin = createPageVisitStatsPlugin({ store, clock, publicVisitBadges: true });
    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      ports: {
        ...ports,
        assetHandler: createHtmlAssetHandler(),
        plugins: [visitPlugin],
      },
      sessionSecret: SECRET,
    });

    // Unauthenticated HTML GET on private archive must NOT inflate visit counts (P1-5)
    expect((await server.fetch(new Request(`${ORIGIN}/person/ada-alder`))).status).toBe(200);
    expect(await store.getTotalViews()).toBe(0);

    // Unauthenticated observability endpoints return 401 on private archive (P1-4)
    expect((await server.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_CONFIG_ROUTE}`))).status).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=ada-alder`)
        )
      ).status
    ).toBe(401);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN },
            body: JSON.stringify({ path: '/person/ada-alder' }),
          })
        )
      ).status
    ).toBe(401);

    // read_backup agent token can access GET /media/* and GET /api/observability/config
    const mediaRes = await server.fetch(
      new Request(`${ORIGIN}/media/sample.bin`, {
        headers: { authorization: `Bearer ${rawBackupToken}` },
      })
    );
    expect(mediaRes.status).toBe(200);

    const cfgRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_CONFIG_ROUTE}`, {
        headers: { authorization: `Bearer ${rawBackupToken}` },
      })
    );
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.headers.get('cache-control')).toBe('private, no-cache');
    expect(PublicObservabilityConfigResponseSchema.parse(await cfgRes.json())).toEqual({
      enabled: true,
      public_badges_enabled: true,
      record_spa_beacons: true,
    });

    // Authenticated HTML GET on private archive records 1 visit
    const adminCookie = await createUserCookie(clock, 'admin', 'admin@archive.example');
    expect(
      (await server.fetch(new Request(`${ORIGIN}/person/ada-alder`, { headers: { cookie: adminCookie } })))
        .status
    ).toBe(200);
    expect(await store.getPageTotalViews('/person/ada-alder')).toBe(1);

    // SPA beacon records deceased person, place, and static route, while skipping living, /admin, bots, prefetch
    const sendBeacon = (path: string, extraHeaders?: Record<string, string>) =>
      server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ORIGIN,
            cookie: adminCookie,
            ...extraHeaders,
          },
          body: JSON.stringify({ path }),
        })
      );

    expect((await sendBeacon('/person/ada-alder')).status).toBe(204);
    expect((await sendBeacon('/place/harbor-town')).status).toBe(204);
    expect((await sendBeacon('/tree')).status).toBe(204);
    expect((await sendBeacon('/person/living-private')).status).toBe(204);
    expect((await sendBeacon('/admin')).status).toBe(204);
    expect((await sendBeacon('/person/ada-alder', { 'user-agent': 'Googlebot/2.1' })).status).toBe(204);
    expect((await sendBeacon('/person/ada-alder', { 'sec-purpose': 'prefetch' })).status).toBe(204);

    // Invalid beacon body returns 400; cross-origin cookie beacon returns 403 CSRF
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
            body: 'not-json',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: {
              'content-type': 'application/json',
              origin: 'https://evil.example',
              cookie: adminCookie,
            },
            body: JSON.stringify({ path: '/tree' }),
          })
        )
      ).status
    ).toBe(403);

    expect(await store.getPageTotalViews('/person/ada-alder')).toBe(2);
    expect(await store.getPageTotalViews('/place/harbor-town')).toBe(1);
    expect(await store.getPageTotalViews('/tree')).toBe(1);
    expect(await store.getPageTotalViews('/person/living-private')).toBe(0);

    // Badge read returns private, no-cache and exact count without full snapshot scan!
    const badgeRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=ada-alder`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(badgeRes.status).toBe(200);
    expect(badgeRes.headers.get('cache-control')).toBe('private, no-cache');
    expect(PublicPageVisitCountResponseSchema.parse(await badgeRes.json()).total_views).toBe(2);
    expect(snapshotLoads).toBe(0);

    // Extra subpaths return 404; schema-invalid beacon body returns 400
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_CONFIG_ROUTE}/extra`, {
            headers: { cookie: adminCookie },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}/extra`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
            body: JSON.stringify({ path: '/tree' }),
          })
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json', origin: ORIGIN, cookie: adminCookie },
            body: JSON.stringify({ path: '' }),
          })
        )
      ).status
    ).toBe(400);

    // Public narrative and living-linked narrative via beacon + public mode Cache-Control + catalog fallback
    const publicNarrative = createSyntheticNarrative({
      id: 'nar_public_beacon',
      slug: 'public-beacon-story',
      title: 'Public Beacon Story',
      person_ids: [deceased.id],
    });
    const livingNarrative = createSyntheticNarrative({
      id: 'nar_living_beacon',
      slug: 'living-beacon-story',
      title: 'Living Beacon Story',
      person_ids: [living.id],
    });
    const livingSubjectOnlyNarrative = createSyntheticNarrative({
      id: 'nar_living_subject_only',
      slug: 'living-subject-only-story',
      title: 'Living Subject Only Story',
      subject_person_id: living.id,
      person_ids: [],
    });
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'admin@archive.example', author_name: 'Archive Admin', author_type: 'human' },
      nowIso: '2026-11-27T11:30:00.000Z',
      operations: [
        {
          entity_type: 'narrative',
          entity_id: publicNarrative.id,
          slug: publicNarrative.slug ?? publicNarrative.id,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed public narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...publicNarrative },
        },
        {
          entity_type: 'narrative',
          entity_id: livingNarrative.id,
          slug: livingNarrative.slug ?? livingNarrative.id,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...livingNarrative },
        },
        {
          entity_type: 'narrative',
          entity_id: livingSubjectOnlyNarrative.id,
          slug: livingSubjectOnlyNarrative.slug ?? livingSubjectOnlyNarrative.id,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living subject-only narrative',
          has_primary_source: false,
          before_json: null,
          after_json: { ...livingSubjectOnlyNarrative },
        },
      ],
    });

    expect((await sendBeacon('/narrative/public-beacon-story')).status).toBe(204);
    expect((await sendBeacon('/narrative/living-beacon-story')).status).toBe(204);
    expect((await sendBeacon('/narrative/living-subject-only-story')).status).toBe(204);
    expect(await store.getPageTotalViews('/narrative/public-beacon-story')).toBe(1);
    expect(await store.getPageTotalViews('/narrative/living-beacon-story')).toBe(0);
    expect(await store.getPageTotalViews('/narrative/living-subject-only-story')).toBe(0);

    // Public mode serves GET /api/observability/config with Cache-Control: no-cache and handles repositories without getEntityBySlug
    const { getEntityBySlug: _omitGetEntityBySlug, ...fallbackRepo } = ports.repository;
    const publicStore = new InMemoryPageVisitStatsStore();
    const publicServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      ports: {
        ...ports,
        repository: fallbackRepo,
        assetHandler: createHtmlAssetHandler(),
        plugins: [
          createPageVisitStatsPlugin({
            store: publicStore,
            publicVisitBadges: true,
          }),
        ],
      },
      sessionSecret: SECRET,
    });

    const publicCfgRes = await publicServer.fetch(new Request(`${ORIGIN}${PAGE_VISIT_STATS_CONFIG_ROUTE}`));
    expect(publicCfgRes.status).toBe(200);
    expect(publicCfgRes.headers.get('cache-control')).toBe('no-cache');

    for (const fallbackPath of [
      '/person/ada-alder',
      '/place/harbor-town',
      '/narrative/public-beacon-story',
      '/narrative/living-subject-only-story',
      '/person/missing-person',
    ]) {
      const r = await publicServer.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
          method: 'POST',
          headers: { 'content-type': 'application/json', origin: ORIGIN },
          body: JSON.stringify({ path: fallbackPath }),
        })
      );
      expect(r.status).toBe(204);
    }
    expect(await publicStore.getPageTotalViews('/person/ada-alder')).toBe(1);
    expect(await publicStore.getPageTotalViews('/place/harbor-town')).toBe(1);
    expect(await publicStore.getPageTotalViews('/narrative/public-beacon-story')).toBe(1);
    expect(await publicStore.getPageTotalViews('/narrative/living-subject-only-story')).toBe(0);
  });

  it('never calls loadActiveSnapshot on GET /api/admin/observability/stats, skips getLivingPersonIds for route-only stats, enforces place privacy, and falls back cleanly', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const clock = ports.clock;

    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await createUserCookie(clock, 'admin', 'admin@archive.example');

    const deceased = createSyntheticHistoricalPerson({
      id: 'per_deceased_batch',
      slug: 'deceased-batch-alder',
      full_name: 'Deceased Batch Alder',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_living_batch',
      slug: 'living-batch-alder',
      full_name: 'Living Batch Alder',
    });
    const redactedNamePerson = createSyntheticHistoricalPerson({
      id: 'per_literal_living_name',
      slug: 'literal-living-name',
      full_name: 'Living',
    });
    const deletedPerson = createSyntheticHistoricalPerson({
      id: 'per_deleted_batch',
      slug: 'deleted-batch-alder',
      full_name: 'Deleted Batch Alder',
    });
    const place = createSyntheticPlace();
    const publicNarrative = createSyntheticNarrative({
      id: 'nar_public_batch',
      slug: 'public-batch-story',
      title: 'Public Batch Story',
      person_ids: [deceased.id],
    });
    const livingNarrative = createSyntheticNarrative({
      id: 'nar_living_batch',
      slug: 'living-batch-story',
      title: 'Living Batch Story',
      person_ids: [living.id],
    });
    const livingSubjectNarrative = createSyntheticNarrative({
      id: 'nar_living_subject_batch',
      slug: 'living-subject-batch-story',
      title: 'Living Subject Batch Story',
      subject_person_id: living.id,
      person_ids: [],
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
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
          after_json: { ...deceased },
        },
        {
          entity_type: 'person',
          entity_id: living.id,
          slug: living.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living',
          has_primary_source: true,
          before_json: null,
          after_json: { ...living },
        },
        {
          entity_type: 'person',
          entity_id: redactedNamePerson.id,
          slug: redactedNamePerson.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed literal Living name person',
          has_primary_source: true,
          before_json: null,
          after_json: { ...redactedNamePerson },
        },
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed deleted person',
          has_primary_source: true,
          before_json: null,
          after_json: { ...deletedPerson },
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
          after_json: { ...place },
        },
        {
          entity_type: 'narrative',
          entity_id: publicNarrative.id,
          slug: publicNarrative.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed public narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...publicNarrative },
        },
        {
          entity_type: 'narrative',
          entity_id: livingNarrative.id,
          slug: livingNarrative.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...livingNarrative },
        },
        {
          entity_type: 'narrative',
          entity_id: livingSubjectNarrative.id,
          slug: livingSubjectNarrative.slug,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Seed subject_person_id-only living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...livingSubjectNarrative },
        },
      ],
    });

    const deletedRow = await ports.repository.getEntity('person', deletedPerson.id);
    expect(deletedRow).not.toBeNull();
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'person',
          entity_id: deletedPerson.id,
          slug: deletedPerson.slug,
          action: 'delete',
          expected_parent_revision_id: deletedRow?.current_revision_id ?? null,
          summary: 'Soft-delete person',
          has_primary_source: true,
          before_json: { ...deletedPerson },
          after_json: null,
          soft_delete: true,
        },
      ],
    });

    const fetchAdminStats = async (repo: ArchiveRepository, statsStore: PageVisitStatsStore) => {
      const server = createKinloomServer({
        siteConfig,
        ports: {
          ...ports,
          repository: repo,
          assetHandler: createHtmlAssetHandler(),
          plugins: [createPageVisitStatsPlugin({ store: statsStore, clock })],
        },
        sessionSecret: SECRET,
      });
      const res = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=30d`, {
          headers: { cookie: adminCookie },
        })
      );
      expect(res.status).toBe(200);
      expect(res.headers.get('cache-control')).toBe('no-store');
      return AdminObservabilityStatsResponseSchema.parse(await res.json());
    };

    // 1. Empty store skips both getEntitiesBySlugsBatch and getLivingPersonIds, never calls loadActiveSnapshot.
    const emptyStore = new InMemoryPageVisitStatsStore();
    const loadActiveSnapshotFail = vi.fn(async () => {
      throw new Error('loadActiveSnapshot must not be called');
    });
    const getLivingSpy1 = vi.fn(() => ports.repository.getLivingPersonIds());
    const getBatchSpy1 = vi.fn(
      (keys: Parameters<NonNullable<ArchiveRepository['getEntitiesBySlugsBatch']>>[0]) =>
        ports.repository.getEntitiesBySlugsBatch!(keys)
    );
    const emptyStats = await fetchAdminStats(
      {
        ...ports.repository,
        loadActiveSnapshot: loadActiveSnapshotFail,
        getLivingPersonIds: getLivingSpy1,
        getEntitiesBySlugsBatch: getBatchSpy1,
      },
      emptyStore
    );
    expect(emptyStats.top_pages).toEqual([]);
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(getLivingSpy1).not.toHaveBeenCalled();
    expect(getBatchSpy1).not.toHaveBeenCalled();

    // 2a. Static routes only: skips getEntitiesBySlugsBatch, getLivingPersonIds, and loadActiveSnapshot.
    const routeOnlyStore = new InMemoryPageVisitStatsStore();
    await routeOnlyStore.incrementVisit({
      routeKey: '/',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-27',
      delta: 5,
    });
    const getLivingSpyRouteOnly = vi.fn(() => ports.repository.getLivingPersonIds());
    const getBatchSpyRouteOnly = vi.fn(
      (keys: Parameters<NonNullable<ArchiveRepository['getEntitiesBySlugsBatch']>>[0]) =>
        ports.repository.getEntitiesBySlugsBatch!(keys)
    );
    const routeOnlyStats = await fetchAdminStats(
      {
        ...ports.repository,
        loadActiveSnapshot: loadActiveSnapshotFail,
        getLivingPersonIds: getLivingSpyRouteOnly,
        getEntitiesBySlugsBatch: getBatchSpyRouteOnly,
      },
      routeOnlyStore
    );
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(getLivingSpyRouteOnly).not.toHaveBeenCalled();
    expect(getBatchSpyRouteOnly).not.toHaveBeenCalled();
    expect(routeOnlyStats.top_pages.map((p) => p.route_key)).toEqual(['/']);

    // 2b. Static routes and places only: calls getEntitiesBySlugsBatch and getLivingPersonIds for living-place filtering, never calls loadActiveSnapshot.
    const routePlaceStore = new InMemoryPageVisitStatsStore();
    await routePlaceStore.incrementVisit({
      routeKey: '/',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-27',
      delta: 5,
    });
    await routePlaceStore.incrementVisit({
      routeKey: `/place/${place.slug}`,
      entityKind: 'place',
      entitySlug: place.slug,
      dayUtc: '2026-11-27',
      delta: 3,
    });
    const getLivingSpy2 = vi.fn(() => ports.repository.getLivingPersonIds());
    const getBatchSpy2 = vi.fn(
      (keys: Parameters<NonNullable<ArchiveRepository['getEntitiesBySlugsBatch']>>[0]) =>
        ports.repository.getEntitiesBySlugsBatch!(keys)
    );
    const routePlaceStats = await fetchAdminStats(
      {
        ...ports.repository,
        loadActiveSnapshot: loadActiveSnapshotFail,
        getLivingPersonIds: getLivingSpy2,
        getEntitiesBySlugsBatch: getBatchSpy2,
      },
      routePlaceStore
    );
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(getLivingSpy2).toHaveBeenCalledTimes(1);
    expect(getBatchSpy2).toHaveBeenCalledTimes(1);
    expect(routePlaceStats.top_pages.map((p) => p.route_key)).toEqual(['/', `/place/${place.slug}`]);
    expect(routePlaceStats.top_by_kind.places.map((p) => p.entity_slug)).toEqual([place.slug]);

    // 3. Mixed entities (deceased, living, literal 'Living', deleted, missing, place, public/living narratives):
    //    Compare batch path, getEntityBySlug fallback path, and buildSafeEntityCatalog fallback path for byte-identical payloads.
    const mixedStore = new InMemoryPageVisitStatsStore();
    await mixedStore.incrementVisit({
      routeKey: '/',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-27',
      delta: 20,
    });
    await mixedStore.incrementVisit({
      routeKey: `/person/${deceased.slug}`,
      entityKind: 'person',
      entitySlug: deceased.slug,
      dayUtc: '2026-11-27',
      delta: 15,
    });
    await mixedStore.incrementVisit({
      routeKey: `/person/${living.slug}`,
      entityKind: 'person',
      entitySlug: living.slug,
      dayUtc: '2026-11-27',
      delta: 14,
    });
    await mixedStore.incrementVisit({
      routeKey: `/person/${redactedNamePerson.slug}`,
      entityKind: 'person',
      entitySlug: redactedNamePerson.slug,
      dayUtc: '2026-11-27',
      delta: 13,
    });
    await mixedStore.incrementVisit({
      routeKey: `/person/${deletedPerson.slug}`,
      entityKind: 'person',
      entitySlug: deletedPerson.slug,
      dayUtc: '2026-11-27',
      delta: 12,
    });
    await mixedStore.incrementVisit({
      routeKey: '/person/missing-slug',
      entityKind: 'person',
      entitySlug: 'missing-slug',
      dayUtc: '2026-11-27',
      delta: 11,
    });
    await mixedStore.incrementVisit({
      routeKey: `/place/${place.id}`,
      entityKind: 'place',
      entitySlug: place.id,
      dayUtc: '2026-11-27',
      delta: 10,
    });
    await mixedStore.incrementVisit({
      routeKey: `/narrative/${publicNarrative.slug}`,
      entityKind: 'narrative',
      entitySlug: publicNarrative.slug ?? null,
      dayUtc: '2026-11-27',
      delta: 9,
    });
    await mixedStore.incrementVisit({
      routeKey: `/narrative/${livingNarrative.slug}`,
      entityKind: 'narrative',
      entitySlug: livingNarrative.slug ?? null,
      dayUtc: '2026-11-27',
      delta: 8,
    });
    await mixedStore.incrementVisit({
      routeKey: `/narrative/${livingSubjectNarrative.slug}`,
      entityKind: 'narrative',
      entitySlug: livingSubjectNarrative.slug ?? null,
      dayUtc: '2026-11-27',
      delta: 7,
    });

    // 3a. Batch path (primary): never calls loadActiveSnapshot
    const batchPayload = await fetchAdminStats(
      {
        ...ports.repository,
        loadActiveSnapshot: loadActiveSnapshotFail,
      },
      mixedStore
    );
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(batchPayload.top_by_kind.people.map((p) => p.entity_slug)).toEqual([deceased.slug]);
    expect(batchPayload.top_by_kind.places.map((p) => p.entity_slug)).toEqual([place.slug]);
    expect(batchPayload.top_by_kind.narratives.map((p) => p.entity_slug)).toEqual([publicNarrative.slug]);

    // 3b. Single-slug fallback path (no getEntitiesBySlugsBatch, has getEntityBySlug): never calls loadActiveSnapshot
    const { getEntitiesBySlugsBatch: _omitBatch, ...repoWithoutBatch } = ports.repository;
    const singleSlugSpy = vi.fn((type: 'person' | 'place' | 'narrative', slug: string) =>
      ports.repository.getEntityBySlug!(type, slug)
    );
    const singleSlugPayload = await fetchAdminStats(
      {
        ...repoWithoutBatch,
        getEntityBySlug: singleSlugSpy,
        loadActiveSnapshot: loadActiveSnapshotFail,
      },
      mixedStore
    );
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(singleSlugSpy).toHaveBeenCalled();
    expect(singleSlugPayload).toEqual(batchPayload);

    // 3b-ii. Single-slug fallback with route/place checks getLivingPersonIds for place privacy and never calls loadActiveSnapshot
    const getLivingSpySinglePlace = vi.fn(() => ports.repository.getLivingPersonIds());
    const singlePlacePayload = await fetchAdminStats(
      {
        ...repoWithoutBatch,
        getLivingPersonIds: getLivingSpySinglePlace,
        loadActiveSnapshot: loadActiveSnapshotFail,
      },
      routePlaceStore
    );
    expect(loadActiveSnapshotFail).not.toHaveBeenCalled();
    expect(getLivingSpySinglePlace).toHaveBeenCalledTimes(1);
    expect(singlePlacePayload).toEqual(routePlaceStats);

    // 3c. Legacy snapshot fallback path (neither getEntitiesBySlugsBatch nor getEntityBySlug): calls loadActiveSnapshot
    const { getEntityBySlug: _omitSingle, ...legacyRepo } = repoWithoutBatch;
    const loadSnapshotSpy = vi.fn(() => ports.repository.loadActiveSnapshot());
    const legacyPayload = await fetchAdminStats(
      {
        ...legacyRepo,
        loadActiveSnapshot: loadSnapshotSpy,
      },
      mixedStore
    );
    expect(loadSnapshotSpy).toHaveBeenCalledTimes(1);
    expect(legacyPayload).toEqual(batchPayload);
  });

  it('excludes living-only and living-named places across public count, beacon, onResponse, and admin stats while preserving historical, shared, standalone, and deceased-referenced ancestor places', async () => {
    const siteConfig = createSyntheticSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig, { initialIso: '2026-11-27T12:00:00.000Z' });
    const clock = ports.clock;

    await ports.repository.upsertUser({
      email: 'admin@archive.example',
      display_name: 'Archive Steward',
      role: 'admin',
      added_by: 'bootstrap',
      added_at: clock.nowIso(),
      last_login_at: null,
    });
    const adminCookie = await createUserCookie(clock, 'admin', 'admin@archive.example');

    const deceased = createSyntheticHistoricalPerson({
      id: 'per_sidney',
      slug: 'sidney-jones',
      full_name: 'Sidney Jones',
      given_name: 'Sidney',
      surname: 'Jones',
    });
    const living = createSyntheticLivingPerson({
      id: 'per_alex',
      slug: 'alex-garcia',
      full_name: 'Alex Garcia',
      given_name: 'Alex',
      surname: 'Garcia',
    });

    const ancestorRegion: Place = {
      id: 'plc_oregon',
      slug: 'oregon-usa',
      name: 'Oregon',
      full_name: 'Oregon, USA',
      place_type: 'state',
      lat: 44.0,
      lng: -120.5,
      parent_id: null,
    };
    const livingOnlyHome: Place = {
      id: 'plc_living_home',
      slug: 'living-home-address',
      name: 'Cedar Lane Residence',
      full_name: 'Cedar Lane Residence, Oregon, USA',
      place_type: 'town',
      lat: 45.5,
      lng: -122.6,
      parent_id: ancestorRegion.id,
    };
    const livingOnlyCounty: Place = {
      id: 'plc_living_county',
      slug: 'living-only-county',
      name: 'Private County',
      full_name: 'Private County, USA',
      place_type: 'county',
      lat: 45.4,
      lng: -122.5,
      parent_id: null,
    };
    const livingOnlyChild: Place = {
      id: 'plc_living_child',
      slug: 'living-only-child-spot',
      name: 'Private Neighborhood',
      full_name: 'Private Neighborhood, Private County, USA',
      place_type: 'town',
      lat: 45.41,
      lng: -122.51,
      parent_id: livingOnlyCounty.id,
    };
    const livingNamedPlace: Place = {
      id: 'plc_living_named',
      slug: 'alex-garcia-house',
      name: "Alex Garcia's House",
      full_name: 'Alex Garcia House, Oregon, USA',
      place_type: 'town',
      lat: 45.52,
      lng: -122.67,
      parent_id: null,
    };
    const livingNarrativePlace: Place = {
      id: 'plc_living_narrative_spot',
      slug: 'living-narrative-spot',
      name: 'Maple Street Studio',
      full_name: 'Maple Street Studio, USA',
      place_type: 'town',
      lat: 45.53,
      lng: -122.68,
      parent_id: null,
    };
    const historicalPlace: Place = {
      id: 'plc_historical_town',
      slug: 'historical-town',
      name: 'Historical Town',
      full_name: 'Historical Town, Oregon, USA',
      place_type: 'town',
      lat: 44.9,
      lng: -123.0,
      parent_id: ancestorRegion.id,
    };
    const sharedPlace: Place = {
      id: 'plc_shared_town',
      slug: 'shared-town',
      name: 'Shared Town',
      full_name: 'Shared Town, USA',
      place_type: 'town',
      lat: 43.1,
      lng: -121.2,
      parent_id: null,
    };
    const standalonePlace: Place = {
      id: 'plc_standalone_valley',
      slug: 'standalone-valley',
      name: 'Standalone Valley',
      full_name: 'Standalone Valley, USA',
      place_type: 'town',
      lat: 42.5,
      lng: -120.1,
      parent_id: null,
    };

    const deceasedEvent: RawEvent = {
      id: 'evt_sidney_birth',
      title: 'Birth of Sidney Jones',
      scope: 'family',
      event_kind: 'point_event',
      edtf_date: '1855',
      place_id: historicalPlace.id,
      summary: '',
      participants: [{ person_id: deceased.id, role: 'primary' }],
      sources: [],
    };
    const deceasedSharedEvent: RawEvent = {
      id: 'evt_sidney_shared',
      title: 'Sidney Residence in Shared Town',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1880',
      place_id: sharedPlace.id,
      summary: '',
      participants: [{ person_id: deceased.id, role: 'primary' }],
      sources: [],
    };
    const livingHomeEvent: RawEvent = {
      id: 'evt_alex_home',
      title: 'Alex Residence at Cedar Lane',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '2020',
      place_id: livingOnlyHome.id,
      summary: '',
      participants: [{ person_id: living.id, role: 'primary' }],
      sources: [],
    };
    const livingChildEvent: RawEvent = {
      id: 'evt_alex_child_spot',
      title: 'Alex Residence in Private Neighborhood',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '2021',
      place_id: livingOnlyChild.id,
      summary: '',
      participants: [{ person_id: living.id, role: 'primary' }],
      sources: [],
    };
    const livingSharedEvent: RawEvent = {
      id: 'evt_alex_shared',
      title: 'Alex Residence in Shared Town',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '2022',
      place_id: sharedPlace.id,
      summary: '',
      participants: [{ person_id: living.id, role: 'primary' }],
      sources: [],
    };
    const livingNarrative = createSyntheticNarrative({
      id: 'nar_alex_story',
      slug: 'alex-story',
      title: 'Studio Notes',
      subject_person_id: living.id,
      person_ids: [living.id],
      place_ids: [livingNarrativePlace.id],
    });

    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
      operations: [
        ...[deceased, living].map((person) => ({
          entity_type: 'person' as const,
          entity_id: person.id,
          slug: person.slug,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: `Seed ${person.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: { ...person },
        })),
        ...[
          ancestorRegion,
          livingOnlyHome,
          livingOnlyCounty,
          livingOnlyChild,
          livingNamedPlace,
          livingNarrativePlace,
          historicalPlace,
          sharedPlace,
          standalonePlace,
        ].map((place) => ({
          entity_type: 'place' as const,
          entity_id: place.id,
          slug: place.slug,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: `Seed ${place.id}`,
          has_primary_source: true,
          before_json: null,
          after_json: { ...place },
        })),
        ...[deceasedEvent, deceasedSharedEvent, livingHomeEvent, livingChildEvent, livingSharedEvent].map(
          (ev) => ({
            entity_type: 'event' as const,
            entity_id: ev.id,
            slug: ev.id,
            action: 'create' as const,
            expected_parent_revision_id: null,
            summary: `Seed ${ev.id}`,
            has_primary_source: true,
            before_json: null,
            after_json: { ...ev },
          })
        ),
        {
          entity_type: 'narrative' as const,
          entity_id: livingNarrative.id,
          slug: livingNarrative.slug,
          action: 'create' as const,
          expected_parent_revision_id: null,
          summary: 'Seed living narrative',
          has_primary_source: true,
          before_json: null,
          after_json: { ...livingNarrative },
        },
      ],
    });

    const store = new InMemoryPageVisitStatsStore();
    const loadByTypesSpy = vi.spyOn(ports.repository, 'loadActiveEntitiesByTypes');
    const server = createKinloomServer({
      siteConfig,
      mode: 'public',
      ports: {
        ...ports,
        assetHandler: createHtmlAssetHandler(),
        plugins: [createPageVisitStatsPlugin({ store, clock, publicVisitBadges: true })],
      },
      sessionSecret: SECRET,
    });

    // 1. Beacon POSTs for living-only and living-named places must not persist any views.
    for (const blockedPath of [
      `/place/${livingOnlyHome.slug}`,
      `/place/${livingOnlyHome.id}`,
      `/place/${livingOnlyCounty.slug}`,
      `/place/${livingOnlyChild.slug}`,
      `/place/${livingNamedPlace.slug}`,
      `/place/${livingNamedPlace.id}`,
      `/place/${livingNarrativePlace.slug}`,
    ]) {
      const beaconRes = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ORIGIN,
            'user-agent': 'Mozilla/5.0',
          },
          body: JSON.stringify({ path: blockedPath }),
        })
      );
      expect(beaconRes.status).toBe(204);
    }

    // 2. Direct HTML GET (onResponse) for living-only and living-named places must not persist any views.
    for (const blockedPath of [`/place/${livingOnlyHome.slug}`, `/place/${livingNamedPlace.slug}`]) {
      const pageRes = await server.fetch(
        new Request(`${ORIGIN}${blockedPath}`, {
          headers: { 'user-agent': 'Mozilla/5.0' },
        })
      );
      expect(pageRes.status).toBe(200);
    }

    expect(await store.getTotalViews()).toBe(0);
    // Revision-keyed cache ensures loadActiveEntitiesByTypes was only called once for all lookups at this head revision.
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // 3. GET /api/observability/page-visits must return 404 for living-only (by slug and ID) and living-named places.
    for (const blockedSlug of [
      livingOnlyHome.slug,
      livingOnlyHome.id,
      livingOnlyCounty.slug,
      livingOnlyChild.slug,
      livingNamedPlace.slug,
      livingNamedPlace.id,
      livingNarrativePlace.slug,
    ]) {
      const countRes = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=${blockedSlug}`)
      );
      expect(countRes.status).toBe(404);
    }

    // 4. Historical, shared, standalone, and deceased-referenced ancestor places continue to track and return 200.
    for (const allowedPlace of [historicalPlace, sharedPlace, standalonePlace, ancestorRegion]) {
      const beaconRes = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            origin: ORIGIN,
            'user-agent': 'Mozilla/5.0',
          },
          body: JSON.stringify({ path: `/place/${allowedPlace.slug}` }),
        })
      );
      expect(beaconRes.status).toBe(204);

      const countRes = await server.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=${allowedPlace.slug}`)
      );
      expect(countRes.status).toBe(200);
      const countPayload = PublicPageVisitCountResponseSchema.parse(await countRes.json());
      expect(countPayload).toEqual({
        route_key: `/place/${allowedPlace.slug}`,
        entity_kind: 'place',
        entity_slug: allowedPlace.slug,
        total_views: 1,
      });
    }
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // 5. Even if views were pre-seeded directly in the store for blocked places, GET /api/admin/observability/stats
    //    must exclude them across batch, single-slug, and legacy snapshot paths.
    const adminStore = new InMemoryPageVisitStatsStore();
    for (const place of [
      livingOnlyHome,
      livingOnlyCounty,
      livingOnlyChild,
      livingNamedPlace,
      livingNarrativePlace,
      historicalPlace,
      sharedPlace,
      standalonePlace,
      ancestorRegion,
    ]) {
      await adminStore.incrementVisit({
        routeKey: `/place/${place.slug}`,
        entityKind: 'place',
        entitySlug: place.slug,
        dayUtc: '2026-11-27',
        delta: 5,
      });
    }

    const fetchAdminPlaces = async (repo: ArchiveRepository) => {
      const adminServer = createKinloomServer({
        siteConfig,
        mode: 'public',
        ports: {
          ...ports,
          repository: repo,
          assetHandler: createHtmlAssetHandler(),
          plugins: [createPageVisitStatsPlugin({ store: adminStore, clock, publicVisitBadges: true })],
        },
        sessionSecret: SECRET,
      });
      const res = await adminServer.fetch(
        new Request(`${ORIGIN}${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=30d`, {
          headers: { cookie: adminCookie },
        })
      );
      expect(res.status).toBe(200);
      const parsed = AdminObservabilityStatsResponseSchema.parse(await res.json());
      return parsed.top_by_kind.places.map((p) => p.entity_slug).sort();
    };

    const expectedAllowedSlugs = [
      ancestorRegion.slug,
      historicalPlace.slug,
      sharedPlace.slug,
      standalonePlace.slug,
    ].sort();

    // Batch path reuses the revision-keyed cache populated above
    expect(await fetchAdminPlaces(ports.repository)).toEqual(expectedAllowedSlugs);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);

    // Single-slug fallback path (fresh wrapper object, own WeakMap slot)
    const { getEntitiesBySlugsBatch: _omitBatch, ...repoNoBatch } = ports.repository;
    expect(await fetchAdminPlaces(repoNoBatch)).toEqual(expectedAllowedSlugs);

    // Legacy snapshot fallback path
    const { getEntityBySlug: _omitSingle, ...repoLegacy } = repoNoBatch;
    expect(await fetchAdminPlaces(repoLegacy)).toEqual(expectedAllowedSlugs);

    // 6. Cache invalidation on head_revision_id change: once a deceased person's event references
    //    livingOnlyHome, it becomes a shared place and is allowed after the revision increments.
    loadByTypesSpy.mockClear();
    const newDeceasedEvent: RawEvent = {
      id: 'evt_sidney_later_visit',
      title: 'Sidney Later Visit',
      scope: 'family',
      event_kind: 'residence_anchor',
      edtf_date: '1890',
      place_id: livingOnlyHome.id,
      summary: '',
      participants: [{ person_id: deceased.id, role: 'primary' }],
      sources: [],
    };
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'system:seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: clock.nowIso(),
      operations: [
        {
          entity_type: 'event',
          entity_id: newDeceasedEvent.id,
          slug: newDeceasedEvent.id,
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Link deceased event to previously living-only place',
          has_primary_source: true,
          before_json: null,
          after_json: { ...newDeceasedEvent },
        },
      ],
    });

    const nowAllowedRes = await server.fetch(
      new Request(`${ORIGIN}${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=${livingOnlyHome.slug}`)
    );
    expect(nowAllowedRes.status).toBe(200);
    expect(loadByTypesSpy).toHaveBeenCalledTimes(1);
  });
});

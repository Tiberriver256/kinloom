import {
  type AtomicMutationOp,
  type KinloomSiteConfig,
  parseKinloomConfig,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { FixedClock } from '../adapters/systemClock.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import {
  createPageVisitStatsPlugin,
  InMemoryPageVisitStatsStore,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_BEACON_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PLUGIN_ID,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
} from './pageVisitStats.js';

const SESSION_SECRET = 'test-page-visit-stats-branch-secret-32-chars!!';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: { title: 'Visit Stats Archive', familyName: 'Alder', gedcomSourceName: 'PVS_BRANCH' },
  });
}

async function seedArchive(ports: ReturnType<typeof createInMemoryServerPorts>): Promise<string> {
  await ports.repository.upsertUser({
    email: 'admin@archive.example',
    display_name: 'Admin',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-11-27T10:00:00.000Z',
    last_login_at: '2026-11-27T10:00:00.000Z',
  });

  const ops: AtomicMutationOp[] = [
    {
      entity_type: 'person',
      entity_id: 'p-dec',
      slug: 'thomas-alder',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed deceased',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-dec',
        slug: 'thomas-alder',
        full_name: 'Thomas Alder',
        given_name: 'Thomas',
        surname: 'Alder',
        alt_names: [],
        sex: 'M',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1840',
        death_edtf: '1910',
        portrait_url: null,
      }),
    },
    {
      entity_type: 'person',
      entity_id: 'p-liv',
      slug: 'morgan-living',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed living',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-liv',
        slug: 'morgan-living',
        full_name: 'Morgan Living',
        given_name: 'Morgan',
        surname: 'Living',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'direct',
        birth_edtf: '1995',
        death_edtf: '',
        portrait_url: null,
      }),
    },
    {
      entity_type: 'place',
      entity_id: 'pl-1',
      slug: 'springfield-il',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed place',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'pl-1',
        slug: 'springfield-il',
        name: 'Springfield',
        full_name: 'Springfield, Illinois',
        place_type: 'town',
        parent_id: null,
        lat: 39.78,
        lng: -89.65,
      }),
    },
    {
      entity_type: 'narrative',
      entity_id: 'nar-pub',
      slug: 'mill-story',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed public narrative',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'nar-pub',
        slug: 'mill-story',
        kind: 'biography',
        title: 'The Mill Story',
        summary: 'Summary',
        body_md: 'Body',
        person_ids: ['p-dec'],
        place_ids: ['pl-1'],
        event_ids: [],
        source_ids: [],
      }),
    },
    {
      entity_type: 'narrative',
      entity_id: 'nar-priv',
      slug: 'living-story',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed living narrative',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'nar-priv',
        slug: 'living-story',
        kind: 'biography',
        title: 'Living Relative Story',
        summary: 'Summary',
        body_md: 'Body',
        person_ids: ['p-liv'],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      }),
    },
  ];

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
    nowIso: '2026-11-27T12:00:00.000Z',
    operations: ops,
  });

  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: { kind: 'user', email: 'admin@archive.example', display_name: 'Admin', role: 'admin' },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('pageVisitStats plugin edge cases, validation, privacy, and onResponse isolation', () => {
  it('handles disabled plugin, subpath 404s, beacon filtering, public counts, and admin windows', async () => {
    const disabled = createPageVisitStatsPlugin({ enabled: false });
    expect(disabled.status).toBe('disabled');
    expect(disabled.getStatus?.()).toEqual({ status: 'disabled', detail: 'Disabled via plugin options' });

    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedArchive(ports);
    const store = new InMemoryPageVisitStatsStore();

    const plugin = createPageVisitStatsPlugin({
      store,
      publicVisitBadges: false,
      defaultWindow: '30d',
      topPagesLimit: 10,
      topByKindLimit: 5,
      publicEndpointMinRole: 'public',
    });

    const server = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    const authHeaders = {
      cookie: adminCookie,
      origin: 'https://archive.example',
      'content-type': 'application/json',
    };

    // Subpath 404 checks
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_ADMIN_ROUTE}/extra`, {
            headers: { cookie: adminCookie },
          })
        )
      ).status
    ).toBe(404);
    expect(
      (await server.fetch(new Request(`https://archive.example${PAGE_VISIT_STATS_CONFIG_ROUTE}/extra`)))
        .status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}/extra`, {
            method: 'POST',
            body: '{}',
          })
        )
      ).status
    ).toBe(404);
    expect(
      (await server.fetch(new Request(`https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}/extra`)))
        .status
    ).toBe(404);

    // Public counts disabled -> 404
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=thomas-alder`
          )
        )
      ).status
    ).toBe(404);

    // Enable public badges via admin plugin settings
    const enableRes = await server.fetch(
      new Request(`https://archive.example/api/admin/plugin-settings/${PAGE_VISIT_STATS_PLUGIN_ID}`, {
        method: 'PUT',
        headers: authHeaders,
        body: JSON.stringify({ values: { show_public_visit_badges: true, default_window: '7d' } }),
      })
    );
    expect(enableRes.status).toBe(200);
    expect(plugin.getStatus?.()).toMatchObject({ detail: 'aggregate-counts, public-badges' });

    // Config endpoint reflects enabled badges
    const cfgRes = await server.fetch(new Request(`https://archive.example${PAGE_VISIT_STATS_CONFIG_ROUTE}`));
    expect(cfgRes.status).toBe(200);
    expect(await cfgRes.json()).toMatchObject({ public_badges_enabled: true });

    // Beacon edge cases: bot, prefetch, bad JSON, bad schema, ignored route, valid routes & entities, living entity
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'user-agent': 'Googlebot/2.1', 'content-type': 'application/json' },
            body: JSON.stringify({ path: '/person/thomas-alder' }),
          })
        )
      ).status
    ).toBe(204);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { purpose: 'prefetch', 'content-type': 'application/json' },
            body: JSON.stringify({ path: '/person/thomas-alder' }),
          })
        )
      ).status
    ).toBe(204);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: '{bad',
          })
        )
      ).status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ path: '' }),
          })
        )
      ).status
    ).toBe(400);

    for (const p of [
      '/api/health',
      '/',
      '/person/thomas-alder',
      '/person/morgan-living',
      '/place/springfield-il',
      '/narrative/mill-story',
      '/narrative/living-story',
    ]) {
      expect(
        (
          await server.fetch(
            new Request(`https://archive.example${PAGE_VISIT_STATS_BEACON_ROUTE}`, {
              method: 'POST',
              headers: { 'content-type': 'application/json', 'user-agent': 'Mozilla/5.0' },
              body: JSON.stringify({ path: p }),
            })
          )
        ).status
      ).toBe(204);
    }

    // Public count endpoint: missing params -> 400; living/unknown -> 404; valid path/kind -> 200
    expect(
      (await server.fetch(new Request(`https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}`)))
        .status
    ).toBe(400);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=morgan-living`
          )
        )
      ).status
    ).toBe(404);
    expect(
      (
        await server.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=living-story`
          )
        )
      ).status
    ).toBe(404);

    const placeCountRes = await server.fetch(
      new Request(`https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?path=/place/springfield-il`)
    );
    expect(placeCountRes.status).toBe(200);
    expect(await placeCountRes.json()).toMatchObject({ entity_kind: 'place', total_views: 1 });

    const narCountRes = await server.fetch(
      new Request(
        `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=mill-story`
      )
    );
    expect(narCountRes.status).toBe(200);
    expect(await narCountRes.json()).toMatchObject({ entity_kind: 'narrative', total_views: 1 });

    // Admin stats: invalid window -> 400; valid window=all -> 200 with people, places, narratives, routes
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=99d`, {
            headers: { cookie: adminCookie },
          })
        )
      ).status
    ).toBe(400);
    const statsRes = await server.fetch(
      new Request(`https://archive.example${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=all`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as {
      top_by_kind: { people: unknown[]; places: unknown[]; narratives: unknown[] };
    };
    expect(stats.top_by_kind.people).toHaveLength(1);
    expect(stats.top_by_kind.places).toHaveLength(1);
    expect(stats.top_by_kind.narratives).toHaveLength(1);

    // onResponse hook: waitUntil, cache hit, and error isolation when store throws & reportPluginError throws
    const failingStore = new InMemoryPageVisitStatsStore();
    vi.spyOn(failingStore, 'incrementVisit').mockRejectedValue(new Error('db write fail'));
    const errPlugin = createPageVisitStatsPlugin({ store: failingStore });
    const waitPromises: Promise<unknown>[] = [];
    await errPlugin.onResponse?.({
      mode: 'public',
      status: 200,
      durationMs: 1,
      errorCode: null,
      principal: { kind: 'anonymous' },
      ports,
      response: new Response('<html>ok</html>', { headers: { 'content-type': 'text/html' } }),
      telemetry: { request: new Request('https://archive.example/'), cacheStatus: 'hit' } as never,
      waitUntil: (p) => {
        waitPromises.push(p);
      },
      reportPluginError: () => {
        throw new Error('reporter fail');
      },
    });
    await Promise.all(waitPromises);
    expect(waitPromises).toHaveLength(1);
  });

  it('covers fallback catalog resolution, deleted/empty-title entities, top-row misses, and custom store branches', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedArchive(ports);

    // Seed entities with empty/whitespace titles and a deleted entity
    await ports.repository.commitAtomicMutations({
      batch_id: null,
      author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
      nowIso: '2026-11-27T13:00:00.000Z',
      operations: [
        {
          entity_type: 'person',
          entity_id: 'p-blank',
          slug: 'blank-person',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Blank name person',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'p-blank',
            slug: 'blank-person',
            full_name: '   ',
            given_name: '',
            surname: '',
            alt_names: [],
            sex: 'U',
            is_living: false,
            lineage_group: 'direct',
            birth_edtf: '1850',
            death_edtf: '1920',
            portrait_url: null,
          }),
        },
        {
          entity_type: 'place',
          entity_id: 'pl-blank',
          slug: 'blank-place',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Blank name place',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'pl-blank',
            slug: 'blank-place',
            name: '  ',
            full_name: '  ',
            place_type: 'town',
            parent_id: null,
            lat: 0,
            lng: 0,
          }),
        },
        {
          entity_type: 'narrative',
          entity_id: 'nar-blank',
          slug: 'nar-blank',
          action: 'create',
          expected_parent_revision_id: null,
          summary: 'Blank title narrative',
          has_primary_source: true,
          before_json: null,
          after_json: toEntityPayload({
            id: 'nar-blank',
            slug: 'nar-blank',
            kind: 'biography',
            title: '   ',
            summary: '',
            body_md: 'Body',
            person_ids: [],
            place_ids: [],
            event_ids: [],
            source_ids: [],
          }),
        },
      ],
    });

    // Custom store without adapterKind and without getCacheTotals
    const innerStore = new InMemoryPageVisitStatsStore();
    await innerStore.incrementVisit({
      routeKey: '/person/thomas-alder',
      entityKind: 'person',
      entitySlug: null,
      dayUtc: '2026-11-27',
    });
    await innerStore.incrementVisit({
      routeKey: '/person/blank-person',
      entityKind: 'person',
      entitySlug: 'blank-person',
      dayUtc: '2026-11-27',
    });
    await innerStore.incrementVisit({
      routeKey: '/place/missing-place',
      entityKind: 'place',
      entitySlug: 'missing-place',
      dayUtc: '2026-11-27',
    });
    await innerStore.incrementVisit({
      routeKey: '/narrative/missing-nar',
      entityKind: 'narrative',
      entitySlug: 'missing-nar',
      dayUtc: '2026-11-27',
    });
    await innerStore.incrementVisit({
      routeKey: '/',
      entityKind: 'person',
      entitySlug: null,
      dayUtc: '2026-11-27',
    });

    const customStore = {
      incrementVisit: innerStore.incrementVisit.bind(innerStore),
      getTotalViews: innerStore.getTotalViews.bind(innerStore),
      getDailySeries: innerStore.getDailySeries.bind(innerStore),
      getTopPages: innerStore.getTopPages.bind(innerStore),
      getPageTotalViews: innerStore.getPageTotalViews.bind(innerStore),
    };

    // Repository wrapper that omits getEntityBySlug and injects a deleted row & negative head_revision_id
    const baseSnapshot = await ports.repository.loadActiveSnapshot();
    const repoWithoutSlugLookup = Object.assign(
      Object.create(Object.getPrototypeOf(ports.repository) as object),
      ports.repository,
      {
        getEntityBySlug: undefined,
        loadActiveSnapshot: async () => ({
          ...baseSnapshot,
          head_revision_id: -5,
          entities: [
            ...baseSnapshot.entities,
            {
              ...baseSnapshot.entities[0]!,
              entity_id: 'deleted-row',
              deleted_at: '2026-11-27T12:00:00.000Z',
            },
          ],
        }),
      }
    );

    const plugin = createPageVisitStatsPlugin({
      store: customStore,
      publicVisitBadges: true,
      defaultWindow: '30d',
      topPagesLimit: 1,
      topByKindLimit: 1,
      publicEndpointMinRole: 'public',
    });

    // getStatus when publicVisitBadges is initially false on a separate instance
    const quietPlugin = createPageVisitStatsPlugin({ publicVisitBadges: false });
    expect(quietPlugin.getStatus?.()).toEqual({ status: 'active', detail: 'aggregate-counts' });
    expect(
      quietPlugin.getReadonlySettings?.({
        ports: { ...ports, pageVisitStatsStore: customStore } as never,
        siteConfig,
        mode: 'private',
        configuredSecrets: {},
        values: {},
      })
    ).toEqual({
      tracking_status: 'active',
      storage_adapter: 'custom',
      public_badges_status: 'disabled',
    });

    // Server using repoWithoutSlugLookup and no clock on ports (covers readNowIso fallback)
    const serverNoSlug = createKinloomServer({
      siteConfig,
      ports: { ...ports, repository: repoWithoutSlugLookup as never, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });

    // Fallback catalog path in resolveSafeSingleEntity for person/place/narrative (found and missing)
    expect(
      (
        await serverNoSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=blank-person`
          )
        )
      ).status
    ).toBe(200);
    expect(
      (
        await serverNoSlug.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=nobody`)
        )
      ).status
    ).toBe(404);
    expect(
      (
        await serverNoSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=blank-place`
          )
        )
      ).status
    ).toBe(200);
    expect(
      (
        await serverNoSlug.fetch(
          new Request(`https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=nowhere`)
        )
      ).status
    ).toBe(404);
    expect(
      (
        await serverNoSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=nar-blank`
          )
        )
      ).status
    ).toBe(200);
    expect(
      (
        await serverNoSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=none`
          )
        )
      ).status
    ).toBe(404);

    // Admin stats with topPagesLimit=1 triggers break in mapSafeList, missing place/narrative rows, and null entity_slug fallback
    const statsRes = await serverNoSlug.fetch(
      new Request(`https://archive.example${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=all`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statsRes.status).toBe(200);
    const statsBody = (await statsRes.json()) as {
      bundle_revision: number;
      top_pages: unknown[];
      top_by_kind: { people: unknown[]; places: unknown[]; narratives: unknown[] };
    };
    expect(statsBody.bundle_revision).toBe(0);
    expect(statsBody.top_pages).toHaveLength(1);
    expect(statsBody.top_by_kind.people).toHaveLength(1);
    expect(statsBody.top_by_kind.places).toHaveLength(0);
    expect(statsBody.top_by_kind.narratives).toHaveLength(0);

    // Also hit blank-title fallbacks through getEntityBySlug directly
    const serverWithSlug = createKinloomServer({
      siteConfig,
      ports: { ...ports, plugins: [plugin] },
      sessionSecret: SESSION_SECRET,
    });
    expect(
      (
        await serverWithSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=blank-person`
          )
        )
      ).status
    ).toBe(200);
    expect(
      (
        await serverWithSlug.fetch(
          new Request(
            `https://archive.example${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=blank-place`
          )
        )
      ).status
    ).toBe(200);

    // onResponse without repository or clock on ports for an entity route
    await plugin.onResponse?.({
      mode: 'public',
      status: 200,
      durationMs: 1,
      errorCode: null,
      principal: { kind: 'anonymous' },
      ports: undefined,
      response: new Response('<html>ok</html>', { headers: { 'content-type': 'text/html' } }),
      telemetry: {
        request: new Request('https://archive.example/person/thomas-alder'),
        cacheStatus: 'none',
      } as never,
    });
  });
});

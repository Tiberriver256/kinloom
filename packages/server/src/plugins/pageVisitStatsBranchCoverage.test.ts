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
});

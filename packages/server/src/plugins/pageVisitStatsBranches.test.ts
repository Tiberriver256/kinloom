import {
  type ArchiveRepository,
  type AtomicMutationOp,
  asRevisionId,
  entitySlugLookupCompositeKey,
  type KinloomSiteConfig,
  parseKinloomConfig,
  type StoredEntityRow,
  toEntityPayload,
} from '@kinloom/core';
import { describe, expect, it, vi } from 'vitest';
import { createInMemoryServerPorts } from '../adapters/inMemory.js';
import type { FixedClock } from '../adapters/systemClock.js';
import { createKinloomServer } from '../http/router.js';
import { getSessionCookieName, signSessionToken } from '../http/session.js';
import {
  buildContiguousUtcDays,
  computeCacheSummary,
  createPageVisitStatsPlugin,
  fillDailySeries,
  formatUtcDayBucket,
  InMemoryPageVisitStatsStore,
  isBotUserAgent,
  isPrefetchRequest,
  PAGE_VISIT_STATS_ADMIN_ROUTE,
  PAGE_VISIT_STATS_CONFIG_ROUTE,
  PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE,
  type PageVisitStatsStore,
  parseVisitRouteCandidate,
  shiftUtcDay,
  shouldRecordPageVisit,
  staticRouteLabel,
  trendLengthForWindow,
  windowSinceDayUtc,
} from './pageVisitStats.js';

const SESSION_SECRET = 'test-page-visit-stats-branches-secret-32!!';

function makeSiteConfig(): KinloomSiteConfig {
  return parseKinloomConfig({
    site: {
      title: 'Jones Archive',
      familyName: 'Jones',
      gedcomSourceName: 'PVS_BRANCHES',
    },
  });
}

async function seedSyntheticArchive(ports: ReturnType<typeof createInMemoryServerPorts>): Promise<string> {
  await ports.repository.upsertUser({
    email: 'steward@example.org',
    display_name: 'Sidney Jones',
    role: 'admin',
    added_by: 'system',
    added_at: '2026-12-01T10:00:00.000Z',
    last_login_at: '2026-12-01T10:00:00.000Z',
  });

  const ops: AtomicMutationOp[] = [
    {
      entity_type: 'person',
      entity_id: 'p-sidney',
      slug: 'sidney-jones',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed historical person',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-sidney',
        slug: 'sidney-jones',
        full_name: 'Sidney Jones',
        given_name: 'Sidney',
        surname: 'Jones',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '1855',
        death_edtf: '1922',
        portrait_url: null,
      }),
    },
    {
      entity_type: 'person',
      entity_id: 'p-morgan',
      slug: 'morgan-lee',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed living person',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-morgan',
        slug: 'morgan-lee',
        full_name: 'Morgan Lee',
        given_name: 'Morgan',
        surname: 'Lee',
        alt_names: [],
        sex: 'U',
        is_living: true,
        lineage_group: 'direct',
        birth_edtf: '1994',
        death_edtf: '',
        portrait_url: null,
      }),
    },
    {
      entity_type: 'person',
      entity_id: 'p-redacted-label',
      slug: 'redacted-person',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed person with literal Living name',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'p-redacted-label',
        slug: 'redacted-person',
        full_name: 'Living',
        given_name: 'Living',
        surname: '',
        alt_names: [],
        sex: 'U',
        is_living: false,
        lineage_group: 'direct',
        birth_edtf: '',
        death_edtf: '',
        portrait_url: null,
      }),
    },
    {
      entity_type: 'place',
      entity_id: 'pl-town',
      slug: 'oak-creek',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed place',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'pl-town',
        slug: 'oak-creek',
        name: 'Oak Creek',
        full_name: 'Oak Creek',
        place_type: 'town',
        parent_id: null,
        lat: 41.2,
        lng: -88.1,
      }),
    },
    {
      entity_type: 'narrative',
      entity_id: 'nar-public',
      slug: 'bridge-notes',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed public narrative',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'nar-public',
        slug: 'bridge-notes',
        kind: 'biography',
        title: 'Bridge Notes',
        summary: 'Summary',
        body_md: 'Body',
        person_ids: ['p-sidney'],
        place_ids: ['pl-town'],
        event_ids: [],
        source_ids: [],
      }),
    },
    {
      entity_type: 'narrative',
      entity_id: 'nar-subject-living',
      slug: 'subject-living-notes',
      action: 'create',
      expected_parent_revision_id: null,
      summary: 'Seed living-subject narrative',
      has_primary_source: true,
      before_json: null,
      after_json: toEntityPayload({
        id: 'nar-subject-living',
        slug: 'subject-living-notes',
        kind: 'biography',
        title: 'Private Subject Story',
        summary: 'Summary',
        body_md: 'Body',
        subject_person_id: 'p-morgan',
        person_ids: [],
        place_ids: [],
        event_ids: [],
        source_ids: [],
      }),
    },
  ];

  await ports.repository.commitAtomicMutations({
    batch_id: null,
    author: { author_id: 'seed', author_name: 'Seed', author_type: 'system_seed' },
    nowIso: '2026-12-01T12:00:00.000Z',
    operations: ops,
  });

  const token = await signSessionToken({
    secret: SESSION_SECRET,
    clock: ports.clock as FixedClock,
    ttlSeconds: 3600,
    payload: {
      kind: 'user',
      email: 'steward@example.org',
      display_name: 'Sidney Jones',
      role: 'admin',
    },
  });
  return `${getSessionCookieName(true)}=${token}`;
}

describe('pageVisitStats rule, store, and plugin branch coverage', () => {
  it('covers UTC day helpers, window calculations, bot/prefetch filters, route normalization, and cache summary', () => {
    // formatUtcDayBucket fast path, parsed non-ISO date, and unparseable fallback
    expect(formatUtcDayBucket('  2026-03-14T15:09:26.000Z')).toBe('2026-03-14');
    expect(formatUtcDayBucket('Dec 15, 2026 UTC')).toBe('2026-12-15');
    expect(formatUtcDayBucket('not-a-date')).toMatch(/^\d{4}-\d{2}-\d{2}$/);

    // shiftUtcDay across leap-year boundary and buildContiguousUtcDays min clamp
    expect(shiftUtcDay('2024-03-01', -1)).toBe('2024-02-29');
    expect(shiftUtcDay('2026-01-01', -1)).toBe('2025-12-31');
    expect(buildContiguousUtcDays('2026-05-03', 0)).toEqual(['2026-05-03']);
    expect(buildContiguousUtcDays('2026-05-03', 3)).toEqual(['2026-05-01', '2026-05-02', '2026-05-03']);

    // fillDailySeries aggregates duplicate points and fills gaps
    expect(
      fillDailySeries('2026-05-03', 3, [
        { day_utc: '2026-05-01', views: 2 },
        { day_utc: '2026-05-01', views: 3 },
        { day_utc: '2026-05-03', views: 7 },
      ])
    ).toEqual([
      { day_utc: '2026-05-01', views: 5 },
      { day_utc: '2026-05-02', views: 0 },
      { day_utc: '2026-05-03', views: 7 },
    ]);

    expect(windowSinceDayUtc('2026-05-10', '7d')).toBe('2026-05-04');
    expect(windowSinceDayUtc('2026-05-10', '30d')).toBe('2026-04-11');
    expect(windowSinceDayUtc('2026-05-10', 'all')).toBeUndefined();
    expect(trendLengthForWindow('7d')).toBe(7);
    expect(trendLengthForWindow('30d')).toBe(30);
    expect(trendLengthForWindow('all')).toBe(30);

    // Bot filtering
    expect(isBotUserAgent(null)).toBe(false);
    expect(isBotUserAgent('   ')).toBe(false);
    expect(isBotUserAgent('Mozilla/5.0 (X11; Linux x86_64)')).toBe(false);
    for (const botUa of [
      'Googlebot/2.1',
      'ClaudeBot/1.0',
      'HeadlessChrome/120.0',
      'curl/8.4.0',
      'python-requests/2.31.0',
      'undici',
    ]) {
      expect(isBotUserAgent(botUa), botUa).toBe(true);
    }

    // Prefetch detection across all supported headers
    for (const header of ['purpose', 'sec-purpose', 'x-purpose', 'x-moz']) {
      expect(
        isPrefetchRequest(new Request('https://archive.example.com/', { headers: { [header]: 'prefetch' } })),
        header
      ).toBe(true);
    }
    expect(isPrefetchRequest(new Request('https://archive.example.com/'))).toBe(false);

    // shouldRecordPageVisit gating
    const okReq = new Request('https://archive.example.com/', { headers: { 'user-agent': 'Mozilla/5.0' } });
    expect(
      shouldRecordPageVisit({ request: okReq, status: 200, contentType: 'text/html; charset=utf-8' })
    ).toBe(true);
    expect(shouldRecordPageVisit({ request: okReq, status: 200, contentType: null })).toBe(true);
    expect(shouldRecordPageVisit({ request: okReq, status: 200, contentType: 'application/json' })).toBe(
      false
    );
    expect(shouldRecordPageVisit({ request: okReq, status: 404, contentType: 'text/html' })).toBe(false);
    expect(
      shouldRecordPageVisit({
        request: new Request('https://archive.example.com/', { method: 'POST' }),
        status: 200,
        contentType: 'text/html',
      })
    ).toBe(false);

    // Route parsing & normalization
    expect(parseVisitRouteCandidate('/people/?tab=bio#top')).toEqual({
      kind: 'route',
      routeKey: '/',
      label: 'Archive Home',
    });
    expect(parseVisitRouteCandidate('/timeline///')).toEqual({
      kind: 'route',
      routeKey: '/time',
      label: 'Historical Timeline',
    });
    expect(parseVisitRouteCandidate('/people/sidney-jones')).toEqual({
      kind: 'person',
      rawSlug: 'sidney-jones',
    });
    expect(parseVisitRouteCandidate('/places/oak-creek')).toEqual({
      kind: 'place',
      rawSlug: 'oak-creek',
    });
    expect(parseVisitRouteCandidate('/narratives/bridge-notes')).toEqual({
      kind: 'narrative',
      rawSlug: 'bridge-notes',
    });
    expect(parseVisitRouteCandidate('/person/%E0%A4%A')).toBeNull();
    expect(parseVisitRouteCandidate('/person/bad!slug')).toBeNull();
    expect(parseVisitRouteCandidate('/person/a/extra')).toBeNull();
    expect(parseVisitRouteCandidate('/unknown/page')).toBeNull();
    expect(staticRouteLabel('/map')).toBe('Migration Map');
    expect(staticRouteLabel('/custom')).toBe('/custom');

    // Cache summary ratio rounding and zero-request null
    expect(computeCacheSummary({ hits: 0, misses: 0, not_modified: 0 })).toEqual({
      hits: 0,
      misses: 0,
      not_modified: 0,
      total_requests: 0,
      hit_ratio: null,
    });
    expect(computeCacheSummary({ hits: 2, misses: 1, not_modified: 1 })).toEqual({
      hits: 2,
      misses: 1,
      not_modified: 1,
      total_requests: 4,
      hit_ratio: 0.75,
    });
  });

  it('handles InMemoryPageVisitStatsStore invalid deltas, tie-breaking, cache totals, and clear', async () => {
    const store = new InMemoryPageVisitStatsStore();
    await store.incrementVisit({
      routeKey: '/b',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-12-01',
      delta: 0,
    });
    await store.incrementVisit({
      routeKey: '/b',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-12-01',
      delta: -3,
    });
    await store.incrementVisit({
      routeKey: '/b',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-12-01',
      delta: 1.5,
    });
    expect(await store.getTotalViews()).toBe(0);

    await store.incrementVisit({
      routeKey: '/b',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-12-01',
      delta: 2,
    });
    await store.incrementVisit({
      routeKey: '/a',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-12-01',
      delta: 2,
    });
    await store.incrementVisit({
      routeKey: '/a',
      entityKind: 'route',
      entitySlug: null,
      dayUtc: '2026-11-01',
      delta: 5,
    });

    // Tie-breaking by route_key ascending when views match
    expect(await store.getTopPages({ sinceDayUtc: '2026-12-01', limit: 5 })).toEqual([
      { route_key: '/a', entity_kind: 'route', entity_slug: null, views: 2 },
      { route_key: '/b', entity_kind: 'route', entity_slug: null, views: 2 },
    ]);
    expect(await store.getTopPages({ limit: -1 })).toEqual([]);
    expect(await store.getDailySeries({ sinceDayUtc: '2026-12-01', untilDayUtc: '2026-12-02' })).toEqual([
      { day_utc: '2026-12-01', views: 4 },
    ]);
    expect(await store.getPageTotalViews('/a')).toBe(7);

    await store.recordCacheEvent({ dayUtc: '2026-11-10', outcome: 'hit' });
    await store.recordCacheEvent({ dayUtc: '2026-12-01', outcome: 'hit' });
    await store.recordCacheEvent({ dayUtc: '2026-12-01', outcome: 'miss' });
    await store.recordCacheEvent({ dayUtc: '2026-12-01', outcome: 'not_modified' });
    expect(await store.getCacheTotals({ sinceDayUtc: '2026-12-01' })).toEqual({
      hits: 1,
      misses: 1,
      not_modified: 1,
    });
    expect(await store.getCacheTotals()).toEqual({ hits: 2, misses: 1, not_modified: 1 });

    store.clear();
    expect(await store.getTotalViews()).toBe(0);
    expect(await store.getCacheTotals()).toEqual({ hits: 0, misses: 0, not_modified: 0 });
  });

  it('handles settings fallbacks, readonly settings, workers_observability pairing, and minimal store without cache methods', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedSyntheticArchive(ports);

    const minimalStore: PageVisitStatsStore = {
      adapterKind: 'custom-sqlite',
      async incrementVisit() {
        return undefined;
      },
      async getDailySeries() {
        return [];
      },
      async getTopPages() {
        return [{ route_key: '/places', entity_kind: 'route', entity_slug: null, views: 4 }];
      },
      async getTotalViews() {
        return 4;
      },
      async getPageTotalViews() {
        return 4;
      },
    };

    const plugin = createPageVisitStatsPlugin({
      store: minimalStore,
      publicVisitBadges: false,
      defaultWindow: '7d',
      topPagesLimit: Number.NaN,
      topByKindLimit: 999,
      publicEndpointMinRole: 'public',
    });

    // getReadonlySettings honors ctx.values override and reports custom adapterKind
    expect(
      plugin.getReadonlySettings?.({
        ports,
        siteConfig,
        mode: 'private',
        configuredSecrets: {},
        values: { show_public_visit_badges: true },
      })
    ).toEqual({
      tracking_status: 'active',
      storage_adapter: 'custom-sqlite',
      public_badges_status: 'enabled',
    });

    // onSettingsUpdated ignores invalid window while applying valid boolean
    plugin.onSettingsUpdated?.({
      ports,
      values: { show_public_visit_badges: true, default_window: 'bogus' },
      previousValues: {},
      changedKeys: ['show_public_visit_badges', 'default_window'],
    } as never);
    expect(plugin.getStatus?.()).toMatchObject({ detail: 'aggregate-counts, public-badges' });

    // pluginSettingsStore throwing falls back cleanly
    const throwingSettingsStore = {
      async getSettings() {
        throw new Error('settings table unavailable');
      },
      async saveSettings() {
        throw new Error('settings table unavailable');
      },
    };

    const server = createKinloomServer({
      siteConfig,
      mode: 'private',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        pluginSettingsStore: throwingSettingsStore as never,
        plugins: [
          plugin,
          {
            id: 'mock-observability',
            name: 'Mock Observability',
            version: '1.0.0',
            status: 'active',
            observabilityFlags: {
              enabled: true,
              serverTiming: false,
              securityTelemetry: false,
              webAnalytics: false,
            },
          },
        ],
      },
    });

    // Private mode sets cache-control: private, no-cache on config & public count endpoints
    const cfgRes = await server.fetch(
      new Request(`https://archive.example.com${PAGE_VISIT_STATS_CONFIG_ROUTE}`)
    );
    expect(cfgRes.status).toBe(200);
    expect(cfgRes.headers.get('cache-control')).toBe('private, no-cache');
    expect(await cfgRes.json()).toEqual({
      enabled: true,
      public_badges_enabled: true,
      record_spa_beacons: true,
    });

    // Admin stats uses persisted-fallback defaultWindow ('7d'), reports workers_observability_paired=true,
    // and returns zeroed cache totals when store omits getCacheTotals
    const statsRes = await server.fetch(
      new Request(`https://archive.example.com${PAGE_VISIT_STATS_ADMIN_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(statsRes.status).toBe(200);
    const stats = (await statsRes.json()) as {
      window: string;
      workers_observability_paired: boolean;
      cache: { total_requests: number; hit_ratio: number | null };
      daily_trend: unknown[];
      top_pages: Array<{ route_key: string; title: string; views: number }>;
    };
    expect(stats.window).toBe('7d');
    expect(stats.workers_observability_paired).toBe(true);
    expect(stats.cache).toEqual({
      hits: 0,
      misses: 0,
      not_modified: 0,
      total_requests: 0,
      hit_ratio: null,
    });
    expect(stats.daily_trend).toHaveLength(7);
    expect(stats.top_pages).toEqual([
      { route_key: '/places', entity_kind: 'route', entity_slug: null, title: 'Places Directory', views: 4 },
    ]);

    // Public count with invalid ?path= returns 400
    expect(
      (
        await server.fetch(
          new Request(`https://archive.example.com${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?path=/api/health`)
        )
      ).status
    ).toBe(400);

    // Public count with deceased person returns 200 and private cache-control
    const okCount = await server.fetch(
      new Request(
        `https://archive.example.com${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?path=/person/sidney-jones`
      )
    );
    expect(okCount.status).toBe(200);
    expect(okCount.headers.get('cache-control')).toBe('private, no-cache');
    expect(await okCount.json()).toEqual({
      route_key: '/person/sidney-jones',
      entity_kind: 'person',
      entity_slug: 'sidney-jones',
      total_views: 4,
    });
  });

  it('redacts living, literal-Living, subject-living narratives, and soft-deleted rows via snapshot fallback and bounded slug concurrency', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const adminCookie = await seedSyntheticArchive(ports);

    const store = new InMemoryPageVisitStatsStore();
    const today = formatUtcDayBucket(ports.clock.nowIso());
    for (const [routeKey, entityKind, entitySlug] of [
      ['/person/sidney-jones', 'person', 'sidney-jones'],
      ['/person/morgan-lee', 'person', 'morgan-lee'],
      ['/person/redacted-person', 'person', 'redacted-person'],
      ['/place/oak-creek', 'place', 'oak-creek'],
      ['/narrative/bridge-notes', 'narrative', 'bridge-notes'],
      ['/narrative/subject-living-notes', 'narrative', 'subject-living-notes'],
    ] as const) {
      await store.incrementVisit({ routeKey, entityKind, entitySlug, dayUtc: today, delta: 2 });
    }

    // 1. Repository with neither getEntitiesBySlugsBatch nor getEntityBySlug -> loadActiveSnapshot fallback
    const snapshotOnlyRepo = {
      ...ports.repository,
      getHeadRevisionId: async () => Number.NaN,
      loadActiveSnapshot: ports.repository.loadActiveSnapshot.bind(ports.repository),
      getLivingPersonIds: ports.repository.getLivingPersonIds.bind(ports.repository),
      getEntitiesBySlugsBatch: undefined,
      getEntityBySlug: undefined,
    } as unknown as ArchiveRepository;

    const snapServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        repository: snapshotOnlyRepo,
        plugins: [
          createPageVisitStatsPlugin({
            store,
            publicVisitBadges: true,
            publicEndpointMinRole: 'public',
          }),
        ],
      },
    });

    const snapStats = await snapServer.fetch(
      new Request(`https://archive.example.com${PAGE_VISIT_STATS_ADMIN_ROUTE}?window=30d`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(snapStats.status).toBe(200);
    const snapJson = (await snapStats.json()) as {
      bundle_revision: number;
      top_by_kind: {
        people: Array<{ entity_slug: string }>;
        places: Array<{ entity_slug: string; title: string }>;
        narratives: Array<{ entity_slug: string }>;
      };
    };
    expect(snapJson.bundle_revision).toBe(6);
    expect(snapJson.top_by_kind.people.map((p) => p.entity_slug)).toEqual(['sidney-jones']);
    expect(snapJson.top_by_kind.places).toEqual([
      expect.objectContaining({ entity_slug: 'oak-creek', title: 'Oak Creek' }),
    ]);
    expect(snapJson.top_by_kind.narratives.map((n) => n.entity_slug)).toEqual(['bridge-notes']);

    // Snapshot fallback on public single-entity endpoint: living & subject-living return 404, valid returns 200
    expect(
      (
        await snapServer.fetch(
          new Request(
            `https://archive.example.com${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=person&slug=redacted-person`
          )
        )
      ).status
    ).toBe(404);
    expect(
      (
        await snapServer.fetch(
          new Request(
            `https://archive.example.com${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=narrative&slug=subject-living-notes`
          )
        )
      ).status
    ).toBe(404);
    const pubPlaceRes = await snapServer.fetch(
      new Request(
        `https://archive.example.com${PAGE_VISIT_STATS_PUBLIC_COUNT_ROUTE}?kind=place&slug=oak-creek`
      )
    );
    expect(pubPlaceRes.status).toBe(200);
    expect(pubPlaceRes.headers.get('cache-control')).toBe('no-cache');

    // 2. Bounded parallel getEntityBySlug fallback with >8 unique slugs + soft-deleted row
    const manyStore = new InMemoryPageVisitStatsStore();
    for (let i = 1; i <= 10; i += 1) {
      await manyStore.incrementVisit({
        routeKey: `/place/town-${i}`,
        entityKind: 'place',
        entitySlug: `town-${i}`,
        dayUtc: today,
        delta: 1,
      });
    }
    const deletedRow: StoredEntityRow = {
      entity_type: 'place',
      entity_id: 'pl-del',
      slug: 'town-10',
      data: toEntityPayload({
        id: 'pl-del',
        slug: 'town-10',
        name: 'Deleted Town',
        full_name: 'Deleted Town',
        place_type: 'town',
        parent_id: null,
        lat: 41.2,
        lng: -88.1,
      }),
      current_revision_id: asRevisionId(1),
      has_primary_source: false,
      deleted_at: '2026-12-01T11:00:00.000Z',
      updated_at: '2026-12-01T11:00:00.000Z',
    };
    const slugLookupSpy = vi.fn(async (entityType: string, slug: string): Promise<StoredEntityRow | null> => {
      if (entityType === 'place' && slug === 'town-10') {
        return deletedRow;
      }
      if (entityType === 'place') {
        return {
          entity_type: 'place',
          entity_id: `id-${slug}`,
          slug,
          data: toEntityPayload({
            id: `id-${slug}`,
            slug,
            name: slug,
            full_name: `Place ${slug}`,
            place_type: 'town',
            parent_id: null,
            lat: 41.2,
            lng: -88.1,
          }),
          current_revision_id: asRevisionId(1),
          has_primary_source: false,
          deleted_at: null,
          updated_at: '2026-12-01T11:00:00.000Z',
        };
      }
      return null;
    });
    const parallelRepo = {
      ...ports.repository,
      getHeadRevisionId: async () => Number.NaN,
      getLivingPersonIds: vi.fn(async () => new Set<string>()),
      getEntitiesBySlugsBatch: undefined,
      getEntityBySlug: slugLookupSpy,
    } as unknown as ArchiveRepository;

    // Also confirm composite key format stays consistent with batch lookup expectations
    expect(entitySlugLookupCompositeKey('place', 'town-1')).toContain('town-1');

    const parServer = createKinloomServer({
      siteConfig,
      mode: 'public',
      sessionSecret: SESSION_SECRET,
      ports: {
        ...ports,
        repository: parallelRepo,
        plugins: [createPageVisitStatsPlugin({ store: manyStore })],
      },
    });
    const parRes = await parServer.fetch(
      new Request(`https://archive.example.com${PAGE_VISIT_STATS_ADMIN_ROUTE}`, {
        headers: { cookie: adminCookie },
      })
    );
    expect(parRes.status).toBe(200);
    const parJson = (await parRes.json()) as {
      bundle_revision: number;
      top_by_kind: { places: Array<{ entity_slug: string }> };
    };
    expect(parJson.bundle_revision).toBe(0);
    expect(slugLookupSpy).toHaveBeenCalledTimes(10);
    expect(parJson.top_by_kind.places.map((p) => p.entity_slug)).not.toContain('town-10');
    expect(parJson.top_by_kind.places).toHaveLength(9);
  });

  it('handles onResponse inline execution, private anonymous suppression, missing repository, and cache-only events', async () => {
    const siteConfig = makeSiteConfig();
    const ports = createInMemoryServerPorts(siteConfig);
    const store = new InMemoryPageVisitStatsStore();
    const plugin = createPageVisitStatsPlugin({ store });

    // Private anonymous visit is suppressed, but cache event is still recorded
    await plugin.onResponse?.({
      mode: 'private',
      status: 200,
      durationMs: 1,
      errorCode: null,
      principal: { kind: 'anonymous' },
      ports,
      response: new Response('<html>login</html>', { headers: { 'content-type': 'text/html' } }),
      telemetry: {
        request: new Request('https://archive.example.com/', { headers: { 'user-agent': 'Mozilla/5.0' } }),
        cacheStatus: 'not_modified',
      } as never,
    });
    expect(await store.getTotalViews()).toBe(0);
    expect(await store.getCacheTotals()).toEqual({ hits: 0, misses: 0, not_modified: 1 });

    // Static route recorded inline (no waitUntil)
    await plugin.onResponse?.({
      mode: 'public',
      status: 200,
      durationMs: 1,
      errorCode: null,
      principal: { kind: 'anonymous' },
      ports,
      response: new Response('<html>places</html>', { headers: { 'content-type': 'text/html' } }),
      telemetry: {
        request: new Request('https://archive.example.com/places', {
          headers: { 'user-agent': 'Mozilla/5.0' },
        }),
        cacheStatus: 'miss',
      } as never,
    });
    expect(await store.getPageTotalViews('/places')).toBe(1);
    expect(await store.getCacheTotals()).toEqual({ hits: 0, misses: 1, not_modified: 1 });

    // Entity route when ports.repository is missing returns without throwing or incrementing
    await plugin.onResponse?.({
      mode: 'public',
      status: 200,
      durationMs: 1,
      errorCode: null,
      principal: { kind: 'anonymous' },
      ports: undefined,
      response: new Response('<html>person</html>', { headers: { 'content-type': 'text/html' } }),
      telemetry: {
        request: new Request('https://archive.example.com/person/sidney-jones', {
          headers: { 'user-agent': 'Mozilla/5.0' },
        }),
        cacheStatus: 'bypass',
      } as never,
    });
    expect(await store.getPageTotalViews('/person/sidney-jones')).toBe(0);
  });
});

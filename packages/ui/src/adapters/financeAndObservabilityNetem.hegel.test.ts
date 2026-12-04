import * as hegel from '@hegeldev/hegel';
import * as gs from '@hegeldev/hegel/generators';
import { describe, expect, it } from 'vitest';
import {
  buildDailyTrendChartGeometry,
  formatCacheHitRatio,
  formatVisitBadgeLabel,
  formatVisitCount,
  parseAdminObservabilityStats,
  parsePublicObservabilityConfig,
  parsePublicPageVisitCount,
  selectTopPagesByCategory,
  type TopPagesCategoryFilter,
  type UiAdminObservabilityStats,
  type UiDailyVisitPoint,
  type UiObservabilityCacheSummary,
  type UiObservabilityStatsWindow,
  type UiPageVisitEntityKind,
  type UiPublicObservabilityConfig,
  type UiPublicPageVisitCount,
  type UiTopVisitedPage,
} from '../lib/observabilityStatsModel.js';
import {
  buildUiOpenFinanceSummaryFromConfig,
  computeUiFundingGoalSummary,
  computeUiOpenFinanceTotals,
  formatCentsToDecimalInput,
  formatUiCurrencyCents,
  normalizeUiOpenFinanceConfig,
  parseDecimalMoneyToCents,
  parseUiOpenFinanceSummary,
  UI_DONATION_PLATFORM_IDS,
  UI_DONATION_PLATFORM_REGISTRY,
  UI_OPEN_FINANCE_COST_CADENCES,
  UI_OPEN_FINANCE_COST_CATEGORIES,
  UI_OPEN_FINANCE_CURRENCIES,
  type UiDonationPlatformId,
  type UiOpenFinanceAdminConfigPayload,
  type UiOpenFinanceCostCadence,
  type UiOpenFinanceCostCategory,
  type UiOpenFinanceCostItem,
  type UiOpenFinanceCurrency,
  type UiOpenFinanceFundingGoal,
  type UiOpenFinancePublicSummary,
  validateUiDonationPlatformUrl,
} from '../lib/openFinanceModel.js';
import {
  createHegelNetemFetch,
  HEGEL_NETEM_SETTINGS,
  type NetemFaultKind,
  netemFaultGen,
  netemScheduleGen,
} from './hegelNetem.test.js';
import { ApiClientError } from './httpWiki/apiError.js';
import { createHttpObservabilityStatsClient } from './observabilityStatsClient.js';
import { createHttpOpenFinanceClient } from './openFinanceClient.js';
import { createHttpPluginApiClient, resolvePluginRequestCredentials } from './pluginApiClient.js';

const PASS_SETTINGS = { ...HEGEL_NETEM_SETTINGS, testCases: 35 } as const;

const FULL_NETEM_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'corrupt_json',
  'http_401',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const NON_CORRUPT_NETEM_FAULTS: readonly NetemFaultKind[] = [
  'ok',
  'delay_reorder',
  'loss',
  'timeout',
  'http_401',
  'http_429',
  'http_500',
  'http_502',
  'http_503',
  'duplicate_replay',
];

const HTTP_ERROR_FAULT_STATUS: Readonly<Record<string, number>> = {
  http_401: 401,
  http_409: 409,
  http_429: 429,
  http_500: 500,
  http_502: 502,
  http_503: 503,
};

// ---------------------------------------------------------------------------
// Hegel Domain Generators
// ---------------------------------------------------------------------------

const currencyGen: gs.PrintableGenerator<UiOpenFinanceCurrency> = gs.sampledFrom([
  ...UI_OPEN_FINANCE_CURRENCIES,
]);
const categoryGen: gs.PrintableGenerator<UiOpenFinanceCostCategory> = gs.sampledFrom([
  ...UI_OPEN_FINANCE_COST_CATEGORIES,
]);
const cadenceGen: gs.PrintableGenerator<UiOpenFinanceCostCadence> = gs.sampledFrom([
  ...UI_OPEN_FINANCE_COST_CADENCES,
]);
const platformIdGen: gs.PrintableGenerator<UiDonationPlatformId> = gs.sampledFrom([
  ...UI_DONATION_PLATFORM_IDS,
]);

const costItemGen: gs.PrintableGenerator<UiOpenFinanceCostItem> = gs.record({
  id: gs.integers({ minValue: 1, maxValue: 999_999 }).map((n) => `cost-${n}`),
  label: gs.sampledFrom([
    'Domain Renewal',
    'Edge Worker',
    'R2 Archive',
    'Research API',
    'Census Sub',
    'Misc',
  ]),
  category: categoryGen,
  cadence: cadenceGen,
  amount_cents: gs.integers({ minValue: 0, maxValue: 500_000 }),
  active: gs.booleans(),
});

const costItemsGen: gs.PrintableGenerator<UiOpenFinanceCostItem[]> = gs
  .arrays(costItemGen, { minSize: 0, maxSize: 18 })
  .map((items) => items.map((item, idx) => ({ ...item, id: `item-${idx}-${item.id}` })));

const fundingGoalGen: gs.PrintableGenerator<UiOpenFinanceFundingGoal> = gs.record({
  enabled: gs.booleans(),
  period: gs.sampledFrom(['monthly', 'annual'] as const),
  target_cents: gs.integers({ minValue: 0, maxValue: 1_000_000 }),
  received_cents: gs.integers({ minValue: 0, maxValue: 1_500_000 }),
});

const statsWindowGen: gs.PrintableGenerator<UiObservabilityStatsWindow> = gs.sampledFrom([
  '7d',
  '30d',
  'all',
] as const);

const entityKindGen: gs.PrintableGenerator<UiPageVisitEntityKind> = gs.sampledFrom([
  'route',
  'person',
  'place',
  'narrative',
] as const);

const publicEntityKindGen: gs.PrintableGenerator<'person' | 'place' | 'narrative'> = gs.sampledFrom([
  'person',
  'place',
  'narrative',
] as const);

function formatUtcDayFromOffset(dayOffset: number): string {
  const baseMs = Date.UTC(2025, 0, 1);
  const d = new Date(baseMs + dayOffset * 86_400_000);
  const yyyy = String(d.getUTCFullYear()).padStart(4, '0');
  const mm = String(d.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(d.getUTCDate()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd}`;
}

const monotonicDailyTrendGen: gs.PrintableGenerator<UiDailyVisitPoint[]> = gs
  .arrays(
    gs.record({
      stepDays: gs.integers({ minValue: 1, maxValue: 5 }),
      views: gs.integers({ minValue: 0, maxValue: 250_000 }),
    }),
    { minSize: 0, maxSize: 45 }
  )
  .map((entries) => {
    let offset = 0;
    return entries.map((entry) => {
      offset += entry.stepDays;
      return {
        day_utc: formatUtcDayFromOffset(offset),
        views: entry.views,
      };
    });
  });

const topVisitedPageGen: gs.PrintableGenerator<UiTopVisitedPage> = gs
  .record({
    idx: gs.integers({ minValue: 1, maxValue: 9999 }),
    entity_kind: entityKindGen,
    views: gs.integers({ minValue: 0, maxValue: 500_000 }),
  })
  .map(({ idx, entity_kind, views }) => ({
    route_key: entity_kind === 'route' ? `/archive-${idx}` : `/${entity_kind}/slug-${idx}`,
    entity_kind,
    entity_slug: entity_kind === 'route' ? null : `slug-${idx}`,
    title: `Page ${idx}`,
    views,
  }));

const cacheSummaryGen: gs.PrintableGenerator<UiObservabilityCacheSummary> = gs
  .record({
    hits: gs.integers({ minValue: 0, maxValue: 100_000 }),
    misses: gs.integers({ minValue: 0, maxValue: 100_000 }),
    not_modified: gs.integers({ minValue: 0, maxValue: 100_000 }),
  })
  .map(({ hits, misses, not_modified }) => {
    const total_requests = hits + misses + not_modified;
    return {
      hits,
      misses,
      not_modified,
      total_requests,
      hit_ratio: total_requests > 0 ? (hits + not_modified) / total_requests : null,
    };
  });

const adminStatsGen: gs.PrintableGenerator<UiAdminObservabilityStats> = gs
  .record({
    window: statsWindowGen,
    public_badges_enabled: gs.booleans(),
    bundle_revision: gs.integers({ minValue: 0, maxValue: 100_000 }),
    workers_observability_paired: gs.booleans(),
    views_7d: gs.integers({ minValue: 0, maxValue: 50_000 }),
    delta_30d: gs.integers({ minValue: 0, maxValue: 100_000 }),
    delta_all: gs.integers({ minValue: 0, maxValue: 500_000 }),
    cache: cacheSummaryGen,
    daily_trend: monotonicDailyTrendGen,
    top_pages: gs.arrays(topVisitedPageGen, { minSize: 0, maxSize: 6 }),
  })
  .map((s) => {
    const views_30d = s.views_7d + s.delta_30d;
    const views_all_time = views_30d + s.delta_all;
    return {
      generated_at: '2026-12-03T12:00:00.000Z',
      window: s.window,
      privacy_mode: 'aggregate-cookie-free' as const,
      public_badges_enabled: s.public_badges_enabled,
      bundle_revision: s.bundle_revision,
      workers_observability_paired: s.workers_observability_paired,
      totals: {
        views_7d: s.views_7d,
        views_30d,
        views_all_time,
      },
      cache: s.cache,
      daily_trend: s.daily_trend,
      top_pages: s.top_pages,
      top_by_kind: {
        people: s.top_pages.filter((p) => p.entity_kind === 'person'),
        places: s.top_pages.filter((p) => p.entity_kind === 'place'),
        narratives: s.top_pages.filter((p) => p.entity_kind === 'narrative'),
      },
    };
  });

function makeValidOpenFinancePayload(
  currency: UiOpenFinanceCurrency,
  costItems: readonly UiOpenFinanceCostItem[],
  goal: UiOpenFinanceFundingGoal | null
): UiOpenFinanceAdminConfigPayload {
  const config = normalizeUiOpenFinanceConfig({
    page_title: 'Archive Support',
    nav_label: 'Support',
    supporter_message: 'Transparent operating costs.',
    currency,
    visibility: { show_support_page: true, show_in_nav: true, show_in_footer: true },
    primary_platform: 'github_sponsors',
    platforms: [
      {
        platform: 'github_sponsors',
        url: 'https://github.com/sponsors/kinloom-archive',
        label: 'Sponsor on GitHub',
        enabled: true,
      },
    ],
    cost_items: costItems,
    funding_goal: goal,
  });
  const summary = buildUiOpenFinanceSummaryFromConfig(config, '2026-12-03T00:00:00.000Z');
  return {
    config,
    summary,
    updated_at: '2026-12-03T00:00:00.000Z',
    updated_by: 'steward@example.test',
    persistence_available: true,
  };
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

// ---------------------------------------------------------------------------
// 1. OpenFinanceClient under deterministic netem fault injection
// ---------------------------------------------------------------------------

describe('openFinanceClient under deterministic netem fault injection', () => {
  it('handles ok, delay_reorder, duplicate_replay, loss, timeout, and HTTP 401/429/500/502/503 across all endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 3,
          maxSize: 6,
          allowedKinds: NON_CORRUPT_NETEM_FAULTS,
        })
      );
      const currency = tc.draw(currencyGen);
      const costItems = tc.draw(costItemsGen);
      const goal = tc.draw(fundingGoalGen);
      const payload = makeValidOpenFinancePayload(currency, costItems, goal);

      const handle = createHegelNetemFetch(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.endsWith('/api/open-finance/summary') && method === 'GET') {
          return jsonResponse(payload.summary);
        }
        if (url.endsWith('/api/admin/open-finance/config') && (method === 'GET' || method === 'PUT')) {
          return jsonResponse(payload);
        }
        return jsonResponse({ error: { code: 'NOT_FOUND', message: 'Not found' } }, 404);
      }, schedule);

      const client = createHttpOpenFinanceClient({
        apiBaseUrl: 'https://archive.example.test/',
        fetchImpl: handle.fetch,
      });

      const ops: Array<() => Promise<UiOpenFinancePublicSummary | UiOpenFinanceAdminConfigPayload | null>> = [
        () => client.getPublicSummary({ cache: 'no-store' }),
        () => client.getAdminConfig(),
        () =>
          client.saveAdminConfig({
            currency,
            cost_items: costItems,
            funding_goal: goal,
          }),
      ];

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        const op = ops[i % ops.length];
        if (!step || !op) {
          continue;
        }
        if (step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay') {
          const result = await op();
          expect(result).not.toBeNull();
          if (result && 'totals' in result) {
            expect(result.currency).toBe(currency);
            expect(result.totals.first_year_total_cents).toBe(payload.summary.totals.first_year_total_cents);
          } else if (result && 'config' in result) {
            expect(result.config.currency).toBe(currency);
            expect(result.summary.totals.active_item_count).toBe(payload.summary.totals.active_item_count);
          }
        } else if (step.kind === 'loss') {
          await expect(op()).rejects.toBeInstanceOf(TypeError);
        } else if (step.kind === 'timeout') {
          await expect(op()).rejects.toMatchObject({ name: 'AbortError' });
        } else {
          const expectedStatus = HTTP_ERROR_FAULT_STATUS[step.kind];
          await expect(op()).rejects.toSatisfy(
            (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
          );
        }
      }

      expect(handle.callCount()).toBe(schedule.length);
    }, PASS_SETTINGS);
  });

  it('returns null on 404 for read endpoints and throws ApiClientError(404) on saveAdminConfig', async () => {
    await hegel.testAsync(async (tc) => {
      const delayTicks = tc.draw(gs.integers({ minValue: 0, maxValue: 3 }));
      const handle = createHegelNetemFetch(
        async () => jsonResponse({ error: { code: 'NOT_FOUND', message: 'Plugin disabled' } }, 404),
        [{ kind: 'delay_reorder', delayTicks, retryAfterSec: 0, corruptVariant: 0 }]
      );
      const client = createHttpOpenFinanceClient({ fetchImpl: handle.fetch });

      expect(await client.getPublicSummary()).toBeNull();
      expect(await client.getAdminConfig()).toBeNull();
      await expect(client.saveAdminConfig({ currency: 'USD' })).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiClientError && err.status === 404 && err.code === 'NOT_FOUND'
      );
    }, PASS_SETTINGS);
  });

  it('keeps concurrent openFinanceClient calls isolated under delay_reorder and duplicate_replay', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 2,
          maxSize: 5,
          allowedKinds: ['ok', 'delay_reorder', 'duplicate_replay'],
        })
      );
      const currency = tc.draw(currencyGen);
      const payload = makeValidOpenFinancePayload(currency, [], null);

      const handle = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.endsWith('/api/open-finance/summary')) {
          return jsonResponse(payload.summary);
        }
        return jsonResponse(payload);
      }, schedule);

      const client = createHttpOpenFinanceClient({ fetchImpl: handle.fetch });
      const results = await Promise.all(
        schedule.map((_, idx) => (idx % 2 === 0 ? client.getPublicSummary() : client.getAdminConfig()))
      );

      expect(results.length).toBe(schedule.length);
      for (const r of results) {
        expect(r).not.toBeNull();
      }
    }, PASS_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // In packages/ui/src/adapters/openFinanceClient.ts (lines 56, 82, 107), `await res.json()` is called
  // outside the `try { return parseUiOpenFinance... } catch { throw new ApiClientError(res.status, 'INVALID_API_RESPONSE', ...) }`
  // block. When a proxy/CDN returns HTTP 200 with corrupt/truncated JSON or an HTML gateway body (`corrupt_json`),
  // all three methods leak an unhandled raw `SyntaxError` instead of throwing a structured `ApiClientError`
  // with `code === 'INVALID_API_RESPONSE'` (unlike `pluginApiClient.ts` lines 95-103).
  it('wraps corrupt_json responses as ApiClientError(INVALID_API_RESPONSE) across openFinanceClient endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const endpoint = tc.draw(
        gs.sampledFrom(['getPublicSummary', 'getAdminConfig', 'saveAdminConfig'] as const)
      );

      const handle = createHegelNetemFetch(async () => jsonResponse({}), [fault]);
      const client = createHttpOpenFinanceClient({ fetchImpl: handle.fetch });

      const invoke = () => {
        if (endpoint === 'getPublicSummary') {
          return client.getPublicSummary();
        }
        if (endpoint === 'getAdminConfig') {
          return client.getAdminConfig();
        }
        return client.saveAdminConfig({ currency: 'USD' });
      };

      await expect(invoke()).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiClientError && err.code === 'INVALID_API_RESPONSE'
      );
    }, PASS_SETTINGS);
  });
});

// ---------------------------------------------------------------------------
// 2. ObservabilityStatsClient under deterministic netem fault injection
// ---------------------------------------------------------------------------

describe('observabilityStatsClient under deterministic netem fault injection', () => {
  it('handles ok, delay_reorder, duplicate_replay, loss, timeout, and HTTP 401/429/500/502/503 on admin endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 2,
          maxSize: 6,
          allowedKinds: NON_CORRUPT_NETEM_FAULTS,
        })
      );
      const stats = tc.draw(adminStatsGen);
      const badgeEnabled = tc.draw(gs.booleans());

      const handle = createHegelNetemFetch(async (input, init) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        const method = (init?.method ?? 'GET').toUpperCase();
        if (url.includes('/api/admin/observability/stats') && method === 'GET') {
          return jsonResponse(stats);
        }
        if (url.includes('/api/admin/plugin-settings/') && method === 'PUT') {
          return jsonResponse({
            plugin: {
              values: { show_public_visit_badges: badgeEnabled },
            },
          });
        }
        return jsonResponse({}, 404);
      }, schedule);

      const client = createHttpObservabilityStatsClient({
        apiBaseUrl: 'https://archive.example.test',
        fetchImpl: handle.fetch,
      });

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        if (!step) {
          continue;
        }
        const isStatsCall = i % 2 === 0;
        const op = isStatsCall
          ? () => client.getAdminStats(stats.window)
          : () => client.setPublicBadgesEnabled(badgeEnabled);

        if (step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay') {
          const result = await op();
          if (isStatsCall) {
            expect(result).toEqual(stats);
          } else {
            expect(result).toBe(badgeEnabled);
          }
        } else if (step.kind === 'loss') {
          await expect(op()).rejects.toBeInstanceOf(TypeError);
        } else if (step.kind === 'timeout') {
          await expect(op()).rejects.toMatchObject({ name: 'AbortError' });
        } else {
          const expectedStatus = HTTP_ERROR_FAULT_STATUS[step.kind];
          await expect(op()).rejects.toSatisfy(
            (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
          );
        }
      }

      expect(handle.callCount()).toBe(schedule.length);
    }, PASS_SETTINGS);
  });

  it('never throws from public fail-open endpoints (getPublicConfig, getPublicPageVisitCount, recordPageVisit) under ANY netem fault', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 3,
          maxSize: 6,
          allowedKinds: FULL_NETEM_FAULTS,
        })
      );
      const kind = tc.draw(publicEntityKindGen);
      const totalViews = tc.draw(gs.integers({ minValue: 0, maxValue: 500_000 }));
      const publicConfig: UiPublicObservabilityConfig = {
        enabled: tc.draw(gs.booleans()),
        public_badges_enabled: tc.draw(gs.booleans()),
        record_spa_beacons: tc.draw(gs.booleans()),
      };
      const visitPayload: UiPublicPageVisitCount = {
        route_key: `/${kind}/ancestor-1`,
        entity_kind: kind,
        entity_slug: 'ancestor-1',
        total_views: totalViews,
      };

      const handle = createHegelNetemFetch(async (input) => {
        const url = typeof input === 'string' ? input : input instanceof URL ? input.toString() : input.url;
        if (url.includes('/api/observability/config')) {
          return jsonResponse(publicConfig);
        }
        if (url.includes('/api/observability/page-visits/beacon')) {
          return new Response(null, { status: 204 });
        }
        return jsonResponse(visitPayload);
      }, schedule);

      const client = createHttpObservabilityStatsClient({ fetchImpl: handle.fetch });

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        if (!step) {
          continue;
        }
        const slot = i % 3;
        const isSuccess =
          step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay';

        if (slot === 0) {
          const cfg = await client.getPublicConfig?.();
          if (isSuccess) {
            expect(cfg).toEqual(publicConfig);
          } else {
            expect(cfg).toBeNull();
          }
        } else if (slot === 1) {
          const count = await client.getPublicPageVisitCount({ kind, slug: 'ancestor-1' });
          if (isSuccess) {
            expect(count).toEqual(visitPayload);
          } else {
            expect(count).toBeNull();
          }
        } else {
          await expect(client.recordPageVisit?.(`/${kind}/ancestor-1`)).resolves.toBeUndefined();
        }
      }

      expect(handle.callCount()).toBe(schedule.length);
    }, PASS_SETTINGS);
  });

  // BUG FOUND BY HEGEL+NETEM:
  // In packages/ui/src/adapters/observabilityStatsClient.ts (line 67 in `getAdminStats` and line 97 in
  // `setPublicBadgesEnabled`), `await res.json()` is not wrapped in a `try/catch` that converts JSON parse
  // errors into `ApiClientError(res.status, 'INVALID_API_RESPONSE', ...)`. Under `corrupt_json`, both methods
  // leak a raw `SyntaxError` instead of a structured `ApiClientError`.
  it('wraps corrupt_json responses as ApiClientError(INVALID_API_RESPONSE) on admin observability endpoints', async () => {
    await hegel.testAsync(async (tc) => {
      const fault = tc.draw(netemFaultGen(['corrupt_json']));
      const endpoint = tc.draw(gs.sampledFrom(['getAdminStats', 'setPublicBadgesEnabled'] as const));

      const handle = createHegelNetemFetch(async () => jsonResponse({}), [fault]);
      const client = createHttpObservabilityStatsClient({ fetchImpl: handle.fetch });

      const invoke = () =>
        endpoint === 'getAdminStats' ? client.getAdminStats('30d') : client.setPublicBadgesEnabled(true);

      await expect(invoke()).rejects.toSatisfy(
        (err: unknown) => err instanceof ApiClientError && err.code === 'INVALID_API_RESPONSE'
      );
    }, PASS_SETTINGS);
  });
});

// ---------------------------------------------------------------------------
// 3. PluginApiClient under deterministic netem fault injection
// ---------------------------------------------------------------------------

describe('pluginApiClient under deterministic netem fault injection', () => {
  it('handles all netem faults (including corrupt_json) cleanly across requestJson, uploadMultipart, and deleteNoContent', async () => {
    await hegel.testAsync(async (tc) => {
      const schedule = tc.draw(
        netemScheduleGen({
          minSize: 3,
          maxSize: 6,
          allowedKinds: FULL_NETEM_FAULTS,
        })
      );
      const token = tc.draw(gs.integers({ minValue: 1, maxValue: 100_000 }));

      const handle = createHegelNetemFetch(async (_input, init) => {
        const method = (init?.method ?? 'GET').toUpperCase();
        if (method === 'DELETE') {
          return new Response(null, { status: 204 });
        }
        return jsonResponse({ token, ok: true });
      }, schedule);

      const client = createHttpPluginApiClient({
        apiBaseUrl: 'https://plugins.example.test/',
        fetchImpl: handle.fetch,
      });

      const parsePayload = (raw: unknown): { token: number; ok: boolean } => {
        if (
          typeof raw !== 'object' ||
          raw === null ||
          !('token' in raw) ||
          typeof raw.token !== 'number' ||
          !('ok' in raw) ||
          typeof raw.ok !== 'boolean'
        ) {
          throw new Error('Invalid plugin payload');
        }
        return raw as { token: number; ok: boolean };
      };

      for (let i = 0; i < schedule.length; i += 1) {
        const step = schedule[i];
        if (!step) {
          continue;
        }
        const slot = i % 3;
        const isSuccess =
          step.kind === 'ok' || step.kind === 'delay_reorder' || step.kind === 'duplicate_replay';

        if (slot === 0) {
          const op = () => client.requestJson('/api/plugins/demo/state', parsePayload);
          if (isSuccess) {
            expect(await op()).toEqual({ token, ok: true });
          } else if (step.kind === 'corrupt_json') {
            await expect(op()).rejects.toSatisfy(
              (err: unknown) =>
                err instanceof ApiClientError && err.status === 200 && err.code === 'INVALID_API_RESPONSE'
            );
          } else if (step.kind === 'loss') {
            await expect(op()).rejects.toBeInstanceOf(TypeError);
          } else if (step.kind === 'timeout') {
            await expect(op()).rejects.toMatchObject({ name: 'AbortError' });
          } else {
            const expectedStatus = HTTP_ERROR_FAULT_STATUS[step.kind];
            await expect(op()).rejects.toSatisfy(
              (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
            );
          }
        } else if (slot === 1) {
          const formData = new FormData();
          formData.set('token', String(token));
          const op = () => client.uploadMultipart('/api/plugins/demo/upload', formData, parsePayload);
          if (isSuccess) {
            expect(await op()).toEqual({ token, ok: true });
          } else if (step.kind === 'corrupt_json') {
            await expect(op()).rejects.toSatisfy(
              (err: unknown) =>
                err instanceof ApiClientError && err.status === 200 && err.code === 'INVALID_API_RESPONSE'
            );
          } else if (step.kind === 'loss') {
            await expect(op()).rejects.toBeInstanceOf(TypeError);
          } else if (step.kind === 'timeout') {
            await expect(op()).rejects.toMatchObject({ name: 'AbortError' });
          } else {
            const expectedStatus = HTTP_ERROR_FAULT_STATUS[step.kind];
            await expect(op()).rejects.toSatisfy(
              (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
            );
          }
        } else {
          const op = () => client.deleteNoContent('/api/plugins/demo/item/1');
          if (isSuccess || step.kind === 'corrupt_json') {
            await expect(op()).resolves.toBeUndefined();
          } else if (step.kind === 'loss') {
            await expect(op()).rejects.toBeInstanceOf(TypeError);
          } else if (step.kind === 'timeout') {
            await expect(op()).rejects.toMatchObject({ name: 'AbortError' });
          } else {
            const expectedStatus = HTTP_ERROR_FAULT_STATUS[step.kind];
            await expect(op()).rejects.toSatisfy(
              (err: unknown) => err instanceof ApiClientError && err.status === expectedStatus
            );
          }
        }
      }

      expect(handle.callCount()).toBe(schedule.length);
    }, PASS_SETTINGS);
  });

  it('normalizes URLs and respects explicit credential overrides across arbitrary paths', () => {
    hegel.test((tc) => {
      const base = tc.draw(
        gs.sampledFrom(['', '/', 'https://api.kinloom.test', 'https://api.kinloom.test/'])
      );
      const path = tc.draw(
        gs.sampledFrom(['api/plugins/x', '/api/plugins/x', '/api/plugins/a/b?k=1', 'health'])
      );
      const explicitCreds = tc.draw(gs.sampledFrom([undefined, 'omit', 'same-origin', 'include'] as const));

      const client = createHttpPluginApiClient({ apiBaseUrl: base, credentials: explicitCreds });
      const resolved = client.resolveUrl(path);

      expect(resolved).not.toContain('//api/');
      expect(resolved.endsWith(path.startsWith('/') ? path : `/${path}`)).toBe(true);

      if (explicitCreds !== undefined) {
        expect(resolvePluginRequestCredentials(base, explicitCreds)).toBe(explicitCreds);
      } else {
        expect(['same-origin', 'include']).toContain(resolvePluginRequestCredentials(base));
      }
    }, PASS_SETTINGS);
  });
});

// ---------------------------------------------------------------------------
// 4. OpenFinanceModel property invariants
// ---------------------------------------------------------------------------

describe('openFinanceModel property invariants', () => {
  it('conserves ledger totals, ignores inactive items, and never produces NaN/Infinity', () => {
    hegel.test((tc) => {
      const items = tc.draw(costItemsGen);
      const totals = computeUiOpenFinanceTotals(items);

      const values = [
        totals.recurring_monthly_direct_cents,
        totals.recurring_annual_direct_cents,
        totals.monthly_operating_cents,
        totals.annual_operating_cents,
        totals.one_time_cents,
        totals.first_year_total_cents,
        totals.active_item_count,
      ];
      for (const v of values) {
        expect(Number.isFinite(v)).toBe(true);
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
      }

      const activeItems = items.filter((item) => item.active !== false);
      expect(totals.active_item_count).toBe(activeItems.length);
      expect(totals.annual_operating_cents).toBe(
        totals.recurring_monthly_direct_cents * 12 + totals.recurring_annual_direct_cents
      );
      expect(totals.monthly_operating_cents).toBe(Math.round(totals.annual_operating_cents / 12));
      expect(totals.first_year_total_cents).toBe(totals.annual_operating_cents + totals.one_time_cents);

      // Permutation invariance: reversing items yields identical totals.
      const reversedTotals = computeUiOpenFinanceTotals([...items].reverse());
      expect(reversedTotals).toEqual(totals);

      // Filtering out inactive items beforehand yields identical totals.
      expect(computeUiOpenFinanceTotals(activeItems)).toEqual(totals);
    }, PASS_SETTINGS);
  });

  it('bounds funding progress to [0, 100], conserves remaining balance, and avoids division-by-zero NaN/Infinity', () => {
    hegel.test((tc) => {
      const items = tc.draw(costItemsGen);
      const goal = tc.draw(fundingGoalGen);
      const totals = computeUiOpenFinanceTotals(items);
      const summary = computeUiFundingGoalSummary(goal, totals);

      if (!goal.enabled) {
        expect(summary).toBeNull();
        return;
      }

      expect(summary).not.toBeNull();
      if (!summary) {
        return;
      }

      const expectedTarget =
        goal.target_cents > 0
          ? goal.target_cents
          : goal.period === 'monthly'
            ? totals.monthly_operating_cents
            : totals.annual_operating_cents;

      expect(summary.target_cents).toBe(expectedTarget);
      expect(summary.received_cents).toBe(goal.received_cents);

      for (const n of [
        summary.target_cents,
        summary.received_cents,
        summary.remaining_cents,
        summary.progress_percent,
        summary.raw_percent,
      ]) {
        expect(Number.isFinite(n)).toBe(true);
        expect(Number.isNaN(n)).toBe(false);
        expect(n).toBeGreaterThanOrEqual(0);
      }

      expect(summary.progress_percent).toBeGreaterThanOrEqual(0);
      expect(summary.progress_percent).toBeLessThanOrEqual(100);
      expect(summary.remaining_cents + Math.min(summary.received_cents, summary.target_cents)).toBe(
        summary.target_cents
      );

      if (summary.target_cents === 0) {
        expect(summary.raw_percent).toBe(0);
        expect(summary.progress_percent).toBe(0);
        expect(summary.remaining_cents).toBe(0);
      }
    }, PASS_SETTINGS);
  });

  it('roundtrips decimal money formatting/parsing and formats currency without NaN/Infinity', () => {
    hegel.test((tc) => {
      const cents = tc.draw(gs.integers({ minValue: 0, maxValue: 100_000_000 }));
      const currency = tc.draw(currencyGen);

      const decimal = formatCentsToDecimalInput(cents);
      expect(parseDecimalMoneyToCents(decimal)).toBe(cents);

      const formatted = formatUiCurrencyCents(cents, currency);
      expect(formatted).not.toContain('NaN');
      expect(formatted).not.toContain('Infinity');
      expect(formatted).toMatch(/\.\d{2}$/);
    }, PASS_SETTINGS);
  });

  it('preserves totals and canonicalized donation URLs across normalize -> summary -> JSON -> parse roundtrip', () => {
    hegel.test((tc) => {
      const currency = tc.draw(currencyGen);
      const items = tc.draw(costItemsGen);
      const goal = tc.draw(fundingGoalGen);
      const platform = tc.draw(platformIdGen);
      const spec = UI_DONATION_PLATFORM_REGISTRY[platform];

      const validated = validateUiDonationPlatformUrl(platform, spec.placeholderUrl);
      expect(validated.ok).toBe(true);
      if (!validated.ok) {
        return;
      }
      // Idempotency of canonicalization
      const revalidated = validateUiDonationPlatformUrl(platform, validated.url);
      expect(revalidated).toEqual(validated);

      const config = normalizeUiOpenFinanceConfig({
        currency,
        platforms: [{ platform, url: spec.placeholderUrl, enabled: true }],
        primary_platform: platform,
        cost_items: items,
        funding_goal: goal,
      });
      const summary = buildUiOpenFinanceSummaryFromConfig(config, '2026-12-03T00:00:00.000Z');
      const serializedSummary = JSON.stringify(summary);
      const roundtripped = parseUiOpenFinanceSummary(JSON.parse(serializedSummary));

      expect(roundtripped.totals).toEqual(summary.totals);
      expect(roundtripped.funding_goal).toEqual(summary.funding_goal);
      expect(roundtripped.platforms.length).toBe(1);
      expect(roundtripped.platforms[0]?.url).toBe(validated.url);

      const annualEqSum = roundtripped.cost_items.reduce((acc, c) => acc + c.annual_equivalent_cents, 0);
      expect(annualEqSum).toBe(roundtripped.totals.annual_operating_cents);
    }, PASS_SETTINGS);
  });
});

// ---------------------------------------------------------------------------
// 5. ObservabilityStatsModel property invariants
// ---------------------------------------------------------------------------

describe('observabilityStatsModel property invariants', () => {
  it('maintains visit totals, geometry bounds, date bucket monotonicity, and no NaN/Infinity on arbitrary telemetry series', () => {
    hegel.test((tc) => {
      const series = tc.draw(monotonicDailyTrendGen);
      const geom = buildDailyTrendChartGeometry(series);

      expect(geom.bars.length).toBe(series.length);
      expect(Number.isFinite(geom.totalViews)).toBe(true);
      expect(Number.isFinite(geom.peakViews)).toBe(true);

      const expectedTotal = series.reduce((sum, p) => sum + p.views, 0);
      const expectedPeak = series.reduce((mx, p) => Math.max(mx, p.views), 0);
      expect(geom.totalViews).toBe(expectedTotal);
      expect(geom.peakViews).toBe(expectedPeak);

      const plotHeight = geom.chartBottom - geom.chartTop;
      for (let i = 0; i < geom.bars.length; i += 1) {
        const bar = geom.bars[i];
        const src = series[i];
        if (!bar || !src) {
          continue;
        }

        for (const n of [bar.x, bar.y, bar.width, bar.height, bar.views]) {
          expect(Number.isFinite(n)).toBe(true);
          expect(Number.isNaN(n)).toBe(false);
        }

        expect(bar.dayUtc).toBe(src.day_utc);
        expect(bar.views).toBe(src.views);
        expect(bar.width).toBeGreaterThanOrEqual(4);
        expect(bar.y).toBe(geom.chartBottom - bar.height);
        expect(bar.y).toBeGreaterThanOrEqual(geom.chartTop);
        expect(bar.y).toBeLessThanOrEqual(geom.chartBottom);

        if (src.views === 0) {
          expect(bar.height).toBe(0);
        } else {
          expect(bar.height).toBeGreaterThanOrEqual(4);
          expect(bar.height).toBeLessThanOrEqual(plotHeight);
        }

        if (i > 0) {
          const prev = geom.bars[i - 1];
          if (prev) {
            // Strict date bucket & horizontal coordinate monotonicity
            expect(bar.dayUtc > prev.dayUtc).toBe(true);
            expect(bar.x).toBeGreaterThan(prev.x);
            // Bar height order monotonicity with respect to views
            if (prev.views <= bar.views) {
              expect(prev.height).toBeLessThanOrEqual(bar.height);
            } else {
              expect(prev.height).toBeGreaterThanOrEqual(bar.height);
            }
          }
        }
      }
    }, PASS_SETTINGS);
  });

  it('bounds cache hit ratio percentages to [0, 100] and formats visit counts without NaN/Infinity', () => {
    hegel.test((tc) => {
      const cache = tc.draw(cacheSummaryGen);
      const paired = tc.draw(gs.booleans());
      const formattedRatio = formatCacheHitRatio(cache, paired);

      expect(formattedRatio).not.toContain('NaN');
      expect(formattedRatio).not.toContain('Infinity');

      if (cache.hit_ratio === null || cache.total_requests === 0) {
        expect(formattedRatio).toBe(paired ? 'No bundle traffic yet' : 'Enable Workers Observability');
      } else {
        const match = /^(\d+(?:\.\d+)?)%/.exec(formattedRatio);
        expect(match).not.toBeNull();
        const pct = Number(match?.[1]);
        expect(Number.isFinite(pct)).toBe(true);
        expect(pct).toBeGreaterThanOrEqual(0);
        expect(pct).toBeLessThanOrEqual(100);
      }

      const rawViews = tc.draw(
        gs.sampledFrom([
          -100,
          -1,
          0,
          1,
          2,
          42.9,
          1_000_000,
          Number.NaN,
          Number.POSITIVE_INFINITY,
          Number.NEGATIVE_INFINITY,
        ])
      );
      const countText = formatVisitCount(rawViews);
      const badgeText = formatVisitBadgeLabel(rawViews);

      expect(countText).not.toContain('NaN');
      expect(countText).not.toContain('Infinity');
      expect(badgeText).not.toContain('NaN');
      expect(badgeText).not.toContain('Infinity');

      const safeFloor = Number.isFinite(rawViews) && rawViews > 0 ? Math.floor(rawViews) : 0;
      if (safeFloor === 1) {
        expect(badgeText).toBe('1 visit');
      } else {
        expect(badgeText.endsWith(' visits')).toBe(true);
      }
    }, PASS_SETTINGS);
  });

  it('roundtrips valid admin observability stats and rejects out-of-bounds hit_ratio or negative counts', () => {
    hegel.test((tc) => {
      const stats = tc.draw(adminStatsGen);
      const category = tc.draw(
        gs.sampledFrom(['all', 'people', 'places', 'narratives'] as const)
      ) as TopPagesCategoryFilter;

      const serializedStats = JSON.stringify(stats);
      const parsed = parseAdminObservabilityStats(JSON.parse(serializedStats));
      expect(parsed).toEqual(stats);

      const selected = selectTopPagesByCategory(parsed, category);
      if (category === 'all') {
        expect(selected).toEqual(parsed.top_pages);
      } else {
        expect(selected).toEqual(parsed.top_by_kind[category]);
      }

      // Reject out-of-bounds hit_ratio (< 0 or > 1)
      const badRatio = tc.draw(gs.sampledFrom([-0.01, 1.01, Number.NaN, Number.POSITIVE_INFINITY]));
      expect(() =>
        parseAdminObservabilityStats({
          ...stats,
          cache: { ...stats.cache, hit_ratio: badRatio },
        })
      ).toThrow();

      // Public parsers return null for invalid shapes and accept valid shapes
      expect(parsePublicObservabilityConfig({ public_badges_enabled: stats.public_badges_enabled })).toEqual({
        enabled: true,
        public_badges_enabled: stats.public_badges_enabled,
        record_spa_beacons: true,
      });
      expect(
        parsePublicPageVisitCount({
          entity_kind: 'person',
          route_key: '/p/1',
          entity_slug: '1',
          total_views: -1,
        })
      ).toBeNull();
    }, PASS_SETTINGS);
  });
});

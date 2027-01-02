import {
  type DailyVisitPoint,
  type ObservabilityCacheOutcome,
  type ObservabilityCacheTotals,
  type PageVisitEntityKind,
  PageVisitEntityKindSchema,
  type PageVisitIncrementInput,
  type PageVisitStatsStore,
  type PageVisitStatsSummary,
  type PageVisitStatsSummaryRequest,
  type PageVisitTopRow,
} from '@kinloom/server';
import type { D1Database } from '../types.js';
import { isMissingTableError, withTransientD1Retry } from './d1/sqlHelpers.js';

interface PendingCacheDelta {
  hits: number;
  misses: number;
  notModified: number;
}

interface CacheWriteBuffer {
  readonly byDay: Map<string, PendingCacheDelta>;
  totalBuffered: number;
  lastFlushMs: number;
}

const CACHE_WRITE_FLUSH_THRESHOLD = 32;
const CACHE_WRITE_FLUSH_INTERVAL_MS = 15_000;
const pendingCacheBuffers = new WeakMap<D1Database, CacheWriteBuffer>();

function getOrCreateCacheBuffer(db: D1Database): CacheWriteBuffer {
  let buf = pendingCacheBuffers.get(db);
  if (!buf) {
    buf = { byDay: new Map(), totalBuffered: 0, lastFlushMs: 0 };
    pendingCacheBuffers.set(db, buf);
  }
  return buf;
}

function toNonNegativeInt(value: unknown): number {
  const num = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : 0;
  if (!Number.isFinite(num) || num <= 0) {
    return 0;
  }
  return Math.floor(num);
}

function parseTopRows(results: readonly unknown[] | undefined): PageVisitTopRow[] {
  const out: PageVisitTopRow[] = [];
  if (!Array.isArray(results)) {
    return out;
  }
  for (const rawRow of results) {
    const row = rawRow as {
      route_key?: unknown;
      entity_kind?: unknown;
      entity_slug?: unknown;
      total_views?: unknown;
    };
    const parsedKind = PageVisitEntityKindSchema.safeParse(row.entity_kind);
    if (typeof row.route_key === 'string' && row.route_key.length > 0 && parsedKind.success) {
      out.push({
        route_key: row.route_key,
        entity_kind: parsedKind.data,
        entity_slug:
          typeof row.entity_slug === 'string' && row.entity_slug.length > 0 ? row.entity_slug : null,
        views: toNonNegativeInt(row.total_views),
      });
    }
  }
  return out;
}

/**
 * Cloudflare D1 implementation of PageVisitStatsStore backed by `page_visit_daily`
 * and `observability_cache_daily` (migration 0005_page_visit_stats.sql).
 * Stores strictly aggregate route/day counts with zero cookies, IPs, or user identifiers.
 * Degrades cleanly if the migration has not been applied yet.
 */
export class D1PageVisitStatsStore implements PageVisitStatsStore {
  readonly adapterKind = 'd1';
  private readonly db: D1Database;

  constructor(db: D1Database) {
    this.db = db;
  }

  private async flushPendingCacheEvents(nowMs = Date.now()): Promise<void> {
    const buf = pendingCacheBuffers.get(this.db);
    if (!buf || buf.byDay.size === 0) {
      return;
    }
    const entries = [...buf.byDay.entries()];
    buf.byDay.clear();
    buf.totalBuffered = 0;
    buf.lastFlushMs = nowMs;

    const sql = `INSERT INTO observability_cache_daily (day_utc, hits, misses, not_modified)
                 VALUES (?, ?, ?, ?)
                 ON CONFLICT(day_utc) DO UPDATE SET
                   hits = hits + excluded.hits,
                   misses = misses + excluded.misses,
                   not_modified = not_modified + excluded.not_modified`;
    try {
      await withTransientD1Retry(async () => {
        if (entries.length === 1) {
          const entry = entries[0];
          if (entry) {
            const [dayUtc, d] = entry;
            await this.db.prepare(sql).bind(dayUtc, d.hits, d.misses, d.notModified).run();
          }
          return;
        }
        await this.db.batch(
          entries.map(([dayUtc, d]) => this.db.prepare(sql).bind(dayUtc, d.hits, d.misses, d.notModified))
        );
      });
    } catch (error) {
      if (isMissingTableError(error)) {
        return;
      }
      throw error;
    }
  }

  async incrementVisit(input: PageVisitIncrementInput): Promise<void> {
    const delta = input.delta ?? 1;
    if (!Number.isSafeInteger(delta) || delta <= 0) {
      return;
    }
    try {
      await withTransientD1Retry(() =>
        this.db
          .prepare(
            `INSERT INTO page_visit_daily (route_key, entity_kind, entity_slug, day_utc, views)
             VALUES (?, ?, ?, ?, ?)
             ON CONFLICT(route_key, day_utc) DO UPDATE SET
               views = views + excluded.views`
          )
          .bind(input.routeKey, input.entityKind, input.entitySlug, input.dayUtc, delta)
          .run()
      );
    } catch (error) {
      if (isMissingTableError(error)) {
        return;
      }
      throw error;
    }
  }

  async recordCacheEvent(input: {
    readonly dayUtc: string;
    readonly outcome: ObservabilityCacheOutcome;
  }): Promise<void> {
    const nowMs = Date.now();
    const buf = getOrCreateCacheBuffer(this.db);
    let delta = buf.byDay.get(input.dayUtc);
    if (!delta) {
      delta = { hits: 0, misses: 0, notModified: 0 };
      buf.byDay.set(input.dayUtc, delta);
    }
    if (input.outcome === 'hit') {
      delta.hits += 1;
    } else if (input.outcome === 'miss') {
      delta.misses += 1;
    } else {
      delta.notModified += 1;
    }
    buf.totalBuffered += 1;

    if (
      buf.totalBuffered >= CACHE_WRITE_FLUSH_THRESHOLD ||
      nowMs - buf.lastFlushMs >= CACHE_WRITE_FLUSH_INTERVAL_MS
    ) {
      await this.flushPendingCacheEvents(nowMs);
    }
  }

  async getDailySeries(params: {
    readonly sinceDayUtc: string;
    readonly untilDayUtc: string;
  }): Promise<readonly DailyVisitPoint[]> {
    try {
      const res = await withTransientD1Retry(() =>
        this.db
          .prepare(
            `SELECT day_utc, SUM(views) AS total_views
             FROM page_visit_daily
             WHERE day_utc >= ? AND day_utc <= ?
             GROUP BY day_utc
             ORDER BY day_utc ASC`
          )
          .bind(params.sinceDayUtc, params.untilDayUtc)
          .all<{ day_utc?: unknown; total_views?: unknown }>()
      );

      const out: DailyVisitPoint[] = [];
      for (const row of res.results) {
        if (typeof row.day_utc === 'string' && row.day_utc.length > 0) {
          out.push({
            day_utc: row.day_utc,
            views: toNonNegativeInt(row.total_views),
          });
        }
      }
      return out;
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async getTopPages(params: {
    readonly sinceDayUtc?: string;
    readonly entityKinds?: readonly PageVisitEntityKind[];
    readonly limit: number;
  }): Promise<readonly PageVisitTopRow[]> {
    const limit = Math.max(1, Math.min(200, Math.floor(params.limit)));
    const whereClauses: string[] = [];
    const bindings: (string | number)[] = [];

    if (params.sinceDayUtc) {
      whereClauses.push('day_utc >= ?');
      bindings.push(params.sinceDayUtc);
    }
    if (params.entityKinds && params.entityKinds.length > 0) {
      const placeholders = params.entityKinds.map(() => '?').join(', ');
      whereClauses.push(`entity_kind IN (${placeholders})`);
      bindings.push(...params.entityKinds);
    }

    const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';
    bindings.push(limit);

    try {
      const res = await withTransientD1Retry(() =>
        this.db
          .prepare(
            `SELECT route_key, entity_kind, entity_slug, SUM(views) AS total_views
             FROM page_visit_daily
             ${whereSql}
             GROUP BY route_key, entity_kind, entity_slug
             ORDER BY total_views DESC, route_key ASC
             LIMIT ?`
          )
          .bind(...bindings)
          .all<{
            route_key?: unknown;
            entity_kind?: unknown;
            entity_slug?: unknown;
            total_views?: unknown;
          }>()
      );

      return parseTopRows(res.results);
    } catch (error) {
      if (isMissingTableError(error)) {
        return [];
      }
      throw error;
    }
  }

  async getTotalViews(params?: { readonly sinceDayUtc?: string }): Promise<number> {
    try {
      const row = await withTransientD1Retry(() => {
        const stmt = params?.sinceDayUtc
          ? this.db
              .prepare(
                'SELECT COALESCE(SUM(views), 0) AS total_views FROM page_visit_daily WHERE day_utc >= ?'
              )
              .bind(params.sinceDayUtc)
          : this.db.prepare('SELECT COALESCE(SUM(views), 0) AS total_views FROM page_visit_daily');
        return stmt.first<{ total_views?: unknown }>();
      });
      return toNonNegativeInt(row?.total_views);
    } catch (error) {
      if (isMissingTableError(error)) {
        return 0;
      }
      throw error;
    }
  }

  async getPageTotalViews(routeKey: string): Promise<number> {
    try {
      const row = await withTransientD1Retry(() =>
        this.db
          .prepare('SELECT COALESCE(SUM(views), 0) AS total_views FROM page_visit_daily WHERE route_key = ?')
          .bind(routeKey)
          .first<{ total_views?: unknown }>()
      );
      return toNonNegativeInt(row?.total_views);
    } catch (error) {
      if (isMissingTableError(error)) {
        return 0;
      }
      throw error;
    }
  }

  async getCacheTotals(params?: { readonly sinceDayUtc?: string }): Promise<ObservabilityCacheTotals> {
    await this.flushPendingCacheEvents();
    try {
      const row = await withTransientD1Retry(() => {
        const stmt = params?.sinceDayUtc
          ? this.db
              .prepare(
                `SELECT
                   COALESCE(SUM(hits), 0) AS total_hits,
                   COALESCE(SUM(misses), 0) AS total_misses,
                   COALESCE(SUM(not_modified), 0) AS total_not_modified
                 FROM observability_cache_daily
                 WHERE day_utc >= ?`
              )
              .bind(params.sinceDayUtc)
          : this.db.prepare(
              `SELECT
                 COALESCE(SUM(hits), 0) AS total_hits,
                 COALESCE(SUM(misses), 0) AS total_misses,
                 COALESCE(SUM(not_modified), 0) AS total_not_modified
               FROM observability_cache_daily`
            );
        return stmt.first<{
          total_hits?: unknown;
          total_misses?: unknown;
          total_not_modified?: unknown;
        }>();
      });
      return {
        hits: toNonNegativeInt(row?.total_hits),
        misses: toNonNegativeInt(row?.total_misses),
        not_modified: toNonNegativeInt(row?.total_not_modified),
      };
    } catch (error) {
      if (isMissingTableError(error)) {
        return { hits: 0, misses: 0, not_modified: 0 };
      }
      throw error;
    }
  }

  async getStatsSummary(params: PageVisitStatsSummaryRequest): Promise<PageVisitStatsSummary> {
    await this.flushPendingCacheEvents();
    const topPagesLimit = Math.max(1, Math.min(200, Math.floor(params.topPagesLimit)));
    const topByKindLimit = Math.max(1, Math.min(200, Math.floor(params.topByKindLimit)));
    const hasWindow = typeof params.windowSince === 'string' && params.windowSince.length > 0;
    const windowWhere = hasWindow ? 'WHERE day_utc >= ?' : '';
    const windowAnd = hasWindow ? 'AND day_utc >= ?' : '';
    const windowBind: string[] = hasWindow ? [params.windowSince as string] : [];

    const topAllStmt = this.db
      .prepare(
        `SELECT route_key, entity_kind, entity_slug, SUM(views) AS total_views
         FROM page_visit_daily
         ${windowWhere}
         GROUP BY route_key, entity_kind, entity_slug
         ORDER BY total_views DESC, route_key ASC
         LIMIT ?`
      )
      .bind(...windowBind, topPagesLimit);

    const makeTopKindStmt = (kind: PageVisitEntityKind) =>
      this.db
        .prepare(
          `SELECT route_key, entity_kind, entity_slug, SUM(views) AS total_views
           FROM page_visit_daily
           WHERE entity_kind = ? ${windowAnd}
           GROUP BY route_key, entity_kind, entity_slug
           ORDER BY total_views DESC, route_key ASC
           LIMIT ?`
        )
        .bind(kind, ...windowBind, topByKindLimit);

    const cacheStmt = hasWindow
      ? this.db
          .prepare(
            `SELECT
               COALESCE(SUM(hits), 0) AS total_hits,
               COALESCE(SUM(misses), 0) AS total_misses,
               COALESCE(SUM(not_modified), 0) AS total_not_modified
             FROM observability_cache_daily
             WHERE day_utc >= ?`
          )
          .bind(params.windowSince as string)
      : this.db.prepare(
          `SELECT
             COALESCE(SUM(hits), 0) AS total_hits,
             COALESCE(SUM(misses), 0) AS total_misses,
             COALESCE(SUM(not_modified), 0) AS total_not_modified
           FROM observability_cache_daily`
        );

    try {
      const batchResults = await withTransientD1Retry(() =>
        this.db.batch([
          this.db
            .prepare(
              `SELECT
                 COALESCE(SUM(CASE WHEN day_utc >= ? THEN views ELSE 0 END), 0) AS views_7d,
                 COALESCE(SUM(CASE WHEN day_utc >= ? THEN views ELSE 0 END), 0) AS views_30d,
                 COALESCE(SUM(views), 0) AS views_all_time
               FROM page_visit_daily`
            )
            .bind(params.since7d, params.since30d),
          this.db
            .prepare(
              `SELECT day_utc, SUM(views) AS total_views
               FROM page_visit_daily
               WHERE day_utc >= ? AND day_utc <= ?
               GROUP BY day_utc
               ORDER BY day_utc ASC`
            )
            .bind(params.trendSince, params.trendUntil),
          topAllStmt,
          makeTopKindStmt('person'),
          makeTopKindStmt('place'),
          makeTopKindStmt('narrative'),
          cacheStmt,
        ])
      );

      const totalsRow = (batchResults[0]?.results?.[0] ?? {}) as {
        views_7d?: unknown;
        views_30d?: unknown;
        views_all_time?: unknown;
      };
      const dailySeries: DailyVisitPoint[] = [];
      for (const rawRow of batchResults[1]?.results ?? []) {
        const row = rawRow as { day_utc?: unknown; total_views?: unknown };
        if (typeof row.day_utc === 'string' && row.day_utc.length > 0) {
          dailySeries.push({
            day_utc: row.day_utc,
            views: toNonNegativeInt(row.total_views),
          });
        }
      }
      const cacheRow = (batchResults[6]?.results?.[0] ?? {}) as {
        total_hits?: unknown;
        total_misses?: unknown;
        total_not_modified?: unknown;
      };

      return {
        views7d: toNonNegativeInt(totalsRow.views_7d),
        views30d: toNonNegativeInt(totalsRow.views_30d),
        viewsAllTime: toNonNegativeInt(totalsRow.views_all_time),
        dailySeries,
        topAll: parseTopRows(batchResults[2]?.results),
        topPeople: parseTopRows(batchResults[3]?.results),
        topPlaces: parseTopRows(batchResults[4]?.results),
        topNarratives: parseTopRows(batchResults[5]?.results),
        cacheTotals: {
          hits: toNonNegativeInt(cacheRow.total_hits),
          misses: toNonNegativeInt(cacheRow.total_misses),
          not_modified: toNonNegativeInt(cacheRow.total_not_modified),
        },
      };
    } catch (error) {
      if (isMissingTableError(error)) {
        return {
          views7d: 0,
          views30d: 0,
          viewsAllTime: 0,
          dailySeries: [],
          topAll: [],
          topPeople: [],
          topPlaces: [],
          topNarratives: [],
          cacheTotals: { hits: 0, misses: 0, not_modified: 0 },
        };
      }
      throw error;
    }
  }
}

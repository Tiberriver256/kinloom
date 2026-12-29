import type {
  DailyVisitPoint,
  ObservabilityCacheOutcome,
  ObservabilityCacheTotals,
  PageVisitEntityKind,
  PageVisitIncrementInput,
  PageVisitStatsStore,
  PageVisitStatsSummary,
  PageVisitStatsSummaryRequest,
  PageVisitTopRow,
} from './pageVisitStatsTypes.js';

interface RouteMetaEntry {
  readonly routeKey: string;
  readonly entityKind: PageVisitEntityKind;
  readonly entitySlug: string | null;
  totalViews: number;
}

interface DayBucket {
  totalViews: number;
  readonly viewsByRoute: Map<RouteMetaEntry, number>;
}

interface StoredCacheDayEntry {
  hits: number;
  misses: number;
  notModified: number;
}

function compareTopRows(a: PageVisitTopRow, b: PageVisitTopRow): number {
  return b.views - a.views || a.route_key.localeCompare(b.route_key);
}

/**
 * Hermetic in-memory aggregate counter store for tests and local portable servers.
 * Stores strictly aggregate route/day counts with zero cookies, IPs, or user identifiers.
 */
export class InMemoryPageVisitStatsStore implements PageVisitStatsStore {
  readonly adapterKind = 'in-memory';
  private readonly routesByKey = new Map<string, RouteMetaEntry>();
  private readonly dayBuckets = new Map<string, DayBucket>();
  private readonly cacheByDay = new Map<string, StoredCacheDayEntry>();
  private totalAllTimeViews = 0;
  private earliestDayUtc: string | null = null;

  async incrementVisit(input: PageVisitIncrementInput): Promise<void> {
    const delta = input.delta ?? 1;
    if (!Number.isSafeInteger(delta) || delta <= 0) {
      return;
    }

    let meta = this.routesByKey.get(input.routeKey);
    if (!meta) {
      meta = {
        routeKey: input.routeKey,
        entityKind: input.entityKind,
        entitySlug: input.entitySlug,
        totalViews: 0,
      };
      this.routesByKey.set(input.routeKey, meta);
    }
    meta.totalViews += delta;
    this.totalAllTimeViews += delta;

    let bucket = this.dayBuckets.get(input.dayUtc);
    if (!bucket) {
      bucket = { totalViews: 0, viewsByRoute: new Map<RouteMetaEntry, number>() };
      this.dayBuckets.set(input.dayUtc, bucket);
      if (this.earliestDayUtc === null || input.dayUtc < this.earliestDayUtc) {
        this.earliestDayUtc = input.dayUtc;
      }
    }
    bucket.totalViews += delta;
    bucket.viewsByRoute.set(meta, (bucket.viewsByRoute.get(meta) ?? 0) + delta);
  }

  async recordCacheEvent(input: {
    readonly dayUtc: string;
    readonly outcome: ObservabilityCacheOutcome;
  }): Promise<void> {
    let entry = this.cacheByDay.get(input.dayUtc);
    if (!entry) {
      entry = { hits: 0, misses: 0, notModified: 0 };
      this.cacheByDay.set(input.dayUtc, entry);
    }
    if (input.outcome === 'hit') {
      entry.hits += 1;
    } else if (input.outcome === 'miss') {
      entry.misses += 1;
    } else {
      entry.notModified += 1;
    }
  }

  async getDailySeries(params: {
    readonly sinceDayUtc: string;
    readonly untilDayUtc: string;
  }): Promise<readonly DailyVisitPoint[]> {
    const points: DailyVisitPoint[] = [];
    this.dayBuckets.forEach((bucket, dayUtc) => {
      if (dayUtc >= params.sinceDayUtc && dayUtc <= params.untilDayUtc) {
        points.push({ day_utc: dayUtc, views: bucket.totalViews });
      }
    });
    points.sort((a, b) => a.day_utc.localeCompare(b.day_utc));
    return points;
  }

  async getTopPages(params: {
    readonly sinceDayUtc?: string;
    readonly entityKinds?: readonly PageVisitEntityKind[];
    readonly limit: number;
  }): Promise<readonly PageVisitTopRow[]> {
    const safeLimit = Math.max(0, params.limit);
    if (safeLimit === 0 || this.routesByKey.size === 0) {
      return [];
    }

    const kindFilter = params.entityKinds ? new Set<PageVisitEntityKind>(params.entityKinds) : null;
    const coversAllDays =
      params.sinceDayUtc === undefined ||
      (this.earliestDayUtc !== null && params.sinceDayUtc <= this.earliestDayUtc);

    const rows: PageVisitTopRow[] = [];
    if (coversAllDays) {
      this.routesByKey.forEach((meta) => {
        if (kindFilter && !kindFilter.has(meta.entityKind)) {
          return;
        }
        rows.push({
          route_key: meta.routeKey,
          entity_kind: meta.entityKind,
          entity_slug: meta.entitySlug,
          views: meta.totalViews,
        });
      });
    } else {
      const aggregated = new Map<RouteMetaEntry, number>();
      const sinceDayUtc = params.sinceDayUtc;
      this.dayBuckets.forEach((bucket, dayUtc) => {
        if (sinceDayUtc !== undefined && dayUtc < sinceDayUtc) {
          return;
        }
        bucket.viewsByRoute.forEach((views, meta) => {
          if (kindFilter && !kindFilter.has(meta.entityKind)) {
            return;
          }
          aggregated.set(meta, (aggregated.get(meta) ?? 0) + views);
        });
      });
      aggregated.forEach((views, meta) => {
        rows.push({
          route_key: meta.routeKey,
          entity_kind: meta.entityKind,
          entity_slug: meta.entitySlug,
          views,
        });
      });
    }

    rows.sort(compareTopRows);
    return rows.length > safeLimit ? rows.slice(0, safeLimit) : rows;
  }

  async getTotalViews(params?: { readonly sinceDayUtc?: string }): Promise<number> {
    if (!params?.sinceDayUtc) {
      return this.totalAllTimeViews;
    }
    const sinceDayUtc = params.sinceDayUtc;
    if (this.earliestDayUtc !== null && sinceDayUtc <= this.earliestDayUtc) {
      return this.totalAllTimeViews;
    }
    let total = 0;
    this.dayBuckets.forEach((bucket, dayUtc) => {
      if (dayUtc >= sinceDayUtc) {
        total += bucket.totalViews;
      }
    });
    return total;
  }

  async getPageTotalViews(routeKey: string): Promise<number> {
    return this.routesByKey.get(routeKey)?.totalViews ?? 0;
  }

  private readCacheTotalsSync(sinceDayUtc?: string): ObservabilityCacheTotals {
    let hits = 0;
    let misses = 0;
    let notModified = 0;
    this.cacheByDay.forEach((entry, dayUtc) => {
      if (sinceDayUtc !== undefined && dayUtc < sinceDayUtc) {
        return;
      }
      hits += entry.hits;
      misses += entry.misses;
      notModified += entry.notModified;
    });
    return { hits, misses, not_modified: notModified };
  }

  async getCacheTotals(params?: { readonly sinceDayUtc?: string }): Promise<ObservabilityCacheTotals> {
    return this.readCacheTotalsSync(params?.sinceDayUtc);
  }

  async getStatsSummary(params: PageVisitStatsSummaryRequest): Promise<PageVisitStatsSummary> {
    let views7d = 0;
    let views30d = 0;
    const dailySeries: DailyVisitPoint[] = [];

    const windowSince = params.windowSince;
    const coversAllDays =
      windowSince === undefined || (this.earliestDayUtc !== null && windowSince <= this.earliestDayUtc);
    const windowedViews = coversAllDays ? null : new Map<RouteMetaEntry, number>();

    this.dayBuckets.forEach((bucket, dayUtc) => {
      const dayViews = bucket.totalViews;
      if (dayUtc >= params.since7d) {
        views7d += dayViews;
      }
      if (dayUtc >= params.since30d) {
        views30d += dayViews;
      }
      if (dayUtc >= params.trendSince && dayUtc <= params.trendUntil) {
        dailySeries.push({ day_utc: dayUtc, views: dayViews });
      }
      if (windowedViews !== null && (windowSince === undefined || dayUtc >= windowSince)) {
        bucket.viewsByRoute.forEach((views, meta) => {
          windowedViews.set(meta, (windowedViews.get(meta) ?? 0) + views);
        });
      }
    });
    dailySeries.sort((a, b) => a.day_utc.localeCompare(b.day_utc));

    const routeRows: PageVisitTopRow[] = [];
    const personRows: PageVisitTopRow[] = [];
    const placeRows: PageVisitTopRow[] = [];
    const narrativeRows: PageVisitTopRow[] = [];

    const pushRow = (meta: RouteMetaEntry, views: number): void => {
      const row: PageVisitTopRow = {
        route_key: meta.routeKey,
        entity_kind: meta.entityKind,
        entity_slug: meta.entitySlug,
        views,
      };
      if (meta.entityKind === 'person') {
        personRows.push(row);
      } else if (meta.entityKind === 'place') {
        placeRows.push(row);
      } else if (meta.entityKind === 'narrative') {
        narrativeRows.push(row);
      } else {
        routeRows.push(row);
      }
    };

    if (windowedViews === null) {
      this.routesByKey.forEach((meta) => {
        pushRow(meta, meta.totalViews);
      });
    } else {
      windowedViews.forEach((views, meta) => {
        pushRow(meta, views);
      });
    }

    routeRows.sort(compareTopRows);
    personRows.sort(compareTopRows);
    placeRows.sort(compareTopRows);
    narrativeRows.sort(compareTopRows);

    const safeTopAll = Math.max(0, params.topPagesLimit);
    const safeTopKind = Math.max(0, params.topByKindLimit);

    let topAll: PageVisitTopRow[];
    if (safeTopAll === 0) {
      topAll = [];
    } else {
      const mergedCandidates: PageVisitTopRow[] = [
        ...routeRows.slice(0, safeTopAll),
        ...personRows.slice(0, safeTopAll),
        ...placeRows.slice(0, safeTopAll),
        ...narrativeRows.slice(0, safeTopAll),
      ];
      mergedCandidates.sort(compareTopRows);
      topAll =
        mergedCandidates.length > safeTopAll ? mergedCandidates.slice(0, safeTopAll) : mergedCandidates;
    }

    return {
      views7d,
      views30d,
      viewsAllTime: this.totalAllTimeViews,
      dailySeries,
      topAll,
      topPeople: personRows.length > safeTopKind ? personRows.slice(0, safeTopKind) : personRows,
      topPlaces: placeRows.length > safeTopKind ? placeRows.slice(0, safeTopKind) : placeRows,
      topNarratives: narrativeRows.length > safeTopKind ? narrativeRows.slice(0, safeTopKind) : narrativeRows,
      cacheTotals: this.readCacheTotalsSync(windowSince),
    };
  }

  clear(): void {
    this.routesByKey.clear();
    this.dayBuckets.clear();
    this.cacheByDay.clear();
    this.totalAllTimeViews = 0;
    this.earliestDayUtc = null;
  }
}

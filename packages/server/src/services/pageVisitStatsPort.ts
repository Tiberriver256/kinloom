export type PageVisitEntityKind = 'route' | 'person' | 'place' | 'narrative';

export interface DailyVisitPoint {
  readonly day_utc: string;
  readonly views: number;
}

export interface PageVisitIncrementInput {
  readonly routeKey: string;
  readonly entityKind: PageVisitEntityKind;
  readonly entitySlug: string | null;
  readonly dayUtc: string;
  readonly delta?: number;
}

export interface PageVisitTopRow {
  readonly route_key: string;
  readonly entity_kind: PageVisitEntityKind;
  readonly entity_slug: string | null;
  readonly views: number;
}

export type ObservabilityCacheOutcome = 'hit' | 'miss' | 'not_modified';

export interface ObservabilityCacheTotals {
  readonly hits: number;
  readonly misses: number;
  readonly not_modified: number;
}

export interface PageVisitStatsSummaryRequest {
  readonly since7d: string;
  readonly since30d: string;
  readonly windowSince?: string | undefined;
  readonly trendSince: string;
  readonly trendUntil: string;
  readonly topPagesLimit: number;
  readonly topByKindLimit: number;
}

export interface PageVisitStatsSummary {
  readonly views7d: number;
  readonly views30d: number;
  readonly viewsAllTime: number;
  readonly dailySeries: readonly DailyVisitPoint[];
  readonly topAll: readonly PageVisitTopRow[];
  readonly topPeople: readonly PageVisitTopRow[];
  readonly topPlaces: readonly PageVisitTopRow[];
  readonly topNarratives: readonly PageVisitTopRow[];
  readonly cacheTotals: ObservabilityCacheTotals;
}

export interface PageVisitStatsStore {
  readonly adapterKind?: string;
  incrementVisit(input: PageVisitIncrementInput): Promise<void>;
  recordCacheEvent?(input: {
    readonly dayUtc: string;
    readonly outcome: ObservabilityCacheOutcome;
  }): Promise<void>;
  getDailySeries(params: {
    readonly sinceDayUtc: string;
    readonly untilDayUtc: string;
  }): Promise<readonly DailyVisitPoint[]>;
  getTopPages(params: {
    readonly sinceDayUtc?: string | undefined;
    readonly entityKinds?: readonly PageVisitEntityKind[];
    readonly limit: number;
  }): Promise<readonly PageVisitTopRow[]>;
  getTotalViews(params?: { readonly sinceDayUtc?: string | undefined }): Promise<number>;
  getPageTotalViews(routeKey: string): Promise<number>;
  getCacheTotals?(params?: { readonly sinceDayUtc?: string | undefined }): Promise<ObservabilityCacheTotals>;
  getStatsSummary?(params: PageVisitStatsSummaryRequest): Promise<PageVisitStatsSummary>;
}

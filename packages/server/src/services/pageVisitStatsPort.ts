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
}

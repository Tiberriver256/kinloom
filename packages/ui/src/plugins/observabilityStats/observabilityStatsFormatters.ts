import type {
  TopPagesCategoryFilter,
  UiAdminObservabilityStats,
  UiObservabilityStatsWindow,
} from '../../lib/observabilityStatsModel.js';

export type ToggleFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

export const WINDOW_OPTIONS: readonly {
  readonly value: UiObservabilityStatsWindow;
  readonly label: string;
}[] = [
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
  { value: 'all', label: 'All Time' },
];

export const CATEGORY_OPTIONS: readonly { readonly value: TopPagesCategoryFilter; readonly label: string }[] =
  [
    { value: 'all', label: 'All Pages' },
    { value: 'people', label: 'Ancestors' },
    { value: 'places', label: 'Places' },
    { value: 'narratives', label: 'Narratives' },
  ];

export function parseObsWindowParam(
  raw: string | null,
  fallback: UiObservabilityStatsWindow
): UiObservabilityStatsWindow {
  return raw === '7d' || raw === '30d' || raw === 'all' ? raw : fallback;
}

export function parseObsCatParam(raw: string | null): TopPagesCategoryFilter {
  return raw === 'people' || raw === 'places' || raw === 'narratives' ? raw : 'all';
}

export function formatTabularUtcDateTime(iso: string): string {
  const parsed = new Date(iso);
  if (Number.isNaN(parsed.getTime())) {
    return iso;
  }
  const yyyy = String(parsed.getUTCFullYear()).padStart(4, '0');
  const mm = String(parsed.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(parsed.getUTCDate()).padStart(2, '0');
  const hh = String(parsed.getUTCHours()).padStart(2, '0');
  const min = String(parsed.getUTCMinutes()).padStart(2, '0');
  return `${yyyy}-${mm}-${dd} · ${hh}:${min}\u00A0UTC`;
}

export function formatPrivacyModeLabel(rawMode: string): string {
  if (rawMode === 'aggregate-cookie-free') {
    return 'Cookie-free aggregate';
  }
  return rawMode;
}

export function format7dComparativeMeta(views7d: number, views30d: number): string {
  const avg7d = views7d / 7;
  const avg30d = views30d / 30;
  const paceStr = `${avg7d.toFixed(1)} visits/day`;
  if (views30d <= 0 || avg30d <= 0) {
    return `${paceStr} · Rolling 7 UTC days`;
  }
  const deltaPct = Math.round(((avg7d - avg30d) / avg30d) * 100);
  if (deltaPct === 0) {
    return `${paceStr} · Steady vs 30d pace`;
  }
  const sign = deltaPct > 0 ? '+' : '';
  return `${paceStr} · ${sign}${deltaPct}% vs 30d pace`;
}

export function format30dComparativeMeta(views30d: number, viewsAllTime: number): string {
  const avg30d = views30d / 30;
  const paceStr = `${avg30d.toFixed(1)} visits/day`;
  if (viewsAllTime <= 0) {
    return `${paceStr} · Rolling 30 UTC days`;
  }
  const sharePct = Math.min(100, Math.max(0, (views30d * 100) / viewsAllTime));
  return `${paceStr} · ${sharePct.toFixed(1)}% of all-time`;
}

export function computeWindowVisitsDenominator(
  stats: UiAdminObservabilityStats | null,
  activeWindow: UiObservabilityStatsWindow,
  visibleTopPages: readonly { readonly views: number }[]
): number {
  if (!stats) {
    return 0;
  }
  const windowTotal =
    activeWindow === '7d'
      ? stats.totals.views_7d
      : activeWindow === '30d'
        ? stats.totals.views_30d
        : stats.totals.views_all_time;
  const sumVisible = visibleTopPages.reduce((acc, row) => acc + row.views, 0);
  return Math.max(windowTotal, sumVisible);
}

export function getToggleFeedbackClass(kind: ToggleFeedback['kind']): string {
  if (kind === 'success') {
    return 'obs-status-msg is-success';
  }
  if (kind === 'error') {
    return 'obs-status-msg is-error';
  }
  return 'obs-status-msg';
}

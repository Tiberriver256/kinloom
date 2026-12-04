import type React from 'react';
import { useCallback, useEffect, useId, useMemo, useState } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import {
  buildDailyTrendChartGeometry,
  formatCacheHitRatio,
  formatEntityKindLabel,
  formatVisitCount,
  OBSERVABILITY_STATS_SERVER_PLUGIN_ID,
  selectTopPagesByCategory,
  type TopPagesCategoryFilter,
  type UiAdminObservabilityStats,
  type UiObservabilityStatsWindow,
} from '../../lib/observabilityStatsModel.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import { useKinloomPlugins } from '../PluginContext.js';
import styles from './ObservabilityStats.module.css';
import { useObservabilityStatsContext } from './ObservabilityStatsContext.js';

type ToggleFeedback =
  | { readonly kind: 'idle' }
  | { readonly kind: 'success'; readonly message: string }
  | { readonly kind: 'error'; readonly message: string };

const WINDOW_OPTIONS: readonly { readonly value: UiObservabilityStatsWindow; readonly label: string }[] = [
  { value: '7d', label: '7 Days' },
  { value: '30d', label: '30 Days' },
  { value: 'all', label: 'All Time' },
];

const CATEGORY_OPTIONS: readonly { readonly value: TopPagesCategoryFilter; readonly label: string }[] = [
  { value: 'all', label: 'All Pages' },
  { value: 'people', label: 'Ancestors' },
  { value: 'places', label: 'Places' },
  { value: 'narratives', label: 'Narratives' },
];

function parseObsWindowParam(
  raw: string | null,
  fallback: UiObservabilityStatsWindow
): UiObservabilityStatsWindow {
  return raw === '7d' || raw === '30d' || raw === 'all' ? raw : fallback;
}

function parseObsCatParam(raw: string | null): TopPagesCategoryFilter {
  return raw === 'people' || raw === 'places' || raw === 'narratives' ? raw : 'all';
}

function formatTabularUtcDateTime(iso: string): string {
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

function formatPrivacyModeLabel(rawMode: string): string {
  if (rawMode === 'aggregate-cookie-free') {
    return 'Cookie-free aggregate';
  }
  return rawMode;
}

function format7dComparativeMeta(views7d: number, views30d: number): string {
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

function format30dComparativeMeta(views30d: number, viewsAllTime: number): string {
  const avg30d = views30d / 30;
  const paceStr = `${avg30d.toFixed(1)} visits/day`;
  if (viewsAllTime <= 0) {
    return `${paceStr} · Rolling 30 UTC days`;
  }
  const sharePct = Math.min(100, Math.max(0, (views30d * 100) / viewsAllTime));
  return `${paceStr} · ${sharePct.toFixed(1)}% of all-time`;
}

interface ObservabilityStatsPanelContentProps {
  readonly activeWindow: UiObservabilityStatsWindow;
  readonly categoryFilter: TopPagesCategoryFilter;
  readonly onSelectWindow: (nextWin: UiObservabilityStatsWindow) => void;
  readonly onSelectCategory: (nextCat: TopPagesCategoryFilter) => void;
}

const ObservabilityStatsPanelContent: React.FC<ObservabilityStatsPanelContentProps> = ({
  activeWindow,
  categoryFilter,
  onSelectWindow: handleSelectWindow,
  onSelectCategory: handleSelectCategory,
}) => {
  const { client, setShowPublicBadges } = useObservabilityStatsContext();
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();
  const idPrefix = useId();

  const [stats, setStats] = useState<UiAdminObservabilityStats | null>(null);
  const [endpointDisabled, setEndpointDisabled] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<boolean>(false);
  const [toggleFeedback, setToggleFeedback] = useState<ToggleFeedback>({ kind: 'idle' });

  const loadStats = useCallback(
    async (win: UiObservabilityStatsWindow, signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const result = await client.getAdminStats(win, signal ? { signal } : {});
        if (signal?.aborted) {
          return;
        }
        if (result === null) {
          setStats(null);
          setEndpointDisabled(true);
        } else {
          setEndpointDisabled(false);
          setStats(result);
          setShowPublicBadges(result.public_badges_enabled);
        }
      } catch (err) {
        if (signal?.aborted) {
          return;
        }
        setError(err instanceof Error ? err.message : String(err));
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client, setShowPublicBadges]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(activeWindow, controller.signal);
    return () => {
      controller.abort();
    };
  }, [activeWindow, loadStats]);

  useEffect(() => {
    return subscribePluginSettings(OBSERVABILITY_STATS_SERVER_PLUGIN_ID, (evt) => {
      if (evt.source === 'plugin-settings-section') {
        const nextFlag = evt.snapshot?.values['show_public_visit_badges'];
        if (typeof nextFlag === 'boolean') {
          setStats((prev) => (prev ? { ...prev, public_badges_enabled: nextFlag } : prev));
        }
        void loadStats(activeWindow);
      }
    });
  }, [subscribePluginSettings, activeWindow, loadStats]);

  const handleTogglePublicBadges = async (nextChecked: boolean): Promise<void> => {
    if (toggling) {
      return;
    }
    setToggling(true);
    setToggleFeedback({ kind: 'idle' });
    try {
      const saved = await client.setPublicBadgesEnabled(nextChecked);
      setShowPublicBadges(saved);
      setStats((prev) => (prev ? { ...prev, public_badges_enabled: saved } : prev));
      notifyPluginSettingsUpdated({
        pluginId: OBSERVABILITY_STATS_SERVER_PLUGIN_ID,
        source: 'plugin-panel',
      });
      setToggleFeedback({
        kind: 'success',
        message: saved ? 'Public visit counts enabled.' : 'Public visit counts hidden.',
      });
    } catch (err) {
      setToggleFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setToggling(false);
    }
  };

  const chart = useMemo(() => buildDailyTrendChartGeometry(stats?.daily_trend ?? []), [stats?.daily_trend]);

  const visibleTopPages = useMemo(
    () => (stats ? selectTopPagesByCategory(stats, categoryFilter) : []),
    [stats, categoryFilter]
  );

  const windowVisitsDenominator = useMemo(() => {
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
  }, [stats, activeWindow, visibleTopPages]);

  const peakBar = useMemo(() => {
    if (chart.peakViews <= 0) {
      return null;
    }
    return chart.bars.find((b) => b.views === chart.peakViews) ?? null;
  }, [chart]);

  const headingId = `${idPrefix}-heading`;
  const chartTitleId = `${idPrefix}-chart-title`;
  const chartDescId = `${idPrefix}-chart-desc`;
  const tableHeadingId = `${idPrefix}-top-pages`;
  const switchId = `${idPrefix}-public-badges`;
  const midY = Math.round((chart.chartTop + chart.chartBottom) / 2);
  const dailyChartAvg = chart.bars.length > 0 ? chart.totalViews / chart.bars.length : 0;

  return (
    <section
      className={joinClasses(cx(layoutStyles, 'place-map-box'), cx(styles, 'obs-section'))}
      aria-labelledby={headingId}
      data-testid="admin-observability-stats"
    >
      <div className={cx(styles, 'obs-header')}>
        <div className={cx(styles, 'obs-header-copy')}>
          <h2 id={headingId} className={cx(wikiPanelStyles, 'wiki-section-title')}>
            Archive Traffic &amp; Page Visit Stats
          </h2>
          <p className={cx(styles, 'obs-subtitle')}>
            Cookie-free, aggregate server-instance visit counts per route and UTC day. Zero cookies, zero IP
            storage, zero user fingerprinting, and strict exclusion of living relatives.
          </p>
        </div>
        <div className={cx(styles, 'obs-controls')}>
          <div className={cx(styles, 'obs-window-group')} role="group" aria-label="Traffic window">
            {WINDOW_OPTIONS.map((opt) => (
              <button
                key={opt.value}
                type="button"
                aria-pressed={activeWindow === opt.value}
                className={cx(controlStyles, `pill-btn ${activeWindow === opt.value ? 'active' : ''}`)}
                onClick={() => {
                  handleSelectWindow(opt.value);
                }}
              >
                {opt.label}
              </button>
            ))}
          </div>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
            disabled={loading}
            onClick={() => {
              void loadStats(activeWindow);
            }}
          >
            {loading ? 'Refreshing…' : 'Refresh Stats'}
          </button>
        </div>
      </div>

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          <p>Could not load page visit stats: {error}</p>
        </div>
      )}

      {endpointDisabled && !error && (
        <p className={cx(controlStyles, 'empty-ring-note')} data-testid="obs-stats-disabled-note">
          Page visit stats are currently disabled on this server instance. Register{' '}
          <code translate="no">createPageVisitStatsPlugin()</code> on the server to enable aggregate tracking.
        </p>
      )}

      {loading && !stats && !endpointDisabled && !error && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading page visit stats…</p>
      )}

      {stats && (
        <>
          <div className={cx(styles, 'obs-kpi-grid')}>
            <div className={cx(styles, 'obs-kpi-card')}>
              <span className={cx(styles, 'obs-kpi-label')}>Visits (7d)</span>
              <span className={cx(styles, 'obs-kpi-value')} data-testid="obs-views-7d" translate="no">
                {formatVisitCount(stats.totals.views_7d)}
              </span>
              <span className={cx(styles, 'obs-kpi-meta')} translate="no">
                {format7dComparativeMeta(stats.totals.views_7d, stats.totals.views_30d)}
              </span>
            </div>
            <div className={cx(styles, 'obs-kpi-card')}>
              <span className={cx(styles, 'obs-kpi-label')}>Visits (30d)</span>
              <span className={cx(styles, 'obs-kpi-value')} data-testid="obs-views-30d" translate="no">
                {formatVisitCount(stats.totals.views_30d)}
              </span>
              <span className={cx(styles, 'obs-kpi-meta')} translate="no">
                {format30dComparativeMeta(stats.totals.views_30d, stats.totals.views_all_time)}
              </span>
            </div>
            <div className={cx(styles, 'obs-kpi-card')}>
              <span className={cx(styles, 'obs-kpi-label')}>All-Time Visits</span>
              <span className={cx(styles, 'obs-kpi-value')} data-testid="obs-views-all" translate="no">
                {formatVisitCount(stats.totals.views_all_time)}
              </span>
              <span className={cx(styles, 'obs-kpi-meta')}>
                Updated{' '}
                <time dateTime={stats.generated_at} title={stats.generated_at} translate="no">
                  {formatTabularUtcDateTime(stats.generated_at)}
                </time>
              </span>
            </div>
            <div className={cx(styles, 'obs-kpi-card')}>
              <span className={cx(styles, 'obs-kpi-label')}>Bundle Revision</span>
              <span className={cx(styles, 'obs-kpi-value')} data-testid="obs-bundle-rev" translate="no">
                r{stats.bundle_revision}
              </span>
              <span className={cx(styles, 'obs-kpi-meta')}>{formatPrivacyModeLabel(stats.privacy_mode)}</span>
            </div>
            <div className={cx(styles, 'obs-kpi-card')}>
              <span className={cx(styles, 'obs-kpi-label')}>Cache Hit Ratio</span>
              <span className={cx(styles, 'obs-kpi-value')} data-testid="obs-cache-ratio" translate="no">
                {formatCacheHitRatio(stats.cache, stats.workers_observability_paired)}
              </span>
              <span className={cx(styles, 'obs-kpi-meta')}>
                {stats.workers_observability_paired
                  ? 'Paired with Workers Observability'
                  : 'Standalone server counter'}
              </span>
            </div>
          </div>

          <div className={cx(styles, 'obs-panel-block')}>
            <div className={cx(styles, 'obs-block-head')}>
              <h3 className={cx(styles, 'obs-block-title')}>Daily Visit Trend (UTC)</h3>
              <span className={cx(styles, 'obs-block-meta')} translate="no">
                {`Peak: ${formatVisitCount(chart.peakViews)}\u00A0visits/day · Avg: ${dailyChartAvg.toFixed(1)}\u00A0visits/day · Total: ${formatVisitCount(chart.totalViews)}\u00A0visits`}
              </span>
            </div>
            <div className={cx(styles, 'obs-chart-card')}>
              <svg
                className={cx(styles, 'obs-chart-svg')}
                viewBox={`0 0 ${chart.viewBoxWidth} ${chart.viewBoxHeight}`}
                role="img"
                aria-labelledby={`${chartTitleId} ${chartDescId}`}
                data-testid="obs-daily-trend-chart"
              >
                <title id={chartTitleId}>Daily archive visit trend</title>
                <desc id={chartDescId}>
                  Zero-baseline bar chart of aggregate page visits across {chart.bars.length} UTC days,
                  totaling {chart.totalViews} visits with a daily peak of {chart.peakViews} visits.
                </desc>
                <line
                  x1={12}
                  y1={chart.chartTop}
                  x2={chart.viewBoxWidth - 12}
                  y2={chart.chartTop}
                  className={cx(styles, 'obs-chart-gridline')}
                />
                <line
                  x1={12}
                  y1={midY}
                  x2={chart.viewBoxWidth - 12}
                  y2={midY}
                  className={cx(styles, 'obs-chart-gridline')}
                />
                <line
                  x1={12}
                  y1={chart.chartBottom}
                  x2={chart.viewBoxWidth - 12}
                  y2={chart.chartBottom}
                  className={cx(styles, 'obs-chart-baseline')}
                />

                {chart.bars.map((bar) => {
                  const sharePct =
                    chart.totalViews > 0 ? ((bar.views * 100) / chart.totalViews).toFixed(1) : '0.0';
                  const unitLabel = bar.views === 1 ? 'visit' : 'visits';
                  const peakNote = chart.peakViews > 0 && bar.views === chart.peakViews ? ' · Peak day' : '';
                  const tooltipText = `${bar.dayUtc} (UTC): ${formatVisitCount(bar.views)} ${unitLabel} (${sharePct}% of window${peakNote})`;
                  return (
                    <g key={bar.dayUtc}>
                      {/* Full-height transparent hover target so even 0-visit days expose contextualized tooltips */}
                      <rect
                        x={bar.x}
                        y={chart.chartTop}
                        width={bar.width}
                        height={chart.chartBottom - chart.chartTop}
                        fill="transparent"
                      >
                        <title>{tooltipText}</title>
                      </rect>
                      {bar.height > 0 && (
                        <rect
                          x={bar.x}
                          y={bar.y}
                          width={bar.width}
                          height={bar.height}
                          rx={2}
                          className={cx(styles, 'obs-chart-bar')}
                        >
                          <title>{tooltipText}</title>
                        </rect>
                      )}
                      {bar.showAxisLabel && (
                        <text
                          x={bar.x + bar.width / 2}
                          y={chart.chartBottom + 18}
                          textAnchor="middle"
                          className={cx(styles, 'obs-chart-axis-label')}
                        >
                          {bar.shortLabel}
                        </text>
                      )}
                    </g>
                  );
                })}

                {/* Direct Y-axis reference scale labels with text halo so gridlines never obscure numerals */}
                <text
                  x={14}
                  y={chart.chartTop + 9}
                  textAnchor="start"
                  className={cx(styles, 'obs-chart-scale-label')}
                >
                  {`${formatVisitCount(Math.max(chart.peakViews, 1))} visits`}
                </text>
                {chart.peakViews >= 2 && (
                  <text
                    x={14}
                    y={midY - 4}
                    textAnchor="start"
                    className={cx(styles, 'obs-chart-scale-label')}
                  >
                    {formatVisitCount(Math.round(chart.peakViews / 2))}
                  </text>
                )}
                <text
                  x={4}
                  y={chart.chartBottom - 4}
                  textAnchor="start"
                  className={cx(styles, 'obs-chart-scale-label')}
                >
                  0
                </text>

                {peakBar && peakBar.x > 96 && (
                  <text
                    x={Math.min(chart.viewBoxWidth - 14, Math.max(96, peakBar.x + peakBar.width / 2))}
                    y={Math.max(11, peakBar.y - 4)}
                    textAnchor="middle"
                    className={cx(styles, 'obs-chart-direct-label')}
                  >
                    {formatVisitCount(peakBar.views)}
                  </text>
                )}
              </svg>
            </div>
          </div>

          <div className={cx(styles, 'obs-panel-block')}>
            <div className={cx(styles, 'obs-block-head')}>
              <h3 id={tableHeadingId} className={cx(styles, 'obs-block-title')}>
                Top Visited Pages
              </h3>
              <div className={cx(styles, 'obs-window-group')} role="group" aria-label="Filter top pages">
                {CATEGORY_OPTIONS.map((cat) => (
                  <button
                    key={cat.value}
                    type="button"
                    aria-pressed={categoryFilter === cat.value}
                    className={cx(controlStyles, `pill-btn ${categoryFilter === cat.value ? 'active' : ''}`)}
                    onClick={() => {
                      handleSelectCategory(cat.value);
                    }}
                  >
                    {cat.label}
                  </button>
                ))}
              </div>
            </div>

            {visibleTopPages.length === 0 ? (
              <p className={cx(controlStyles, 'empty-ring-note')}>
                No recorded visits for this category in the selected window yet.
              </p>
            ) : (
              <div
                // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable responsive table region requires keyboard scroll access per modern-web-guidance.
                tabIndex={0}
                role="region"
                aria-labelledby={tableHeadingId}
                className={cx(styles, 'obs-table-wrapper')}
              >
                <table className={cx(styles, 'obs-table')} data-testid="obs-top-pages-table">
                  <thead>
                    <tr>
                      <th scope="col">Page</th>
                      <th scope="col">Type</th>
                      <th scope="col">Route</th>
                      <th scope="col" className={cx(styles, 'obs-table-num')}>
                        Visits
                      </th>
                      <th scope="col" className={cx(styles, 'obs-table-num')}>
                        Window Share
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {visibleTopPages.map((row) => {
                      const sharePct =
                        windowVisitsDenominator > 0
                          ? Math.min(100, Math.max(0, (row.views * 100) / windowVisitsDenominator))
                          : 0;
                      const unit = row.views === 1 ? 'visit' : 'visits';
                      return (
                        <tr key={row.route_key}>
                          <th scope="row" className={cx(styles, 'obs-nowrap-title')}>
                            {row.title}
                          </th>
                          <td data-label="Type">
                            <span className={cx(styles, 'obs-kind-pill')}>
                              {formatEntityKindLabel(row.entity_kind)}
                            </span>
                          </td>
                          <td data-label="Route" className={cx(styles, 'obs-mono')} translate="no">
                            {row.route_key}
                          </td>
                          <td data-label="Visits" className={cx(styles, 'obs-table-num')} translate="no">
                            {formatVisitCount(row.views)}
                          </td>
                          <td
                            data-label="Window Share"
                            className={cx(styles, 'obs-table-num')}
                            translate="no"
                            title={`${formatVisitCount(row.views)} ${unit} · ${sharePct.toFixed(1)}% of ${activeWindow === 'all' ? 'all-time' : activeWindow} visits`}
                          >
                            <span className={cx(styles, 'obs-share-cell')}>
                              <span className={cx(styles, 'obs-share-track')} aria-hidden="true">
                                <span
                                  className={cx(styles, 'obs-share-fill')}
                                  style={{ width: `${sharePct}%` }}
                                />
                              </span>
                              <span className={cx(styles, 'obs-share-pct')}>{sharePct.toFixed(1)}%</span>
                            </span>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>

          <div className={cx(styles, 'obs-pref-box')}>
            <div className={cx(styles, 'obs-switch-bar')}>
              <label htmlFor={switchId} className={cx(styles, 'obs-switch-row')}>
                <input
                  id={switchId}
                  type="checkbox"
                  role="switch"
                  aria-checked={stats.public_badges_enabled}
                  checked={stats.public_badges_enabled}
                  disabled={toggling}
                  className={cx(styles, 'obs-switch-input')}
                  data-testid="obs-public-badges-switch"
                  onChange={(e) => {
                    void handleTogglePublicBadges(e.target.checked);
                  }}
                />
                <span className={cx(styles, 'obs-switch-label')}>
                  Show subtle visit counts on deceased person, place, and narrative pages
                </span>
              </label>
              <span
                role="status"
                aria-live="polite"
                className={cx(
                  styles,
                  toggleFeedback.kind === 'success'
                    ? 'obs-status-msg is-success'
                    : toggleFeedback.kind === 'error'
                      ? 'obs-status-msg is-error'
                      : 'obs-status-msg'
                )}
              >
                {toggleFeedback.kind === 'idle' ? '' : toggleFeedback.message}
              </span>
            </div>
            <p className={cx(styles, 'obs-pref-help')}>
              We strictly exclude living relatives from visit storage, top pages, and public badges regardless
              of this toggle.
            </p>
          </div>
        </>
      )}
    </section>
  );
};

const RouterObservabilityStatsPanel: React.FC<{
  readonly defaultWindow: UiObservabilityStatsWindow;
}> = ({ defaultWindow }) => {
  const location = useLocation();
  const navigate = useNavigate();

  const { activeWindow, categoryFilter } = useMemo(() => {
    const params = new URLSearchParams(location.search);
    return {
      activeWindow: parseObsWindowParam(params.get('obsWin'), defaultWindow),
      categoryFilter: parseObsCatParam(params.get('obsCat')),
    };
  }, [location.search, defaultWindow]);

  const writeUrl = useCallback(
    (nextWin: UiObservabilityStatsWindow, nextCat: TopPagesCategoryFilter): void => {
      const next = new URLSearchParams(location.search);
      if (nextWin === defaultWindow) {
        next.delete('obsWin');
      } else {
        next.set('obsWin', nextWin);
      }
      if (nextCat === 'all') {
        next.delete('obsCat');
      } else {
        next.set('obsCat', nextCat);
      }
      const nextSearch = next.toString();
      navigate(
        {
          pathname: location.pathname,
          search: nextSearch ? `?${nextSearch}` : '',
          hash: location.hash,
        },
        { replace: true }
      );
    },
    [defaultWindow, location.hash, location.pathname, location.search, navigate]
  );

  const handleSelectWindow = useCallback(
    (nextWin: UiObservabilityStatsWindow): void => {
      writeUrl(nextWin, categoryFilter);
    },
    [writeUrl, categoryFilter]
  );

  const handleSelectCategory = useCallback(
    (nextCat: TopPagesCategoryFilter): void => {
      writeUrl(activeWindow, nextCat);
    },
    [writeUrl, activeWindow]
  );

  return (
    <ObservabilityStatsPanelContent
      activeWindow={activeWindow}
      categoryFilter={categoryFilter}
      onSelectWindow={handleSelectWindow}
      onSelectCategory={handleSelectCategory}
    />
  );
};

const StandaloneObservabilityStatsPanel: React.FC<{
  readonly defaultWindow: UiObservabilityStatsWindow;
}> = ({ defaultWindow }) => {
  const [activeWindow, setActiveWindow] = useState<UiObservabilityStatsWindow>(defaultWindow);
  const [categoryFilter, setCategoryFilter] = useState<TopPagesCategoryFilter>('all');

  return (
    <ObservabilityStatsPanelContent
      activeWindow={activeWindow}
      categoryFilter={categoryFilter}
      onSelectWindow={setActiveWindow}
      onSelectCategory={setCategoryFilter}
    />
  );
};

export const ObservabilityStatsPanel: React.FC = () => {
  const { defaultWindow } = useObservabilityStatsContext();
  const inRouter = useInRouterContext();
  if (inRouter) {
    return <RouterObservabilityStatsPanel defaultWindow={defaultWindow} />;
  }
  return <StandaloneObservabilityStatsPanel defaultWindow={defaultWindow} />;
};

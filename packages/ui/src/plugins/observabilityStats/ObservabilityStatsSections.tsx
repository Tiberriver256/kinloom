import type React from 'react';
import { useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import {
  buildDailyTrendChartGeometry,
  formatCacheHitRatio,
  formatEntityKindLabel,
  formatVisitCount,
  selectTopPagesByCategory,
  type TopPagesCategoryFilter,
  type UiAdminObservabilityStats,
  type UiObservabilityStatsWindow,
} from '../../lib/observabilityStatsModel.js';
import controlStyles from '../../styles/Controls.module.css';
import styles from './ObservabilityStats.module.css';
import {
  CATEGORY_OPTIONS,
  computeWindowVisitsDenominator,
  format7dComparativeMeta,
  format30dComparativeMeta,
  formatPrivacyModeLabel,
  formatTabularUtcDateTime,
  getToggleFeedbackClass,
  type ToggleFeedback,
} from './observabilityStatsFormatters.js';

export const ObservabilityKpiGrid: React.FC<{ readonly stats: UiAdminObservabilityStats }> = ({ stats }) => (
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
      <span className={cx(styles, 'obs-kpi-label')}>Archive Revision</span>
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
        {stats.workers_observability_paired ? 'Enhanced visit tracking' : 'Built-in visit counter'}
      </span>
    </div>
  </div>
);

interface ObservabilityDailyTrendChartProps {
  readonly dailyTrend: UiAdminObservabilityStats['daily_trend'];
  readonly chartTitleId: string;
  readonly chartDescId: string;
}

export const ObservabilityDailyTrendChart: React.FC<ObservabilityDailyTrendChartProps> = ({
  dailyTrend,
  chartTitleId,
  chartDescId,
}) => {
  const chart = useMemo(() => buildDailyTrendChartGeometry(dailyTrend), [dailyTrend]);
  const dailyRows = useMemo(
    () =>
      chart.bars.map((bar) => {
        const sharePct = chart.totalViews > 0 ? ((bar.views * 100) / chart.totalViews).toFixed(1) : '0.0';
        const isPeak = chart.peakViews > 0 && bar.views === chart.peakViews;
        const unitLabel = bar.views === 1 ? 'visit' : 'visits';
        const peakNote = isPeak ? ' · Peak day' : '';
        const tooltipText = `${bar.dayUtc} (UTC): ${formatVisitCount(bar.views)} ${unitLabel} (${sharePct}% of window${peakNote})`;
        return { bar, sharePct, isPeak, tooltipText };
      }),
    [chart]
  );
  const peakBar = useMemo(() => {
    if (chart.peakViews <= 0) {
      return null;
    }
    return chart.bars.find((b) => b.views === chart.peakViews) ?? null;
  }, [chart]);

  const midY = Math.round((chart.chartTop + chart.chartBottom) / 2);
  const dailyChartAvg = chart.bars.length > 0 ? chart.totalViews / chart.bars.length : 0;
  const tableCaptionId = `${chartDescId}-table-caption`;
  const dayCountLabel = dailyRows.length === 1 ? '1 day' : `${dailyRows.length} days`;

  return (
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
            Bar chart of aggregate page visits across {chart.bars.length} UTC days, totaling{' '}
            {chart.totalViews} visits with a daily peak of {chart.peakViews} visits. Expand the daily visit
            data table below for per-day counts and window shares.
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

          {dailyRows.map(({ bar, tooltipText }) => (
            <g key={bar.dayUtc}>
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
          ))}

          <text
            x={14}
            y={chart.chartTop + 9}
            textAnchor="start"
            className={cx(styles, 'obs-chart-scale-label')}
          >
            {`${formatVisitCount(Math.max(chart.peakViews, 1))} visits`}
          </text>
          {chart.peakViews >= 2 && (
            <text x={14} y={midY - 4} textAnchor="start" className={cx(styles, 'obs-chart-scale-label')}>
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

      {dailyRows.length === 0 ? (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          No daily visit data recorded for this window yet.
        </p>
      ) : (
        <details className={cx(styles, 'obs-trend-details')}>
          <summary className={cx(styles, 'obs-trend-summary')}>
            View daily visit data table ({dayCountLabel})
          </summary>
          <div
            // biome-ignore lint/a11y/noNoninteractiveTabindex: Scrollable responsive table region requires keyboard scroll access per modern-web-guidance.
            tabIndex={0}
            role="region"
            aria-labelledby={tableCaptionId}
            className={cx(styles, 'obs-table-wrapper')}
          >
            <table className={cx(styles, 'obs-table')} data-testid="obs-daily-trend-table">
              <caption id={tableCaptionId} className="visually-hidden">
                Daily archive visits by UTC date
              </caption>
              <thead>
                <tr>
                  <th scope="col">Date (UTC)</th>
                  <th scope="col" className={cx(styles, 'obs-table-num')}>
                    Visits
                  </th>
                  <th scope="col" className={cx(styles, 'obs-table-num')}>
                    Window Share
                  </th>
                  <th scope="col">Notes</th>
                </tr>
              </thead>
              <tbody>
                {dailyRows.map(({ bar, sharePct, isPeak }) => (
                  <tr key={bar.dayUtc}>
                    <th scope="row" className={cx(styles, 'obs-mono')} translate="no">
                      {bar.dayUtc}
                    </th>
                    <td data-label="Visits" className={cx(styles, 'obs-table-num')} translate="no">
                      {formatVisitCount(bar.views)}
                    </td>
                    <td data-label="Window Share" className={cx(styles, 'obs-table-num')} translate="no">
                      {sharePct}%
                    </td>
                    <td data-label="Notes">
                      {isPeak ? <span className={cx(styles, 'obs-kind-pill')}>Peak day</span> : '—'}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </details>
      )}
    </div>
  );
};

interface ObservabilityTopPagesTableProps {
  readonly stats: UiAdminObservabilityStats;
  readonly activeWindow: UiObservabilityStatsWindow;
  readonly categoryFilter: TopPagesCategoryFilter;
  readonly tableHeadingId: string;
  readonly onSelectCategory: (nextCat: TopPagesCategoryFilter) => void;
}

export const ObservabilityTopPagesTable: React.FC<ObservabilityTopPagesTableProps> = ({
  stats,
  activeWindow,
  categoryFilter,
  tableHeadingId,
  onSelectCategory,
}) => {
  const visibleTopPages = useMemo(
    () => selectTopPagesByCategory(stats, categoryFilter),
    [stats, categoryFilter]
  );
  const windowVisitsDenominator = useMemo(
    () => computeWindowVisitsDenominator(stats, activeWindow, visibleTopPages),
    [stats, activeWindow, visibleTopPages]
  );

  return (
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
                onSelectCategory(cat.value);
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
                          <span className={cx(styles, 'obs-share-fill')} style={{ width: `${sharePct}%` }} />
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
  );
};

interface ObservabilityPublicBadgesPrefBoxProps {
  readonly switchId: string;
  readonly enabled: boolean;
  readonly toggling: boolean;
  readonly feedback: ToggleFeedback;
  readonly onToggle: (nextChecked: boolean) => void;
}

export const ObservabilityPublicBadgesPrefBox: React.FC<ObservabilityPublicBadgesPrefBoxProps> = ({
  switchId,
  enabled,
  toggling,
  feedback,
  onToggle,
}) => (
  <div className={cx(styles, 'obs-pref-box')}>
    <div className={cx(styles, 'obs-switch-bar')}>
      <label htmlFor={switchId} className={cx(styles, 'obs-switch-row')}>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          aria-checked={enabled}
          checked={enabled}
          disabled={toggling}
          className={cx(styles, 'obs-switch-input')}
          data-testid="obs-public-badges-switch"
          onChange={(e) => {
            onToggle(e.target.checked);
          }}
        />
        <span className={cx(styles, 'obs-switch-label')}>
          Show subtle visit counts on deceased person, place, and narrative pages
        </span>
      </label>
      <span role="status" aria-live="polite" className={cx(styles, getToggleFeedbackClass(feedback.kind))}>
        {feedback.kind === 'idle' ? '' : feedback.message}
      </span>
    </div>
    <p className={cx(styles, 'obs-pref-help')}>
      We strictly exclude living relatives from visit storage, top pages, and public badges regardless of this
      toggle.
    </p>
  </div>
);

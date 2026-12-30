import type React from 'react';
import { useCallback, useId, useMemo, useState } from 'react';
import { useInRouterContext, useLocation, useNavigate } from 'react-router-dom';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { cx, joinClasses } from '../../lib/cx.js';
import type {
  TopPagesCategoryFilter,
  UiObservabilityStatsWindow,
} from '../../lib/observabilityStatsModel.js';
import controlStyles from '../../styles/Controls.module.css';
import layoutStyles from '../../styles/Layout.module.css';
import styles from './ObservabilityStats.module.css';
import { useObservabilityStatsContext } from './ObservabilityStatsContext.js';
import {
  ObservabilityDailyTrendChart,
  ObservabilityKpiGrid,
  ObservabilityPublicBadgesPrefBox,
  ObservabilityTopPagesTable,
} from './ObservabilityStatsSections.js';
import { parseObsCatParam, parseObsWindowParam, WINDOW_OPTIONS } from './observabilityStatsFormatters.js';
import { useObservabilityAdminStats } from './useObservabilityAdminStats.js';

interface ObservabilityStatsPanelContentProps {
  readonly activeWindow: UiObservabilityStatsWindow;
  readonly requestedWindow: UiObservabilityStatsWindow | undefined;
  readonly categoryFilter: TopPagesCategoryFilter;
  readonly onSelectWindow: (nextWin: UiObservabilityStatsWindow) => void;
  readonly onSelectCategory: (nextCat: TopPagesCategoryFilter) => void;
}

const ObservabilityStatsPanelContent: React.FC<ObservabilityStatsPanelContentProps> = ({
  activeWindow,
  requestedWindow,
  categoryFilter,
  onSelectWindow,
  onSelectCategory,
}) => {
  const idPrefix = useId();
  const { stats, endpointDisabled, loading, error, toggling, toggleFeedback, reload, togglePublicBadges } =
    useObservabilityAdminStats(requestedWindow);

  const headingId = `${idPrefix}-heading`;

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
            Cookie-free aggregate visit counts by page and UTC day, with no cookies, IP storage, or
            fingerprinting, and living relatives excluded.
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
                  onSelectWindow(opt.value);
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
            onClick={reload}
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
          Page visit stats are not enabled for this archive yet. Enable aggregate visit tracking in your
          deployment configuration.
        </p>
      )}

      {loading && !stats && !endpointDisabled && !error && (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading page visit stats…</p>
      )}

      {stats && (
        <>
          <ObservabilityKpiGrid stats={stats} />
          <ObservabilityDailyTrendChart
            dailyTrend={stats.daily_trend}
            chartTitleId={`${idPrefix}-chart-title`}
            chartDescId={`${idPrefix}-chart-desc`}
          />
          <ObservabilityTopPagesTable
            stats={stats}
            activeWindow={activeWindow}
            categoryFilter={categoryFilter}
            tableHeadingId={`${idPrefix}-top-pages`}
            onSelectCategory={onSelectCategory}
          />
          <ObservabilityPublicBadgesPrefBox
            switchId={`${idPrefix}-public-badges`}
            enabled={stats.public_badges_enabled}
            toggling={toggling}
            feedback={toggleFeedback}
            onToggle={togglePublicBadges}
          />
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

  const { activeWindow, requestedWindow, categoryFilter } = useMemo(() => {
    const params = new URLSearchParams(location.search);
    const rawWin = params.get('obsWin');
    const parsedWin = rawWin !== null ? parseObsWindowParam(rawWin, defaultWindow) : undefined;
    return {
      activeWindow: parsedWin ?? defaultWindow,
      requestedWindow: rawWin === '7d' || rawWin === '30d' || rawWin === 'all' ? rawWin : undefined,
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
      requestedWindow={requestedWindow}
      categoryFilter={categoryFilter}
      onSelectWindow={handleSelectWindow}
      onSelectCategory={handleSelectCategory}
    />
  );
};

const StandaloneObservabilityStatsPanel: React.FC<{
  readonly defaultWindow: UiObservabilityStatsWindow;
}> = ({ defaultWindow }) => {
  const [selectedWindow, setSelectedWindow] = useState<UiObservabilityStatsWindow | undefined>(undefined);
  const [categoryFilter, setCategoryFilter] = useState<TopPagesCategoryFilter>('all');

  return (
    <ObservabilityStatsPanelContent
      activeWindow={selectedWindow ?? defaultWindow}
      requestedWindow={selectedWindow}
      categoryFilter={categoryFilter}
      onSelectWindow={setSelectedWindow}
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

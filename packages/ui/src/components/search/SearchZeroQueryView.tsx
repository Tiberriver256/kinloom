import type React from 'react';
import { memo } from 'react';
import type { RecentlyViewedItem } from '../../browser/recentlyViewed.js';
import { cx } from '../../lib/cx.js';
import { COMMAND_BAR_QUICK_ACTIONS } from '../../lib/searchPreview.js';
import searchModalStyles from '../GlobalSearchModal.module.css';

export const SearchZeroQueryView: React.FC<{
  readonly trimmedQuery?: string;
  readonly recentlyViewed: readonly RecentlyViewedItem[];
  readonly totalSourcePages: number;
  readonly quickQueries: readonly string[];
  readonly readingsLoading: boolean;
  readonly readingsError?: string | null;
  readonly onNavigateRoute: (route: string) => void;
  readonly onSelectQuery: (q: string) => void;
}> = memo(
  ({
    trimmedQuery = '',
    recentlyViewed,
    totalSourcePages,
    quickQueries,
    readingsLoading,
    readingsError = null,
    onNavigateRoute,
    onSelectQuery,
  }) => (
    <div className={cx(searchModalStyles, 'global-search-zero-query')}>
      {trimmedQuery.length === 1 && (
        <div className={cx(searchModalStyles, 'global-search-loading-note')}>
          Type at least 2 characters to search.
        </div>
      )}
      {recentlyViewed.length > 0 && (
        <section className={cx(searchModalStyles, 'global-search-zero-section')} aria-label="Recently viewed">
          <div className={cx(searchModalStyles, 'global-search-section-label')}>Recently viewed</div>
          <div className="kl-cluster">
            {recentlyViewed.map((item) => (
              <button
                key={`${item.kind}:${item.slug}`}
                type="button"
                className={cx(searchModalStyles, 'global-search-suggestion-chip')}
                onClick={() => {
                  onNavigateRoute(item.kind === 'person' ? `/person/${item.slug}` : `/place/${item.slug}`);
                }}
              >
                {item.label}
                {item.meta ? ` (${item.meta})` : ''}
              </button>
            ))}
          </div>
        </section>
      )}

      <section className={cx(searchModalStyles, 'global-search-zero-section')} aria-label="Archive shortcuts">
        <div className={cx(searchModalStyles, 'global-search-section-label')}>Archive shortcuts</div>
        <div className={cx(searchModalStyles, 'global-search-quick-actions')}>
          {COMMAND_BAR_QUICK_ACTIONS.map((action) => (
            <button
              key={action.id}
              type="button"
              className={cx(searchModalStyles, 'global-search-quick-action-btn')}
              onClick={() => {
                onNavigateRoute(action.route);
              }}
            >
              <span className={cx(searchModalStyles, 'global-search-quick-action-title')}>
                {action.label}
              </span>
              <span className={cx(searchModalStyles, 'global-search-quick-action-desc')}>
                {action.description}
              </span>
            </button>
          ))}
        </div>
      </section>

      <section
        className={cx(searchModalStyles, 'global-search-zero-section')}
        aria-label="Suggested searches"
      >
        <div className={cx(searchModalStyles, 'global-search-section-label')}>
          {totalSourcePages > 0
            ? `Try searching people, places, events, and ${totalSourcePages} source pages`
            : 'Try searching people, places, events, and source pages'}
        </div>
        {quickQueries.length > 0 && (
          <div className="kl-cluster">
            {quickQueries.map((q) => (
              <button
                key={q}
                type="button"
                className={cx(searchModalStyles, 'global-search-suggestion-chip')}
                onClick={() => {
                  onSelectQuery(q);
                }}
              >
                {q}
              </button>
            ))}
          </div>
        )}
      </section>

      {readingsLoading ? (
        <div className={cx(searchModalStyles, 'global-search-loading-note')}>
          Loading archival source transcriptions…
        </div>
      ) : readingsError ? (
        <div className={cx(searchModalStyles, 'global-search-loading-note')}>
          Source pages unavailable right now.
        </div>
      ) : null}
    </div>
  )
);

SearchZeroQueryView.displayName = 'SearchZeroQueryView';

export const SearchModalFooter: React.FC<{
  readonly showResultShortcuts: boolean;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly countLabel: string;
}> = memo(({ showResultShortcuts, countLabel }) => (
  <div className={cx(searchModalStyles, 'global-search-footer')}>
    <span className={cx(searchModalStyles, 'global-search-kbd-hint')}>
      {showResultShortcuts && (
        <>
          <kbd translate="no" className="kl-kbd">
            ↑
          </kbd>
          <kbd translate="no" className="kl-kbd">
            ↓
          </kbd>{' '}
          navigate ·{' '}
          <kbd translate="no" className="kl-kbd">
            Enter
          </kbd>{' '}
          open ·{' '}
          <kbd translate="no" className="kl-kbd">
            Alt+T
          </kbd>
          /
          <kbd translate="no" className="kl-kbd">
            Alt+M
          </kbd>
          /
          <kbd translate="no" className="kl-kbd">
            Alt+K
          </kbd>{' '}
          jump ·{' '}
        </>
      )}
      <kbd translate="no" className="kl-kbd">
        {'⌘\u00A0K'}
      </kbd>{' '}
      /{' '}
      <kbd translate="no" className="kl-kbd">
        Esc
      </kbd>{' '}
      close
    </span>
    <span className={cx(searchModalStyles, 'global-search-count')}>{countLabel}</span>
  </div>
));

SearchModalFooter.displayName = 'SearchModalFooter';

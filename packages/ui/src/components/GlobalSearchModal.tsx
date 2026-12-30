import type { ArchiveSearchResult } from '@kinloom/core';
import { searchArchive } from '@kinloom/core';
import type React from 'react';
import {
  useCallback,
  useDeferredValue,
  useEffect,
  useEffectEvent,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useNavigate } from 'react-router-dom';
import { type RecentlyViewedItem, readRecentlyViewed } from '../browser/recentlyViewed.js';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions, useArchiveUiState } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { buildAccessibleName } from '../lib/accessibleName.js';
import { cx, joinClasses } from '../lib/cx.js';
import { isSearchableQuery, searchNavNext, searchNavPrev, searchNavReset } from '../lib/searchNavigation.js';
import {
  buildSearchPreviewSlip,
  findPreviewShortcutAction,
  type SearchPreviewSlip,
  type SearchShortcutAction,
} from '../lib/searchPreview.js';
import { formatReaderLoadError, KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import controlStyles from '../styles/Controls.module.css';
import overlayStyles from '../styles/Overlays.module.css';
import searchModalStyles from './GlobalSearchModal.module.css';
import { SearchEmptyState, SearchResultsSplitPane } from './search/SearchResultsView.js';
import { SearchModalFooter, SearchZeroQueryView } from './search/SearchZeroQueryView.js';
import {
  buildFooterCountLabel,
  buildLiveCountAnnouncement,
  buildQuickQueries,
  RESULT_GROUP_ORDER,
} from './search/searchModalHelpers.js';

function useSearchKeyboardNavigation(params: {
  searchOpen: boolean;
  singleKeyShortcutsEnabled: boolean;
  results: readonly ArchiveSearchResult[];
  activeIdx: number;
  previewSlip: SearchPreviewSlip | null;
  inputRef: React.RefObject<HTMLInputElement | null>;
  keyboardNavPendingRef: React.RefObject<boolean>;
  setActiveIdx: React.Dispatch<React.SetStateAction<number>>;
  activateResult: (item: ArchiveSearchResult) => void;
  activateShortcutAction: (action: SearchShortcutAction) => void;
}): void {
  const {
    searchOpen,
    singleKeyShortcutsEnabled,
    results,
    activeIdx,
    previewSlip,
    inputRef,
    keyboardNavPendingRef,
    setActiveIdx,
    activateResult,
    activateShortcutAction,
  } = params;

  const handleWindowKeyDown = useEffectEvent((e: KeyboardEvent): void => {
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      keyboardNavPendingRef.current = true;
      setActiveIdx((i) => searchNavNext(i, results.length));
      return;
    }
    if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      keyboardNavPendingRef.current = true;
      setActiveIdx((i) => searchNavPrev(i));
      return;
    }
    if (e.key === 'Enter' && document.activeElement === inputRef.current && results[activeIdx]) {
      e.preventDefault();
      activateResult(results[activeIdx]);
      return;
    }
    if (!previewSlip || e.ctrlKey || e.metaKey) {
      return;
    }
    if (e.altKey || (singleKeyShortcutsEnabled && document.activeElement !== inputRef.current)) {
      const matchedAction = findPreviewShortcutAction(previewSlip, e.key);
      if (matchedAction) {
        e.preventDefault();
        activateShortcutAction(matchedAction);
      }
    }
  });

  useEffect(() => {
    if (!searchOpen) {
      return undefined;
    }
    const onKeyDown = (e: KeyboardEvent): void => {
      handleWindowKeyDown(e);
    };
    window.addEventListener('keydown', onKeyDown);
    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
    };
  }, [searchOpen]);
}

function groupSearchResults(rawResults: readonly ArchiveSearchResult[]): {
  readonly grouped: {
    readonly kind: ArchiveSearchResult['kind'];
    readonly items: readonly ArchiveSearchResult[];
    readonly startIndex: number;
  }[];
  readonly results: ArchiveSearchResult[];
} {
  if (rawResults.length === 0) {
    return { grouped: [], results: [] };
  }
  const buckets = new Map<ArchiveSearchResult['kind'], ArchiveSearchResult[]>();
  for (const item of rawResults) {
    const list = buckets.get(item.kind);
    if (list) {
      list.push(item);
    } else {
      buckets.set(item.kind, [item]);
    }
  }
  const nextGrouped: {
    readonly kind: ArchiveSearchResult['kind'];
    readonly items: readonly ArchiveSearchResult[];
    readonly startIndex: number;
  }[] = [];
  const nextResults: ArchiveSearchResult[] = [];
  for (const kind of RESULT_GROUP_ORDER) {
    const items = buckets.get(kind);
    if (!items || items.length === 0) {
      continue;
    }
    nextGrouped.push({ kind, items, startIndex: nextResults.length });
    for (const item of items) {
      nextResults.push(item);
    }
  }
  return { grouped: nextGrouped, results: nextResults };
}

interface GlobalSearchBodyProps {
  readonly hasBundle: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly searchable: boolean;
  readonly trimmedQuery: string;
  readonly deferredQuery: string;
  readonly listboxId: string;
  readonly grouped: ReturnType<typeof groupSearchResults>['grouped'];
  readonly results: readonly ArchiveSearchResult[];
  readonly activeIdx: number;
  readonly previewSlip: ReturnType<typeof buildSearchPreviewSlip>;
  readonly baseUrl: string;
  readonly quickQueries: readonly string[];
  readonly recentlyViewed: readonly RecentlyViewedItem[];
  readonly totalSourcePages: number;
  readonly readingsLoading: boolean;
  readonly readingsError: string | null;
  readonly singleKeyShortcutsEnabled: boolean;
  readonly onReloadArchive: () => void;
  readonly onResetQuery: () => void;
  readonly onSelectQuery: (q: string) => void;
  readonly onNavigateRoute: (route: string) => void;
  readonly onHoverIndex: (idx: number) => void;
  readonly onActivateTarget: (target: ArchiveSearchResult | SearchShortcutAction) => void;
}

const GlobalSearchBody: React.FC<GlobalSearchBodyProps> = ({
  hasBundle,
  loading,
  error,
  searchable,
  trimmedQuery,
  deferredQuery,
  listboxId,
  grouped,
  results,
  activeIdx,
  previewSlip,
  baseUrl,
  quickQueries,
  recentlyViewed,
  totalSourcePages,
  readingsLoading,
  readingsError,
  singleKeyShortcutsEnabled,
  onReloadArchive,
  onResetQuery,
  onSelectQuery,
  onNavigateRoute,
  onHoverIndex,
  onActivateTarget,
}) => {
  if (!hasBundle && error) {
    return (
      <div className={cx(searchModalStyles, 'global-search-empty')}>
        <p className={cx(searchModalStyles, 'global-search-empty-title')}>
          {formatReaderLoadError(error, 'Unable to load archive records right now.')}
        </p>
        <button
          type="button"
          className={cx(searchModalStyles, 'global-search-suggestion-chip is-reset')}
          onClick={onReloadArchive}
        >
          Try again
        </button>
      </div>
    );
  }
  if (!hasBundle && loading) {
    return (
      <div className={cx(searchModalStyles, 'global-search-loading-note')}>Loading archive records…</div>
    );
  }
  if (!searchable) {
    return (
      <SearchZeroQueryView
        trimmedQuery={trimmedQuery}
        recentlyViewed={recentlyViewed}
        totalSourcePages={totalSourcePages}
        quickQueries={quickQueries}
        readingsLoading={readingsLoading}
        readingsError={readingsError}
        onNavigateRoute={onNavigateRoute}
        onSelectQuery={onSelectQuery}
      />
    );
  }
  if (results.length === 0) {
    return (
      <SearchEmptyState
        trimmedQuery={trimmedQuery}
        quickQueries={quickQueries}
        readingsLoading={readingsLoading}
        readingsError={readingsError}
        onReset={onResetQuery}
        onSelectQuery={onSelectQuery}
      />
    );
  }
  return (
    <SearchResultsSplitPane
      listboxId={listboxId}
      grouped={grouped}
      results={results}
      activeIdx={activeIdx}
      query={deferredQuery}
      previewSlip={previewSlip}
      baseUrl={baseUrl}
      readingsLoading={readingsLoading}
      readingsError={readingsError}
      singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
      onHoverIndex={onHoverIndex}
      onActivateResult={onActivateTarget}
      onActivateAction={onActivateTarget}
    />
  );
};

export const GlobalSearchModal: React.FC = () => {
  const {
    bundle,
    baseUrl,
    peopleById,
    placesById,
    eventsById,
    readings,
    readingsLoading,
    readingsError,
    loading,
    error,
    reloadArchive,
    siteConfig,
  } = useArchiveData();
  const { searchOpen, singleKeyShortcutsEnabled } = useArchiveUiState();
  const { closeSearch, openSourceReader } = useArchiveUiActions();
  const navigate = useNavigate();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const keyboardNavPendingRef = useRef(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);
  const searchKey = `${searchOpen}:${deferredQuery}`;
  const [selection, setSelection] = useState<{ readonly key: string; readonly idx: number }>({
    key: '',
    idx: 0,
  });
  const activeIdx = selection.key === searchKey ? selection.idx : searchNavReset();
  const setActiveIdx = useCallback(
    (next: React.SetStateAction<number>) => {
      setSelection((prev) => {
        const currentIdx = prev.key === searchKey ? prev.idx : searchNavReset();
        const nextIdx = typeof next === 'function' ? next(currentIdx) : next;
        if (prev.key === searchKey && prev.idx === nextIdx) {
          return prev;
        }
        return { key: searchKey, idx: nextIdx };
      });
    },
    [searchKey]
  );

  const dialogRef = useDialogFocusTrap({ open: searchOpen, onClose: closeSearch, initialFocusRef: inputRef });

  const quickQueries = useMemo(
    () => buildQuickQueries(bundle, siteConfig.anchorYears),
    [bundle, siteConfig.anchorYears]
  );

  const recentlyViewed = useMemo<RecentlyViewedItem[]>(
    () => (searchOpen ? readRecentlyViewed() : []),
    [searchOpen]
  );

  const totalSourcePages = useMemo(
    () => (readings ? Object.values(readings.documents).reduce((a, d) => a + d.pages.length, 0) : 0),
    [readings]
  );

  const rawResults = useMemo(
    () => searchArchive({ query: deferredQuery, bundle, placesById, readings, limitPerKind: 6 }),
    [deferredQuery, bundle, placesById, readings]
  );

  const { grouped, results } = useMemo(() => groupSearchResults(rawResults), [rawResults]);
  const searchable = isSearchableQuery(deferredQuery);

  const previewSlip = useMemo(
    () =>
      searchable && results.length > 0
        ? buildSearchPreviewSlip({ item: results[activeIdx], bundle, peopleById, placesById, eventsById })
        : null,
    [searchable, results, activeIdx, bundle, peopleById, placesById, eventsById]
  );

  const navigateAndClose = useCallback(
    (route: string) => {
      closeSearch();
      setQuery('');
      void navigate(route);
    },
    [closeSearch, navigate]
  );

  const activateTarget = useCallback(
    (target: ArchiveSearchResult | SearchShortcutAction) => {
      closeSearch();
      setQuery('');
      if (target.sourceReaderTarget) {
        openSourceReader({
          sourceId: target.sourceReaderTarget.sourceId,
          page: target.sourceReaderTarget.page,
          highlightQuery: target.sourceReaderTarget.query,
        });
      } else if (target.route) {
        void navigate(target.route);
      }
    },
    [closeSearch, openSourceReader, navigate]
  );

  useEffect(() => {
    if (!searchOpen || !searchable || results.length === 0 || !keyboardNavPendingRef.current) {
      return;
    }
    keyboardNavPendingRef.current = false;
    const activeEl = dialogRef.current?.querySelector<HTMLElement>(
      `#${CSS.escape(`${listboxId}-option-${activeIdx}`)}`
    );
    activeEl?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
  }, [searchOpen, searchable, results.length, activeIdx, listboxId, dialogRef]);

  useSearchKeyboardNavigation({
    searchOpen,
    singleKeyShortcutsEnabled,
    results,
    activeIdx,
    previewSlip,
    inputRef,
    keyboardNavPendingRef,
    setActiveIdx,
    activateResult: activateTarget,
    activateShortcutAction: activateTarget,
  });

  const selectQueryAndFocus = useCallback((nextQuery: string): void => {
    setQuery(nextQuery);
    inputRef.current?.focus();
  }, []);

  const handleResetQuery = useCallback((): void => {
    setQuery('');
    inputRef.current?.focus();
  }, []);

  if (!searchOpen) {
    return null;
  }

  const trimmedQuery = deferredQuery.trim();
  const activeOptionId = searchable && results[activeIdx] ? `${listboxId}-option-${activeIdx}` : undefined;

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop global-search-backdrop')}
      aria-label={KINLOOM_VOCABULARY.search.dialogAria}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close search"
        onClick={closeSearch}
      />
      <div className={cx(searchModalStyles, `global-search-card${previewSlip ? ' has-preview' : ''}`)}>
        <div className={cx(searchModalStyles, 'global-search-header')}>
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            spellCheck={false}
            autoComplete="off"
            autoCorrect="off"
            autoCapitalize="none"
            aria-expanded={searchable && results.length > 0}
            aria-autocomplete="list"
            aria-controls={listboxId}
            aria-activedescendant={activeOptionId}
            className={cx(searchModalStyles, 'global-search-input')}
            placeholder={KINLOOM_VOCABULARY.search.placeholder}
            value={query}
            onChange={(e) => {
              setQuery(e.target.value);
            }}
            aria-label={KINLOOM_VOCABULARY.search.inputAria}
          />
          {query.length > 0 && (
            <button
              type="button"
              className={cx(searchModalStyles, 'global-search-clear-btn')}
              aria-label="Clear search"
              title="Clear search"
              onClick={handleResetQuery}
            >
              ×
            </button>
          )}
          <button
            type="button"
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(searchModalStyles, 'global-search-close-btn')
            )}
            aria-label={buildAccessibleName('Close search', 'Esc')}
            onClick={closeSearch}
          >
            <kbd
              translate="no"
              className={joinClasses('kl-kbd', cx(searchModalStyles, 'global-search-close-desktop'))}
            >
              Esc
            </kbd>
            <span className={cx(searchModalStyles, 'global-search-close-mobile')}>Close</span>
          </button>
        </div>

        <div className="visually-hidden" aria-live="polite" aria-atomic="true">
          {buildLiveCountAnnouncement(searchable, results.length, trimmedQuery)}
        </div>

        <div className={cx(searchModalStyles, 'global-search-body')}>
          <GlobalSearchBody
            hasBundle={Boolean(bundle)}
            loading={loading}
            error={error}
            searchable={searchable}
            trimmedQuery={trimmedQuery}
            deferredQuery={deferredQuery}
            listboxId={listboxId}
            grouped={grouped}
            results={results}
            activeIdx={activeIdx}
            previewSlip={previewSlip}
            baseUrl={baseUrl}
            quickQueries={quickQueries}
            recentlyViewed={recentlyViewed}
            totalSourcePages={totalSourcePages}
            readingsLoading={readingsLoading}
            readingsError={readingsError}
            singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
            onReloadArchive={reloadArchive}
            onResetQuery={handleResetQuery}
            onSelectQuery={selectQueryAndFocus}
            onNavigateRoute={navigateAndClose}
            onHoverIndex={setActiveIdx}
            onActivateTarget={activateTarget}
          />
        </div>

        <SearchModalFooter
          showResultShortcuts={searchable && results.length > 0}
          singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
          countLabel={buildFooterCountLabel(
            searchable,
            results.length,
            Boolean(readings),
            totalSourcePages,
            trimmedQuery.length
          )}
        />
      </div>
    </dialog>
  );
};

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
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { useComboboxListbox } from '../hooks/useComboboxListbox.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { buildAccessibleName } from '../lib/accessibleName.js';
import { cx, joinClasses } from '../lib/cx.js';
import { isSearchableQuery } from '../lib/searchNavigation.js';
import {
  buildSearchPreviewSlip,
  findPreviewShortcutAction,
  type SearchPreviewSlip,
  type SearchShortcutAction,
} from '../lib/searchPreview.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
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

const getGlobalSearchOptionId = (_item: ArchiveSearchResult, index: number, listboxId: string): string =>
  `${listboxId}-option-${index}`;

function useSearchKeyboardNavigation(params: {
  searchOpen: boolean;
  singleKeyShortcutsEnabled: boolean;
  results: readonly ArchiveSearchResult[];
  activeIdx: number;
  previewSlip: SearchPreviewSlip | null;
  inputRef: React.RefObject<HTMLInputElement | null>;
  moveNext: () => void;
  movePrev: () => void;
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
    moveNext,
    movePrev,
    activateResult,
    activateShortcutAction,
  } = params;

  const handleWindowKeyDown = useEffectEvent((e: KeyboardEvent): void => {
    if (e.defaultPrevented) {
      return;
    }
    if (e.key === 'ArrowDown' && results.length > 0) {
      e.preventDefault();
      moveNext();
      return;
    }
    if (e.key === 'ArrowUp' && results.length > 0) {
      e.preventDefault();
      movePrev();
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

export const GlobalSearchModal: React.FC = () => {
  const { bundle, baseUrl, peopleById, placesById, eventsById, readings, readingsLoading, siteConfig } =
    useArchiveData();
  const { searchOpen, closeSearch, openSourceReader, singleKeyShortcutsEnabled } = useArchiveUi();
  const navigate = useNavigate();
  const listboxId = useId();
  const inputRef = useRef<HTMLInputElement | null>(null);
  const keyboardNavPendingRef = useRef(false);
  const [query, setQuery] = useState('');
  const deferredQuery = useDeferredValue(query);

  const searchKey = `${searchOpen}:${deferredQuery}`;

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

  const grouped = useMemo(
    () =>
      RESULT_GROUP_ORDER.map((kind) => ({
        kind,
        items: rawResults.filter((r) => r.kind === kind),
      })).filter((g) => g.items.length > 0),
    [rawResults]
  );

  const results = useMemo(() => grouped.flatMap((g) => g.items), [grouped]);
  const searchable = isSearchableQuery(deferredQuery);
  const isListboxMounted = searchable && results.length > 0;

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

  const handleKeyboardNavigate = useCallback((): void => {
    keyboardNavPendingRef.current = true;
  }, []);

  const combobox = useComboboxListbox({
    items: results,
    listboxId,
    isOpen: isListboxMounted,
    resetKey: searchKey,
    getOptionId: getGlobalSearchOptionId,
    onSelect: activateTarget,
    onKeyboardNavigate: handleKeyboardNavigate,
    closeOnTab: false,
    closeOnBlur: false,
  });

  const activeIdx = combobox.activeIndex;

  const previewSlip = useMemo(
    () =>
      isListboxMounted
        ? buildSearchPreviewSlip({ item: results[activeIdx], bundle, peopleById, placesById, eventsById })
        : null,
    [isListboxMounted, results, activeIdx, bundle, peopleById, placesById, eventsById]
  );

  useEffect(() => {
    if (!searchOpen || !isListboxMounted || !keyboardNavPendingRef.current) {
      return;
    }
    keyboardNavPendingRef.current = false;
    const activeEl = dialogRef.current?.querySelector<HTMLElement>(
      `#${CSS.escape(`${listboxId}-option-${activeIdx}`)}`
    );
    activeEl?.scrollIntoView?.({ block: 'nearest', behavior: 'auto' });
  }, [searchOpen, isListboxMounted, activeIdx, listboxId, dialogRef]);

  useSearchKeyboardNavigation({
    searchOpen,
    singleKeyShortcutsEnabled,
    results,
    activeIdx,
    previewSlip,
    inputRef,
    moveNext: combobox.moveNext,
    movePrev: combobox.movePrev,
    activateResult: activateTarget,
    activateShortcutAction: activateTarget,
  });

  if (!searchOpen) {
    return null;
  }

  const trimmedQuery = deferredQuery.trim();
  const selectQueryAndFocus = (nextQuery: string): void => {
    setQuery(nextQuery);
    inputRef.current?.focus();
  };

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
            {...combobox.getInputProps({
              type: 'search',
              spellCheck: false,
              autoComplete: 'off',
              autoCorrect: 'off',
              autoCapitalize: 'none',
              className: cx(searchModalStyles, 'global-search-input'),
              placeholder: KINLOOM_VOCABULARY.search.placeholder,
              value: query,
              onChange: (e) => {
                setQuery(e.target.value);
              },
              'aria-label': KINLOOM_VOCABULARY.search.inputAria,
            })}
          />
          {query.length > 0 && (
            <button
              type="button"
              className={cx(searchModalStyles, 'global-search-clear-btn')}
              aria-label="Clear search"
              title="Clear search"
              onClick={() => {
                selectQueryAndFocus('');
              }}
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
          {searchable ? (
            results.length === 0 ? (
              <SearchEmptyState
                trimmedQuery={trimmedQuery}
                quickQueries={quickQueries}
                onReset={() => {
                  selectQueryAndFocus('');
                }}
                onSelectQuery={selectQueryAndFocus}
              />
            ) : (
              <SearchResultsSplitPane
                listboxId={listboxId}
                grouped={grouped}
                results={results}
                activeIdx={activeIdx}
                query={deferredQuery}
                previewSlip={previewSlip}
                baseUrl={baseUrl}
                singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
                getListboxProps={combobox.getListboxProps}
                getOptionProps={combobox.getOptionProps}
                onHoverIndex={combobox.setActiveIndex}
                onActivateResult={activateTarget}
                onActivateAction={activateTarget}
              />
            )
          ) : (
            <SearchZeroQueryView
              recentlyViewed={recentlyViewed}
              totalSourcePages={totalSourcePages}
              quickQueries={quickQueries}
              readingsLoading={readingsLoading}
              onNavigateRoute={navigateAndClose}
              onSelectQuery={selectQueryAndFocus}
            />
          )}
        </div>

        <SearchModalFooter
          showResultShortcuts={!searchable || results.length > 0}
          singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
          countLabel={buildFooterCountLabel(searchable, results.length, Boolean(readings), totalSourcePages)}
        />
      </div>
    </dialog>
  );
};

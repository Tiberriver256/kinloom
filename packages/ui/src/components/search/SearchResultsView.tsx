import type { ArchiveSearchResult, SearchResultKind } from '@kinloom/core';
import type React from 'react';
import { memo, useMemo } from 'react';
import { cx } from '../../lib/cx.js';
import type {
  SearchPreviewSlip as SearchPreviewSlipData,
  SearchShortcutAction,
} from '../../lib/searchPreview.js';
import { KINLOOM_VOCABULARY, SEARCH_KIND_LABELS } from '../../lib/vocabulary.js';
import { PersonPortrait } from '../atoms/PersonPortrait.js';
import searchModalStyles from '../GlobalSearchModal.module.css';
import {
  compileHighlightMatcher,
  type HighlightMatcher,
  normalizeEllipsis,
  normalizeSouthernCoordinateSubtitle,
  renderHighlightedTextWithMatcher,
} from './searchModalHelpers.js';

export interface SearchResultGroup {
  readonly kind: SearchResultKind;
  readonly items: readonly ArchiveSearchResult[];
  readonly startIndex?: number | undefined;
}

const MARK_CLASS = cx(searchModalStyles, 'global-search-mark');
const SPLIT_CLASS = cx(searchModalStyles, 'global-search-split');
const GROUPS_CLASS = cx(searchModalStyles, 'global-search-groups');
const GROUP_CLASS = cx(searchModalStyles, 'global-search-group');
const GROUP_TITLE_CLASS = cx(searchModalStyles, 'global-search-group-title');
const ITEM_CLASS = cx(searchModalStyles, 'global-search-item');
const ITEM_ACTIVE_CLASS = cx(searchModalStyles, 'global-search-item active');
const ITEM_TITLE_CLASS = cx(searchModalStyles, 'global-search-item-title');
const ITEM_SUB_CLASS = cx(searchModalStyles, 'global-search-item-sub');
const ITEM_SNIPPET_CLASS = cx(searchModalStyles, 'global-search-item-snippet');

export const SearchEmptyState: React.FC<{
  readonly trimmedQuery: string;
  readonly quickQueries: readonly string[];
  readonly readingsLoading?: boolean;
  readonly readingsError?: string | null;
  readonly onReset: () => void;
  readonly onSelectQuery: (q: string) => void;
}> = memo(
  ({ trimmedQuery, quickQueries, readingsLoading = false, readingsError = null, onReset, onSelectQuery }) => (
    <div className={cx(searchModalStyles, 'global-search-empty')}>
      <p className={cx(searchModalStyles, 'global-search-empty-title')}>
        {KINLOOM_VOCABULARY.search.emptyPrefix} “{trimmedQuery}”.
      </p>
      <p className={cx(searchModalStyles, 'global-search-empty-hint')}>
        Check the spelling, try a surname, town, or year, or jump to a suggested search below.
      </p>
      {readingsLoading ? (
        <div className={cx(searchModalStyles, 'global-search-loading-note')}>Still loading source pages…</div>
      ) : readingsError ? (
        <div className={cx(searchModalStyles, 'global-search-loading-note')}>
          Source pages unavailable right now.
        </div>
      ) : null}
      <div className="kl-cluster">
        <button
          type="button"
          className={cx(searchModalStyles, 'global-search-suggestion-chip is-reset')}
          onClick={onReset}
        >
          Clear search
        </button>
        {quickQueries.slice(0, 4).map((q) => (
          <button
            key={`empty-${q}`}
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
    </div>
  )
);

SearchEmptyState.displayName = 'SearchEmptyState';

export const SearchPreviewPanel: React.FC<{
  readonly previewSlip: SearchPreviewSlipData;
  readonly baseUrl: string;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly onActivateAction: (action: SearchShortcutAction) => void;
}> = memo(({ previewSlip, baseUrl, singleKeyShortcutsEnabled = true, onActivateAction }) => (
  <aside className={cx(searchModalStyles, 'global-search-preview')} aria-label="Selected result preview">
    <div className={cx(searchModalStyles, 'global-search-preview-header')}>
      {previewSlip.kind === 'person' && previewSlip.portraitName && (
        <PersonPortrait
          name={previewSlip.portraitName}
          src={previewSlip.portraitUrl}
          baseUrl={baseUrl}
          size="md"
          variant="print"
        />
      )}
      <div className={cx(searchModalStyles, 'global-search-preview-heading')}>
        <div className={cx(searchModalStyles, 'global-search-preview-eyebrow')}>{previewSlip.eyebrow}</div>
        <h3 className={cx(searchModalStyles, 'global-search-preview-title')}>{previewSlip.title}</h3>
        {previewSlip.lifespan && (
          <div className={cx(searchModalStyles, 'global-search-preview-lifespan')}>
            {previewSlip.lifespan}
          </div>
        )}
      </div>
    </div>

    {previewSlip.primaryPlace && (
      <div className={cx(searchModalStyles, 'global-search-preview-place')}>
        <span className={cx(searchModalStyles, 'global-search-preview-label')}>
          {previewSlip.kind === 'event' ? 'Place' : 'Primary place'}
        </span>
        <span>{previewSlip.primaryPlace}</span>
      </div>
    )}

    {previewSlip.summaryLines.length > 0 && (
      <ul className={cx(searchModalStyles, 'global-search-preview-meta')}>
        {previewSlip.summaryLines.map((line) => (
          <li key={line}>{line}</li>
        ))}
      </ul>
    )}

    {previewSlip.excerpt && (
      <p className={cx(searchModalStyles, 'global-search-preview-excerpt')}>
        {normalizeEllipsis(previewSlip.excerpt)}
      </p>
    )}

    {previewSlip.actions.length > 0 && (
      <div
        className={cx(searchModalStyles, 'global-search-preview-actions')}
        role="group"
        aria-label="Navigation shortcuts"
      >
        {previewSlip.actions.map((action) => (
          <button
            key={`${action.key}-${action.label}`}
            type="button"
            className={cx(searchModalStyles, 'global-search-preview-action-btn')}
            title={
              action.key === 'Enter'
                ? `Press Enter to open ${action.label}`
                : singleKeyShortcutsEnabled
                  ? `Press ${action.key} (or Alt+${action.key} while typing) to open ${action.label}`
                  : `Press Alt+${action.key} to open ${action.label}`
            }
            onClick={() => {
              onActivateAction(action);
            }}
          >
            <kbd translate="no" className="kl-kbd">
              {action.key === 'Enter' ? action.key : `Alt+${action.key}`}
            </kbd>
            <span>{action.label}</span>
          </button>
        ))}
      </div>
    )}
  </aside>
));

SearchPreviewPanel.displayName = 'SearchPreviewPanel';

const SearchResultOption: React.FC<{
  readonly listboxId: string;
  readonly item: ArchiveSearchResult;
  readonly flatIdx: number;
  readonly isActive: boolean;
  readonly matcher: HighlightMatcher | null;
  readonly onHoverIndex: (idx: number) => void;
  readonly onActivateResult: (item: ArchiveSearchResult) => void;
}> = memo(({ listboxId, item, flatIdx, isActive, matcher, onHoverIndex, onActivateResult }) => (
  <button
    id={`${listboxId}-option-${flatIdx}`}
    role="option"
    aria-selected={isActive}
    type="button"
    className={isActive ? ITEM_ACTIVE_CLASS : ITEM_CLASS}
    onMouseEnter={() => {
      onHoverIndex(flatIdx);
    }}
    onClick={() => {
      onActivateResult(item);
    }}
  >
    <div className={ITEM_TITLE_CLASS}>
      {renderHighlightedTextWithMatcher(item.title, matcher, MARK_CLASS)}
    </div>
    <div className={ITEM_SUB_CLASS}>
      {renderHighlightedTextWithMatcher(
        normalizeSouthernCoordinateSubtitle(item.subtitle),
        matcher,
        MARK_CLASS
      )}
    </div>
    {item.snippet && (
      <div className={ITEM_SNIPPET_CLASS}>
        {renderHighlightedTextWithMatcher(item.snippet, matcher, MARK_CLASS)}
      </div>
    )}
  </button>
));

SearchResultOption.displayName = 'SearchResultOption';

export const SearchResultsSplitPane: React.FC<{
  readonly listboxId: string;
  readonly grouped: readonly SearchResultGroup[];
  readonly results?: readonly ArchiveSearchResult[] | undefined;
  readonly activeIdx: number;
  readonly query: string;
  readonly previewSlip: SearchPreviewSlipData | null;
  readonly baseUrl: string;
  readonly readingsLoading?: boolean;
  readonly readingsError?: string | null;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly onHoverIndex: (idx: number) => void;
  readonly onActivateResult: (item: ArchiveSearchResult) => void;
  readonly onActivateAction: (action: SearchShortcutAction) => void;
}> = memo(
  ({
    listboxId,
    grouped,
    activeIdx,
    query,
    previewSlip,
    baseUrl,
    readingsLoading = false,
    readingsError = null,
    singleKeyShortcutsEnabled = true,
    onHoverIndex,
    onActivateResult,
    onActivateAction,
  }) => {
    const matcher = useMemo(() => compileHighlightMatcher(query), [query]);
    let runningIdx = 0;

    return (
      <div className={SPLIT_CLASS}>
        <div id={listboxId} role="listbox" aria-label="Search results" className={GROUPS_CLASS}>
          {grouped.map((group) => {
            const groupTitleId = `${listboxId}-group-${group.kind}`;
            const groupStart = group.startIndex ?? runningIdx;
            runningIdx = groupStart + group.items.length;
            return (
              <div key={group.kind} role="group" aria-labelledby={groupTitleId} className={GROUP_CLASS}>
                <div id={groupTitleId} role="presentation" className={GROUP_TITLE_CLASS}>
                  {SEARCH_KIND_LABELS[group.kind]} (
                  {group.items.length >= 6 ? `top ${group.items.length}` : group.items.length})
                </div>
                {group.items.map((item, itemIdx) => {
                  const flatIdx = groupStart + itemIdx;
                  return (
                    <SearchResultOption
                      key={item.id}
                      listboxId={listboxId}
                      item={item}
                      flatIdx={flatIdx}
                      isActive={flatIdx === activeIdx}
                      matcher={matcher}
                      onHoverIndex={onHoverIndex}
                      onActivateResult={onActivateResult}
                    />
                  );
                })}
              </div>
            );
          })}
          {readingsLoading ? (
            <div className={cx(searchModalStyles, 'global-search-loading-note')}>
              Still loading source pages…
            </div>
          ) : readingsError ? (
            <div className={cx(searchModalStyles, 'global-search-loading-note')}>
              Source pages unavailable right now.
            </div>
          ) : null}
        </div>

        {previewSlip && (
          <SearchPreviewPanel
            previewSlip={previewSlip}
            baseUrl={baseUrl}
            singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
            onActivateAction={onActivateAction}
          />
        )}
      </div>
    );
  }
);

SearchResultsSplitPane.displayName = 'SearchResultsSplitPane';

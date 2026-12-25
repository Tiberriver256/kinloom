import type { ArchiveSearchResult, SearchResultKind } from '@kinloom/core';
import type React from 'react';
import type { UseComboboxListboxResult } from '../../hooks/useComboboxListbox.js';
import { cx } from '../../lib/cx.js';
import type {
  SearchPreviewSlip as SearchPreviewSlipData,
  SearchShortcutAction,
} from '../../lib/searchPreview.js';
import { KINLOOM_VOCABULARY, SEARCH_KIND_LABELS } from '../../lib/vocabulary.js';
import { ComboboxOption } from '../atoms/ComboboxOption.js';
import { PersonPortrait } from '../atoms/PersonPortrait.js';
import searchModalStyles from '../GlobalSearchModal.module.css';
import { normalizeEllipsis, renderHighlightedText } from './searchModalHelpers.js';

export interface SearchResultGroup {
  readonly kind: SearchResultKind;
  readonly items: readonly ArchiveSearchResult[];
}

export const SearchEmptyState: React.FC<{
  readonly trimmedQuery: string;
  readonly quickQueries: readonly string[];
  readonly onReset: () => void;
  readonly onSelectQuery: (q: string) => void;
}> = ({ trimmedQuery, quickQueries, onReset, onSelectQuery }) => (
  <div className={cx(searchModalStyles, 'global-search-empty')}>
    <p className={cx(searchModalStyles, 'global-search-empty-title')}>
      {KINLOOM_VOCABULARY.search.emptyPrefix} “{trimmedQuery}”.
    </p>
    <p className={cx(searchModalStyles, 'global-search-empty-hint')}>
      Check the spelling, try a surname, town, or year, or jump to a suggested search below.
    </p>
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
);

export const SearchPreviewPanel: React.FC<{
  readonly previewSlip: SearchPreviewSlipData;
  readonly baseUrl: string;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly onActivateAction: (action: SearchShortcutAction) => void;
}> = ({ previewSlip, baseUrl, singleKeyShortcutsEnabled = true, onActivateAction }) => (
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
        <span className={cx(searchModalStyles, 'global-search-preview-label')}>Primary place</span>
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
              {action.key === 'Enter' || singleKeyShortcutsEnabled ? action.key : `Alt+${action.key}`}
            </kbd>
            <span>{action.label}</span>
          </button>
        ))}
      </div>
    )}
  </aside>
);

export const SearchResultsSplitPane: React.FC<{
  readonly listboxId: string;
  readonly grouped: readonly SearchResultGroup[];
  readonly results: readonly ArchiveSearchResult[];
  readonly activeIdx: number;
  readonly query: string;
  readonly previewSlip: SearchPreviewSlipData | null;
  readonly baseUrl: string;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly getListboxProps?: UseComboboxListboxResult<ArchiveSearchResult>['getListboxProps'] | undefined;
  readonly getOptionProps?: UseComboboxListboxResult<ArchiveSearchResult>['getOptionProps'] | undefined;
  readonly onHoverIndex: (idx: number) => void;
  readonly onActivateResult: (item: ArchiveSearchResult) => void;
  readonly onActivateAction: (action: SearchShortcutAction) => void;
}> = ({
  listboxId,
  grouped,
  results,
  activeIdx,
  query,
  previewSlip,
  baseUrl,
  singleKeyShortcutsEnabled = true,
  getListboxProps,
  getOptionProps,
  onHoverIndex,
  onActivateResult,
  onActivateAction,
}) => {
  const markClass = cx(searchModalStyles, 'global-search-mark');
  const listboxProps = getListboxProps
    ? getListboxProps({
        'aria-label': 'Search results',
        className: cx(searchModalStyles, 'global-search-groups'),
      })
    : {
        id: listboxId,
        role: 'listbox' as const,
        'aria-label': 'Search results',
        className: cx(searchModalStyles, 'global-search-groups'),
      };
  return (
    <div className={cx(searchModalStyles, 'global-search-split')}>
      <div {...listboxProps}>
        {grouped.map((group) => {
          const groupTitleId = `${listboxId}-group-${group.kind}`;
          return (
            <div
              key={group.kind}
              role="group"
              aria-labelledby={groupTitleId}
              className={cx(searchModalStyles, 'global-search-group')}
            >
              <div
                id={groupTitleId}
                role="presentation"
                className={cx(searchModalStyles, 'global-search-group-title')}
              >
                {SEARCH_KIND_LABELS[group.kind]} ({group.items.length})
              </div>
              {group.items.map((item) => {
                const flatIdx = results.indexOf(item);
                const isActive = flatIdx === activeIdx;
                const optionClassName = cx(
                  searchModalStyles,
                  `global-search-item ${isActive ? 'active' : ''}`
                );
                const optionProps = getOptionProps
                  ? getOptionProps(item, flatIdx, { className: optionClassName })
                  : {
                      id: `${listboxId}-option-${flatIdx}`,
                      isActive,
                      className: optionClassName,
                      onActivate: () => {
                        onHoverIndex(flatIdx);
                      },
                      onSelect: () => {
                        onActivateResult(item);
                      },
                    };
                return (
                  <ComboboxOption key={item.id} {...optionProps}>
                    <div className={cx(searchModalStyles, 'global-search-item-title')}>
                      {renderHighlightedText(item.title, query, markClass)}
                    </div>
                    <div className={cx(searchModalStyles, 'global-search-item-sub')}>
                      {renderHighlightedText(item.subtitle, query, markClass)}
                    </div>
                    {item.snippet && (
                      <div className={cx(searchModalStyles, 'global-search-item-snippet')}>
                        {renderHighlightedText(item.snippet, query, markClass)}
                      </div>
                    )}
                  </ComboboxOption>
                );
              })}
            </div>
          );
        })}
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
};

import type { ReadingDocument } from '@kinloom/core';
import type React from 'react';
import { useId, useRef } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import { readerNextPage, readerPrevPage } from '../../lib/sourceReaderNav.js';
import controlStyles from '../../styles/Controls.module.css';
import readerStyles from '../SourceReaderDrawer.module.css';
import type { ReaderViewMode } from './SourceReaderStage.js';

const VIEW_MODE_OPTIONS = [
  ['text', 'Transcript'],
  ['split', 'Side-by-Side'],
  ['scan', 'Original Scan'],
] as const;

export interface SourceReaderToolbarProps {
  readonly currentDoc: ReadingDocument;
  readonly safeIdx: number;
  readonly hasScan: boolean;
  readonly effectiveMode: ReaderViewMode;
  readonly searchTerm: string;
  readonly mobileSearchOpen: boolean;
  readonly matchingPageIndices: readonly number[];
  readonly onChangePageIdx: React.Dispatch<React.SetStateAction<number>>;
  readonly onChangeViewMode: (mode: ReaderViewMode) => void;
  readonly onChangeSearchTerm: (term: string) => void;
  readonly onChangeMobileSearchOpen: (open: boolean) => void;
}

export const SourceReaderToolbar: React.FC<SourceReaderToolbarProps> = ({
  currentDoc,
  safeIdx,
  hasScan,
  effectiveMode,
  searchTerm,
  mobileSearchOpen,
  matchingPageIndices,
  onChangePageIdx,
  onChangeViewMode,
  onChangeSearchTerm,
  onChangeMobileSearchOpen,
}) => {
  const searchInputId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isMobileSearchVisible = mobileSearchOpen || searchTerm.trim().length > 0;

  return (
    <div className={cx(readerStyles, 'source-reader-controls')}>
      <div className={cx(readerStyles, 'source-reader-toolbar-row')}>
        <div className={cx(readerStyles, 'source-pager-group')}>
          <button
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(readerStyles, 'source-pager-nav-btn'))}
            disabled={safeIdx <= 0}
            onClick={() => {
              onChangePageIdx((i) => readerPrevPage(i));
            }}
            aria-label="Previous page"
          >
            <span aria-hidden="true">←</span>
            <span className={cx(readerStyles, 'source-pager-nav-label')}> Prev</span>
          </button>
          <select
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(readerStyles, 'source-page-indicator'))}
            aria-label="Select transcription page"
            value={safeIdx}
            onChange={(e) => {
              onChangePageIdx(Number(e.target.value));
            }}
          >
            {currentDoc.pages.map((p, idx) => (
              <option key={p.page} value={idx}>
                {idx + 1}/{currentDoc.pages.length} · {p.label}
              </option>
            ))}
          </select>
          <button
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(readerStyles, 'source-pager-nav-btn'))}
            disabled={safeIdx >= currentDoc.pages.length - 1}
            onClick={() => {
              onChangePageIdx((i) => readerNextPage(i, currentDoc.pages.length));
            }}
            aria-label="Next page"
          >
            <span className={cx(readerStyles, 'source-pager-nav-label')}>Next </span>
            <span aria-hidden="true">→</span>
          </button>
          <button
            type="button"
            className={cx(readerStyles, 'source-search-toggle-btn')}
            aria-label="Toggle document search"
            aria-expanded={isMobileSearchVisible}
            aria-controls={searchInputId}
            onClick={() => {
              const nextOpen = !isMobileSearchVisible;
              onChangeMobileSearchOpen(nextOpen);
              if (nextOpen) {
                window.requestAnimationFrame(() => {
                  searchInputRef.current?.focus();
                });
              }
            }}
          >
            <svg
              width="18"
              height="18"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              <circle cx="11" cy="11" r="7" />
              <line x1="20" y1="20" x2="16.2" y2="16.2" />
            </svg>
          </button>
        </div>

        {hasScan && (
          <div
            className={cx(readerStyles, 'source-view-mode-group')}
            role="group"
            aria-label="Document view mode"
          >
            {VIEW_MODE_OPTIONS.map(([mode, label]) => (
              <button
                key={mode}
                type="button"
                className={cx(controlStyles, `pill-btn ${effectiveMode === mode ? 'active' : ''}`)}
                onClick={() => {
                  onChangeViewMode(mode);
                }}
              >
                {label}
              </button>
            ))}
          </div>
        )}
      </div>

      <input
        id={searchInputId}
        ref={searchInputRef}
        type="search"
        spellCheck={false}
        data-mobile-open={isMobileSearchVisible ? 'true' : 'false'}
        className={joinClasses(
          cx(controlStyles, 'search-input source-search-input'),
          cx(readerStyles, 'source-reader-search-field')
        )}
        placeholder="Search within this document…"
        value={searchTerm}
        onChange={(e) => {
          const val = e.target.value;
          onChangeSearchTerm(val);
          if (val.trim()) {
            const firstHit = currentDoc.pages.findIndex((p) =>
              p.text.toLowerCase().includes(val.trim().toLowerCase())
            );
            if (firstHit !== -1) {
              onChangePageIdx(firstHit);
            }
          }
        }}
        aria-label="Search within archival transcript"
      />

      {searchTerm.trim() && (
        <div className={cx(readerStyles, 'source-search-matches')}>
          <span>
            {matchingPageIndices.length} matching page{matchingPageIndices.length === 1 ? '' : 's'}:
          </span>
          {matchingPageIndices.slice(0, 10).map((idx) => (
            <button
              key={currentDoc.pages[idx]?.page ?? idx}
              type="button"
              className={joinClasses(
                cx(controlStyles, `pill-btn ${safeIdx === idx ? 'active' : ''}`),
                cx(readerStyles, 'source-match-page-btn')
              )}
              onClick={() => {
                onChangePageIdx(idx);
              }}
            >
              p.{'\u00A0'}
              {currentDoc.pages[idx]?.page}
            </button>
          ))}
        </div>
      )}
    </div>
  );
};

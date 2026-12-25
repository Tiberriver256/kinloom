import type { ReadingDocument } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useRef } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import { readerNextPage, readerPrevPage } from '../../lib/sourceReaderNav.js';
import controlStyles from '../../styles/Controls.module.css';
import { Select } from '../Select.js';
import { SharePageButton } from '../SharePageButton.js';
import readerStyles from '../SourceReaderDrawer.module.css';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import { TogglePillGroup, type TogglePillOption } from '../TogglePillGroup.js';
import type { ReaderViewMode } from './SourceReaderStage.js';

const VIEW_MODE_OPTIONS: readonly TogglePillOption<ReaderViewMode>[] = [
  { value: 'text', label: 'Transcript' },
  { value: 'split', label: 'Side-by-Side' },
  { value: 'scan', label: 'Original Scan' },
];

export interface SourceReaderToolbarProps {
  readonly currentDoc: ReadingDocument;
  readonly safeIdx: number;
  readonly hasScan: boolean;
  readonly effectiveMode: ReaderViewMode;
  readonly searchTerm: string;
  readonly mobileSearchOpen: boolean;
  readonly matchingPageIndices: readonly number[];
  readonly copyLinkFeedback?: string | undefined;
  readonly shareTargetPath?: string | undefined;
  readonly sharePageTitle?: string | undefined;
  readonly onChangePageIdx: React.Dispatch<React.SetStateAction<number>>;
  readonly onChangeViewMode: (mode: ReaderViewMode) => void;
  readonly onChangeSearchTerm: (term: string) => void;
  readonly onChangeMobileSearchOpen: (open: boolean) => void;
  readonly onCopyPageLink?: (() => void) | undefined;
}

export const SourceReaderToolbar: React.FC<SourceReaderToolbarProps> = ({
  currentDoc,
  safeIdx,
  hasScan,
  effectiveMode,
  searchTerm,
  mobileSearchOpen,
  matchingPageIndices,
  copyLinkFeedback = '',
  shareTargetPath,
  sharePageTitle,
  onChangePageIdx,
  onChangeViewMode,
  onChangeSearchTerm,
  onChangeMobileSearchOpen,
  onCopyPageLink,
}) => {
  const searchInputId = useId();
  const searchInputRef = useRef<HTMLInputElement | null>(null);
  const isMobileSearchVisible = mobileSearchOpen || searchTerm.trim().length > 0;
  const { message: linkAnnouncement, announce: announceLink } = useStatusAnnouncement();
  const prevCopyLinkFeedbackRef = useRef<string>(copyLinkFeedback);

  useEffect(() => {
    const prev = prevCopyLinkFeedbackRef.current;
    prevCopyLinkFeedbackRef.current = copyLinkFeedback;
    if (copyLinkFeedback && copyLinkFeedback !== prev) {
      announceLink(copyLinkFeedback === 'Link copied' ? 'Page link copied to clipboard' : copyLinkFeedback);
    }
  }, [copyLinkFeedback, announceLink]);

  return (
    <div className={cx(readerStyles, 'source-reader-controls')}>
      <StatusAnnouncer message={linkAnnouncement} />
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
          <Select
            variant="compact"
            className={cx(readerStyles, 'source-page-indicator')}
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
          </Select>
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
          <TogglePillGroup
            className={cx(readerStyles, 'source-view-mode-group')}
            ariaLabel="Document view mode"
            options={VIEW_MODE_OPTIONS}
            value={effectiveMode}
            onChange={onChangeViewMode}
          />
        )}

        <div className={cx(readerStyles, 'source-reader-share-actions')}>
          {onCopyPageLink && (
            <button
              type="button"
              className={joinClasses(
                cx(controlStyles, 'pill-btn'),
                cx(readerStyles, 'source-copy-link-btn'),
                copyLinkFeedback === 'Link copied' ? cx(readerStyles, 'source-copy-link-copied') : ''
              )}
              data-testid="source-reader-copy-link-btn"
              onClick={() => {
                if (copyLinkFeedback) {
                  announceLink(
                    copyLinkFeedback === 'Link copied' ? 'Page link copied to clipboard' : copyLinkFeedback
                  );
                }
                onCopyPageLink();
              }}
            >
              {copyLinkFeedback === 'Link copied' ? (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.8"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M3 8.5l3.2 3.2L13 4.5" />
                </svg>
              ) : (
                <svg
                  width="14"
                  height="14"
                  viewBox="0 0 16 16"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="1.6"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  aria-hidden="true"
                >
                  <path d="M6.5 9.5l3-3" />
                  <path d="M8.5 4.5l1.2-1.2a2.5 2.5 0 0 1 3.5 3.5L12 8" />
                  <path d="M7.5 11.5l-1.2 1.2a2.5 2.5 0 0 1-3.5-3.5L4 8" />
                </svg>
              )}
              <span>{copyLinkFeedback || 'Copy link'}</span>
            </button>
          )}
          <SharePageButton
            className={cx(readerStyles, 'source-reader-share-btn')}
            shareKind="document"
            targetPath={shareTargetPath}
            pageTitle={sharePageTitle}
            label="Share"
          />
        </div>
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

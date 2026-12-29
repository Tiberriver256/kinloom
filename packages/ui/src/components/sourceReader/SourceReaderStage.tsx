import type { ReadingDocument, ReadingPage } from '@kinloom/core';
import type React from 'react';
import { useMemo } from 'react';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import overlayStyles from '../../styles/Overlays.module.css';
import { ArchivalImage } from '../Atoms.js';
import readerStyles from '../SourceReaderDrawer.module.css';

export type ReaderViewMode = 'text' | 'split' | 'scan';

function trimEdgeDashes(value: string): string {
  let start = 0;
  let end = value.length;
  while (start < end && value.charCodeAt(start) === 45) {
    start += 1;
  }
  while (end > start && value.charCodeAt(end - 1) === 45) {
    end -= 1;
  }
  return value.slice(start, end);
}

export function slugifyFamilyName(name: string): string {
  const slug = trimEdgeDashes(name.toLowerCase().replaceAll(/[^a-z0-9]+/g, '-'));
  return slug || 'archive';
}

const REGEX_META_RE = /[.*+?^${}()|[\]\\]/g;
const TRANSCRIPT_MARK_CLASS = cx(readerStyles, 'transcript-mark');

let lastHighlightQuery = '';
let lastHighlightRegex: RegExp | null = null;

function getHighlightRegex(trimmedQuery: string): RegExp {
  if (trimmedQuery === lastHighlightQuery && lastHighlightRegex !== null) {
    lastHighlightRegex.lastIndex = 0;
    return lastHighlightRegex;
  }
  const escaped = trimmedQuery.replaceAll(REGEX_META_RE, String.raw`\$&`);
  lastHighlightQuery = trimmedQuery;
  lastHighlightRegex = new RegExp(`(${escaped})`, 'gi');
  return lastHighlightRegex;
}

export function renderHighlightedText(text: string, query: string, markClassName: string): React.ReactNode {
  const q = query.trim();
  if (!q) {
    return text;
  }
  const regex = getHighlightRegex(q);
  const parts = text.split(regex);
  if (parts.length <= 1) {
    return text;
  }
  let offset = 0;
  return parts.map((part, idx) => {
    const start = offset;
    offset += part.length;
    return idx % 2 === 1 ? (
      <mark key={start} className={markClassName}>
        {part}
      </mark>
    ) : (
      part
    );
  });
}

export const SourceReaderStage: React.FC<{
  readonly effectiveMode: ReaderViewMode;
  readonly currentDoc: ReadingDocument;
  readonly currentPage: ReadingPage;
  readonly safeIdx: number;
  readonly scanSrc: string;
  readonly searchTerm: string;
  readonly onOpenScanZoom: () => void;
}> = ({ effectiveMode, currentDoc, currentPage, safeIdx, scanSrc, searchTerm, onOpenScanZoom }) => {
  const highlightedTranscript = useMemo(
    () => renderHighlightedText(currentPage.text, searchTerm, TRANSCRIPT_MARK_CLASS),
    [currentPage.text, searchTerm]
  );

  return (
    <div className={cx(readerStyles, `source-reader-stage mode-${effectiveMode}`)}>
      {(effectiveMode === 'scan' || effectiveMode === 'split') && scanSrc && (
        <figure className={cx(readerStyles, 'scan-viewer-sheet')}>
          <div className={cx(readerStyles, 'transcript-meta')}>
            <span>Original Scan · {currentPage.label}</span>
            <button
              type="button"
              className={cx(controlStyles, 'source-read-inline')}
              onClick={onOpenScanZoom}
            >
              Zoom Full Page ↗
            </button>
          </div>
          <ArchivalImage
            src={scanSrc}
            alt=""
            frameStyle={{ width: '100%' }}
            className={cx(readerStyles, 'scan-page-img')}
            loading="lazy"
            fallbackCaption={`Original scan unavailable (${currentPage.label})`}
          />
        </figure>
      )}

      {(effectiveMode === 'text' || effectiveMode === 'split') && (
        <div className={cx(readerStyles, 'transcript-sheet')}>
          <div className={cx(readerStyles, 'transcript-meta')}>
            <span>{currentPage.label}</span>
            <span>
              Page {safeIdx + 1} of {currentDoc.pages.length}
            </span>
          </div>
          <details className={cx(readerStyles, 'transcript-apparatus')}>
            <summary className={cx(readerStyles, 'transcript-apparatus-summary')}>
              Transcription legend &amp; editorial apparatus
            </summary>
            <dl className={cx(readerStyles, 'transcript-apparatus-list')}>
              <dt>Editorial layer</dt>
              <dd>
                Semi-diplomatic transcript (retains original spelling and capitalization, normalizes long s to
                short s, and expands contractions in italics or brackets—distinct from a line-by-line
                diplomatic audit or a modernized reading text).
              </dd>
              <dt>Document forms</dt>
              <dd>
                A <strong>transcript</strong> reproduces the full document verbatim; an{' '}
                <strong>extract</strong> quotes a verbatim passage; an <strong>abstract</strong> condenses
                essential facts; a <strong>calendar</strong> inventories holdings without full text.
              </dd>
              <dt>Bracket apparatus</dt>
              <dd>
                <code>[roman]</code> conjectural reading (<code>?</code> if doubtful) ·{' '}
                <code>
                  [<em>italic</em>]
                </code>{' '}
                editorial comment · <code>‹deleted›</code> struck-through cancellation · <code>[. . .]</code>{' '}
                unrecoverable loss · <code>[ ]</code> missing numerals.
              </dd>
              <dt>Manuscript codes</dt>
              <dd>
                Autograph Letter Signed (ALS), Letter Signed (LS), Autograph Letter (AL), Autograph Note (AN);
                witnesses: Recipient’s Copy (RC), Draft (Dft), File Copy (FC), Letterbook (Lb).
              </dd>
            </dl>
          </details>
          <pre className={cx(readerStyles, 'transcript-body')}>{highlightedTranscript}</pre>
        </div>
      )}
    </div>
  );
};

export const SourceReaderScanZoomDialog: React.FC<{
  readonly dialogRef: React.RefObject<HTMLDialogElement | null>;
  readonly closeBtnRef: React.RefObject<HTMLButtonElement | null>;
  readonly docTitle: string | undefined;
  readonly pageLabel: string;
  readonly scanSrc: string;
  readonly buttonClassName: string;
  readonly onClose: () => void;
}> = ({ dialogRef, closeBtnRef, docTitle, pageLabel, scanSrc, buttonClassName, onClose }) => (
  <dialog
    ref={dialogRef}
    open
    aria-modal="true"
    className={cx(overlayStyles, 'lightbox-backdrop')}
    aria-label="Full page scan zoom view"
  >
    <button
      type="button"
      tabIndex={-1}
      className={cx(overlayStyles, 'lightbox-backdrop-close')}
      aria-label="Close full page scan view"
      onClick={onClose}
    />
    <div className={cx(overlayStyles, 'lightbox-card scan-lightbox-card')}>
      <div className={cx(readerStyles, 'scan-zoom-header')}>
        <strong className={cx(readerStyles, 'scan-zoom-title')}>
          {docTitle} · {pageLabel}
        </strong>
        <button ref={closeBtnRef} type="button" className={buttonClassName} onClick={onClose}>
          Close <kbd className="kl-kbd">Esc</kbd>
        </button>
      </div>
      <div className={cx(overlayStyles, 'scan-lightbox-scroll')}>
        <ArchivalImage
          src={scanSrc}
          alt=""
          loading="eager"
          frameStyle={{ width: '100%' }}
          className={joinClasses(cx(overlayStyles, 'scan-page-img-full'), cx(readerStyles, 'scan-zoom-img'))}
          fallbackCaption={`High-resolution scan unavailable (${pageLabel})`}
        />
      </div>
    </div>
  </dialog>
);

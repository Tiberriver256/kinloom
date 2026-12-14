import type React from 'react';
import { useId, useRef } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';

export interface BookPdfReaderSelection {
  readonly url: string;
  readonly filename: string;
  readonly title: string;
  readonly subtitle?: string | undefined;
}

export interface BookPdfReaderModalProps {
  readonly selection: BookPdfReaderSelection | null;
  readonly onClose: () => void;
}

function supportsInlinePdfViewer(): boolean {
  return !(typeof navigator !== 'undefined' && navigator.pdfViewerEnabled === false);
}

/**
 * Lazy-loaded inline PDF preview modal for Family Book editions.
 * Embeds the server's `content-disposition: inline` PDF URL with a direct
 * Open in new tab fallback and an explicit Download button.
 */
export const BookPdfReaderModal: React.FC<BookPdfReaderModalProps> = ({ selection, onClose }) => {
  const titleId = useId();
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const open = selection !== null;

  const dialogRef = useDialogFocusTrap<HTMLDivElement>({
    open,
    onClose,
    initialFocusRef: closeButtonRef,
  });

  if (!selection) {
    return null;
  }

  const inlineSupported = supportsInlinePdfViewer();

  return (
    <div className={cx(styles, 'bp-reader-backdrop')} data-testid="book-pdf-reader-backdrop">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close PDF preview"
        className={`lightbox-backdrop-close ${cx(styles, 'bp-reader-backdrop-btn')}`}
        onClick={onClose}
      />
      <div
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className={cx(styles, 'bp-reader-dialog')}
        data-testid="book-pdf-reader-modal"
      >
        <div className={cx(styles, 'bp-reader-header')}>
          <div className={cx(styles, 'bp-reader-heading')}>
            <h2 id={titleId} className={cx(styles, 'bp-reader-title')}>
              {selection.title}
            </h2>
            {selection.subtitle && <p className={cx(styles, 'bp-reader-subtitle')}>{selection.subtitle}</p>}
          </div>
          <button
            ref={closeButtonRef}
            type="button"
            className={cx(styles, 'bp-reader-close')}
            onClick={onClose}
            data-testid="book-pdf-reader-close"
          >
            Close
          </button>
        </div>

        <div className={cx(styles, 'bp-reader-body')}>
          {inlineSupported ? (
            <object
              data={selection.url}
              type="application/pdf"
              aria-label={selection.title}
              className={cx(styles, 'bp-reader-frame')}
              data-testid="book-pdf-reader-object"
            >
              <div className={cx(styles, 'bp-reader-fallback')} data-testid="book-pdf-reader-fallback">
                <p>
                  Inline PDF preview is unavailable in this browser. Open the document in a new tab or
                  download the PDF to read it.
                </p>
              </div>
            </object>
          ) : (
            <div className={cx(styles, 'bp-reader-fallback')} data-testid="book-pdf-reader-fallback">
              <p>
                Inline PDF preview is unavailable in this browser. Open the document in a new tab or download
                the PDF to read it.
              </p>
            </div>
          )}
        </div>

        <div className={cx(styles, 'bp-reader-footer')}>
          <a
            href={selection.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
            data-testid="book-pdf-reader-open-tab"
          >
            Open in new tab ↗
          </a>
          <a
            href={selection.url}
            download={selection.filename}
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            data-testid="book-pdf-reader-download"
          >
            Download PDF
          </a>
        </div>
      </div>
    </div>
  );
};

export default BookPdfReaderModal;

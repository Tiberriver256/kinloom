import type { ReadingDocument } from '@kinloom/core';
import { formatFileSize, formatPublicCitation } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { Link, useInRouterContext } from 'react-router-dom';
import { cx, joinClasses } from '../../lib/cx.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import controlStyles from '../../styles/Controls.module.css';
import readerStyles from '../SourceReaderDrawer.module.css';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import type { CitedByLinkItem } from './sourceReaderHelpers.js';

export interface SourceReaderFooterProps {
  readonly currentDoc: ReadingDocument;
  readonly orderedDocsCount: number;
  readonly citedByLinks: readonly CitedByLinkItem[];
  readonly pdfSrc: string;
  readonly copyFeedback: string;
  readonly onClose: () => void;
  readonly onDownloadFullText: () => void;
  readonly onCopyFullText: () => void;
  readonly onDownloadAllSources: () => void;
}

export const SourceReaderFooter: React.FC<SourceReaderFooterProps> = ({
  currentDoc,
  orderedDocsCount,
  citedByLinks,
  pdfSrc,
  copyFeedback,
  onClose,
  onDownloadFullText,
  onCopyFullText,
  onDownloadAllSources,
}) => {
  const inRouter = useInRouterContext();
  const pdfSizeLabel = formatFileSize(currentDoc.pdf_size_bytes);
  const { message: copyAnnouncement, announce: announceCopy } = useStatusAnnouncement();
  const prevCopyFeedbackRef = useRef<string>(copyFeedback);

  useEffect(() => {
    const prevFeedback = prevCopyFeedbackRef.current;
    prevCopyFeedbackRef.current = copyFeedback;
    if (copyFeedback && copyFeedback !== prevFeedback) {
      announceCopy(copyFeedback);
    }
  }, [copyFeedback, announceCopy]);

  return (
    <>
      <StatusAnnouncer message={copyAnnouncement} />
      {citedByLinks.length > 0 && (
        <nav className={cx(readerStyles, 'source-cited-by-strip')} aria-label="Cited by">
          <span className={cx(readerStyles, 'source-cited-by-label')}>Cited by</span>
          <div className="kl-cluster">
            {citedByLinks.map((item) =>
              inRouter ? (
                <Link
                  key={item.key}
                  to={item.to}
                  className={cx(readerStyles, 'source-cited-by-link')}
                  onClick={onClose}
                >
                  {item.label}
                </Link>
              ) : (
                <a
                  key={item.key}
                  href={item.to}
                  className={cx(readerStyles, 'source-cited-by-link')}
                  onClick={onClose}
                >
                  {item.label}
                </a>
              )
            )}
          </div>
        </nav>
      )}

      <div className={cx(readerStyles, 'source-download-bar source-download-footer')}>
        <button type="button" className={cx(controlStyles, 'cta-btn-primary')} onClick={onDownloadFullText}>
          Download Text ({currentDoc.pages.length}
          {'\u00A0'}
          {currentDoc.pages.length === 1 ? 'p.' : 'pp.'})
        </button>
        <button
          type="button"
          className={cx(controlStyles, 'cta-btn-secondary')}
          onClick={() => {
            if (copyFeedback) {
              announceCopy(copyFeedback);
            }
            onCopyFullText();
          }}
        >
          {copyFeedback || 'Copy All Text'}
        </button>
        {pdfSrc && (
          <a
            href={pdfSrc}
            download
            className={joinClasses(
              cx(controlStyles, 'cta-btn-secondary'),
              cx(readerStyles, 'source-download-link')
            )}
          >
            Download PDF{pdfSizeLabel ? ` (${pdfSizeLabel})` : ''}
          </a>
        )}
        {orderedDocsCount > 1 && (
          <button
            type="button"
            className={cx(controlStyles, 'cta-btn-secondary')}
            onClick={onDownloadAllSources}
          >
            All Sources (.txt)
          </button>
        )}
      </div>

      <div className={cx(readerStyles, 'source-provenance-footer')}>
        Provenance: {formatPublicCitation(currentDoc.provenance)}
      </div>
      <PluginSlot name="sourceReaderFooter" />
    </>
  );
};

import type { ArchiveEvent, LibrarianCitation, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { Link } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import { middleTruncateId } from '../../lib/formatTimestamp.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import citationStyles from '../../styles/Citations.module.css';
import controlStyles from '../../styles/Controls.module.css';
import { ArchivalToggleButton } from '../ArchivalPrimitives.js';
import { DateStamp } from '../Atoms.js';
import inspectorStyles from '../SourceInspectorDrawer.module.css';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import { formatDacsSourceTypeLabel } from './sourceInspectorFormatters.js';

export interface SourceInspectorDetailsProps {
  readonly activeEvent: ArchiveEvent | undefined;
  readonly activeSourceId: string;
  readonly eventId: string | undefined;
  readonly sourceRecord: SourceRecord | undefined;
  readonly citation: LibrarianCitation;
  readonly gpsTierLabel: string;
  readonly copied: boolean;
  readonly isReadable: boolean;
  readonly previewScanUrl: string | null;
  readonly scanExpanded: boolean;
  readonly scanControlsId?: string | undefined;
  readonly onCopy: () => void;
  readonly onOpenReader: (payload: { sourceId: string; eventId?: string | undefined }) => void;
  readonly onToggleScan: () => void;
  readonly onClose: () => void;
}

const CITATION_COPIED_ANNOUNCEMENT = 'Citation copied to clipboard.';

export const SourceInspectorDetails: React.FC<SourceInspectorDetailsProps> = ({
  activeEvent,
  activeSourceId,
  eventId,
  sourceRecord,
  citation,
  gpsTierLabel,
  copied,
  isReadable,
  previewScanUrl,
  scanExpanded,
  scanControlsId,
  onCopy,
  onOpenReader,
  onToggleScan,
  onClose,
}) => {
  const { message: copyAnnouncement, announce: announceCopy } = useStatusAnnouncement();
  const prevCopiedRef = useRef<boolean>(copied);

  useEffect(() => {
    const wasCopied = prevCopiedRef.current;
    prevCopiedRef.current = copied;
    if (copied && !wasCopied) {
      announceCopy(CITATION_COPIED_ANNOUNCEMENT);
    }
  }, [copied, announceCopy]);

  return (
    <>
      <StatusAnnouncer message={copyAnnouncement} />
      {activeEvent && (
        <section className={cx(inspectorStyles, 'inspector-block')}>
          <h3 className={cx(inspectorStyles, 'inspector-section-heading')}>Cited Claim</h3>
          <div className={cx(inspectorStyles, 'inspector-claim-title')}>
            <DateStamp displayDate={activeEvent.display_date} edtf={activeEvent.edtf_date} />{' '}
            <span>{activeEvent.title}</span>
          </div>
          {citation.recordDetail ? (
            <p className={cx(inspectorStyles, 'inspector-record-detail')}>{citation.recordDetail}</p>
          ) : (
            <p className={cx(inspectorStyles, 'inspector-missing-detail')}>
              Collection-level citation only. No specific page, sheet, roll, or folio detail is recorded for
              this event.
            </p>
          )}
        </section>
      )}

      <section className={cx(inspectorStyles, 'inspector-block')}>
        <h3 className={cx(inspectorStyles, 'inspector-section-heading')}>Bibliographic Record</h3>
        <dl className={cx(inspectorStyles, 'inspector-bib-list')}>
          {citation.author && (
            <>
              <dt>Author / Creator</dt>
              <dd>{citation.author}</dd>
            </>
          )}
          <dt>Source Title</dt>
          <dd>{citation.title}</dd>
          {citation.recordDetail && !activeEvent && (
            <>
              <dt>Specific Record</dt>
              <dd>{citation.recordDetail}</dd>
            </>
          )}
          {citation.publisher && (
            <>
              <dt>Publisher</dt>
              <dd>{citation.publisher}</dd>
            </>
          )}
          {citation.repository && (
            <>
              <dt>Repository</dt>
              <dd>{citation.repository}</dd>
            </>
          )}
          <dt>Classification</dt>
          <dd>
            {gpsTierLabel} ({formatDacsSourceTypeLabel(sourceRecord?.source_type)})
          </dd>
          {citation.url && (
            <>
              <dt>External Archive</dt>
              <dd>
                <a
                  href={citation.url}
                  target="_blank"
                  rel="noopener noreferrer"
                  className={cx(inspectorStyles, 'inspector-ext-link')}
                  title={citation.url}
                  translate="no"
                >
                  {citation.urlHost || middleTruncateId(citation.url, 36)} ↗
                </a>
              </dd>
            </>
          )}
        </dl>
      </section>

      <section className={cx(inspectorStyles, 'inspector-block')}>
        <div className={cx(inspectorStyles, 'inspector-block-header')}>
          <h3 className={cx(inspectorStyles, 'inspector-section-heading')}>Formatted Reference</h3>
          <button
            type="button"
            className={cx(citationStyles, 'source-action-btn')}
            onClick={() => {
              if (copied) {
                announceCopy(CITATION_COPIED_ANNOUNCEMENT);
              }
              onCopy();
            }}
          >
            {copied ? 'Copied' : 'Copy Citation'}
          </button>
        </div>
        <p className={cx(inspectorStyles, 'inspector-formatted-citation')}>{citation.bibliographicString}</p>
      </section>

      <div className={cx(inspectorStyles, 'inspector-actions-row')}>
        {isReadable && (
          <button
            type="button"
            className={cx(controlStyles, 'cta-btn-primary')}
            onClick={() => {
              onOpenReader({ sourceId: activeSourceId, eventId });
            }}
          >
            {KINLOOM_VOCABULARY.sources.openReaderCta}
          </button>
        )}
        {previewScanUrl && (
          <ArchivalToggleButton
            expanded={scanExpanded}
            controlsId={scanControlsId}
            className={cx(controlStyles, 'pill-btn')}
            onClick={onToggleScan}
          >
            {scanExpanded
              ? KINLOOM_VOCABULARY.sources.hideScanCta
              : KINLOOM_VOCABULARY.sources.previewScanCta}
          </ArchivalToggleButton>
        )}
        {citation.url && (
          <a
            href={citation.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(controlStyles, 'pill-btn')}
            style={{ textDecoration: 'none' }}
          >
            Open External Archive ↗
          </a>
        )}
        <Link
          to={`/evidence?tab=citations&source=${encodeURIComponent(activeSourceId)}`}
          className={cx(controlStyles, 'pill-btn')}
          style={{ textDecoration: 'none' }}
          onClick={onClose}
        >
          {KINLOOM_VOCABULARY.sources.viewInEvidenceCta}
        </Link>
      </div>
    </>
  );
};

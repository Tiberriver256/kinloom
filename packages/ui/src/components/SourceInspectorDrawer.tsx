import type { EvidenceTier } from '@kinloom/core';
import { buildLibrarianCitation, findSourceUsages, formatSourceTypeLabel } from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUi } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../lib/cx.js';
import { middleTruncateId } from '../lib/formatTimestamp.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import citationStyles from '../styles/Citations.module.css';
import controlStyles from '../styles/Controls.module.css';
import overlayStyles from '../styles/Overlays.module.css';
import { ArchivalImage, DateStamp, resolveAssetUrl } from './Atoms.js';
import inspectorStyles from './SourceInspectorDrawer.module.css';

const GPS_SOURCE_TIER_LABELS: Readonly<Record<EvidenceTier, string>> = {
  primary: 'Original Source',
  published: 'Authored / Published Source',
  family: 'Authored / Family Account',
  derivative: 'Derivative Source',
  unverified: 'Citation Needed',
};

const GPS_SOURCE_TIER_DESCRIPTIONS: Readonly<Record<EvidenceTier, string>> = {
  primary:
    'Original contemporary government, military, census, or vital source. Evaluate each claim individually for primary or secondary information.',
  published:
    'Authored or published county history, scholarly journal, probate abstract, newspaper, or institutional archive.',
  family:
    'Authored family memoir, lineage chart, or private family papers. Corroborate exact dates against original sources.',
  derivative:
    'Derivative database index, memorial transcription, or online extract compiled from an underlying source.',
  unverified: 'Imported family-tree claim without an attached original or archival source (Not Proved).',
};

const MANUSCRIPT_CODE_EXPANSIONS: Readonly<Record<string, string>> = {
  als: 'Autograph Letter Signed (ALS)',
  autograph_letter_signed: 'Autograph Letter Signed (ALS)',
  ls: 'Letter Signed (LS)',
  letter_signed: 'Letter Signed (LS)',
  al: 'Autograph Letter (AL)',
  autograph_letter: 'Autograph Letter (AL)',
  an: 'Autograph Note (AN)',
  autograph_note: 'Autograph Note (AN)',
};

const PRESERVED_CAPTION_ABBREV =
  /\b(?:ca|n\.d|in|cm|mm|ft|U\.S|D\.C|Jr|Sr|Dr|St|p|pp|fol|no|vol|ed|rev|obv)\.$/;

function formatGpsEvidenceBasis(confidence?: 'high' | 'medium' | 'low', tier?: EvidenceTier): string {
  if (tier === 'unverified') {
    return 'Not Proved';
  }
  if (confidence === 'high') {
    return 'Direct evidence';
  }
  if (confidence === 'medium') {
    return 'Indirect evidence · Probable';
  }
  if (confidence === 'low') {
    return 'Indirect evidence · Possible';
  }
  return 'Recorded evidence';
}

function formatDacsSourceTypeLabel(sourceType?: string): string {
  const normalized = (sourceType || '').trim().toLowerCase();
  if (!normalized) {
    return 'Archival record';
  }
  const expanded = MANUSCRIPT_CODE_EXPANSIONS[normalized];
  if (expanded) {
    return expanded;
  }
  return formatSourceTypeLabel(sourceType).replace(/\b(Papers|Records|Collection)\b/g, (word) =>
    word.toLowerCase()
  );
}

function formatTombstoneCaption(raw: string): string {
  let text = raw
    .trim()
    .replace(/(\d)\s*[xX]\s*(\d)/g, '$1 × $2')
    .replace(/(\d)[“”]/g, '$1″')
    .replace(/(\d)[‘’]/g, '$1′');
  if (text.endsWith('.') && !PRESERVED_CAPTION_ABBREV.test(text) && !/\.\s+[A-Z]/.test(text.slice(0, -1))) {
    text = text.slice(0, -1);
  }
  return text;
}

export const SourceInspectorDrawer: React.FC = () => {
  const { bundle, sourcesById, eventsById, readableSourceIds, baseUrl } = useArchiveData();
  const { sourceInspector, closeSourceInspector, openSourceReader } = useArchiveUi();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);
  const [copied, setCopied] = useState(false);
  const [scanExpanded, setScanExpanded] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const activeSourceId = sourceInspector?.sourceId ?? '';
  const sourceRecord = activeSourceId ? sourcesById.get(activeSourceId) : undefined;
  const activeEvent = sourceInspector?.eventId ? eventsById.get(sourceInspector.eventId) : undefined;

  const citation = useMemo(
    () =>
      buildLibrarianCitation(sourceRecord, {
        source_id: activeSourceId,
        ...(sourceInspector?.confidence !== undefined ? { confidence: sourceInspector.confidence } : {}),
        ...(sourceInspector?.citationDetail !== undefined
          ? { citation_detail: sourceInspector.citationDetail }
          : {}),
        ...(sourceInspector?.claimedDate !== undefined ? { claimed_date: sourceInspector.claimedDate } : {}),
        ...(sourceInspector?.scanUrl !== undefined ? { scan_url: sourceInspector.scanUrl } : {}),
        ...(sourceInspector?.scanTitle !== undefined ? { scan_title: sourceInspector.scanTitle } : {}),
      }),
    [sourceRecord, activeSourceId, sourceInspector]
  );

  const { usages, linkedMedia } = useMemo(
    () => findSourceUsages(activeSourceId, bundle),
    [activeSourceId, bundle]
  );

  const dialogRef = useDialogFocusTrap({
    open: Boolean(sourceInspector),
    onClose: closeSourceInspector,
    initialFocusRef: closeBtnRef,
  });

  useEffect(() => {
    if (!sourceInspector) {
      return;
    }
    setCopied(false);
    setScanExpanded(false);
  }, [sourceInspector]);

  if (!sourceInspector) {
    return null;
  }

  const isReadable = readableSourceIds.has(activeSourceId);
  const previewScanUrl = sourceInspector.scanUrl || linkedMedia[0]?.file || null;
  const previewScanCaption = formatTombstoneCaption(
    sourceInspector.scanTitle || linkedMedia[0]?.caption || citation.title
  );
  const gpsTierLabel = GPS_SOURCE_TIER_LABELS[citation.tier];
  const gpsTierDescription = GPS_SOURCE_TIER_DESCRIPTIONS[citation.tier];
  const gpsEvidenceBasis = formatGpsEvidenceBasis(sourceInspector.confidence, citation.tier);

  const handleCopy = (): void => {
    if (!navigator.clipboard) {
      return;
    }
    navigator.clipboard
      .writeText(citation.bibliographicString)
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        setCopied(true);
        if (typeof window === 'undefined') {
          return;
        }
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) {
            setCopied(false);
          }
        }, 2000);
      })
      .catch(() => {
        if (mountedRef.current) {
          setCopied(false);
        }
      });
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      className={joinClasses(
        cx(overlayStyles, 'drawer-backdrop'),
        cx(inspectorStyles, 'source-inspector-backdrop')
      )}
      aria-label={KINLOOM_VOCABULARY.sources.inspectorAria}
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close source inspector"
        onClick={closeSourceInspector}
      />
      <div
        className={joinClasses(
          cx(overlayStyles, 'drawer-panel'),
          cx(inspectorStyles, 'source-inspector-panel')
        )}
      >
        <div
          className={joinClasses(
            cx(overlayStyles, 'drawer-top'),
            cx(inspectorStyles, 'source-inspector-top')
          )}
        >
          <div>
            <h2 className={cx(inspectorStyles, 'source-inspector-title')}>{citation.title}</h2>
            <div className={cx(inspectorStyles, 'source-inspector-badges')}>
              <span className={cx(citationStyles, `evidence-tier-badge tier-${citation.tier}`)}>
                {gpsTierLabel}
              </span>
              {sourceInspector.confidence && citation.tier !== 'unverified' && (
                <span className={cx(citationStyles, 'evidence-basis-tag')}>{gpsEvidenceBasis}</span>
              )}
            </div>
          </div>
          <button
            ref={closeBtnRef}
            type="button"
            className={joinClasses('drawer-close', cx(inspectorStyles, 'inspector-close-btn'))}
            onClick={closeSourceInspector}
          >
            Close
          </button>
        </div>

        <p className={cx(inspectorStyles, 'source-inspector-tier-note')}>{gpsTierDescription}</p>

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
            <button type="button" className={cx(citationStyles, 'source-action-btn')} onClick={handleCopy}>
              {copied ? 'Copied' : 'Copy Citation'}
            </button>
          </div>
          <p className={cx(inspectorStyles, 'inspector-formatted-citation')}>
            {citation.bibliographicString}
          </p>
        </section>

        <div className={cx(inspectorStyles, 'inspector-actions-row')}>
          {isReadable && (
            <button
              type="button"
              className={cx(controlStyles, 'cta-btn-primary')}
              onClick={() => {
                openSourceReader({
                  sourceId: activeSourceId,
                  eventId: sourceInspector.eventId,
                });
              }}
            >
              {KINLOOM_VOCABULARY.sources.openReaderCta}
            </button>
          )}
          {previewScanUrl && (
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                setScanExpanded((v) => !v);
              }}
            >
              {scanExpanded
                ? KINLOOM_VOCABULARY.sources.hideScanCta
                : KINLOOM_VOCABULARY.sources.previewScanCta}
            </button>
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
            onClick={closeSourceInspector}
          >
            {KINLOOM_VOCABULARY.sources.viewInEvidenceCta}
          </Link>
        </div>

        {scanExpanded && previewScanUrl && (
          <figure className={cx(inspectorStyles, 'inspector-scan-figure')}>
            <ArchivalImage
              src={resolveAssetUrl(previewScanUrl, baseUrl)}
              alt=""
              loading="eager"
              frameStyle={{ width: '100%' }}
              className={cx(inspectorStyles, 'inspector-scan-img')}
              fallbackCaption={previewScanCaption}
            />
            <figcaption className={cx(inspectorStyles, 'inspector-scan-caption')}>
              {previewScanCaption}
            </figcaption>
          </figure>
        )}

        <section className={cx(inspectorStyles, 'inspector-block')}>
          <h3 className={cx(inspectorStyles, 'inspector-section-heading')}>
            Cited Across This Archive ({usages.length} {usages.length === 1 ? 'event' : 'events'})
          </h3>
          {usages.length === 0 ? (
            <p className={cx(inspectorStyles, 'inspector-missing-detail')}>
              No public events currently cite this source record.
            </p>
          ) : (
            <ul className={cx(inspectorStyles, 'inspector-usage-list')}>
              {usages.map(({ event, ref, primaryPersonSlug, primaryPersonName }) => {
                const isCurrent = event.id === sourceInspector.eventId;
                return (
                  <li
                    key={`${event.id}|${ref.citation_detail ?? ''}`}
                    className={cx(inspectorStyles, `inspector-usage-item ${isCurrent ? 'current' : ''}`)}
                  >
                    <div className={cx(inspectorStyles, 'inspector-usage-top')}>
                      <DateStamp displayDate={event.display_date} edtf={event.edtf_date} />
                      {primaryPersonSlug ? (
                        <Link
                          to={`/person/${primaryPersonSlug}?event=${event.id}`}
                          className={cx(inspectorStyles, 'inspector-usage-link')}
                          onClick={closeSourceInspector}
                        >
                          {event.title}
                        </Link>
                      ) : (
                        <span className={cx(inspectorStyles, 'inspector-usage-title')}>{event.title}</span>
                      )}
                    </div>
                    {primaryPersonName && (
                      <div className={cx(inspectorStyles, 'inspector-usage-person')}>{primaryPersonName}</div>
                    )}
                    {ref.citation_detail && (
                      <div className={cx(inspectorStyles, 'inspector-usage-detail')}>
                        {ref.citation_detail}
                      </div>
                    )}
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      </div>
    </dialog>
  );
};

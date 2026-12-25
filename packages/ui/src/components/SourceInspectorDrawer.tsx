import type { SourceInspectorRequest } from '@kinloom/core';
import { buildLibrarianCitation, findSourceUsages } from '@kinloom/core';
import type React from 'react';
import { useEffect, useId, useMemo, useRef, useState } from 'react';
import { useArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions, useArchiveUiState } from '../context/ArchiveUiContext.js';
import { useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../lib/vocabulary.js';
import citationStyles from '../styles/Citations.module.css';
import overlayStyles from '../styles/Overlays.module.css';
import { ArchivalImage, resolveAssetUrl } from './Atoms.js';
import inspectorStyles from './SourceInspectorDrawer.module.css';
import { SourceInspectorDetails } from './sourceInspector/SourceInspectorDetails.js';
import { SourceInspectorUsages } from './sourceInspector/SourceInspectorUsages.js';
import {
  formatGpsEvidenceBasis,
  formatTombstoneCaption,
  GPS_SOURCE_TIER_DESCRIPTIONS,
  GPS_SOURCE_TIER_LABELS,
} from './sourceInspector/sourceInspectorFormatters.js';

function useTransientCopiedFlag(resetKey: SourceInspectorRequest | null): {
  readonly copied: boolean;
  readonly copyText: (text: string) => void;
} {
  const [copiedKey, setCopiedKey] = useState<SourceInspectorRequest | null>(null);
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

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

  const copyText = (text: string): void => {
    if (!navigator.clipboard) {
      return;
    }
    const targetKey = resetKey;
    navigator.clipboard
      .writeText(text)
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        setCopiedKey(targetKey);
        if (typeof window === 'undefined') {
          return;
        }
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) {
            setCopiedKey((prev) => (prev === targetKey ? null : prev));
          }
        }, 2000);
      })
      .catch(() => {
        if (mountedRef.current) {
          setCopiedKey(null);
        }
      });
  };

  return { copied: Boolean(resetKey && copiedKey === resetKey), copyText };
}

export const SourceInspectorDrawer: React.FC = () => {
  const { bundle, sourcesById, eventsById, readableSourceIds, baseUrl } = useArchiveData();
  const { sourceInspector } = useArchiveUiState();
  const { closeSourceInspector, openSourceReader } = useArchiveUiActions();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const [expandedForInspector, setExpandedForInspector] = useState<SourceInspectorRequest | null>(null);
  const scanFigureId = useId();
  const { copied, copyText } = useTransientCopiedFlag(sourceInspector);
  const scanExpanded = Boolean(sourceInspector && expandedForInspector === sourceInspector);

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

        <SourceInspectorDetails
          activeEvent={activeEvent}
          activeSourceId={activeSourceId}
          eventId={sourceInspector.eventId}
          sourceRecord={sourceRecord}
          citation={citation}
          gpsTierLabel={gpsTierLabel}
          copied={copied}
          isReadable={isReadable}
          previewScanUrl={previewScanUrl}
          scanExpanded={scanExpanded}
          scanControlsId={scanFigureId}
          onCopy={() => {
            copyText(citation.bibliographicString);
          }}
          onOpenReader={openSourceReader}
          onToggleScan={() => {
            setExpandedForInspector((prev) => (prev === sourceInspector ? null : sourceInspector));
          }}
          onClose={closeSourceInspector}
        />

        {scanExpanded && previewScanUrl && (
          <figure id={scanFigureId} className={cx(inspectorStyles, 'inspector-scan-figure')}>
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

        <SourceInspectorUsages
          usages={usages}
          currentEventId={sourceInspector.eventId}
          onClose={closeSourceInspector}
        />
      </div>
    </dialog>
  );
};

import type {
  AlternateDate,
  AlternatePlace,
  EventSourceRef,
  FactConflict,
  SourceRecord,
} from '@kinloom/core';
import { formatPublicCitation, summarizeEventCitations } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../../context/ArchiveUiContext.js';
import { cx } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import citationStyles from '../../styles/Citations.module.css';
import controlStyles from '../../styles/Controls.module.css';
import atomStyles from '../Atoms.module.css';
import { resolveAssetUrl } from './formatters.js';
import {
  type ActiveScanPreview,
  formatGpsSummaryLabel,
  formatTombstoneCaption,
} from './sourceCitation/citationFormatters.js';
import { RecordScanLightbox } from './sourceCitation/RecordScanLightbox.js';
import { SourceCitationCardList } from './sourceCitation/SourceCitationCardList.js';
import { SourceDiscrepanciesList } from './sourceCitation/SourceDiscrepanciesList.js';

const EMPTY_ALTERNATE_DATES: AlternateDate[] = [];
const EMPTY_ALTERNATE_PLACES: AlternatePlace[] = [];
const EMPTY_FACT_CONFLICTS: FactConflict[] = [];

function useTransientCopyKey(): {
  readonly copiedKey: string | null;
  readonly copyCitation: (key: string, formatted: string) => void;
} {
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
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

  const copyCitation = (key: string, formatted: string): void => {
    if (!navigator.clipboard) {
      return;
    }
    navigator.clipboard
      .writeText(formatted)
      .then(() => {
        if (!mountedRef.current) {
          return;
        }
        setCopiedKey(key);
        if (typeof window === 'undefined') {
          return;
        }
        if (copyTimerRef.current !== null) {
          window.clearTimeout(copyTimerRef.current);
        }
        copyTimerRef.current = window.setTimeout(() => {
          copyTimerRef.current = null;
          if (mountedRef.current) {
            setCopiedKey((prev) => (prev === key ? null : prev));
          }
        }, 1800);
      })
      .catch(() => {
        if (mountedRef.current) {
          setCopiedKey(null);
        }
      });
  };

  return { copiedKey, copyCitation };
}

function formatDiscrepancyCount(count: number, noun: string): string {
  return `${count} ${noun} Discrepanc${count > 1 ? 'ies' : 'y'}`;
}

export const SourceCitationTag: React.FC<{
  sources: EventSourceRef[];
  alternateDates?: AlternateDate[] | undefined;
  alternatePlaces?: AlternatePlace[] | undefined;
  factConflicts?: FactConflict[] | undefined;
  sourcesById: Map<string, SourceRecord>;
  eventId?: string | undefined;
}> = ({
  sources,
  alternateDates = EMPTY_ALTERNATE_DATES,
  alternatePlaces = EMPTY_ALTERNATE_PLACES,
  factConflicts = EMPTY_FACT_CONFLICTS,
  sourcesById,
  eventId,
}) => {
  const { readableSourceIds, baseUrl } = useArchiveData();
  const [expanded, setExpanded] = useState(false);
  const [activeScan, setActiveScan] = useState<ActiveScanPreview | null>(null);
  const { copiedKey, copyCitation } = useTransientCopyKey();
  const { openSourceReader, openSourceInspector } = useArchiveUiActions();

  const hasContent =
    sources.length > 0 || alternateDates.length > 0 || alternatePlaces.length > 0 || factConflicts.length > 0;
  if (!hasContent) {
    return null;
  }

  const firstReadable = sources.find((ref) => readableSourceIds.has(ref.source_id));
  const firstScan = sources.find((ref) => Boolean(ref.scan_url));
  const summary = summarizeEventCitations(sources, sourcesById);
  const gpsSummaryLabel = formatGpsSummaryLabel(summary.label);

  const openFirstScan = (e: React.MouseEvent<HTMLButtonElement>): void => {
    e.stopPropagation();
    if (!firstScan?.scan_url) {
      return;
    }
    const rec = sourcesById.get(firstScan.source_id);
    setActiveScan({
      url: resolveAssetUrl(firstScan.scan_url, baseUrl),
      title: formatTombstoneCaption(
        firstScan.scan_title || (rec ? formatPublicCitation(rec.citation) : 'Record Scan')
      ),
      citation: firstScan.citation_detail || (rec ? formatPublicCitation(rec.citation) : undefined),
    });
  };

  return (
    <div className={cx(atomStyles, 'source-tag')}>
      <div className={cx(citationStyles, 'citation-tag-row')}>
        <button
          type="button"
          className={cx(atomStyles, `source-toggle ${summary.onlyUnverified ? 'is-uncited' : ''}`)}
          aria-expanded={expanded}
          onClick={(e) => {
            e.stopPropagation();
            setExpanded((v) => !v);
          }}
        >
          <span>
            {expanded ? '▾' : '▸'} {gpsSummaryLabel}
          </span>
          {alternateDates.length > 0 && (
            <span className={cx(atomStyles, 'conflict-pill')}>
              {formatDiscrepancyCount(alternateDates.length, 'Date')}
            </span>
          )}
          {alternatePlaces.length > 0 && (
            <span className={cx(atomStyles, 'conflict-pill')}>
              {formatDiscrepancyCount(alternatePlaces.length, 'Place')}
            </span>
          )}
          {factConflicts.length > 0 && (
            <span className={cx(atomStyles, 'conflict-pill')}>
              {formatDiscrepancyCount(factConflicts.length, 'Fact')}
            </span>
          )}
        </button>

        {firstReadable && (
          <button
            type="button"
            className={cx(controlStyles, 'source-read-btn')}
            onClick={(e) => {
              e.stopPropagation();
              openSourceReader({ sourceId: firstReadable.source_id, eventId });
            }}
          >
            {KINLOOM_VOCABULARY.sources.readSourceCta}
          </button>
        )}

        {firstScan?.scan_url && (
          <button type="button" className={cx(controlStyles, 'source-read-btn')} onClick={openFirstScan}>
            {KINLOOM_VOCABULARY.sources.viewRecordScanCta}
          </button>
        )}
      </div>

      {expanded && (
        <div className={cx(atomStyles, 'source-details')}>
          <SourceCitationCardList
            sources={sources}
            sourcesById={sourcesById}
            readableSourceIds={readableSourceIds}
            copiedKey={copiedKey}
            baseUrl={baseUrl}
            eventId={eventId}
            onCopy={copyCitation}
            onInspect={openSourceInspector}
            onRead={openSourceReader}
            onSelectScan={setActiveScan}
          />
          <SourceDiscrepanciesList
            alternateDates={alternateDates}
            alternatePlaces={alternatePlaces}
            factConflicts={factConflicts}
            sourcesById={sourcesById}
            eventId={eventId}
            onInspect={openSourceInspector}
          />
        </div>
      )}

      {activeScan && (
        <RecordScanLightbox
          activeScan={activeScan}
          onClose={() => {
            setActiveScan(null);
          }}
        />
      )}
    </div>
  );
};

import type { EventSourceRef, SourceRecord } from '@kinloom/core';
import { buildLibrarianCitation } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import citationStyles from '../../../styles/Citations.module.css';
import { resolveAssetUrl } from '../formatters.js';
import {
  type ActiveScanPreview,
  formatGpsEvidenceBasis,
  formatTombstoneCaption,
  GPS_SOURCE_TIER_LABELS,
} from './citationFormatters.js';

export interface OpenInspectorPayload {
  sourceId: string;
  eventId?: string | undefined;
  citationDetail?: string | undefined;
  claimedDate?: string | undefined;
  scanUrl?: string | undefined;
  scanTitle?: string | undefined;
  confidence?: 'high' | 'medium' | 'low' | undefined;
}

interface SourceCitationCardProps {
  readonly sourceRef: EventSourceRef;
  readonly record: SourceRecord | undefined;
  readonly isReadable: boolean;
  readonly isCopied: boolean;
  readonly itemKey: string;
  readonly baseUrl: string;
  readonly eventId?: string | undefined;
  readonly onCopy: (key: string, formatted: string) => void;
  readonly onInspect: (payload: OpenInspectorPayload) => void;
  readonly onRead: (payload: { sourceId: string; eventId?: string | undefined }) => void;
  readonly onSelectScan: (scan: ActiveScanPreview) => void;
}

const SourceCitationCard: React.FC<SourceCitationCardProps> = ({
  sourceRef,
  record,
  isReadable,
  isCopied,
  itemKey,
  baseUrl,
  eventId,
  onCopy,
  onInspect,
  onRead,
  onSelectScan,
}) => {
  const cit = buildLibrarianCitation(record, sourceRef);
  const metaLine = [cit.author, cit.repository].filter(Boolean).join(' · ');

  return (
    <div className={cx(citationStyles, 'citation-item-card')}>
      <div className={cx(citationStyles, 'citation-item-top')}>
        <span className={cx(citationStyles, `evidence-tier-badge tier-${cit.tier}`)}>
          {GPS_SOURCE_TIER_LABELS[cit.tier]}
        </span>
        {cit.tier !== 'unverified' && (
          <span className={cx(citationStyles, 'evidence-basis-tag')}>
            {formatGpsEvidenceBasis(sourceRef.confidence, cit.tier)}
          </span>
        )}
      </div>
      <div className={cx(citationStyles, 'citation-item-title')}>{cit.title}</div>
      {metaLine && <div className={cx(citationStyles, 'citation-item-meta')}>{metaLine}</div>}
      {cit.recordDetail ? (
        <div className={cx(citationStyles, 'citation-page-detail')}>{cit.recordDetail}</div>
      ) : (
        cit.tier !== 'unverified' && (
          <div className={cx(citationStyles, 'citation-missing-detail')}>
            Collection-level reference (no page or roll number recorded)
          </div>
        )
      )}
      <div className={cx(citationStyles, 'citation-item-actions')}>
        <button
          type="button"
          className={cx(citationStyles, 'source-action-btn primary')}
          onClick={(e) => {
            e.stopPropagation();
            onInspect({
              sourceId: sourceRef.source_id,
              eventId,
              citationDetail: sourceRef.citation_detail ?? undefined,
              claimedDate: sourceRef.claimed_date ?? undefined,
              scanUrl: sourceRef.scan_url ?? undefined,
              scanTitle: sourceRef.scan_title ?? undefined,
              confidence: sourceRef.confidence,
            });
          }}
        >
          Inspect Source →
        </button>
        <button
          type="button"
          className={cx(citationStyles, 'source-action-btn')}
          onClick={(e) => {
            e.stopPropagation();
            onCopy(itemKey, cit.bibliographicString);
          }}
        >
          {isCopied ? 'Copied' : 'Copy'}
        </button>
        {isReadable && (
          <button
            type="button"
            className={cx(citationStyles, 'source-action-btn')}
            onClick={(e) => {
              e.stopPropagation();
              onRead({ sourceId: sourceRef.source_id, eventId });
            }}
          >
            Read Text ↗
          </button>
        )}
        {sourceRef.scan_url && (
          <button
            type="button"
            className={cx(citationStyles, 'source-action-btn')}
            onClick={(e) => {
              e.stopPropagation();
              onSelectScan({
                url: resolveAssetUrl(sourceRef.scan_url, baseUrl),
                title: formatTombstoneCaption(sourceRef.scan_title || cit.title || 'Record Scan'),
                citation: sourceRef.citation_detail || cit.bibliographicString,
              });
            }}
          >
            Scan ↗
          </button>
        )}
        {cit.url && (
          <a
            href={cit.url}
            target="_blank"
            rel="noopener noreferrer"
            className={cx(citationStyles, 'source-action-btn')}
            onClick={(e) => {
              e.stopPropagation();
            }}
          >
            {cit.urlHost || 'Archive'} ↗
          </a>
        )}
      </div>
    </div>
  );
};

export interface SourceCitationCardListProps {
  readonly sources: EventSourceRef[];
  readonly sourcesById: Map<string, SourceRecord>;
  readonly readableSourceIds: ReadonlySet<string>;
  readonly copiedKey: string | null;
  readonly baseUrl: string;
  readonly eventId?: string | undefined;
  readonly onCopy: (key: string, formatted: string) => void;
  readonly onInspect: (payload: OpenInspectorPayload) => void;
  readonly onRead: (payload: { sourceId: string; eventId?: string | undefined }) => void;
  readonly onSelectScan: (scan: ActiveScanPreview) => void;
}

export const SourceCitationCardList: React.FC<SourceCitationCardListProps> = ({
  sources,
  sourcesById,
  readableSourceIds,
  copiedKey,
  baseUrl,
  eventId,
  onCopy,
  onInspect,
  onRead,
  onSelectScan,
}) => {
  if (sources.length === 0) {
    return null;
  }
  return (
    <div className={cx(citationStyles, 'citation-card-list')}>
      {sources.map((ref) => {
        const itemKey = `${ref.source_id}|${ref.claimed_date ?? ''}|${ref.citation_detail ?? ''}|${ref.scan_url ?? ''}`;
        return (
          <SourceCitationCard
            key={itemKey}
            sourceRef={ref}
            record={sourcesById.get(ref.source_id)}
            isReadable={readableSourceIds.has(ref.source_id)}
            isCopied={copiedKey === itemKey}
            itemKey={itemKey}
            baseUrl={baseUrl}
            eventId={eventId}
            onCopy={onCopy}
            onInspect={onInspect}
            onRead={onRead}
            onSelectScan={onSelectScan}
          />
        );
      })}
    </div>
  );
};

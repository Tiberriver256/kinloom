import type { Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { SourceCitationTag } from '../../components/Atoms.js';
import { FolioMarginaliaRail } from '../../components/FolioMarginalia.js';
import type { SourceInspectorRequestInput } from '../../context/ArchiveUiContext.js';
import { cx } from '../../lib/cx.js';
import type { FolioMarginaliaCitation, FolioMarginaliaItem } from '../../lib/marginaliaModel.js';
import { formatArchivalProse } from '../../lib/timeFormatting.js';
import marginaliaStyles from '../../styles/FolioMarginalia.module.css';
import placeStyles from '../PlacePage.module.css';

export function hasHistoricalProfileContent(place: Place, placePhotoSrc: string): boolean {
  return Boolean(
    place.summary || placePhotoSrc || (place.historical_names && place.historical_names.length > 0)
  );
}

function formatHistoricalNameSpan(validFrom?: string | null, validTo?: string | null): string {
  if (!validFrom && !validTo) {
    return '';
  }
  return ` (${validFrom || '?'}–${validTo || 'present'})`;
}

function buildPlaceInspectPayload(item: FolioMarginaliaCitation): SourceInspectorRequestInput {
  return {
    sourceId: item.sourceId,
    citationDetail: item.callNumberOrDetail ?? undefined,
    claimedDate: item.claimedDate ?? undefined,
    scanUrl: item.scanUrl ?? undefined,
    scanTitle: item.scanTitle ?? undefined,
    confidence: item.confidence,
  };
}

const PlaceHistoricalJurisdictions: React.FC<{
  readonly historicalNames: Place['historical_names'];
}> = ({ historicalNames }) => {
  if (!historicalNames || historicalNames.length === 0) {
    return null;
  }
  return (
    <div
      className={cx(placeStyles, 'place-historical-names')}
      role="region"
      aria-label="Historical jurisdictions"
    >
      <span className={cx(placeStyles, 'place-historical-names-label')}>Jurisdictions:</span>
      <div className={cx(placeStyles, 'place-historical-names-list')}>
        {historicalNames.map((hn) => (
          <span
            key={`${hn.name}-${hn.valid_from || ''}-${hn.valid_to || ''}`}
            className={cx(placeStyles, 'place-jurisdiction-chip')}
          >
            {hn.name}
            {formatHistoricalNameSpan(hn.valid_from, hn.valid_to)}
          </span>
        ))}
      </div>
    </div>
  );
};

export const PlaceHistoricalCopy: React.FC<{
  readonly place: Place;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly showMarginalia: boolean;
  readonly hasPhoto: boolean;
}> = ({ place, sourcesById, showMarginalia, hasPhoto }) => {
  const containerClass =
    showMarginalia && !hasPhoto ? cx(marginaliaStyles, 'folio-marginalia-main') : 'place-history-copy';
  const hasSources = Boolean(place.sources && place.sources.length > 0);

  return (
    <div className={containerClass}>
      {place.summary && (
        <p className={cx(placeStyles, 'place-history-summary')}>{formatArchivalProse(place.summary)}</p>
      )}
      <PlaceHistoricalJurisdictions historicalNames={place.historical_names} />
      {hasSources && place.sources && (
        <div
          className={showMarginalia ? cx(marginaliaStyles, 'folio-marginalia-inline-fallback') : undefined}
        >
          <SourceCitationTag sources={place.sources} sourcesById={sourcesById} />
        </div>
      )}
    </div>
  );
};

export const PlaceHistoricalMarginaliaRail: React.FC<{
  readonly placeName: string;
  readonly items: readonly FolioMarginaliaItem[];
  readonly onInspect: (payload: SourceInspectorRequestInput) => void;
  readonly onReadSource: (sourceId: string) => void;
}> = ({ placeName, items, onInspect, onReadSource }) => (
  <FolioMarginaliaRail
    items={items}
    ariaLabel={`Sources for ${placeName}`}
    onInspectCitation={(item) => {
      onInspect(buildPlaceInspectPayload(item));
    }}
    onReadSource={onReadSource}
    onOpenScan={(item) => {
      onInspect(buildPlaceInspectPayload(item));
    }}
  />
);

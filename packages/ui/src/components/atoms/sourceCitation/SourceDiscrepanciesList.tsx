import type { AlternateDate, AlternatePlace, FactConflict, SourceRecord } from '@kinloom/core';
import { formatPublicCitation } from '@kinloom/core';
import type React from 'react';
import { cx } from '../../../lib/cx.js';
import { formatArchivalEdtfDate } from '../../../lib/edtfArchivalFormat.js';
import citationStyles from '../../../styles/Citations.module.css';
import controlStyles from '../../../styles/Controls.module.css';
import type { OpenInspectorPayload } from './SourceCitationCardList.js';

interface SourceDiscrepanciesListProps {
  readonly alternateDates: AlternateDate[];
  readonly alternatePlaces: AlternatePlace[];
  readonly factConflicts: FactConflict[];
  readonly sourcesById: Map<string, SourceRecord>;
  readonly eventId?: string | undefined;
  readonly onInspect: (payload: OpenInspectorPayload) => void;
}

const InlineSourceInspectButton: React.FC<{
  readonly record: SourceRecord | undefined;
  readonly onClick: () => void;
}> = ({ record, onClick }) => {
  if (!record) {
    return null;
  }
  return (
    <button
      type="button"
      className={cx(controlStyles, 'source-read-inline')}
      onClick={(e) => {
        e.stopPropagation();
        onClick();
      }}
    >
      {formatPublicCitation(record.citation)}
    </button>
  );
};

export const SourceDiscrepanciesList: React.FC<SourceDiscrepanciesListProps> = ({
  alternateDates,
  alternatePlaces,
  factConflicts,
  sourcesById,
  eventId,
  onInspect,
}) => (
  <>
    {alternateDates.length > 0 && (
      <div className={cx(citationStyles, 'citation-conflicts-box')}>
        <strong>Preserved Date Discrepancies</strong>
        <ul>
          {alternateDates.map((alt) => {
            const readableDate = alt.edtf_date ? formatArchivalEdtfDate(alt.edtf_date) : 'Alternate date';
            return (
              <li key={`${alt.edtf_date}|${alt.source_id}|${alt.note}`}>
                <span className={cx(citationStyles, 'citation-claim-date')}>{readableDate}</span> — {alt.note}{' '}
                <InlineSourceInspectButton
                  record={sourcesById.get(alt.source_id)}
                  onClick={() => {
                    onInspect({
                      sourceId: alt.source_id,
                      eventId,
                      citationDetail: alt.note,
                      claimedDate: alt.edtf_date,
                    });
                  }}
                />
              </li>
            );
          })}
        </ul>
      </div>
    )}
    {alternatePlaces.length > 0 && (
      <div className={cx(citationStyles, 'citation-conflicts-box')}>
        <strong>Preserved Place Discrepancies</strong>
        <ul>
          {alternatePlaces.map((alt) => (
            <li key={`${alt.place_name}|${alt.source_id}|${alt.note}`}>
              <strong className={cx(citationStyles, 'citation-claim-prose')}>{alt.place_name}</strong> —{' '}
              {alt.note}{' '}
              <InlineSourceInspectButton
                record={sourcesById.get(alt.source_id)}
                onClick={() => {
                  onInspect({
                    sourceId: alt.source_id,
                    eventId,
                    citationDetail: alt.note,
                  });
                }}
              />
            </li>
          ))}
        </ul>
      </div>
    )}
    {factConflicts.length > 0 && (
      <div className={cx(citationStyles, 'citation-conflicts-box')}>
        <strong>Preserved Fact Discrepancies</strong>
        <ul>
          {factConflicts.map((alt) => (
            <li key={`${alt.claim}|${alt.source_id}|${alt.note}`}>
              <strong className={cx(citationStyles, 'citation-claim-prose')}>{alt.claim}</strong> — {alt.note}{' '}
              <InlineSourceInspectButton
                record={sourcesById.get(alt.source_id)}
                onClick={() => {
                  onInspect({
                    sourceId: alt.source_id,
                    eventId,
                    citationDetail: alt.note,
                  });
                }}
              />
            </li>
          ))}
        </ul>
      </div>
    )}
  </>
);

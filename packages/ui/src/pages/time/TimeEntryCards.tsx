import type { ArchiveEvent, TimePersonEntry } from '@kinloom/core';
import { resolveEpistemicTier } from '@kinloom/core';
import type React from 'react';
import { memo } from 'react';
import { Link } from 'react-router-dom';
import { PersonPortrait } from '../../components/Atoms.js';
import { cx } from '../../lib/cx.js';
import {
  cleanTimeActivityNote,
  formatArchivalProse,
  hasVerifiedEventCitation,
} from '../../lib/timeFormatting.js';
import timeStyles from '../TimePage.module.css';

const GPS_CITED_TOOLTIP =
  'Supported by an original or authored historical source (such as a census, vital register, or county history).';
const GPS_RECORDED_UNCITED_TOOLTIP =
  'Recorded in a dated archive event without an original source citation yet.';
const GPS_INFERRED_TOOLTIP =
  'Recorded from family memoir or oral tradition, or inferred from neighboring dated records without an exact-year original source citation.';

export const TimePersonCard: React.FC<{
  readonly entry: TimePersonEntry;
  readonly activeYear: number;
  readonly personThumbMap: Map<string, string>;
  readonly baseUrl: string;
  readonly sourceEvent?: ArchiveEvent | null;
}> = memo(({ entry, activeYear, personThumbMap, baseUrl, sourceEvent }) => {
  const targetUrl = entry.nearestEventId
    ? `/person/${entry.person.slug}?event=${entry.nearestEventId}`
    : `/person/${entry.person.slug}`;
  const epistemic = resolveEpistemicTier({ kind: 'time_entry', tier: entry.tier });
  const isVerifiedCited = hasVerifiedEventCitation(sourceEvent);
  let tierClass = 'tier-possible';
  let tierLabel = epistemic.compactLabel;
  let tierTitle = epistemic.descriptor.readerDescription;
  if (epistemic.tier === 'cited') {
    tierClass = 'tier-confirmed';
    if (isVerifiedCited) {
      tierLabel = 'Cited';
      tierTitle = GPS_CITED_TOOLTIP;
    } else {
      tierLabel = 'Recorded';
      tierTitle = GPS_RECORDED_UNCITED_TOOLTIP;
    }
  } else if (epistemic.tier === 'inferred') {
    tierClass = 'tier-inferred';
    tierTitle = GPS_INFERRED_TOOLTIP;
  }
  const thumb = personThumbMap.get(entry.person.id) || entry.person.portrait_url;
  const cleanedNote = cleanTimeActivityNote(entry.activityNote, sourceEvent);
  return (
    <Link to={targetUrl} className={cx(timeStyles, `time-person-item ${tierClass}`)}>
      <PersonPortrait
        name={entry.person.full_name}
        src={thumb}
        baseUrl={baseUrl}
        variant="print"
        size="md"
        loading="lazy"
        className={cx(timeStyles, 'time-person-thumb')}
      />
      <div className={cx(timeStyles, 'time-person-info')}>
        <div className={cx(timeStyles, 'time-person-name-row')}>
          <span className={cx(timeStyles, 'time-person-name')}>{entry.person.full_name}</span>
          {entry.age !== null && (
            <span className={cx(timeStyles, 'time-person-age')}>
              age{'\u00A0'}
              {entry.age}
            </span>
          )}
        </div>
        <div className={cx(timeStyles, 'time-person-status')}>
          {entry.exactYearMatch ? `In ${activeYear}: ` : ''}
          {formatArchivalProse(entry.activityTitle)}
        </div>
        <p className={cx(timeStyles, 'time-person-note')}>{cleanedNote}</p>
        <div className={cx(timeStyles, 'time-person-tier')} title={tierTitle}>
          {tierLabel}
        </div>
      </div>
    </Link>
  );
});

TimePersonCard.displayName = 'TimePersonCard';

export const TimeLocalNote: React.FC<{ readonly ev: ArchiveEvent }> = memo(({ ev }) => (
  <div className={cx(timeStyles, 'time-local-note')}>
    <div className={cx(timeStyles, 'time-local-title')}>
      <span>
        {ev.display_date} — {formatArchivalProse(ev.title)}
      </span>
    </div>
    {ev.summary && <p>{formatArchivalProse(ev.summary)}</p>}
  </div>
));

TimeLocalNote.displayName = 'TimeLocalNote';

export const TimeChevronIcon: React.FC<{ readonly direction: 'left' | 'right' | 'up' | 'down' }> = memo(
  ({ direction }) => {
    let points = '9 18 15 12 9 6';
    if (direction === 'left') {
      points = '15 18 9 12 15 6';
    } else if (direction === 'up') {
      points = '18 15 12 9 6 15';
    } else if (direction === 'down') {
      points = '6 9 12 15 18 9';
    }
    return (
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        aria-hidden="true"
      >
        <polyline points={points} />
      </svg>
    );
  }
);

TimeChevronIcon.displayName = 'TimeChevronIcon';

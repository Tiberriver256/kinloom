import type { findSourceUsages } from '@kinloom/core';
import type React from 'react';
import { Link } from 'react-router-dom';
import { cx } from '../../lib/cx.js';
import { DateStamp } from '../Atoms.js';
import inspectorStyles from '../SourceInspectorDrawer.module.css';

type SourceUsageList = ReturnType<typeof findSourceUsages>['usages'];

interface SourceInspectorUsagesProps {
  readonly usages: SourceUsageList;
  readonly currentEventId: string | undefined;
  readonly onClose: () => void;
}

export const SourceInspectorUsages: React.FC<SourceInspectorUsagesProps> = ({
  usages,
  currentEventId,
  onClose,
}) => (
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
          const isCurrent = event.id === currentEventId;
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
                    onClick={onClose}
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
                <div className={cx(inspectorStyles, 'inspector-usage-detail')}>{ref.citation_detail}</div>
              )}
            </li>
          );
        })}
      </ul>
    )}
  </section>
);

import type { ArchiveEvent, CoPresenceItem, Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import { Link } from 'react-router-dom';
import { useOptionalArchiveData } from '../context/ArchiveDataContext.js';
import { useArchiveUiActions } from '../context/ArchiveUiContext.js';
import { cx } from '../lib/cx.js';
import { buildEventMarginaliaItems } from '../lib/marginaliaModel.js';
import marginaliaStyles from '../styles/FolioMarginalia.module.css';
import { ArchivalPhotoFrame, DateStamp, SourceCitationTag } from './Atoms.js';
import atomStyles from './Atoms.module.css';
import { AnnotatedTextRegion } from './discussions/AnnotatedTextRegion.js';
import { useOptionalDiscussionMode } from './discussions/DiscussionModeContext.js';
import { FolioMarginaliaRail, useMarginaliaPreference } from './FolioMarginalia.js';
import milestoneStyles from './MilestoneStoryCard.module.css';

const EMPTY_ALSO_HERE: readonly CoPresenceItem[] = [];
const EMPTY_READABLE_IDS: ReadonlySet<string> = new Set();
const ALSO_HERE_INITIAL_LIMIT = 20;
const ALSO_HERE_BATCH_SIZE = 40;

const MilestoneAlsoHereDetails: React.FC<{
  readonly alsoHere: readonly CoPresenceItem[];
  readonly open: boolean;
  readonly onOpenChange: (open: boolean) => void;
  readonly onPivotPerson: (item: CoPresenceItem) => void;
}> = ({ alsoHere, open, onOpenChange, onPivotPerson }) => {
  const [limit, setLimit] = useState(ALSO_HERE_INITIAL_LIMIT);
  const visibleItems = open ? alsoHere.slice(0, limit) : EMPTY_ALSO_HERE;
  const remaining = alsoHere.length - visibleItems.length;

  return (
    <details
      className={cx(milestoneStyles, 'also-here')}
      onToggle={(e) => {
        onOpenChange(e.currentTarget.open);
      }}
    >
      <summary>
        <span className={cx(milestoneStyles, 'also-here-chevron')} aria-hidden="true">
          ▸
        </span>
        <span>Also here</span>
      </summary>
      {open && (
        <>
          <ul>
            {visibleItems.map((item) => (
              <li key={item.person.id}>
                <button
                  type="button"
                  onClick={() => {
                    onPivotPerson(item);
                  }}
                >
                  {item.person.full_name}
                  {item.kinshipLabel ? <span>{item.kinshipLabel}</span> : null}
                </button>
              </li>
            ))}
          </ul>
          {remaining > 0 && (
            <button
              type="button"
              onClick={() => {
                setLimit((n) => n + ALSO_HERE_BATCH_SIZE);
              }}
            >
              Show {Math.min(ALSO_HERE_BATCH_SIZE, remaining)} more
            </button>
          )}
        </>
      )}
    </details>
  );
};

export const MilestoneStoryCard: React.FC<{
  event: ArchiveEvent;
  place: Place | undefined;
  isActive: boolean;
  sourcesById: Map<string, SourceRecord>;
  onSelect: () => void;
  cardRef?: (el: HTMLElement | null) => void;
  alsoHere?: readonly CoPresenceItem[];
  onPivotPerson?: (item: CoPresenceItem) => void;
}> = memo(
  ({ event, place, isActive, sourcesById, onSelect, cardRef, alsoHere = EMPTY_ALSO_HERE, onPivotPerson }) => {
    const [marginaliaEnabled] = useMarginaliaPreference();
    const [alsoHereOpen, setAlsoHereOpen] = useState(false);
    const articleRef = useRef<HTMLElement | null>(null);
    const setArticleRef = useCallback(
      (el: HTMLElement | null): void => {
        articleRef.current = el;
        cardRef?.(el);
      },
      [cardRef]
    );

    const handleSelectEvent = useEffectEvent(onSelect);

    useEffect(() => {
      const el = articleRef.current;
      if (!el) {
        return undefined;
      }
      const onArticleClick = (e: MouseEvent): void => {
        if (e.target instanceof Element) {
          const detailsEl = e.target.closest('summary')?.parentElement;
          if (detailsEl && detailsEl.tagName === 'DETAILS' && 'open' in detailsEl) {
            setAlsoHereOpen(!(detailsEl as HTMLDetailsElement).open);
            return;
          }
          if (e.target.closest('a, button, summary, details, aside')) {
            return;
          }
        }
        handleSelectEvent();
      };
      el.addEventListener('click', onArticleClick);
      return (): void => {
        el.removeEventListener('click', onArticleClick);
      };
    }, []);
    const archiveData = useOptionalArchiveData();
    const { openSourceInspector, openSourceReader } = useArchiveUiActions();
    const readableSourceIds = archiveData?.readableSourceIds ?? EMPTY_READABLE_IDS;

    const marginaliaItems = useMemo(
      () =>
        buildEventMarginaliaItems({
          sources: event.sources,
          alternateDates: event.alternate_dates,
          alternatePlaces: event.alternate_places,
          factConflicts: event.fact_conflicts,
          sourcesById,
          readableSourceIds,
        }),
      [
        event.sources,
        event.alternate_dates,
        event.alternate_places,
        event.fact_conflicts,
        sourcesById,
        readableSourceIds,
      ]
    );

    const discussion = useOptionalDiscussionMode();
    const isDiscussionMode = Boolean(discussion?.isAvailable && discussion.isDiscussionMode);
    const showMarginalia = marginaliaEnabled && !isDiscussionMode && marginaliaItems.length > 0;

    const mainContent = (
      <>
        <div className={cx(milestoneStyles, 'story-card-top')}>
          <DateStamp displayDate={event.display_date} edtf={event.edtf_date} />
          {place && (
            <Link
              to={`/place/${place.slug}`}
              className={cx(atomStyles, 'ink-link-btn')}
              onClick={(e) => {
                e.stopPropagation();
              }}
            >
              {place.name}
            </Link>
          )}
        </div>

        <h3>
          <button
            type="button"
            aria-pressed={isActive}
            className={cx(milestoneStyles, 'story-card-title-btn')}
            onClick={onSelect}
          >
            {event.title}
          </button>
        </h3>
        <AnnotatedTextRegion
          field={`timeline.${event.id}`}
          text={event.summary}
          sectionLabel={event.title}
          as="p"
        />

        {(event.photo_url || event.photo_placeholder_caption) && (
          <ArchivalPhotoFrame
            caption={event.photo_placeholder_caption || event.title}
            photoUrl={event.photo_url ?? null}
          />
        )}

        <div
          className={showMarginalia ? cx(marginaliaStyles, 'folio-marginalia-inline-fallback') : undefined}
        >
          <SourceCitationTag
            sources={event.sources}
            alternateDates={event.alternate_dates}
            alternatePlaces={event.alternate_places}
            factConflicts={event.fact_conflicts}
            sourcesById={sourcesById}
            eventId={event.id}
          />
        </div>

        {alsoHere.length > 0 && onPivotPerson && (
          <MilestoneAlsoHereDetails
            alsoHere={alsoHere}
            open={alsoHereOpen}
            onOpenChange={setAlsoHereOpen}
            onPivotPerson={onPivotPerson}
          />
        )}
      </>
    );

    return (
      <article
        id={event.id}
        ref={setArticleRef}
        data-event-id={event.id}
        className={cx(milestoneStyles, `story-card ${isActive ? 'active' : ''}`)}
      >
        {showMarginalia ? (
          <div className={cx(marginaliaStyles, 'folio-marginalia-row')}>
            <div className={cx(marginaliaStyles, 'folio-marginalia-main')}>{mainContent}</div>
            <FolioMarginaliaRail
              items={marginaliaItems}
              ariaLabel={`Citations and notes for ${event.title}`}
              onInspectCitation={(item) => {
                openSourceInspector({
                  sourceId: item.sourceId,
                  eventId: event.id,
                  citationDetail: item.callNumberOrDetail ?? undefined,
                  claimedDate: item.claimedDate ?? undefined,
                  scanUrl: item.scanUrl ?? undefined,
                  scanTitle: item.scanTitle ?? undefined,
                  confidence: item.confidence,
                });
              }}
              onInspectDiscrepancy={(item) => {
                openSourceInspector({
                  sourceId: item.sourceId,
                  eventId: event.id,
                  citationDetail: item.note,
                  claimedDate: item.category === 'date' ? item.claim : undefined,
                });
              }}
              onReadSource={(sourceId) => {
                openSourceReader({ sourceId, eventId: event.id });
              }}
              onOpenScan={(item) => {
                openSourceInspector({
                  sourceId: item.sourceId,
                  eventId: event.id,
                  citationDetail: item.callNumberOrDetail ?? undefined,
                  claimedDate: item.claimedDate ?? undefined,
                  scanUrl: item.scanUrl ?? undefined,
                  scanTitle: item.scanTitle ?? undefined,
                  confidence: item.confidence,
                });
              }}
            />
          </div>
        ) : (
          mainContent
        )}
      </article>
    );
  }
);

MilestoneStoryCard.displayName = 'MilestoneStoryCard';

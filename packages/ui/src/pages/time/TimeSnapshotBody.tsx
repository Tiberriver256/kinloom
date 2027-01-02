import type { ArchiveEvent, TimeSnapshot } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import atomStyles from '../../components/Atoms.module.css';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { cx } from '../../lib/cx.js';
import {
  cleanTimeActivityNote,
  formatArchivalProse,
  formatCountWithUnit,
  formatYearSpan,
} from '../../lib/timeFormatting.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import timeStyles from '../TimePage.module.css';
import { TimeChevronIcon as ChevronIcon, TimeLocalNote, TimePersonCard } from './TimeEntryCards.js';
import scrubberStyles from './TimeScrubber.module.css';

interface TimeMacroRibbonProps {
  readonly activeYear: number;
  readonly macroEvents: TimeSnapshot['macroEvents'];
}

const TimeMacroRibbon: React.FC<TimeMacroRibbonProps> = ({ activeYear, macroEvents }) => {
  const [worldExpanded, setWorldExpanded] = useState(false);
  const primaryMacroEvent = macroEvents[0];
  if (!primaryMacroEvent) {
    return null;
  }
  const extraMacroCount = Math.max(0, macroEvents.length - 1);

  return (
    <section
      className={cx(timeStyles, `time-macro-ribbon ${worldExpanded ? 'is-expanded' : ''}`)}
      aria-label={`Wider world events in ${activeYear}`}
    >
      <div className={cx(timeStyles, 'time-ribbon-label')}>
        <span>Wider world</span>
      </div>
      <button
        type="button"
        className={cx(scrubberStyles, 'time-macro-toggle')}
        aria-expanded={worldExpanded}
        onClick={() => {
          setWorldExpanded((open) => !open);
        }}
      >
        <span className={cx(scrubberStyles, 'time-macro-toggle-main')}>
          <span className={cx(scrubberStyles, 'time-macro-toggle-tag')}>World</span>
          <strong className={cx(scrubberStyles, 'time-macro-toggle-title')}>
            {formatArchivalProse(primaryMacroEvent.title)}
          </strong>
          {extraMacroCount > 0 && (
            <span className={cx(scrubberStyles, 'time-macro-toggle-more')}>+{extraMacroCount}</span>
          )}
        </span>
        <span className={cx(scrubberStyles, 'time-macro-toggle-action')}>
          <span>{worldExpanded ? 'Hide' : 'Read'}</span>
          <ChevronIcon direction={worldExpanded ? 'up' : 'down'} />
        </span>
      </button>
      <div className={cx(timeStyles, 'time-macro-items')}>
        {macroEvents.map((ev) => (
          <div key={ev.id} className={cx(timeStyles, 'time-macro-item')}>
            <span className={cx(timeStyles, 'time-macro-year')}>{ev.display_date}</span>
            <strong>{formatArchivalProse(ev.title)}</strong>
            {ev.summary && (
              <span className={cx(timeStyles, 'time-macro-summary')}>
                {' '}
                — {formatArchivalProse(ev.summary)}
              </span>
            )}
          </div>
        ))}
      </div>
    </section>
  );
};

interface TimeSnapshotEmptyStateProps {
  readonly activeYear: number;
  readonly hasTimelineFilters: boolean;
  readonly rawHasLanes: boolean;
  readonly hasNoArchiveEvents: boolean;
  readonly canEdit: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly fallbackAnchorA: number | undefined;
  readonly fallbackAnchorB: number | undefined;
  readonly onResetFilters: () => void;
  readonly onSelectYear: (year: number) => void;
}

const TimeSnapshotEmptyState: React.FC<TimeSnapshotEmptyStateProps> = ({
  activeYear,
  hasTimelineFilters,
  rawHasLanes,
  hasNoArchiveEvents,
  canEdit,
  onboarding,
  fallbackAnchorA,
  fallbackAnchorB,
  onResetFilters,
  onSelectYear,
}) => {
  if (hasTimelineFilters && rawHasLanes) {
    return (
      <section className={cx(timeStyles, 'time-empty-state')}>
        <EmptyStateNotice
          title={`No ${activeYear} records match the active timeline filter.`}
          body="Clear the category or migration era filter to view all documented locations for this year."
          action={
            <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onResetFilters}>
              Reset timeline filters
            </button>
          }
        />
      </section>
    );
  }

  if (hasNoArchiveEvents) {
    return (
      <section className={cx(timeStyles, 'time-empty-state')}>
        <EmptyStateNotice
          eyebrow="Timeline"
          title="No dated milestones recorded yet"
          body="Dated births, residences, and census events populate town lanes across centuries."
          action={
            <Link to="/" className={cx(controlStyles, 'pill-btn active')}>
              {canEdit ? 'Add a person or milestone' : 'Browse People'}
            </Link>
          }
          secondaryAction={
            onboarding ? (
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                onClick={() => {
                  onboarding.openGuide('core-map-timeline');
                }}
              >
                Watch Timeline tutorial
              </button>
            ) : undefined
          }
        />
      </section>
    );
  }

  return (
    <section className={cx(timeStyles, 'time-empty-state')}>
      <EmptyStateNotice
        title={`${KINLOOM_VOCABULARY.time.emptyStatePrefix} ${activeYear}.`}
        body={
          fallbackAnchorA !== undefined
            ? 'Select a documented milestone year below to inspect where relatives lived.'
            : 'Move the year scrubber above to inspect another decade in the archive.'
        }
        action={
          fallbackAnchorA !== undefined ? (
            <button
              type="button"
              className={cx(atomStyles, 'ink-inline-btn')}
              onClick={() => {
                onSelectYear(fallbackAnchorA);
              }}
            >
              {fallbackAnchorA}
            </button>
          ) : undefined
        }
        secondaryAction={
          fallbackAnchorB !== undefined ? (
            <button
              type="button"
              className={cx(atomStyles, 'ink-inline-btn')}
              onClick={() => {
                onSelectYear(fallbackAnchorB);
              }}
            >
              {fallbackAnchorB}
            </button>
          ) : undefined
        }
      />
    </section>
  );
};

const INITIAL_LANE_PEOPLE_LIMIT = 24;
const LANE_PEOPLE_STEP = 48;
const INITIAL_UNLOCATED_LIMIT = 30;
const UNLOCATED_STEP = 60;

interface TimeUnlocatedSectionProps {
  readonly activeYear: number;
  readonly unlocatedPeople: TimeSnapshot['unlocatedPeople'];
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
}

const TimeUnlocatedSection: React.FC<TimeUnlocatedSectionProps> = ({
  activeYear,
  unlocatedPeople,
  eventsById,
}) => {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_UNLOCATED_LIMIT);
  if (unlocatedPeople.length === 0) {
    return null;
  }
  const visiblePeople =
    unlocatedPeople.length > visibleLimit ? unlocatedPeople.slice(0, visibleLimit) : unlocatedPeople;
  const remaining = unlocatedPeople.length - visiblePeople.length;

  return (
    <section
      className={cx(timeStyles, 'time-unlocated-section')}
      aria-label={KINLOOM_VOCABULARY.time.unlocatedAria}
    >
      <h2 className={cx(controlStyles, 'section-heading')}>
        {KINLOOM_VOCABULARY.time.unlocatedHeadingPrefix} {activeYear} ·{' '}
        {KINLOOM_VOCABULARY.time.unlocatedHeadingSuffix} ({unlocatedPeople.length})
      </h2>
      <div className={cx(timeStyles, 'time-unlocated-list')}>
        {visiblePeople.map((entry) => {
          const sourceEvent = entry.nearestEventId ? eventsById.get(entry.nearestEventId) : null;
          return (
            <Link
              key={entry.person.id}
              to={
                entry.nearestEventId
                  ? `/person/${entry.person.slug}?event=${entry.nearestEventId}`
                  : `/person/${entry.person.slug}`
              }
              className={cx(timeStyles, 'time-unlocated-row')}
            >
              <span className={cx(timeStyles, 'time-unlocated-name')}>{entry.person.full_name}</span>
              <span className={cx(timeStyles, 'time-unlocated-years')}>
                {entry.age === null ? '' : `age\u00A0${entry.age} · `}
                {formatYearSpan(entry.person.birth_year || '?', entry.person.death_year || '?')}
              </span>
              <span className={cx(timeStyles, 'time-unlocated-note')}>
                {cleanTimeActivityNote(entry.activityNote, sourceEvent)}
              </span>
            </Link>
          );
        })}
      </div>
      {remaining > 0 && (
        <div style={{ marginTop: '0.75rem' }}>
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn')}
            onClick={() => {
              setVisibleLimit((prev) => prev + UNLOCATED_STEP);
            }}
          >
            Show {Math.min(UNLOCATED_STEP, remaining)} more ({remaining} remaining)
          </button>
        </div>
      )}
    </section>
  );
};

interface TimeLaneArticleProps {
  readonly lane: TimeSnapshot['lanes'][number];
  readonly activeYear: number;
  readonly personThumbMap: Map<string, string>;
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
  readonly baseUrl: string;
}

const TimeLaneArticle: React.FC<TimeLaneArticleProps> = ({
  lane,
  activeYear,
  personThumbMap,
  eventsById,
  baseUrl,
}) => {
  const [visibleLimit, setVisibleLimit] = useState(INITIAL_LANE_PEOPLE_LIMIT);
  const visiblePeople = lane.people.length > visibleLimit ? lane.people.slice(0, visibleLimit) : lane.people;
  const remaining = lane.people.length - visiblePeople.length;

  return (
    <article className={cx(timeStyles, 'time-lane')}>
      <div className={cx(timeStyles, 'time-lane-header')}>
        <div className={cx(timeStyles, 'time-lane-title-row')}>
          <h2 className={cx(timeStyles, 'time-lane-place')}>
            <Link to={`/place/${lane.place.slug}`}>{lane.place.name}</Link>
          </h2>
          <div className={cx(timeStyles, 'time-lane-meta')}>
            <span>{formatCountWithUnit(lane.people.length, 'relative')}</span>
          </div>
        </div>
        <div className={cx(timeStyles, 'time-lane-sub')}>{lane.place.full_name}</div>
      </div>

      <div className={cx(timeStyles, 'time-lane-body')}>
        <div className={cx(timeStyles, 'time-people-row')}>
          {visiblePeople.map((entry) => (
            <TimePersonCard
              key={entry.person.id}
              entry={entry}
              activeYear={activeYear}
              personThumbMap={personThumbMap}
              baseUrl={baseUrl}
              sourceEvent={(entry.nearestEventId ? eventsById.get(entry.nearestEventId) : null) ?? null}
            />
          ))}
        </div>
        {remaining > 0 && (
          <div style={{ marginTop: '0.625rem' }}>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              onClick={() => {
                setVisibleLimit((prev) => prev + LANE_PEOPLE_STEP);
              }}
            >
              Show {Math.min(LANE_PEOPLE_STEP, remaining)} more in {lane.place.name} ({remaining} remaining)
            </button>
          </div>
        )}

        {lane.localEvents.length > 0 && (
          <aside
            className={cx(timeStyles, 'time-lane-local')}
            aria-label={`Local dispatches near ${lane.place.name}`}
          >
            <div className={cx(timeStyles, 'time-local-heading')}>Local weather and news</div>
            {lane.localEvents.map((ev) => (
              <TimeLocalNote key={ev.id} ev={ev} />
            ))}
          </aside>
        )}
      </div>
    </article>
  );
};

export interface TimeSnapshotBodyProps {
  readonly snapshot: TimeSnapshot;
  readonly activeYear: number;
  readonly hasTimelineFilters: boolean;
  readonly rawHasLanes: boolean;
  readonly hasNoArchiveEvents: boolean;
  readonly canEdit: boolean;
  readonly onboarding: OnboardingContextValue | null;
  readonly fallbackAnchorA: number | undefined;
  readonly fallbackAnchorB: number | undefined;
  readonly personThumbMap: Map<string, string>;
  readonly eventsById: ReadonlyMap<string, ArchiveEvent>;
  readonly baseUrl: string;
  readonly onResetFilters: () => void;
  readonly onSelectYearWithSignal: (year: number) => void;
}

export const TimeSnapshotBody: React.FC<TimeSnapshotBodyProps> = ({
  snapshot,
  activeYear,
  hasTimelineFilters,
  rawHasLanes,
  hasNoArchiveEvents,
  canEdit,
  onboarding,
  fallbackAnchorA,
  fallbackAnchorB,
  personThumbMap,
  eventsById,
  baseUrl,
  onResetFilters,
  onSelectYearWithSignal,
}) => (
  <>
    <TimeMacroRibbon activeYear={activeYear} macroEvents={snapshot.macroEvents} />

    {snapshot.lanes.length === 0 ? (
      <TimeSnapshotEmptyState
        activeYear={activeYear}
        hasTimelineFilters={hasTimelineFilters}
        rawHasLanes={rawHasLanes}
        hasNoArchiveEvents={hasNoArchiveEvents}
        canEdit={canEdit}
        onboarding={onboarding}
        fallbackAnchorA={fallbackAnchorA}
        fallbackAnchorB={fallbackAnchorB}
        onResetFilters={onResetFilters}
        onSelectYear={onSelectYearWithSignal}
      />
    ) : (
      <section
        className={cx(timeStyles, 'time-lanes')}
        aria-label={`Town and homestead lanes in ${activeYear}`}
      >
        {snapshot.lanes.map((lane) => (
          <TimeLaneArticle
            key={lane.place.id}
            lane={lane}
            activeYear={activeYear}
            personThumbMap={personThumbMap}
            eventsById={eventsById}
            baseUrl={baseUrl}
          />
        ))}
      </section>
    )}

    <TimeUnlocatedSection
      activeYear={activeYear}
      unlocatedPeople={snapshot.unlocatedPeople}
      eventsById={eventsById}
    />
  </>
);

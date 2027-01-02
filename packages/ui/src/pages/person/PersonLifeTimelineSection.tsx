import type { ArchiveEvent, CoPresenceItem, Person, Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { memo, useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Link } from 'react-router-dom';
import { EmptyStateNotice } from '../../components/Atoms.js';
import { EvidenceLegend } from '../../components/EvidenceLegend.js';
import { MilestoneStoryCard } from '../../components/MilestoneStoryCard.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useStickySubbarOffset } from '../../hooks/useStickySubbarOffset.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { isRedactedLivingPlaceholder } from '../../lib/tree/types.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import personStyles from '../PersonPage.module.css';
import type { PersonTimelineStore } from './personTimelineStore.js';
import type { TimelineScrubberTick } from './personViewModel.js';

const EMPTY_ALSO_HERE: readonly CoPresenceItem[] = [];

function subscribeNever(): () => void {
  return () => {};
}

function resolveDecadeFromEvent(event: ArchiveEvent | null): number | null {
  return event?.year !== null && event?.year !== undefined ? Math.floor(event.year / 10) * 10 : null;
}

const TimelineDecadeScrubber: React.FC<{
  readonly scrubberItems: readonly TimelineScrubberTick[];
  readonly fallbackActiveEvent: ArchiveEvent | null;
  readonly timelineStore: PersonTimelineStore | undefined;
  readonly spineSentinelRef: React.RefObject<HTMLDivElement | null>;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly onSelectEventId: (eventId: string) => void;
}> = memo(
  ({ scrubberItems, fallbackActiveEvent, timelineStore, spineSentinelRef, cardRefs, onSelectEventId }) => {
    const spineRef = useRef<HTMLElement | null>(null);
    const scrubberListRef = useRef<HTMLDivElement | null>(null);
    const tickRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
    const [isSpineStuck, setIsSpineStuck] = useState(false);
    useStickySubbarOffset(spineRef, true);

    const getFallbackDecade = (): number | null => resolveDecadeFromEvent(fallbackActiveEvent);
    const activeDecade = useSyncExternalStore(
      timelineStore ? timelineStore.subscribeActiveDecade : subscribeNever,
      timelineStore ? timelineStore.getActiveDecade : getFallbackDecade,
      timelineStore ? timelineStore.getActiveDecade : getFallbackDecade
    );

    const firstScrubberDecade = scrubberItems[0]?.decade ?? null;
    const lastCenteredDecadeRef = useRef<number | null>(activeDecade);
    const scrubberOverflowsRef = useRef<boolean | null>(null);

    useEffect(() => {
      const list = scrubberListRef.current;
      if (!list || typeof ResizeObserver === 'undefined') {
        scrubberOverflowsRef.current = null;
        return undefined;
      }
      const updateOverflow = (): void => {
        scrubberOverflowsRef.current = list.scrollWidth > list.clientWidth;
      };
      const observer = new ResizeObserver(updateOverflow);
      observer.observe(list);
      return (): void => {
        observer.disconnect();
      };
    }, []);

    useEffect(() => {
      const prevDecade = lastCenteredDecadeRef.current;
      lastCenteredDecadeRef.current = activeDecade;
      if (activeDecade === null) {
        return undefined;
      }
      if (prevDecade === activeDecade && activeDecade === firstScrubberDecade) {
        return undefined;
      }
      if (scrubberOverflowsRef.current === false) {
        return undefined;
      }

      const centerActiveTick = (): void => {
        const list = scrubberListRef.current;
        const activeTick = tickRefs.current.get(activeDecade);
        if (!list || !activeTick) {
          return;
        }
        const overflows = list.scrollWidth > list.clientWidth;
        scrubberOverflowsRef.current = overflows;
        if (!overflows) {
          return;
        }
        const listRect = list.getBoundingClientRect();
        const tickRect = activeTick.getBoundingClientRect();
        const hasLayoutRects = tickRect.width > 0 || listRect.width > 0;
        const tickLeftInContent = hasLayoutRects
          ? tickRect.left - listRect.left + list.scrollLeft
          : activeTick.offsetLeft;
        const tickWidth = hasLayoutRects ? tickRect.width : activeTick.offsetWidth;
        const maxScrollLeft = Math.max(0, list.scrollWidth - list.clientWidth);
        const targetLeft = Math.max(
          0,
          Math.min(Math.round(tickLeftInContent - (list.clientWidth - tickWidth) / 2), maxScrollLeft)
        );
        if (typeof list.scrollTo === 'function') {
          list.scrollTo({
            left: targetLeft,
            behavior: scrollBehaviorForMotion(),
          });
        } else {
          list.scrollLeft = targetLeft;
        }
      };

      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        const rafId = window.requestAnimationFrame(centerActiveTick);
        return (): void => {
          window.cancelAnimationFrame(rafId);
        };
      }
      centerActiveTick();
      return undefined;
    }, [activeDecade, firstScrubberDecade]);

    useEffect(() => {
      if (typeof window === 'undefined') {
        return undefined;
      }
      let pendingFrame = false;
      let rafId: number | null = null;
      let layoutDirty = true;
      let cachedStickyTop = 0;
      let cachedSentinelDocTop: number | null = null;
      let lastStuck = false;

      const refreshStickyMetrics = (scrollY: number): boolean => {
        const sentinel = spineSentinelRef.current;
        const spine = spineRef.current;
        if (!sentinel || !spine) {
          return false;
        }
        const computedTop =
          typeof window.getComputedStyle === 'function'
            ? Number.parseFloat(window.getComputedStyle(spine).top)
            : 0;
        cachedStickyTop = Number.isFinite(computedTop) ? computedTop : 0;
        cachedSentinelDocTop = sentinel.getBoundingClientRect().top + scrollY;
        layoutDirty = false;
        return true;
      };

      const updateStuck = (): void => {
        pendingFrame = false;
        rafId = null;
        const spine = spineRef.current;
        if (!spine) {
          return;
        }
        const scrollY = window.scrollY;
        let nextStuck = false;
        if (scrollY > 0) {
          if (layoutDirty || cachedSentinelDocTop === null) {
            refreshStickyMetrics(scrollY);
          }
          if (cachedSentinelDocTop !== null) {
            nextStuck = cachedSentinelDocTop - scrollY <= cachedStickyTop + 2;
          }
        }
        if (nextStuck === lastStuck) {
          return;
        }
        lastStuck = nextStuck;
        spine.setAttribute('data-stuck', nextStuck ? 'true' : 'false');
        setIsSpineStuck(nextStuck);
      };

      const scheduleFrame = (): void => {
        if (pendingFrame) {
          return;
        }
        pendingFrame = true;
        const id = window.requestAnimationFrame(updateStuck);
        if (pendingFrame) {
          rafId = id;
        }
      };

      const handleResize = (): void => {
        layoutDirty = true;
        scheduleFrame();
      };

      let resizeObserver: ResizeObserver | null = null;
      if (typeof ResizeObserver !== 'undefined' && typeof document !== 'undefined') {
        resizeObserver = new ResizeObserver(() => {
          layoutDirty = true;
        });
        resizeObserver.observe(document.documentElement);
        if (spineRef.current) {
          resizeObserver.observe(spineRef.current);
        }
      }

      window.addEventListener('scroll', scheduleFrame, { passive: true });
      window.addEventListener('resize', handleResize, { passive: true });
      return (): void => {
        if (rafId !== null) {
          window.cancelAnimationFrame(rafId);
        }
        resizeObserver?.disconnect();
        window.removeEventListener('scroll', scheduleFrame);
        window.removeEventListener('resize', handleResize);
      };
    }, [spineSentinelRef]);

    return (
      <nav
        ref={spineRef}
        className={cx(personStyles, 'timeline-spine')}
        data-stuck={isSpineStuck ? 'true' : 'false'}
        aria-label="Jump to decade"
      >
        <div ref={scrubberListRef} className={cx(personStyles, 'scrubber-list')}>
          {scrubberItems.map((t) => {
            const isAct = activeDecade === t.decade;
            return (
              <button
                key={t.decade}
                ref={(el) => {
                  if (el) {
                    tickRefs.current.set(t.decade, el);
                  } else {
                    tickRefs.current.delete(t.decade);
                  }
                }}
                type="button"
                className={cx(personStyles, `scrubber-tick ${isAct ? 'active' : ''}`)}
                aria-current={isAct ? 'true' : undefined}
                onClick={() => {
                  onSelectEventId(t.eventId);
                  cardRefs.current.get(t.eventId)?.scrollIntoView({
                    behavior: scrollBehaviorForMotion(),
                    block: 'start',
                  });
                }}
              >
                {t.decade}s
              </button>
            );
          })}
        </div>
      </nav>
    );
  }
);

TimelineDecadeScrubber.displayName = 'TimelineDecadeScrubber';

const TimelineMilestoneCardSlot: React.FC<{
  readonly event: ArchiveEvent;
  readonly place: Place | undefined;
  readonly fallbackIsActive: boolean;
  readonly timelineStore: PersonTimelineStore | undefined;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly alsoHere: readonly CoPresenceItem[];
  readonly fallbackAlsoHere: readonly CoPresenceItem[] | undefined;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly onSelectEventId: (eventId: string) => void;
  readonly onPivotPerson: (item: CoPresenceItem) => void;
}> = memo(
  ({
    event,
    place,
    fallbackIsActive,
    timelineStore,
    sourcesById,
    alsoHere,
    fallbackAlsoHere,
    cardRefs,
    onSelectEventId,
    onPivotPerson,
  }) => {
    const subscribe = useCallback(
      (listener: () => void) =>
        timelineStore ? timelineStore.subscribeEventActive(event.id, listener) : subscribeNever(),
      [timelineStore, event.id]
    );
    const getSnapshot = useCallback(
      () => (timelineStore ? timelineStore.isEventActive(event.id) : fallbackIsActive),
      [timelineStore, event.id, fallbackIsActive]
    );
    const isActive = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);

    const handleSelect = useCallback(() => {
      onSelectEventId(event.id);
    }, [onSelectEventId, event.id]);

    const handleCardRef = useCallback(
      (el: HTMLElement | null) => {
        if (el) {
          cardRefs.current.set(event.id, el);
        } else {
          cardRefs.current.delete(event.id);
        }
      },
      [cardRefs, event.id]
    );

    const resolvedAlsoHere =
      fallbackAlsoHere !== undefined ? (isActive ? fallbackAlsoHere : EMPTY_ALSO_HERE) : alsoHere;

    return (
      <MilestoneStoryCard
        event={event}
        place={place}
        isActive={isActive}
        sourcesById={sourcesById}
        alsoHere={resolvedAlsoHere}
        onPivotPerson={onPivotPerson}
        onSelect={handleSelect}
        cardRef={handleCardRef}
      />
    );
  }
);

TimelineMilestoneCardSlot.displayName = 'TimelineMilestoneCardSlot';

export interface PersonLifeTimelineSectionProps {
  readonly person: Person;
  readonly personEvents: readonly ArchiveEvent[];
  readonly activeEvent: ArchiveEvent | null;
  readonly timelineStore?: PersonTimelineStore | undefined;
  readonly scrubberItems: readonly TimelineScrubberTick[];
  readonly placesById: ReadonlyMap<string, Place>;
  readonly sourcesById: Map<string, SourceRecord>;
  readonly alsoHere: readonly CoPresenceItem[];
  readonly alsoHereByEventId?: ReadonlyMap<string, readonly CoPresenceItem[]>;
  readonly canEdit: boolean;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly onSelectEventId: (eventId: string) => void;
  readonly onPivotPerson: (item: CoPresenceItem) => void;
  readonly onOpenEdit: () => void;
}

export const PersonLifeTimelineSection: React.FC<PersonLifeTimelineSectionProps> = ({
  person,
  personEvents,
  activeEvent,
  timelineStore,
  scrubberItems,
  placesById,
  sourcesById,
  alsoHere,
  alsoHereByEventId,
  canEdit,
  cardRefs,
  onSelectEventId,
  onPivotPerson,
  onOpenEdit,
}) => {
  const TIMELINE_INITIAL_LIMIT = 50;
  const TIMELINE_BATCH_SIZE = 50;
  const [timelineLimit, setTimelineLimit] = useState(TIMELINE_INITIAL_LIMIT);
  const activeEventIndex = activeEvent ? personEvents.findIndex((ev) => ev.id === activeEvent.id) : -1;
  const effectiveLimit =
    activeEventIndex >= timelineLimit ? Math.min(personEvents.length, activeEventIndex + 10) : timelineLimit;
  const visibleEvents =
    personEvents.length > effectiveLimit ? personEvents.slice(0, effectiveLimit) : personEvents;
  const remainingEvents = personEvents.length - visibleEvents.length;

  const hasSpine = personEvents.length > 25 && scrubberItems.length > 1;
  const spineSentinelRef = useRef<HTMLDivElement | null>(null);

  if (personEvents.length === 0) {
    const isRedacted = isRedactedLivingPlaceholder(person);
    const emptyTitle = isRedacted
      ? 'Timeline details are kept private for living relatives.'
      : `${KINLOOM_VOCABULARY.person.emptyEventsPrefix} ${person.full_name}.`;

    return (
      <EmptyStateNotice
        title={emptyTitle}
        action={
          <div className={cx(personStyles, 'person-timeline-empty-actions')}>
            <Link
              to={isRedacted ? '/tree' : `/tree?focus=${person.slug}`}
              className={cx(controlStyles, 'pill-btn')}
              style={{ textDecoration: 'none' }}
            >
              Open Family Tree →
            </Link>
            {canEdit && !isRedacted && (
              <button type="button" className={cx(controlStyles, 'pill-btn')} onClick={onOpenEdit}>
                Edit Profile
              </button>
            )}
          </div>
        }
      />
    );
  }

  return (
    <section
      id="person-timeline"
      className={'person-timeline-section'}
      aria-label={KINLOOM_VOCABULARY.person.lifeTimelineAria}
    >
      <div className={cx(personStyles, 'person-timeline-header')}>
        <h2
          className={joinClasses(
            cx(controlStyles, 'section-heading'),
            cx(personStyles, 'person-timeline-heading')
          )}
        >
          Life Timeline
        </h2>
        <EvidenceLegend showRegistryLink className={cx(personStyles, 'person-timeline-legend')} />
      </div>
      {hasSpine && (
        <div
          ref={spineSentinelRef}
          className={cx(personStyles, 'timeline-spine-sentinel')}
          data-sticky-subbar-sentinel="true"
          aria-hidden="true"
        />
      )}
      <div className={cx(personStyles, `timeline-layout${hasSpine ? '' : ' no-spine'}`)}>
        {hasSpine && (
          <TimelineDecadeScrubber
            scrubberItems={scrubberItems}
            fallbackActiveEvent={activeEvent}
            timelineStore={timelineStore}
            spineSentinelRef={spineSentinelRef}
            cardRefs={cardRefs}
            onSelectEventId={onSelectEventId}
          />
        )}

        <div className={cx(personStyles, 'story-stream')}>
          {visibleEvents.map((ev) => (
            <TimelineMilestoneCardSlot
              key={ev.id}
              event={ev}
              place={ev.place_id ? placesById.get(ev.place_id) : undefined}
              fallbackIsActive={activeEvent?.id === ev.id}
              timelineStore={timelineStore}
              sourcesById={sourcesById}
              alsoHere={
                alsoHereByEventId ? (alsoHereByEventId.get(ev.id) ?? EMPTY_ALSO_HERE) : EMPTY_ALSO_HERE
              }
              fallbackAlsoHere={alsoHereByEventId ? undefined : alsoHere}
              cardRefs={cardRefs}
              onSelectEventId={onSelectEventId}
              onPivotPerson={onPivotPerson}
            />
          ))}
          {remainingEvents > 0 && (
            <div style={{ display: 'flex', justifyContent: 'center', paddingTop: 12 }}>
              <button
                type="button"
                className={cx(controlStyles, 'pill-btn')}
                onClick={() => {
                  setTimelineLimit((n) => n + TIMELINE_BATCH_SIZE);
                }}
              >
                Show {Math.min(TIMELINE_BATCH_SIZE, remainingEvents)} more milestones ({remainingEvents}{' '}
                remaining)
              </button>
            </div>
          )}
        </div>
      </div>
    </section>
  );
};

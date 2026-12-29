import type { ArchiveEvent, CoPresenceItem, Person, Place, SourceRecord } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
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
import type { TimelineScrubberTick } from './personViewModel.js';

export interface PersonLifeTimelineSectionProps {
  readonly person: Person;
  readonly personEvents: readonly ArchiveEvent[];
  readonly activeEvent: ArchiveEvent | null;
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
  const hasSpine = personEvents.length > 25 && scrubberItems.length > 1;
  const spineSentinelRef = useRef<HTMLDivElement | null>(null);
  const spineRef = useRef<HTMLElement | null>(null);
  const scrubberListRef = useRef<HTMLDivElement | null>(null);
  const tickRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const [isSpineStuck, setIsSpineStuck] = useState(false);
  useStickySubbarOffset(spineRef, hasSpine);
  const activeDecade =
    activeEvent?.year !== null && activeEvent?.year !== undefined
      ? Math.floor(activeEvent.year / 10) * 10
      : null;
  const firstScrubberDecade = scrubberItems[0]?.decade ?? null;
  const lastCenteredDecadeRef = useRef<number | null>(activeDecade);

  useEffect(() => {
    const prevDecade = lastCenteredDecadeRef.current;
    lastCenteredDecadeRef.current = activeDecade;
    if (!hasSpine || activeDecade === null) {
      return;
    }
    if (prevDecade === activeDecade && activeDecade === firstScrubberDecade) {
      return;
    }
    const list = scrubberListRef.current;
    const activeTick = tickRefs.current.get(activeDecade);
    if (!list || !activeTick || list.scrollWidth <= list.clientWidth) {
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
  }, [hasSpine, activeDecade, firstScrubberDecade]);

  useEffect(() => {
    if (!hasSpine || typeof window === 'undefined') {
      return undefined;
    }
    let pendingFrame = false;
    let rafId: number | null = null;

    const readStuckState = (): boolean => {
      const sentinel = spineSentinelRef.current;
      const spine = spineRef.current;
      if (!sentinel || !spine || window.scrollY <= 0) {
        return false;
      }
      const computedTop =
        typeof window.getComputedStyle === 'function'
          ? Number.parseFloat(window.getComputedStyle(spine).top)
          : 0;
      const stickyTop = Number.isFinite(computedTop) ? computedTop : 0;
      return sentinel.getBoundingClientRect().top <= stickyTop + 2;
    };

    const updateStuck = (): void => {
      pendingFrame = false;
      rafId = null;
      const spine = spineRef.current;
      if (!spine) {
        return;
      }
      const nextStuck = readStuckState();
      spine.setAttribute('data-stuck', nextStuck ? 'true' : 'false');
      setIsSpineStuck((current) => (current === nextStuck ? current : nextStuck));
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

    const scheduleUpdate = (): void => {
      const spine = spineRef.current;
      if (spine) {
        spine.setAttribute('data-stuck', readStuckState() ? 'true' : 'false');
      }
      scheduleFrame();
    };

    window.addEventListener('scroll', scheduleUpdate, { passive: true });
    window.addEventListener('resize', scheduleUpdate, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', scheduleUpdate);
      window.removeEventListener('resize', scheduleUpdate);
    };
  }, [hasSpine]);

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
        )}

        <div className={cx(personStyles, 'story-stream')}>
          {personEvents.map((ev) => (
            <MilestoneStoryCard
              key={ev.id}
              event={ev}
              place={ev.place_id ? placesById.get(ev.place_id) : undefined}
              isActive={activeEvent?.id === ev.id}
              sourcesById={sourcesById}
              alsoHere={
                alsoHereByEventId
                  ? [...(alsoHereByEventId.get(ev.id) ?? [])]
                  : activeEvent?.id === ev.id
                    ? [...alsoHere]
                    : []
              }
              onPivotPerson={onPivotPerson}
              onSelect={() => {
                onSelectEventId(ev.id);
              }}
              cardRef={(el) => {
                if (el) {
                  cardRefs.current.set(ev.id, el);
                } else {
                  cardRefs.current.delete(ev.id);
                }
              }}
            />
          ))}
        </div>
      </div>
    </section>
  );
};

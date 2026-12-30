import type { ArchiveEvent, Person } from '@kinloom/core';
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { useLocation } from 'react-router-dom';
import { useArchiveUiActions } from '../../context/ArchiveUiContext.js';
import {
  buildEventQueryUrl,
  pickActiveTimelineEventId,
  shouldRunInitialEventScroll,
  type TimelineCardMetric,
} from '../../lib/timelineScroll.js';
import { createPersonTimelineStore, type PersonTimelineStore } from './personTimelineStore.js';

const SCROLL_URL_SYNC_DEBOUNCE_MS = 120;

export interface PersonTimelineSyncOptions {
  readonly subscribeActiveEvent?: boolean;
}

export interface PersonTimelineSyncResult {
  readonly activeEvent: ArchiveEvent | null;
  readonly setActiveEventId: React.Dispatch<React.SetStateAction<string | null>>;
  readonly cardRefs: React.RefObject<Map<string, HTMLElement>>;
  readonly timelineStore: PersonTimelineStore;
}

function resolveDefaultActiveEventId(search: string, personEvents: readonly ArchiveEvent[]): string | null {
  const params = new URLSearchParams(search);
  const qEvt = params.get('event');
  if (qEvt && personEvents.some((e) => e.id === qEvt)) {
    return qEvt;
  }
  return personEvents[0]?.id ?? null;
}

function subscribeNever(): () => void {
  return () => {};
}

function getNullEvent(): ArchiveEvent | null {
  return null;
}

export function usePersonTimelineSync(
  slug: string | undefined,
  person: Person | undefined,
  personEvents: readonly ArchiveEvent[],
  options?: PersonTimelineSyncOptions
): PersonTimelineSyncResult {
  const subscribeActiveEvent = options?.subscribeActiveEvent ?? true;
  const location = useLocation();
  const { setActiveYear, pushPivot } = useArchiveUiActions();

  const [timelineStore] = useState<PersonTimelineStore>(() =>
    createPersonTimelineStore(personEvents, resolveDefaultActiveEventId(location.search, personEvents))
  );

  const syncedKeyRef = useRef<{
    readonly search: string;
    readonly events: readonly ArchiveEvent[];
  }>({ search: location.search, events: personEvents });
  const pendingImmediateUrlSyncRef = useRef(false);

  useLayoutEffect(() => {
    if (syncedKeyRef.current.search === location.search && syncedKeyRef.current.events === personEvents) {
      return;
    }
    syncedKeyRef.current = { search: location.search, events: personEvents };
    timelineStore.syncEvents(personEvents, resolveDefaultActiveEventId(location.search, personEvents));
  }, [location.search, personEvents, timelineStore]);

  const setActiveEventId: React.Dispatch<React.SetStateAction<string | null>> = useCallback(
    (next) => {
      pendingImmediateUrlSyncRef.current = true;
      const currentId = timelineStore.getActiveEventId();
      const resolvedId = typeof next === 'function' ? next(currentId) : next;
      timelineStore.setActiveEventId(resolvedId);
    },
    [timelineStore]
  );

  const cardRefs = useRef<Map<string, HTMLElement>>(new Map());
  const completedInitialScrollNavKeyRef = useRef<string | null>(null);

  useEffect(() => {
    const params = new URLSearchParams(location.search);
    const qEvt = params.get('event');
    const navKey = `${slug || ''}:${location.key}`;
    const eventIds = personEvents.map((e) => e.id);

    if (
      shouldRunInitialEventScroll({
        navKey,
        completedNavKey: completedInitialScrollNavKeyRef.current,
        targetEventId: qEvt,
        eventIds,
      })
    ) {
      const el = qEvt ? cardRefs.current.get(qEvt) : undefined;
      if (el) {
        completedInitialScrollNavKeyRef.current = navKey;
        if (typeof el.scrollIntoView === 'function') {
          el.scrollIntoView({ behavior: 'auto', block: 'start' });
        }
      }
    } else if (personEvents.length > 0 && completedInitialScrollNavKeyRef.current !== navKey) {
      completedInitialScrollNavKeyRef.current = navKey;
    }
  }, [slug, location.key, location.search, personEvents]);

  useEffect(() => {
    if (personEvents.length === 0) {
      return undefined;
    }

    let rafId: number | null = null;
    let layoutDirty = true;
    let cachedDocMetrics: TimelineCardMetric[] = [];
    let cachedAnchorY = 200;
    let cachedMaxScrollY = 0;

    const refreshLayoutCache = (scrollY: number): void => {
      const nextMetrics: TimelineCardMetric[] = [];
      for (const ev of personEvents) {
        const el = cardRefs.current.get(ev.id);
        if (!el) {
          continue;
        }
        const rect = el.getBoundingClientRect();
        nextMetrics.push({
          id: ev.id,
          top: rect.top + scrollY,
          bottom: rect.bottom + scrollY,
        });
      }
      cachedDocMetrics = nextMetrics;

      const viewportHeight = window.innerHeight || 800;
      const isMobile = window.innerWidth < 768;
      const topOffset = isMobile ? 128 : 58;
      const bottomOffset = isMobile ? 52 : 0;
      const usableHeight = Math.max(120, viewportHeight - topOffset - bottomOffset);
      cachedAnchorY = topOffset + usableHeight * 0.28;
      cachedMaxScrollY = Math.max(0, document.documentElement.scrollHeight - viewportHeight);
      layoutDirty = false;
    };

    const syncFromScroll = (): void => {
      rafId = null;
      const scrollY = window.scrollY;
      if (layoutDirty || cachedDocMetrics.length === 0) {
        refreshLayoutCache(scrollY);
      }
      if (cachedDocMetrics.length === 0) {
        return;
      }

      const nextId = pickActiveTimelineEventId(cachedDocMetrics, {
        anchorY: cachedAnchorY + scrollY,
        scrollY,
        maxScrollY: cachedMaxScrollY,
      });

      if (nextId && nextId !== timelineStore.getActiveEventId()) {
        pendingImmediateUrlSyncRef.current = false;
        timelineStore.setActiveEventId(nextId);
      }
    };

    const scheduleSync = (): void => {
      if (rafId !== null) {
        return;
      }
      rafId = window.requestAnimationFrame(syncFromScroll);
    };

    const handleResize = (): void => {
      layoutDirty = true;
      scheduleSync();
    };

    let resizeObserver: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined' && typeof document !== 'undefined') {
      resizeObserver = new ResizeObserver(() => {
        layoutDirty = true;
      });
      resizeObserver.observe(document.documentElement);
    }

    window.addEventListener('scroll', scheduleSync, { passive: true });
    window.addEventListener('resize', handleResize, { passive: true });

    return (): void => {
      window.removeEventListener('scroll', scheduleSync);
      window.removeEventListener('resize', handleResize);
      resizeObserver?.disconnect();
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
    };
  }, [personEvents, timelineStore]);

  useEffect(() => {
    let urlSyncTimer: number | null = null;

    const flushEventUrl = (eventId: string): void => {
      if (!person || !window.location.pathname.endsWith(`/person/${person.slug}`)) {
        return;
      }
      const nextUrl = buildEventQueryUrl(window.location.href, eventId);
      if (nextUrl) {
        window.history.replaceState(window.history.state, '', nextUrl);
      }
    };

    const syncSideEffects = (immediate: boolean): void => {
      const current = timelineStore.getActiveEvent();
      if (!current) {
        setActiveYear(null);
        return;
      }
      setActiveYear(current.year);
      if (urlSyncTimer !== null) {
        window.clearTimeout(urlSyncTimer);
        urlSyncTimer = null;
      }
      if (immediate) {
        flushEventUrl(current.id);
      } else {
        const targetId = current.id;
        urlSyncTimer = window.setTimeout(() => {
          urlSyncTimer = null;
          flushEventUrl(targetId);
        }, SCROLL_URL_SYNC_DEBOUNCE_MS);
      }
    };

    const initialEvent = timelineStore.getActiveEvent();
    if (!initialEvent) {
      setActiveYear(null);
    } else {
      setActiveYear(initialEvent.year);
      flushEventUrl(initialEvent.id);
    }

    const unsubscribe = timelineStore.subscribeActiveEvent(() => {
      const immediate = pendingImmediateUrlSyncRef.current;
      pendingImmediateUrlSyncRef.current = false;
      syncSideEffects(immediate);
    });

    return (): void => {
      if (urlSyncTimer !== null) {
        window.clearTimeout(urlSyncTimer);
        urlSyncTimer = null;
      }
      unsubscribe();
    };
  }, [person, setActiveYear, timelineStore]);

  const lastPushedSlugRef = useRef<string | null>(null);
  useEffect(() => {
    if (!person) {
      lastPushedSlugRef.current = null;
      return;
    }
    if (lastPushedSlugRef.current === person.slug) {
      return;
    }
    lastPushedSlugRef.current = person.slug;
    pushPivot({
      slug: person.slug,
      name: person.full_name,
      year: timelineStore.getActiveEvent()?.year ?? null,
    });
  }, [person, pushPivot, timelineStore]);

  const activeEvent = useSyncExternalStore(
    subscribeActiveEvent ? timelineStore.subscribeActiveEvent : subscribeNever,
    subscribeActiveEvent ? timelineStore.getActiveEvent : getNullEvent,
    subscribeActiveEvent ? timelineStore.getActiveEvent : getNullEvent
  );

  return { activeEvent, setActiveEventId, cardRefs, timelineStore };
}

import type { ArchiveEvent } from '@kinloom/core';

export interface PersonTimelineStore {
  readonly getActiveEventId: () => string | null;
  readonly getActiveEvent: () => ArchiveEvent | null;
  readonly getActiveDecade: () => number | null;
  readonly isEventActive: (eventId: string) => boolean;
  readonly setActiveEventId: (eventId: string | null) => void;
  readonly syncEvents: (events: readonly ArchiveEvent[], defaultEventId: string | null) => void;
  readonly subscribeEventActive: (eventId: string, listener: () => void) => () => void;
  readonly subscribeActiveDecade: (listener: () => void) => () => void;
  readonly subscribeActiveEvent: (listener: () => void) => () => void;
}

function addKeyedListener(map: Map<string, Set<() => void>>, key: string, listener: () => void): () => void {
  let bucket = map.get(key);
  if (!bucket) {
    bucket = new Set();
    map.set(key, bucket);
  }
  bucket.add(listener);
  return () => {
    const current = map.get(key);
    if (!current) {
      return;
    }
    current.delete(listener);
    if (current.size === 0) {
      map.delete(key);
    }
  };
}

function notifyKeyedListeners(map: Map<string, Set<() => void>>, key: string | null): void {
  if (key === null) {
    return;
  }
  const bucket = map.get(key);
  if (!bucket) {
    return;
  }
  for (const listener of bucket) {
    listener();
  }
}

function notifyAll(listeners: Set<() => void>): void {
  for (const listener of listeners) {
    listener();
  }
}

function decadeForEvent(event: ArchiveEvent | null): number | null {
  return event?.year !== null && event?.year !== undefined ? Math.floor(event.year / 10) * 10 : null;
}

export function createPersonTimelineStore(
  initialEvents: readonly ArchiveEvent[] = [],
  initialEventId: string | null = null
): PersonTimelineStore {
  let events: readonly ArchiveEvent[] = initialEvents;
  let eventsById = new Map<string, ArchiveEvent>(initialEvents.map((ev) => [ev.id, ev]));

  const resolveEvent = (requestedId: string | null): ArchiveEvent | null => {
    if (requestedId) {
      const matched = eventsById.get(requestedId);
      if (matched) {
        return matched;
      }
    }
    return events[0] ?? null;
  };

  let activeEvent: ArchiveEvent | null = resolveEvent(initialEventId);
  let activeEventId: string | null = activeEvent?.id ?? null;
  let activeDecade: number | null = decadeForEvent(activeEvent);

  const eventListeners = new Map<string, Set<() => void>>();
  const decadeListeners = new Set<() => void>();
  const activeEventListeners = new Set<() => void>();

  const commitActiveEvent = (nextEvent: ArchiveEvent | null): void => {
    const prevEvent = activeEvent;
    const prevId = activeEventId;
    const prevDecade = activeDecade;
    const nextId = nextEvent?.id ?? null;
    const nextDecade = decadeForEvent(nextEvent);

    if (prevEvent === nextEvent && prevId === nextId && prevDecade === nextDecade) {
      return;
    }

    activeEvent = nextEvent;
    activeEventId = nextId;
    activeDecade = nextDecade;

    if (prevId !== nextId) {
      notifyKeyedListeners(eventListeners, prevId);
      notifyKeyedListeners(eventListeners, nextId);
    }
    if (prevDecade !== nextDecade) {
      notifyAll(decadeListeners);
    }
    if (prevEvent !== nextEvent) {
      notifyAll(activeEventListeners);
    }
  };

  return {
    getActiveEventId: () => activeEventId,
    getActiveEvent: () => activeEvent,
    getActiveDecade: () => activeDecade,
    isEventActive: (eventId: string) => activeEventId === eventId,
    setActiveEventId: (requestedId: string | null) => {
      commitActiveEvent(resolveEvent(requestedId));
    },
    syncEvents: (nextEvents: readonly ArchiveEvent[], defaultEventId: string | null) => {
      events = nextEvents;
      eventsById = new Map(nextEvents.map((ev) => [ev.id, ev]));
      commitActiveEvent(resolveEvent(defaultEventId));
    },
    subscribeEventActive: (eventId: string, listener: () => void) =>
      addKeyedListener(eventListeners, eventId, listener),
    subscribeActiveDecade: (listener: () => void) => {
      decadeListeners.add(listener);
      return () => {
        decadeListeners.delete(listener);
      };
    },
    subscribeActiveEvent: (listener: () => void) => {
      activeEventListeners.add(listener);
      return () => {
        activeEventListeners.delete(listener);
      };
    },
  };
}

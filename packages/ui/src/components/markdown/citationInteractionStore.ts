export interface CitationInteractionStore {
  readonly getHighlightedSourceId: () => string | null;
  readonly isSourceHighlighted: (sourceId: string) => boolean;
  readonly isOccurrenceActive: (occurrenceKey: string) => boolean;
  readonly setHoveredSourceId: (sourceId: string | null) => void;
  readonly setActiveOccurrence: (occurrenceKey: string | null, sourceId: string | null) => void;
  readonly subscribeSourceHighlight: (sourceId: string, listener: () => void) => () => void;
  readonly subscribeOccurrenceActive: (occurrenceKey: string, listener: () => void) => () => void;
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

export function createCitationInteractionStore(): CitationInteractionStore {
  let hoveredSourceId: string | null = null;
  let activeOccurrenceKey: string | null = null;
  let activeSourceId: string | null = null;
  const sourceListeners = new Map<string, Set<() => void>>();
  const occurrenceListeners = new Map<string, Set<() => void>>();

  const getHighlightedSourceId = (): string | null => hoveredSourceId ?? activeSourceId;

  return {
    getHighlightedSourceId,
    isSourceHighlighted: (sourceId: string): boolean => getHighlightedSourceId() === sourceId,
    isOccurrenceActive: (occurrenceKey: string): boolean => activeOccurrenceKey === occurrenceKey,
    setHoveredSourceId: (nextHovered: string | null): void => {
      if (hoveredSourceId === nextHovered) {
        return;
      }
      const prevHighlighted = getHighlightedSourceId();
      hoveredSourceId = nextHovered;
      const nextHighlighted = getHighlightedSourceId();
      if (prevHighlighted === nextHighlighted) {
        return;
      }
      notifyKeyedListeners(sourceListeners, prevHighlighted);
      notifyKeyedListeners(sourceListeners, nextHighlighted);
    },
    setActiveOccurrence: (nextKey: string | null, nextSourceId: string | null): void => {
      const prevKey = activeOccurrenceKey;
      const prevHighlighted = getHighlightedSourceId();
      if (prevKey === nextKey && activeSourceId === nextSourceId) {
        return;
      }
      activeOccurrenceKey = nextKey;
      activeSourceId = nextSourceId;
      const nextHighlighted = getHighlightedSourceId();

      if (prevKey !== nextKey) {
        notifyKeyedListeners(occurrenceListeners, prevKey);
        notifyKeyedListeners(occurrenceListeners, nextKey);
      }
      if (prevHighlighted !== nextHighlighted) {
        notifyKeyedListeners(sourceListeners, prevHighlighted);
        notifyKeyedListeners(sourceListeners, nextHighlighted);
      }
    },
    subscribeSourceHighlight: (sourceId: string, listener: () => void): (() => void) =>
      addKeyedListener(sourceListeners, sourceId, listener),
    subscribeOccurrenceActive: (occurrenceKey: string, listener: () => void): (() => void) =>
      addKeyedListener(occurrenceListeners, occurrenceKey, listener),
  };
}

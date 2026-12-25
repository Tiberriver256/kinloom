import {
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  sanitizeLightboxQueryParam,
} from '@kinloom/core';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ArchivalLightboxItem, LightboxInitialCallout } from '../components/ArchivalLightbox.js';
import {
  buildInitialCalloutFromUrl,
  buildNextLightboxSearchParams,
  resolveLightboxUrlTransition,
} from '../lib/lightboxUrlSync.js';

export function useIndexedLightboxUrlSync(
  scopeKey: string | undefined,
  items: readonly ArchivalLightboxItem[]
): {
  readonly activeIndex: number | null;
  readonly initialCallout: LightboxInitialCallout | undefined;
  readonly resetLightbox: () => void;
  readonly setActiveIndexAndSync: (nextIndex: number | null) => void;
  readonly changeCallout: (calloutKey: string | null) => void;
} {
  const [searchParams, setSearchParams] = useSearchParams();
  const [activeIndex, setActiveIndex] = useState<number | null>(null);
  const [initialCallout, setInitialCallout] = useState<LightboxInitialCallout | undefined>(undefined);
  const [prevObservedUrlKey, setPrevObservedUrlKey] = useState<string | null>(null);
  const [pendingSelfUrlKey, setPendingSelfUrlKey] = useState<string | null>(null);

  const resetLightbox = useCallback(() => {
    setActiveIndex(null);
    setInitialCallout(undefined);
    setPrevObservedUrlKey(null);
    setPendingSelfUrlKey(null);
  }, []);

  const urlItemId = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM));
  const urlCallout = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
  const currentUrlKey = urlItemId ? `${scopeKey ?? ''}|${urlItemId}|${urlCallout ?? ''}` : null;

  const transition = resolveLightboxUrlTransition({
    currentUrlKey,
    prevObservedUrlKey,
    pendingSelfUrlKey,
    ready: items.length > 0,
  });

  if (transition) {
    setPrevObservedUrlKey(transition.nextObservedUrlKey);
    setPendingSelfUrlKey(transition.nextPendingSelfUrlKey);
    const matchedIndex = transition.shouldHydrate ? items.findIndex((item) => item.id === urlItemId) : -1;
    const matchedItem = matchedIndex !== -1 ? items[matchedIndex] : undefined;
    if (matchedItem) {
      setActiveIndex(matchedIndex);
      setInitialCallout(buildInitialCalloutFromUrl(matchedItem.id, matchedItem.callouts, urlCallout));
    }
  }

  const syncLightboxUrl = useCallback(
    (itemId: string | null, calloutKey: string | null) => {
      if (itemId) {
        setPendingSelfUrlKey(`${scopeKey ?? ''}|${itemId}|${calloutKey ?? ''}`);
      }
      setSearchParams((prev) => buildNextLightboxSearchParams(prev, itemId, calloutKey), { replace: true });
    },
    [scopeKey, setSearchParams]
  );

  const setActiveIndexAndSync = useCallback(
    (nextIndex: number | null) => {
      setActiveIndex(nextIndex);
      setInitialCallout(undefined);
      const nextItemId = nextIndex !== null ? (items[nextIndex]?.id ?? null) : null;
      syncLightboxUrl(nextItemId, null);
    },
    [items, syncLightboxUrl]
  );

  const changeCallout = useCallback(
    (calloutKey: string | null) => {
      const activeItemId = activeIndex !== null ? (items[activeIndex]?.id ?? null) : null;
      if (!activeItemId) {
        return;
      }
      syncLightboxUrl(activeItemId, calloutKey);
    },
    [activeIndex, items, syncLightboxUrl]
  );

  return {
    activeIndex,
    initialCallout,
    resetLightbox,
    setActiveIndexAndSync,
    changeCallout,
  };
}

import {
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  sanitizeLightboxQueryParam,
} from '@kinloom/core';
import { useCallback, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { ArchivalLightboxItem, LightboxInitialCallout } from '../components/ArchivalLightbox.js';
import {
  applyLightboxParamsToSearchParams,
  buildInitialCalloutFromUrl,
  hasSameLightboxParams,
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
  const [lastHydratedUrlKey, setLastHydratedUrlKey] = useState<string | null>(null);

  const resetLightbox = useCallback(() => {
    setActiveIndex(null);
    setInitialCallout(undefined);
    setLastHydratedUrlKey(null);
  }, []);

  const urlItemId = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM));
  const urlCallout = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
  const currentUrlKey = urlItemId ? `${scopeKey ?? ''}|${urlItemId}|${urlCallout ?? ''}` : null;

  if (currentUrlKey && currentUrlKey !== lastHydratedUrlKey && items.length > 0) {
    const matchedIndex = items.findIndex((item) => item.id === urlItemId);
    setLastHydratedUrlKey(currentUrlKey);
    if (matchedIndex !== -1) {
      const matchedItem = items[matchedIndex];
      setActiveIndex(matchedIndex);
      setInitialCallout(
        matchedItem ? buildInitialCalloutFromUrl(matchedItem.id, matchedItem.callouts, urlCallout) : undefined
      );
    }
  } else if (!currentUrlKey && lastHydratedUrlKey !== null) {
    setLastHydratedUrlKey(null);
  }

  const syncLightboxUrl = useCallback(
    (itemId: string | null, calloutKey: string | null) => {
      if (itemId) {
        setLastHydratedUrlKey(`${scopeKey ?? ''}|${itemId}|${calloutKey ?? ''}`);
      }
      if (hasSameLightboxParams(searchParams, itemId, calloutKey)) {
        return;
      }
      setSearchParams(applyLightboxParamsToSearchParams(searchParams, itemId, calloutKey), { replace: true });
    },
    [scopeKey, searchParams, setSearchParams]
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

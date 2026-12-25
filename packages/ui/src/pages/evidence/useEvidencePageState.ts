import type { ArchiveBundle, MediaChecklistItem, MediaItem } from '@kinloom/core';
import {
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  sanitizeLightboxQueryParam,
} from '@kinloom/core';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import type { LightboxInitialCallout } from '../../components/ArchivalLightbox.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { useHorizontalScrollFade } from '../../hooks/useHorizontalScrollFade.js';
import {
  applyLightboxParamsToSearchParams,
  buildInitialCalloutFromUrl,
  hasSameLightboxParams,
  isMediaItemLivingLinked,
} from '../../lib/lightboxUrlSync.js';
import {
  collectConflictEvents,
  collectUnverifiedEvents,
  computeEvidenceCitationMetrics,
  countMediaByKind,
  EVIDENCE_BATCH_SIZE,
  type EvidenceTab,
  filterAndSortSources,
  filterMediaItems,
  type MediaKindFilter,
  parseInitialEvidenceTab,
  parseMediaKindFilterParam,
} from './evidenceViewModel.js';

interface EvidenceParamUpdates {
  readonly tab?: EvidenceTab;
  readonly source?: string;
  readonly uncited?: string;
  readonly kind?: MediaKindFilter;
  readonly media?: string;
}

function setOrDeleteParam(params: URLSearchParams, key: string, value: string): void {
  if (value) {
    params.set(key, value);
  } else {
    params.delete(key);
  }
}

export function useEvidencePageState(
  bundle: ArchiveBundle | null,
  loadMediaChecklist: () => Promise<MediaChecklistItem[]>
) {
  const [searchParams, setSearchParams] = useSearchParams();

  const [tab, setTab] = useState<EvidenceTab>(() =>
    parseInitialEvidenceTab(searchParams.get('tab'), searchParams.get('filter'))
  );
  const [uncitedQuery, setUncitedQuery] = useState(() => searchParams.get('uncited') || '');
  const [sourceQuery, setSourceQuery] = useState(() => searchParams.get('source') || '');
  const [discrepancyLimit, setDiscrepancyLimit] = useState(EVIDENCE_BATCH_SIZE);
  const [sourceLimit, setSourceLimit] = useState(EVIDENCE_BATCH_SIZE);
  const [showAllUnverified, setShowAllUnverified] = useState(false);
  const [mediaKindFilter, setMediaKindFilter] = useState<MediaKindFilter>(() =>
    parseMediaKindFilterParam(searchParams.get('kind'))
  );
  const [mediaQuery, setMediaQuery] = useState(() => searchParams.get('media') || '');
  const [mediaLimit, setMediaLimit] = useState(36);
  const [lightboxItem, setLightboxItemState] = useState<MediaItem | null>(null);
  const [lightboxInitialCallout, setLightboxInitialCallout] = useState<LightboxInitialCallout | undefined>(
    undefined
  );
  const [lastHydratedLightboxUrlKey, setLastHydratedLightboxUrlKey] = useState<string | null>(null);
  const [mediaChecklist, setMediaChecklist] = useState<MediaChecklistItem[]>([]);
  const uncitedHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const evidenceTabsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    const urlTab = parseInitialEvidenceTab(searchParams.get('tab'), searchParams.get('filter'));
    const urlSource = searchParams.get('source') || '';
    const urlUncited = searchParams.get('uncited') || '';
    const urlKind = parseMediaKindFilterParam(searchParams.get('kind'));
    const urlMedia = searchParams.get('media') || '';
    setTab((prev) => (prev === urlTab ? prev : urlTab));
    setSourceQuery((prev) => (prev === urlSource ? prev : urlSource));
    setUncitedQuery((prev) => (prev === urlUncited ? prev : urlUncited));
    setMediaKindFilter((prev) => (prev === urlKind ? prev : urlKind));
    setMediaQuery((prev) => (prev === urlMedia ? prev : urlMedia));
  }, [searchParams]);

  const updateEvidenceSearchParams = (updates: EvidenceParamUpdates): void => {
    const nextParams = new URLSearchParams(searchParams);
    nextParams.set('tab', updates.tab ?? tab);
    nextParams.delete('filter');
    setOrDeleteParam(nextParams, 'source', updates.source !== undefined ? updates.source : sourceQuery);
    setOrDeleteParam(nextParams, 'uncited', updates.uncited !== undefined ? updates.uncited : uncitedQuery);
    const nextKind = updates.kind !== undefined ? updates.kind : mediaKindFilter;
    setOrDeleteParam(nextParams, 'kind', nextKind !== 'all' ? nextKind : '');
    setOrDeleteParam(nextParams, 'media', updates.media !== undefined ? updates.media : mediaQuery);
    setSearchParams(nextParams, { replace: true });
  };

  const selectTab = (nextTab: EvidenceTab): void => {
    setTab(nextTab);
    updateEvidenceSearchParams({ tab: nextTab });
  };

  useHorizontalScrollFade(evidenceTabsRef, bundle ? 'evidence-tabs' : '');

  useEffect(() => {
    if (!tab) {
      return;
    }
    const activeTab = evidenceTabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      activeTab.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'center',
      });
    }
  }, [tab]);

  useEffect(() => {
    let cancelled = false;
    void loadMediaChecklist()
      .then((items) => {
        if (!cancelled) {
          setMediaChecklist(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setMediaChecklist([]);
        }
      });
    return (): void => {
      cancelled = true;
    };
  }, [loadMediaChecklist]);

  const conflictEvents = useMemo(() => collectConflictEvents(bundle), [bundle]);
  const unverifiedEvents = useMemo(() => collectUnverifiedEvents(bundle), [bundle]);
  const { detailedCitationCount, linkedRecordScanCount, sourceUsageCounts } = useMemo(
    () => computeEvidenceCitationMetrics(bundle),
    [bundle]
  );

  const filteredSources = useMemo(
    () => filterAndSortSources(bundle, sourceQuery, sourceUsageCounts),
    [bundle, sourceQuery, sourceUsageCounts]
  );

  const allMedia = useMemo(() => bundle?.media || [], [bundle]);
  const mediaCountsByKind = useMemo(() => countMediaByKind(allMedia), [allMedia]);
  const filteredMedia = useMemo(
    () => filterMediaItems(allMedia, mediaKindFilter, mediaQuery),
    [allMedia, mediaKindFilter, mediaQuery]
  );
  const missingChecklistItems = useMemo(
    () => mediaChecklist.filter((i) => i.status !== 'digitized'),
    [mediaChecklist]
  );
  const navMedia = useMemo(() => filteredMedia.filter((m) => m.kind !== 'document_scan'), [filteredMedia]);

  const urlItemId = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_ITEM_QUERY_PARAM));
  const urlCallout = sanitizeLightboxQueryParam(searchParams.get(LIGHTBOX_CALLOUT_QUERY_PARAM));
  const currentLightboxUrlKey = urlItemId ? `${urlItemId}|${urlCallout ?? ''}` : null;

  if (currentLightboxUrlKey && currentLightboxUrlKey !== lastHydratedLightboxUrlKey && allMedia.length > 0) {
    const hydratedItem = allMedia.find((item) => item.id === urlItemId);
    setLastHydratedLightboxUrlKey(currentLightboxUrlKey);
    if (
      hydratedItem &&
      !(bundle?.meta.build_mode === 'public' && isMediaItemLivingLinked(hydratedItem, bundle))
    ) {
      setLightboxItemState(hydratedItem);
      setLightboxInitialCallout(
        buildInitialCalloutFromUrl(hydratedItem.id, hydratedItem.callouts, urlCallout)
      );
    }
  } else if (!currentLightboxUrlKey && lastHydratedLightboxUrlKey !== null) {
    setLastHydratedLightboxUrlKey(null);
  }

  const syncLightboxUrl = useCallback(
    (itemId: string | null, calloutKey: string | null) => {
      if (itemId) {
        setLastHydratedLightboxUrlKey(`${itemId}|${calloutKey ?? ''}`);
      }
      if (hasSameLightboxParams(searchParams, itemId, calloutKey)) {
        return;
      }
      setSearchParams(applyLightboxParamsToSearchParams(searchParams, itemId, calloutKey), { replace: true });
    },
    [searchParams, setSearchParams]
  );

  const setLightboxItem = useCallback(
    (nextOrUpdater: React.SetStateAction<MediaItem | null>) => {
      const next = typeof nextOrUpdater === 'function' ? nextOrUpdater(lightboxItem) : nextOrUpdater;
      setLightboxInitialCallout(undefined);
      setLightboxItemState(next);
      syncLightboxUrl(next?.id ?? null, null);
    },
    [lightboxItem, syncLightboxUrl]
  );

  const handleChangeLightboxCallout = useCallback(
    (calloutKey: string | null) => {
      if (!lightboxItem) {
        return;
      }
      syncLightboxUrl(lightboxItem.id, calloutKey);
    },
    [lightboxItem, syncLightboxUrl]
  );

  return {
    tab,
    setTab,
    selectTab,
    uncitedQuery,
    setUncitedQuery,
    sourceQuery,
    setSourceQuery,
    discrepancyLimit,
    setDiscrepancyLimit,
    sourceLimit,
    setSourceLimit,
    showAllUnverified,
    setShowAllUnverified,
    mediaKindFilter,
    setMediaKindFilter,
    mediaQuery,
    setMediaQuery,
    mediaLimit,
    setMediaLimit,
    lightboxItem,
    lightboxInitialCallout,
    setLightboxItem,
    handleChangeLightboxCallout,
    mediaChecklist,
    uncitedHeadingRef,
    evidenceTabsRef,
    updateEvidenceSearchParams,
    conflictEvents,
    unverifiedEvents,
    detailedCitationCount,
    linkedRecordScanCount,
    sourceUsageCounts,
    filteredSources,
    allMedia,
    mediaCountsByKind,
    filteredMedia,
    missingChecklistItems,
    navMedia,
  };
}

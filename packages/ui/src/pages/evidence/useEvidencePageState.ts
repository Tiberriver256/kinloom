import type { ArchiveBundle, MediaChecklistItem, MediaItem } from '@kinloom/core';
import {
  LIGHTBOX_CALLOUT_QUERY_PARAM,
  LIGHTBOX_ITEM_QUERY_PARAM,
  sanitizeLightboxQueryParam,
} from '@kinloom/core';
import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from 'react';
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
  collectResearchLedgerEntries,
  collectUnverifiedEvents,
  computeEvidenceCitationMetrics,
  countMediaByKind,
  countResearchLedgerByStatus,
  EVIDENCE_BATCH_SIZE,
  type EvidenceTab,
  filterAndSortSources,
  filterMediaItems,
  filterResearchLedgerEntries,
  type MediaKindFilter,
  parseInitialEvidenceTab,
  parseMediaKindFilterParam,
  parseResearchLedgerStatusParam,
  type ResearchLedgerStatusFilter,
} from './evidenceViewModel.js';

const EVIDENCE_QUERY_URL_COMMIT_MS = 160;

type EvidenceQueryField = 'source' | 'uncited' | 'media' | 'ledger';

interface EvidenceQueryDraft {
  readonly field: EvidenceQueryField;
  readonly baseUrlValue: string;
  readonly value: string;
}

interface EvidenceParamUpdates {
  readonly tab?: EvidenceTab;
  readonly source?: string;
  readonly uncited?: string;
  readonly kind?: MediaKindFilter;
  readonly media?: string;
  readonly ledgerStatus?: ResearchLedgerStatusFilter;
  readonly ledger?: string;
}

function setOrDeleteParam(params: URLSearchParams, key: string, value: string): void {
  if (value) {
    params.set(key, value);
  } else {
    params.delete(key);
  }
}

interface EvidenceUrlSnapshot {
  readonly searchParams: URLSearchParams;
  readonly tab: EvidenceTab;
  readonly urlSourceQuery: string;
  readonly urlUncitedQuery: string;
  readonly mediaKindFilter: MediaKindFilter;
  readonly urlMediaQuery: string;
  readonly ledgerStatusFilter: ResearchLedgerStatusFilter;
  readonly urlLedgerQuery: string;
  readonly sourceQuery: string;
  readonly uncitedQuery: string;
  readonly mediaQuery: string;
  readonly ledgerQuery: string;
}

function readUrlQueryForField(state: EvidenceUrlSnapshot, field: EvidenceQueryField): string {
  if (field === 'source') {
    return state.urlSourceQuery;
  }
  if (field === 'uncited') {
    return state.urlUncitedQuery;
  }
  if (field === 'ledger') {
    return state.urlLedgerQuery;
  }
  return state.urlMediaQuery;
}

function resolveDraftValue(
  draft: EvidenceQueryDraft | null,
  field: EvidenceQueryField,
  urlValue: string
): string {
  return draft?.field === field && draft.baseUrlValue === urlValue ? draft.value : urlValue;
}

function buildUpdatedEvidenceParams(
  current: EvidenceUrlSnapshot,
  updates: EvidenceParamUpdates
): URLSearchParams {
  const nextParams = new URLSearchParams(current.searchParams);
  nextParams.set('tab', updates.tab ?? current.tab);
  nextParams.delete('filter');
  setOrDeleteParam(nextParams, 'source', updates.source !== undefined ? updates.source : current.sourceQuery);
  setOrDeleteParam(
    nextParams,
    'uncited',
    updates.uncited !== undefined ? updates.uncited : current.uncitedQuery
  );
  const nextKind = updates.kind !== undefined ? updates.kind : current.mediaKindFilter;
  setOrDeleteParam(nextParams, 'kind', nextKind !== 'all' ? nextKind : '');
  setOrDeleteParam(nextParams, 'media', updates.media !== undefined ? updates.media : current.mediaQuery);
  const nextLedgerStatus =
    updates.ledgerStatus !== undefined ? updates.ledgerStatus : current.ledgerStatusFilter;
  setOrDeleteParam(nextParams, 'ledgerStatus', nextLedgerStatus !== 'all' ? nextLedgerStatus : '');
  setOrDeleteParam(nextParams, 'ledger', updates.ledger !== undefined ? updates.ledger : current.ledgerQuery);
  return nextParams;
}

function useEvidenceQuerySync(
  searchParams: URLSearchParams,
  setSearchParams: ReturnType<typeof useSearchParams>[1]
) {
  const tab = parseInitialEvidenceTab(searchParams.get('tab'), searchParams.get('filter'));
  const urlSourceQuery = searchParams.get('source') || '';
  const urlUncitedQuery = searchParams.get('uncited') || '';
  const mediaKindFilter = parseMediaKindFilterParam(searchParams.get('kind'));
  const urlMediaQuery = searchParams.get('media') || '';
  const ledgerStatusFilter = parseResearchLedgerStatusParam(searchParams.get('ledgerStatus'));
  const urlLedgerQuery = searchParams.get('ledger') || '';

  const [queryDraft, setQueryDraft] = useState<EvidenceQueryDraft | null>(null);
  const queryCommitTimerRef = useRef<number | null>(null);

  const sourceQuery = resolveDraftValue(queryDraft, 'source', urlSourceQuery);
  const uncitedQuery = resolveDraftValue(queryDraft, 'uncited', urlUncitedQuery);
  const mediaQuery = resolveDraftValue(queryDraft, 'media', urlMediaQuery);
  const ledgerQuery = resolveDraftValue(queryDraft, 'ledger', urlLedgerQuery);

  const clearPendingQueryCommit = useCallback(() => {
    if (queryCommitTimerRef.current !== null) {
      window.clearTimeout(queryCommitTimerRef.current);
      queryCommitTimerRef.current = null;
    }
  }, []);

  useEffect(() => clearPendingQueryCommit, [clearPendingQueryCommit]);

  const latestUrlStateRef = useRef<EvidenceUrlSnapshot>({
    searchParams,
    tab,
    urlSourceQuery,
    urlUncitedQuery,
    mediaKindFilter,
    urlMediaQuery,
    ledgerStatusFilter,
    urlLedgerQuery,
    sourceQuery,
    uncitedQuery,
    mediaQuery,
    ledgerQuery,
  });
  useEffect(() => {
    latestUrlStateRef.current = {
      searchParams,
      tab,
      urlSourceQuery,
      urlUncitedQuery,
      mediaKindFilter,
      urlMediaQuery,
      ledgerStatusFilter,
      urlLedgerQuery,
      sourceQuery,
      uncitedQuery,
      mediaQuery,
      ledgerQuery,
    };
  }, [
    searchParams,
    tab,
    urlSourceQuery,
    urlUncitedQuery,
    mediaKindFilter,
    urlMediaQuery,
    ledgerStatusFilter,
    urlLedgerQuery,
    sourceQuery,
    uncitedQuery,
    mediaQuery,
    ledgerQuery,
  ]);

  const updateEvidenceSearchParams = useCallback(
    (updates: EvidenceParamUpdates): void => {
      clearPendingQueryCommit();
      setQueryDraft(null);
      setSearchParams(buildUpdatedEvidenceParams(latestUrlStateRef.current, updates), { replace: true });
    },
    [clearPendingQueryCommit, setSearchParams]
  );

  const scheduleQueryDraftChange = useCallback(
    (field: EvidenceQueryField, nextValue: string): void => {
      const baseUrlValue = readUrlQueryForField(latestUrlStateRef.current, field);
      setQueryDraft({ field, baseUrlValue, value: nextValue });
      clearPendingQueryCommit();
      if (typeof window === 'undefined') {
        return;
      }
      queryCommitTimerRef.current = window.setTimeout(() => {
        queryCommitTimerRef.current = null;
        const latest = latestUrlStateRef.current;
        if (nextValue === readUrlQueryForField(latest, field)) {
          setQueryDraft(null);
          return;
        }
        setSearchParams(buildUpdatedEvidenceParams(latest, { [field]: nextValue }), { replace: true });
      }, EVIDENCE_QUERY_URL_COMMIT_MS);
    },
    [clearPendingQueryCommit, setSearchParams]
  );

  return {
    tab,
    sourceQuery,
    uncitedQuery,
    mediaKindFilter,
    mediaQuery,
    ledgerStatusFilter,
    ledgerQuery,
    updateEvidenceSearchParams,
    scheduleQueryDraftChange,
  };
}

function useEvidenceTabAutoScroll(
  evidenceTabsRef: React.RefObject<HTMLDivElement | null>,
  tab: EvidenceTab
): void {
  useEffect(() => {
    if (!tab) {
      return undefined;
    }
    const scrollActiveTab = (): void => {
      const tabsEl = evidenceTabsRef.current;
      if (!tabsEl || tabsEl.dataset['overflowing'] === 'false') {
        return;
      }
      if (tabsEl.clientWidth > 0 && tabsEl.scrollWidth <= tabsEl.clientWidth + 1) {
        return;
      }
      const activeTab = tabsEl.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!activeTab || typeof activeTab.scrollIntoView !== 'function') {
        return;
      }
      const containerRect = tabsEl.getBoundingClientRect();
      const tabRect = activeTab.getBoundingClientRect();
      if (
        containerRect.width > 0 &&
        tabRect.width > 0 &&
        tabRect.left >= containerRect.left &&
        tabRect.right <= containerRect.right
      ) {
        return;
      }
      activeTab.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'center',
      });
    };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      scrollActiveTab();
      return undefined;
    }
    const rafId = window.requestAnimationFrame(scrollActiveTab);
    return (): void => {
      window.cancelAnimationFrame(rafId);
    };
  }, [evidenceTabsRef, tab]);
}

function useEvidenceLightboxState(params: {
  readonly searchParams: URLSearchParams;
  readonly setSearchParams: ReturnType<typeof useSearchParams>[1];
  readonly bundle: ArchiveBundle | null;
  readonly allMedia: readonly MediaItem[];
}) {
  const { searchParams, setSearchParams, bundle, allMedia } = params;
  const [lightboxItem, setLightboxItemState] = useState<MediaItem | null>(null);
  const [lightboxInitialCallout, setLightboxInitialCallout] = useState<LightboxInitialCallout | undefined>(
    undefined
  );
  const [lastHydratedLightboxUrlKey, setLastHydratedLightboxUrlKey] = useState<string | null>(null);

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
    lightboxItem,
    lightboxInitialCallout,
    setLightboxItem,
    handleChangeLightboxCallout,
  };
}

export function useEvidencePageState(
  bundle: ArchiveBundle | null,
  loadMediaChecklist: () => Promise<MediaChecklistItem[]>
) {
  const [searchParams, setSearchParams] = useSearchParams();
  const {
    tab,
    sourceQuery,
    uncitedQuery,
    mediaKindFilter,
    mediaQuery,
    ledgerStatusFilter,
    ledgerQuery,
    updateEvidenceSearchParams,
    scheduleQueryDraftChange,
  } = useEvidenceQuerySync(searchParams, setSearchParams);

  const [discrepancyLimit, setDiscrepancyLimit] = useState(EVIDENCE_BATCH_SIZE);
  const [sourceLimit, setSourceLimit] = useState(EVIDENCE_BATCH_SIZE);
  const [ledgerLimit, setLedgerLimit] = useState(EVIDENCE_BATCH_SIZE);
  const [unverifiedLimit, setUnverifiedLimit] = useState(25);
  const [mediaLimit, setMediaLimit] = useState(36);
  const [mediaChecklist, setMediaChecklist] = useState<MediaChecklistItem[]>([]);
  const mediaChecklistLoadedRef = useRef(false);
  const uncitedHeadingRef = useRef<HTMLHeadingElement | null>(null);
  const evidenceTabsRef = useRef<HTMLDivElement | null>(null);

  const deferredSourceQuery = useDeferredValue(sourceQuery);
  const deferredUncitedQuery = useDeferredValue(uncitedQuery);
  const deferredMediaQuery = useDeferredValue(mediaQuery);
  const deferredLedgerQuery = useDeferredValue(ledgerQuery);

  const selectTab = useCallback(
    (nextTab: EvidenceTab): void => {
      updateEvidenceSearchParams({ tab: nextTab });
    },
    [updateEvidenceSearchParams]
  );

  const handleSourceQueryChange = useCallback(
    (value: string): void => {
      setSourceLimit(EVIDENCE_BATCH_SIZE);
      scheduleQueryDraftChange('source', value);
    },
    [scheduleQueryDraftChange]
  );

  const handleUncitedQueryChange = useCallback(
    (value: string): void => {
      setUnverifiedLimit(25);
      scheduleQueryDraftChange('uncited', value);
    },
    [scheduleQueryDraftChange]
  );

  const handleMediaQueryChange = useCallback(
    (value: string): void => {
      setMediaLimit(36);
      scheduleQueryDraftChange('media', value);
    },
    [scheduleQueryDraftChange]
  );

  const handleMediaKindFilterChange = useCallback(
    (kind: MediaKindFilter): void => {
      setMediaLimit(36);
      updateEvidenceSearchParams({ kind });
    },
    [updateEvidenceSearchParams]
  );

  const handleClearMediaFilters = useCallback((): void => {
    updateEvidenceSearchParams({ kind: 'all', media: '' });
  }, [updateEvidenceSearchParams]);

  const handleOpenSourceRegistry = useCallback((): void => {
    updateEvidenceSearchParams({ tab: 'citations', uncited: '' });
  }, [updateEvidenceSearchParams]);

  const handleLedgerStatusFilterChange = useCallback(
    (ledgerStatus: ResearchLedgerStatusFilter): void => {
      setLedgerLimit(EVIDENCE_BATCH_SIZE);
      updateEvidenceSearchParams({ ledgerStatus });
    },
    [updateEvidenceSearchParams]
  );

  const handleLedgerQueryChange = useCallback(
    (value: string): void => {
      setLedgerLimit(EVIDENCE_BATCH_SIZE);
      scheduleQueryDraftChange('ledger', value);
    },
    [scheduleQueryDraftChange]
  );

  const handleClearLedgerFilters = useCallback((): void => {
    setLedgerLimit(EVIDENCE_BATCH_SIZE);
    updateEvidenceSearchParams({ ledgerStatus: 'all', ledger: '' });
  }, [updateEvidenceSearchParams]);

  useHorizontalScrollFade(evidenceTabsRef, bundle ? 'evidence-tabs' : '');
  useEvidenceTabAutoScroll(evidenceTabsRef, tab);

  useEffect(() => {
    mediaChecklistLoadedRef.current = false;
  }, [loadMediaChecklist]);

  useEffect(() => {
    if (tab !== 'media' || mediaChecklistLoadedRef.current) {
      return undefined;
    }
    let cancelled = false;
    mediaChecklistLoadedRef.current = true;
    void loadMediaChecklist()
      .then((items) => {
        if (!cancelled) {
          setMediaChecklist(items);
        }
      })
      .catch(() => {
        if (!cancelled) {
          mediaChecklistLoadedRef.current = false;
          setMediaChecklist([]);
        }
      });
    return (): void => {
      cancelled = true;
    };
  }, [loadMediaChecklist, tab]);

  const conflictEvents = useMemo(() => collectConflictEvents(bundle), [bundle]);
  const unverifiedEvents = useMemo(() => collectUnverifiedEvents(bundle), [bundle]);
  const { detailedCitationCount, linkedRecordScanCount, sourceUsageCounts } = useMemo(
    () => computeEvidenceCitationMetrics(bundle),
    [bundle]
  );

  const filteredSources = useMemo(
    () => (tab === 'citations' ? filterAndSortSources(bundle, deferredSourceQuery, sourceUsageCounts) : []),
    [bundle, deferredSourceQuery, sourceUsageCounts, tab]
  );

  const allMedia = useMemo(() => bundle?.media || [], [bundle]);
  const mediaCountsByKind = useMemo(
    () => (tab === 'media' ? countMediaByKind(allMedia) : countMediaByKind([])),
    [allMedia, tab]
  );
  const filteredMedia = useMemo(
    () => (tab === 'media' ? filterMediaItems(allMedia, mediaKindFilter, deferredMediaQuery) : []),
    [allMedia, mediaKindFilter, deferredMediaQuery, tab]
  );
  const missingChecklistItems = useMemo(
    () => mediaChecklist.filter((i) => i.status !== 'digitized'),
    [mediaChecklist]
  );
  const navMedia = useMemo(
    () => (tab === 'media' ? filteredMedia.filter((m) => m.kind !== 'document_scan') : []),
    [filteredMedia, tab]
  );

  const researchLedgerEntries = useMemo(() => collectResearchLedgerEntries(bundle), [bundle]);
  const researchLedgerCounts = useMemo(
    () =>
      tab === 'ledger' ? countResearchLedgerByStatus(researchLedgerEntries) : countResearchLedgerByStatus([]),
    [researchLedgerEntries, tab]
  );
  const filteredResearchLedgerEntries = useMemo(
    () =>
      tab === 'ledger'
        ? filterResearchLedgerEntries(researchLedgerEntries, ledgerStatusFilter, deferredLedgerQuery)
        : [],
    [researchLedgerEntries, ledgerStatusFilter, deferredLedgerQuery, tab]
  );

  const { lightboxItem, lightboxInitialCallout, setLightboxItem, handleChangeLightboxCallout } =
    useEvidenceLightboxState({ searchParams, setSearchParams, bundle, allMedia });

  return {
    tab,
    selectTab,
    uncitedQuery,
    deferredUncitedQuery,
    handleUncitedQueryChange,
    sourceQuery,
    handleSourceQueryChange,
    discrepancyLimit,
    setDiscrepancyLimit,
    sourceLimit,
    setSourceLimit,
    ledgerLimit,
    setLedgerLimit,
    unverifiedLimit,
    setUnverifiedLimit,
    mediaKindFilter,
    handleMediaKindFilterChange,
    mediaQuery,
    handleMediaQueryChange,
    handleClearMediaFilters,
    handleOpenSourceRegistry,
    ledgerStatusFilter,
    handleLedgerStatusFilterChange,
    ledgerQuery,
    handleLedgerQueryChange,
    handleClearLedgerFilters,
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
    researchLedgerEntries,
    researchLedgerCounts,
    filteredResearchLedgerEntries,
  };
}

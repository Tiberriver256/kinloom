import type { ReadingDocument, ReadingPage, ReadingsBundle, SourceReaderRequest } from '@kinloom/core';
import { buildAllSourcesText, buildFullSourceText, buildSourceTextFilename } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { triggerTextDownload } from '../../browser/download.js';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useArchiveUiActions, useArchiveUiState } from '../../context/ArchiveUiContext.js';
import { readerNextPage, readerPrevPage, resolveReaderPageIndex } from '../../lib/sourceReaderNav.js';
import { buildSourceReaderCanonicalPath } from '../../lib/sourceReaderUrl.js';
import { resolveAssetUrl } from '../Atoms.js';
import { buildPlainUrl } from '../share/shareUrlHelpers.js';
import { copyToClipboard } from '../shareHelpers.js';
import { type ReaderViewMode, slugifyFamilyName } from './SourceReaderStage.js';
import {
  buildCitedByLinks,
  type CitedByLinkItem,
  findMatchingPageIndices,
  orderReadingDocs,
} from './sourceReaderHelpers.js';

export interface UseSourceReaderStateResult {
  readonly sourceReader: SourceReaderRequest | null;
  readonly closeSourceReader: () => void;
  readonly readingsLoading: boolean;
  readonly readingsError: string | null;
  readonly activeDocId: string;
  readonly safeIdx: number;
  readonly setPageIdx: React.Dispatch<React.SetStateAction<number>>;
  readonly searchTerm: string;
  readonly setSearchTerm: React.Dispatch<React.SetStateAction<string>>;
  readonly mobileSearchOpen: boolean;
  readonly setMobileSearchOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly effectiveMode: ReaderViewMode;
  readonly setViewMode: React.Dispatch<React.SetStateAction<ReaderViewMode>>;
  readonly hasScan: boolean;
  readonly scanSrc: string;
  readonly pdfSrc: string;
  readonly scanZoomOpen: boolean;
  readonly setScanZoomOpen: React.Dispatch<React.SetStateAction<boolean>>;
  readonly copyFeedback: string;
  readonly copyLinkFeedback: string;
  readonly shareTargetPath: string;
  readonly sharePageTitle: string;
  readonly orderedDocs: ReadingDocument[];
  readonly currentDoc: ReadingDocument | null;
  readonly currentPage: ReadingPage | null;
  readonly matchingPageIndices: number[];
  readonly citedByLinks: CitedByLinkItem[];
  readonly handleSelectDoc: (docId: string) => void;
  readonly handleCopyPageLink: () => Promise<void>;
  readonly handleDownloadFullText: () => void;
  readonly handleCopyFullText: () => Promise<void>;
  readonly handleDownloadAllSources: () => void;
}

function useReaderKeyboardNav(params: {
  readonly enabled: boolean;
  readonly readings: ReadingsBundle | null;
  readonly activeDocId: string;
  readonly setPageIdx: React.Dispatch<React.SetStateAction<number>>;
}): void {
  const { enabled, readings, activeDocId, setPageIdx } = params;
  useEffect(() => {
    if (!enabled) {
      return undefined;
    }
    const onKey = (e: KeyboardEvent): void => {
      const targetEl = e.target instanceof HTMLElement ? e.target : null;
      const tag = targetEl?.tagName;
      if (
        tag === 'INPUT' ||
        tag === 'TEXTAREA' ||
        tag === 'SELECT' ||
        targetEl?.closest('[role="tablist"]')
      ) {
        return;
      }
      if (e.key === 'ArrowRight') {
        setPageIdx((i) => readerNextPage(i, readings?.documents[activeDocId]?.pages.length || 0));
      } else if (e.key === 'ArrowLeft') {
        setPageIdx((i) => readerPrevPage(i));
      }
    };
    window.addEventListener('keydown', onKey);
    return (): void => {
      window.removeEventListener('keydown', onKey);
    };
  }, [enabled, readings, activeDocId, setPageIdx]);
}

function useReaderCopyFeedback(): {
  readonly copyFeedback: string;
  readonly copyFullText: (doc: ReadingDocument | null) => Promise<void>;
} {
  const [copyFeedback, setCopyFeedback] = useState<string>('');
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (copyTimerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(copyTimerRef.current);
        copyTimerRef.current = null;
      }
    };
  }, []);

  const copyFullText = async (doc: ReadingDocument | null): Promise<void> => {
    if (!doc) {
      return;
    }
    try {
      await navigator.clipboard.writeText(buildFullSourceText(doc));
      if (!mountedRef.current) {
        return;
      }
      setCopyFeedback('Copied all pages');
    } catch {
      if (!mountedRef.current) {
        return;
      }
      setCopyFeedback('Copy blocked; use Download Text');
    }
    if (typeof window === 'undefined') {
      return;
    }
    if (copyTimerRef.current !== null) {
      window.clearTimeout(copyTimerRef.current);
    }
    copyTimerRef.current = window.setTimeout(() => {
      copyTimerRef.current = null;
      if (mountedRef.current) {
        setCopyFeedback('');
      }
    }, 2500);
  };

  return { copyFeedback, copyFullText };
}

function useReaderCopyLinkFeedback(): {
  readonly copyLinkFeedback: string;
  readonly copyPageLink: (url: string) => Promise<void>;
} {
  const [copyLinkFeedback, setCopyLinkFeedback] = useState<string>('');
  const timerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      if (timerRef.current !== null && typeof window !== 'undefined') {
        window.clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  const copyPageLink = async (url: string): Promise<void> => {
    const copied = await copyToClipboard(url);
    if (!mountedRef.current) {
      return;
    }
    setCopyLinkFeedback(copied ? 'Link copied' : 'Copy blocked');
    if (typeof window === 'undefined') {
      return;
    }
    if (timerRef.current !== null) {
      window.clearTimeout(timerRef.current);
    }
    timerRef.current = window.setTimeout(() => {
      timerRef.current = null;
      if (mountedRef.current) {
        setCopyLinkFeedback('');
      }
    }, 2500);
  };

  return { copyLinkFeedback, copyPageLink };
}

interface ReaderViewState {
  readonly syncKey: string | null;
  readonly activeDocId: string;
  readonly pageIdx: number;
  readonly searchTerm: string;
  readonly mobileSearchOpen: boolean;
  readonly scanZoomOpen: boolean;
}

function computeIncomingReaderKey(
  sourceReader: SourceReaderRequest | null,
  hasReadings: boolean
): string | null {
  if (!sourceReader) {
    return null;
  }
  return `${sourceReader.sourceId}|${sourceReader.page ?? ''}|${sourceReader.eventId ?? ''}|${sourceReader.highlightQuery?.trim() ?? ''}|${hasReadings ? '1' : '0'}`;
}

function resolveReaderStateFromRequest(
  sourceReader: SourceReaderRequest | null,
  readings: ReadingsBundle | null,
  featuredDocumentId: string | null | undefined,
  orderedDocs: readonly ReadingDocument[],
  syncKey: string | null
): ReaderViewState {
  if (!sourceReader) {
    return {
      syncKey: null,
      activeDocId: '',
      pageIdx: 0,
      searchTerm: '',
      mobileSearchOpen: false,
      scanZoomOpen: false,
    };
  }
  const requestedDocId = sourceReader.sourceId || featuredDocumentId || orderedDocs[0]?.source_id || '';
  const initialQuery = sourceReader.highlightQuery || '';
  const mobileSearchOpen = initialQuery.trim().length > 0;
  if (!readings) {
    return {
      syncKey,
      activeDocId: requestedDocId,
      pageIdx: 0,
      searchTerm: initialQuery,
      mobileSearchOpen,
      scanZoomOpen: false,
    };
  }
  const doc = readings.documents[requestedDocId] || orderedDocs[0];
  if (!doc) {
    return {
      syncKey,
      activeDocId: requestedDocId,
      pageIdx: 0,
      searchTerm: initialQuery,
      mobileSearchOpen,
      scanZoomOpen: false,
    };
  }
  const mappedPage =
    sourceReader.page ??
    (sourceReader.eventId ? readings.event_page_map[sourceReader.eventId]?.[doc.source_id] : undefined);
  return {
    syncKey,
    activeDocId: doc.source_id,
    pageIdx: resolveReaderPageIndex(doc.pages, mappedPage),
    searchTerm: initialQuery,
    mobileSearchOpen,
    scanZoomOpen: false,
  };
}

function reconcileReaderViewState(params: {
  readonly incomingKey: string | null;
  readonly readerState: ReaderViewState;
  readonly pushedKeys: Set<string>;
  readonly sourceReader: SourceReaderRequest | null;
  readonly readings: ReadingsBundle | null;
  readonly featuredDocumentId: string | null | undefined;
  readonly orderedDocs: readonly ReadingDocument[];
}): ReaderViewState {
  const { incomingKey, readerState, pushedKeys, sourceReader, readings, featuredDocumentId, orderedDocs } =
    params;
  if (incomingKey === null) {
    pushedKeys.clear();
    return resolveReaderStateFromRequest(null, readings, featuredDocumentId, orderedDocs, null);
  }
  if (pushedKeys.has(incomingKey)) {
    pushedKeys.delete(incomingKey);
    return { ...readerState, syncKey: incomingKey };
  }
  return resolveReaderStateFromRequest(sourceReader, readings, featuredDocumentId, orderedDocs, incomingKey);
}

function deriveReaderShareMeta(
  currentDoc: ReadingDocument | null,
  currentPage: ReadingPage | null,
  trimmedQuery: string
): { readonly shareTargetPath: string; readonly sharePageTitle: string } {
  if (!currentDoc) {
    return { shareTargetPath: '/evidence', sharePageTitle: 'Source Reader' };
  }
  const shareTargetPath = buildSourceReaderCanonicalPath({
    sourceId: currentDoc.source_id,
    page: currentPage?.page,
    highlightQuery: trimmedQuery || undefined,
  });
  const sharePageTitle = currentPage?.label ? `${currentDoc.title} — ${currentPage.label}` : currentDoc.title;
  return { shareTargetPath, sharePageTitle };
}

function useSyncSourceReaderRequest(params: {
  readonly sourceReader: SourceReaderRequest | null;
  readonly activeDocId: string;
  readonly currentDoc: ReadingDocument | null;
  readonly currentPage: ReadingPage | null;
  readonly trimmedQuery: string;
  readonly pushedKeysRef: React.RefObject<Set<string>>;
  readonly updateSourceReader: (request: SourceReaderRequest) => void;
}): void {
  const {
    sourceReader,
    activeDocId,
    currentDoc,
    currentPage,
    trimmedQuery,
    pushedKeysRef,
    updateSourceReader,
  } = params;
  useEffect(() => {
    if (!sourceReader || !currentDoc || !currentPage || !activeDocId) {
      return undefined;
    }
    if (currentDoc.source_id !== activeDocId) {
      return undefined;
    }
    const nextHighlight = trimmedQuery || undefined;
    const docOrPageChanged =
      sourceReader.sourceId !== currentDoc.source_id || sourceReader.page !== currentPage.page;
    const highlightChanged = (sourceReader.highlightQuery?.trim() ?? '') !== (nextHighlight ?? '');
    if (!docOrPageChanged && !highlightChanged) {
      return undefined;
    }
    const pushUpdate = (): void => {
      const nextRequest: SourceReaderRequest = {
        sourceId: currentDoc.source_id,
        page: currentPage.page,
        ...(nextHighlight !== undefined ? { highlightQuery: nextHighlight } : {}),
      };
      const pushedKey = computeIncomingReaderKey(nextRequest, true);
      if (pushedKey !== null) {
        pushedKeysRef.current.add(pushedKey);
      }
      updateSourceReader(nextRequest);
    };
    if (docOrPageChanged || typeof window === 'undefined') {
      pushUpdate();
      return undefined;
    }
    const timer = window.setTimeout(pushUpdate, 160);
    return (): void => {
      window.clearTimeout(timer);
    };
  }, [sourceReader, activeDocId, currentDoc, currentPage, trimmedQuery, pushedKeysRef, updateSourceReader]);
}

export function useSourceReaderState(): UseSourceReaderStateResult {
  const {
    bundle,
    peopleById,
    readings,
    readingsLoading,
    readingsError,
    siteConfig,
    featuredDocumentId,
    baseUrl,
  } = useArchiveData();
  const { sourceReader } = useArchiveUiState();
  const { updateSourceReader, closeSourceReader } = useArchiveUiActions();

  const orderedDocs = useMemo(
    () => orderReadingDocs(readings, featuredDocumentId),
    [readings, featuredDocumentId]
  );

  const incomingKey = computeIncomingReaderKey(sourceReader, Boolean(readings));
  const [readerState, setReaderState] = useState<ReaderViewState>(() =>
    resolveReaderStateFromRequest(sourceReader, readings, featuredDocumentId, orderedDocs, incomingKey)
  );
  const [viewMode, setViewMode] = useState<ReaderViewMode>('text');
  const { copyFeedback, copyFullText } = useReaderCopyFeedback();
  const { copyLinkFeedback, copyPageLink } = useReaderCopyLinkFeedback();
  const pushedKeysRef = useRef<Set<string>>(new Set());

  // Reconcile external SourceReaderRequest changes (or async readings arrival) during render
  // without a multi-setter useEffect cascade.
  let effectiveState = readerState;
  if (incomingKey !== readerState.syncKey) {
    effectiveState = reconcileReaderViewState({
      incomingKey,
      readerState,
      pushedKeys: pushedKeysRef.current,
      sourceReader,
      readings,
      featuredDocumentId,
      orderedDocs,
    });
    setReaderState(effectiveState);
  }

  const { activeDocId, pageIdx, searchTerm, mobileSearchOpen, scanZoomOpen } = effectiveState;

  const setPageIdx: React.Dispatch<React.SetStateAction<number>> = useCallback((action) => {
    setReaderState((prev) => {
      const next = typeof action === 'function' ? action(prev.pageIdx) : action;
      return next === prev.pageIdx ? prev : { ...prev, pageIdx: next };
    });
  }, []);

  const setSearchTerm: React.Dispatch<React.SetStateAction<string>> = useCallback((action) => {
    setReaderState((prev) => {
      const next = typeof action === 'function' ? action(prev.searchTerm) : action;
      return next === prev.searchTerm ? prev : { ...prev, searchTerm: next };
    });
  }, []);

  const setMobileSearchOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback((action) => {
    setReaderState((prev) => {
      const next = typeof action === 'function' ? action(prev.mobileSearchOpen) : action;
      return next === prev.mobileSearchOpen ? prev : { ...prev, mobileSearchOpen: next };
    });
  }, []);

  const setScanZoomOpen: React.Dispatch<React.SetStateAction<boolean>> = useCallback((action) => {
    setReaderState((prev) => {
      const next = typeof action === 'function' ? action(prev.scanZoomOpen) : action;
      return next === prev.scanZoomOpen ? prev : { ...prev, scanZoomOpen: next };
    });
  }, []);

  useReaderKeyboardNav({
    enabled: Boolean(sourceReader) && !scanZoomOpen,
    readings,
    activeDocId,
    setPageIdx,
  });

  const currentDoc = useMemo(() => {
    if (!readings) {
      return null;
    }
    return (activeDocId ? readings.documents[activeDocId] : orderedDocs[0]) ?? null;
  }, [readings, activeDocId, orderedDocs]);

  const matchingPageIndices = useMemo(
    () => findMatchingPageIndices(currentDoc, searchTerm),
    [currentDoc, searchTerm]
  );

  const safeIdx = currentDoc ? Math.max(0, Math.min(pageIdx, Math.max(0, currentDoc.pages.length - 1))) : 0;
  const currentPage = currentDoc?.pages[safeIdx] || null;
  const hasScan = Boolean(currentPage?.image_url);
  const effectiveMode: ReaderViewMode = hasScan ? viewMode : 'text';
  const scanSrc = currentPage?.image_url ? resolveAssetUrl(currentPage.image_url, baseUrl) : '';
  const pdfSrc = currentDoc?.pdf_url ? resolveAssetUrl(currentDoc.pdf_url, baseUrl) : '';

  const trimmedQuery = searchTerm.trim();
  const { shareTargetPath, sharePageTitle } = deriveReaderShareMeta(currentDoc, currentPage, trimmedQuery);

  useSyncSourceReaderRequest({
    sourceReader,
    activeDocId,
    currentDoc,
    currentPage,
    trimmedQuery,
    pushedKeysRef,
    updateSourceReader,
  });

  const citedByLinks = useMemo(
    () => buildCitedByLinks({ readings, bundle, peopleById, currentDoc, currentPage }),
    [readings, bundle, peopleById, currentDoc, currentPage]
  );

  const handleSelectDoc = useCallback((docId: string): void => {
    setReaderState((prev) => ({
      ...prev,
      activeDocId: docId,
      pageIdx: 0,
      searchTerm: '',
    }));
  }, []);

  const handleCopyPageLink = async (): Promise<void> => {
    if (!currentDoc) {
      return;
    }
    const absoluteUrl = buildPlainUrl(shareTargetPath, baseUrl);
    await copyPageLink(absoluteUrl);
  };

  const handleDownloadFullText = (): void => {
    if (currentDoc) {
      triggerTextDownload(buildSourceTextFilename(currentDoc), buildFullSourceText(currentDoc));
    }
  };

  const handleCopyFullText = async (): Promise<void> => {
    await copyFullText(currentDoc);
  };

  const handleDownloadAllSources = (): void => {
    if (orderedDocs.length === 0) {
      return;
    }
    const prefix = slugifyFamilyName(siteConfig.site.familyName);
    triggerTextDownload(`${prefix}-all-archival-sources.txt`, buildAllSourcesText(orderedDocs));
  };

  return {
    sourceReader,
    closeSourceReader,
    readingsLoading,
    readingsError,
    activeDocId,
    safeIdx,
    setPageIdx,
    searchTerm,
    setSearchTerm,
    mobileSearchOpen,
    setMobileSearchOpen,
    effectiveMode,
    setViewMode,
    hasScan,
    scanSrc,
    pdfSrc,
    scanZoomOpen,
    setScanZoomOpen,
    copyFeedback,
    copyLinkFeedback,
    shareTargetPath,
    sharePageTitle,
    orderedDocs,
    currentDoc,
    currentPage,
    matchingPageIndices,
    citedByLinks,
    handleSelectDoc,
    handleCopyPageLink,
    handleDownloadFullText,
    handleCopyFullText,
    handleDownloadAllSources,
  };
}

import {
  buildTextQuoteAnchor,
  type CreateDiscussionThreadInput,
  createNormalizedTextIndex,
  type DiscussionAnchor,
  type DiscussionEntityType,
  type DiscussionThread,
  type DiscussionThreadKind,
  type HighlightSpanInput,
  type MediaRegionAnchorResolution,
  type NormalizedRect,
  type NormalizedTextIndex,
  reanchorTextQuote,
  resolveMediaRegionAnchor,
  type TextQuoteAnchorResolution,
} from '@kinloom/core';
import type React from 'react';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { cx } from '../../lib/cx.js';
import {
  buildDiscussionUrlSearch,
  type DiscussionPermissions,
  type DiscussionSummaryCounts,
  parseDiscussionUrlParams,
  resolveDiscussionPermissions,
  summarizeDiscussionCounts,
} from '../../lib/discussionModel.js';
import styles from './Discussions.module.css';

export interface DiscussionDraftAnchor {
  readonly anchor: DiscussionAnchor;
  readonly threadKind: DiscussionThreadKind;
  readonly label?: string | undefined;
}

export interface ResolvedDiscussionThread {
  readonly thread: DiscussionThread;
  readonly textResolution: TextQuoteAnchorResolution | null;
  readonly mediaResolution: MediaRegionAnchorResolution | null;
  readonly isOutdated: boolean;
  readonly targetRevisionId: number;
}

export interface AnnotatedFieldContextValue {
  readonly field: string;
  readonly spans: readonly HighlightSpanInput[];
  readonly activeThreadId: string | null;
  readonly onSelectThread: (threadId: string) => void;
  readonly onHoverThread: (threadId: string | null) => void;
}

export const AnnotatedFieldContext = createContext<AnnotatedFieldContextValue | null>(null);

export function useOptionalAnnotatedField(): AnnotatedFieldContextValue | null {
  return useContext(AnnotatedFieldContext);
}

export const DiscussionHoverContext = createContext<string | null>(null);

export function useHoveredThreadId(): string | null {
  return useContext(DiscussionHoverContext);
}

export interface DiscussionModeContextValue {
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly currentRevisionId: number;
  readonly permissions: DiscussionPermissions;
  readonly isAvailable: boolean;
  readonly isDiscussionMode: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly threads: readonly DiscussionThread[];
  readonly resolvedThreads: readonly ResolvedDiscussionThread[];
  readonly counts: DiscussionSummaryCounts;
  readonly activeThreadId: string | null;
  readonly mobileSheetThreadId: string | null;
  readonly draftAnchor: DiscussionDraftAnchor | null;
  readonly statusMessage: string;
  readonly toggleDiscussionMode: () => void;
  readonly setDiscussionMode: (enabled: boolean) => void;
  readonly selectThread: (threadId: string | null, options?: { readonly openMobileSheet?: boolean }) => void;
  readonly closeMobileSheet: () => void;
  readonly setHoveredThreadId: (threadId: string | null) => void;
  readonly registerFieldText: (field: string, text: string) => void;
  readonly unregisterFieldText: (field: string) => void;
  readonly getFieldText: (field: string) => string | undefined;
  readonly getSpansForField: (field: string) => readonly HighlightSpanInput[];
  readonly openDraftForAnchor: (draft: DiscussionDraftAnchor) => void;
  readonly openSectionDraft: (field: string, sectionLabel: string, kind: DiscussionThreadKind) => void;
  readonly openMediaRegionDraft: (
    mediaId: string,
    region: NormalizedRect,
    kind?: DiscussionThreadKind
  ) => void;
  readonly clearDraft: () => void;
  readonly canOpenMediaRegion: boolean;
  readonly openMediaRegion: (mediaId: string, threadId: string) => void;
  readonly submitNewThread: (input: CreateDiscussionThreadInput) => Promise<DiscussionThread>;
  readonly submitReply: (threadId: string, bodyMd: string) => Promise<void>;
  readonly removeComment: (commentId: string) => Promise<void>;
  readonly refreshThreads: () => Promise<void>;
  readonly announce: (message: string) => void;
}

const DiscussionModeContext = createContext<DiscussionModeContextValue | null>(null);

export interface DiscussionModeProviderProps {
  readonly entityType: DiscussionEntityType;
  readonly entityId: string;
  readonly fallbackRevisionId?: number | undefined;
  readonly onOpenMediaRegion?: ((mediaId: string) => void) | undefined;
  readonly children: React.ReactNode;
}

function resolveEffectiveAnchorField(thread: DiscussionThread): string | null {
  if (thread.anchor.kind !== 'text_quote') {
    return null;
  }
  const rawField = thread.anchor.field;
  if (thread.entity_type === 'narrative') {
    if (rawField === 'body_md') {
      return `narrative.${thread.entity_id}`;
    }
    if (rawField === 'title' || rawField === 'summary') {
      return `narrative.${thread.entity_id}.${rawField}`;
    }
  }
  return rawField;
}

function getAnchorRevisionKey(thread: DiscussionThread): string | null {
  const anchor = thread.anchor;
  if (anchor.kind === 'text_quote') {
    const field = resolveEffectiveAnchorField(thread) ?? anchor.field;
    if (field.startsWith('narrative.')) {
      const parts = field.split('.');
      return parts.length >= 2 ? `narrative.${parts[1]}` : field;
    }
    if (field.startsWith('timeline.')) {
      return field;
    }
    if (thread.entity_type === 'narrative') {
      return `narrative.${thread.entity_id}`;
    }
    return null;
  }
  if (anchor.kind === 'media_region') {
    return `media.${anchor.media_id}`;
  }
  if (thread.entity_type === 'narrative') {
    return `narrative.${thread.entity_id}`;
  }
  return null;
}

const EMPTY_THREADS: readonly DiscussionThread[] = [];
const EMPTY_ENTITY_REVISIONS: Readonly<Record<string, number>> = {};
const EMPTY_RESOLVED_THREADS: readonly ResolvedDiscussionThread[] = [];
const EMPTY_SPANS_BY_FIELD: ReadonlyMap<string, readonly HighlightSpanInput[]> = new Map();
const EMPTY_SPANS: readonly HighlightSpanInput[] = [];
const EMPTY_FIELD_TEXT_MAP: ReadonlyMap<string, string> = new Map();
const EMPTY_FIELD_SET: ReadonlySet<string> = new Set();

function collectReferencedTextFields(threads: readonly DiscussionThread[]): ReadonlySet<string> {
  if (threads.length === 0) {
    return EMPTY_FIELD_SET;
  }
  const fields = new Set<string>();
  for (const thread of threads) {
    const field = resolveEffectiveAnchorField(thread);
    if (field !== null) {
      fields.add(field);
    }
  }
  return fields.size === 0 ? EMPTY_FIELD_SET : fields;
}

function hasReferencedFieldDelta(
  live: ReadonlyMap<string, string>,
  committed: ReadonlyMap<string, string>,
  referenced: ReadonlySet<string>
): boolean {
  for (const field of referenced) {
    if (live.get(field) !== committed.get(field)) {
      return true;
    }
  }
  return false;
}

function resolveThreadsForEntity(
  threads: readonly DiscussionThread[],
  fieldTextMap: ReadonlyMap<string, string>,
  currentRevisionId: number,
  entityRevisions: Readonly<Record<string, number>>
): readonly ResolvedDiscussionThread[] {
  if (threads.length === 0) {
    return EMPTY_RESOLVED_THREADS;
  }
  const normalizedIndexByField = new Map<string, NormalizedTextIndex>();
  const getNormalizedIndex = (field: string, canonical: string): NormalizedTextIndex => {
    let index = normalizedIndexByField.get(field);
    if (!index) {
      index = createNormalizedTextIndex(canonical);
      normalizedIndexByField.set(field, index);
    }
    return index;
  };

  return threads.map((thread) => {
    const revKey = getAnchorRevisionKey(thread);
    const targetRevisionId = (revKey ? entityRevisions[revKey] : undefined) ?? currentRevisionId;
    if (thread.anchor.kind === 'text_quote') {
      const effectiveField = resolveEffectiveAnchorField(thread) ?? thread.anchor.field;
      const canonical = fieldTextMap.get(effectiveField);
      if (canonical === undefined) {
        const fallbackRes: TextQuoteAnchorResolution = {
          status: 'outdated',
          originRevisionId: thread.anchor.revision_id,
          exact: thread.anchor.exact,
          prefix: thread.anchor.prefix,
          suffix: thread.anchor.suffix,
        };
        return {
          thread,
          textResolution: fallbackRes,
          mediaResolution: null,
          isOutdated: true,
          targetRevisionId,
        };
      }
      const res = reanchorTextQuote(canonical, thread.anchor, targetRevisionId, () =>
        getNormalizedIndex(effectiveField, canonical)
      );
      return {
        thread,
        textResolution: res,
        mediaResolution: null,
        isOutdated: res.status === 'outdated',
        targetRevisionId,
      };
    }
    if (thread.anchor.kind === 'media_region') {
      const res = resolveMediaRegionAnchor(thread.anchor, { currentRevisionId: targetRevisionId });
      return {
        thread,
        textResolution: null,
        mediaResolution: res,
        isOutdated: res.status === 'outdated',
        targetRevisionId,
      };
    }
    return {
      thread,
      textResolution: null,
      mediaResolution: null,
      isOutdated: false,
      targetRevisionId,
    };
  });
}

function groupHighlightSpansByField(
  resolvedThreads: readonly ResolvedDiscussionThread[]
): ReadonlyMap<string, readonly HighlightSpanInput[]> {
  if (resolvedThreads.length === 0) {
    return EMPTY_SPANS_BY_FIELD;
  }
  const grouped = new Map<string, HighlightSpanInput[]>();
  for (const item of resolvedThreads) {
    if (item.thread.anchor.kind !== 'text_quote' || item.textResolution?.status !== 'anchored') {
      continue;
    }
    const field = resolveEffectiveAnchorField(item.thread) ?? item.thread.anchor.field;
    const list = grouped.get(field) ?? [];
    list.push({
      threadId: item.thread.thread_id,
      start: item.textResolution.start,
      end: item.textResolution.end,
      threadKind: item.thread.thread_kind,
      status: item.thread.status,
    });
    grouped.set(field, list);
  }
  return grouped;
}

interface DiscussionModeControllerResult {
  readonly value: DiscussionModeContextValue;
  readonly hoveredThreadId: string | null;
}

function useDiscussionModeController(
  entityType: DiscussionEntityType,
  entityId: string,
  fallbackRevisionId: number,
  onOpenMediaRegion?: (mediaId: string) => void
): DiscussionModeControllerResult {
  const archiveData = useOptionalArchiveData();
  const { client, isAvailable, refreshOpenResearchCount } = useDiscussionsClient();
  const location = useLocation();
  const navigate = useNavigate();

  const permissions = useMemo(
    () => resolveDiscussionPermissions(archiveData?.session, isAvailable),
    [archiveData?.session, isAvailable]
  );

  const urlState = useMemo(() => parseDiscussionUrlParams(location.search), [location.search]);

  const entityKey = `${entityType}:${entityId}`;
  const [trackedEntityKey, setTrackedEntityKey] = useState<string>(entityKey);
  const [isDiscussionMode, setIsDiscussionModeState] = useState<boolean>(
    () => isAvailable && urlState.isDiscussionMode
  );
  const [activeThreadId, setActiveThreadIdState] = useState<string | null>(() => urlState.threadId);
  const [mobileSheetThreadId, setMobileSheetThreadId] = useState<string | null>(null);
  const [hoveredThreadId, setHoveredThreadId] = useState<string | null>(null);
  const [draftAnchor, setDraftAnchor] = useState<DiscussionDraftAnchor | null>(null);
  const [threads, setThreads] = useState<readonly DiscussionThread[]>(EMPTY_THREADS);
  const [currentRevisionId, setCurrentRevisionId] = useState<number>(() => Math.max(1, fallbackRevisionId));
  const [entityRevisions, setEntityRevisions] =
    useState<Readonly<Record<string, number>>>(EMPTY_ENTITY_REVISIONS);
  const [loading, setLoading] = useState<boolean>(() => isAvailable);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string>('');

  if (trackedEntityKey !== entityKey) {
    setTrackedEntityKey(entityKey);
    if (draftAnchor !== null) {
      setDraftAnchor(null);
    }
    if (mobileSheetThreadId !== null) {
      setMobileSheetThreadId(null);
    }
    if (hoveredThreadId !== null) {
      setHoveredThreadId(null);
    }
    if (threads.length > 0) {
      setThreads(EMPTY_THREADS);
    }
    if (entityRevisions !== EMPTY_ENTITY_REVISIONS) {
      setEntityRevisions(EMPTY_ENTITY_REVISIONS);
    }
    const nextFallbackRev = Math.max(1, fallbackRevisionId);
    if (currentRevisionId !== nextFallbackRev) {
      setCurrentRevisionId(nextFallbackRev);
    }
    if (loading !== isAvailable) {
      setLoading(isAvailable);
    }
    if (error !== null) {
      setError(null);
    }
  }

  const [fieldTextMap, setFieldTextMap] = useState<ReadonlyMap<string, string>>(EMPTY_FIELD_TEXT_MAP);
  const fieldTextRef = useRef<Map<string, string>>(new Map());
  const committedFieldTextRef = useRef<ReadonlyMap<string, string>>(EMPTY_FIELD_TEXT_MAP);
  const referencedTextFieldsRef = useRef<ReadonlySet<string>>(EMPTY_FIELD_SET);
  const fieldTextFlushScheduledRef = useRef<boolean>(false);
  const isMountedRef = useRef<boolean>(true);
  const isDiscussionModeRef = useRef<boolean>(isDiscussionMode);
  const loadSeqRef = useRef(0);
  const lastAutoOpenedThreadIdRef = useRef<string | null>(null);
  const onOpenMediaRegionRef = useRef(onOpenMediaRegion);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    onOpenMediaRegionRef.current = onOpenMediaRegion;
  }, [onOpenMediaRegion]);

  useEffect(() => {
    referencedTextFieldsRef.current = collectReferencedTextFields(threads);
  }, [threads]);

  const flushFieldTextSnapshot = useCallback((referenced: ReadonlySet<string>): void => {
    if (!isDiscussionModeRef.current) {
      return;
    }
    if (!hasReferencedFieldDelta(fieldTextRef.current, committedFieldTextRef.current, referenced)) {
      return;
    }
    const snapshot = new Map(fieldTextRef.current);
    committedFieldTextRef.current = snapshot;
    setFieldTextMap(snapshot);
  }, []);

  const scheduleFieldTextFlush = useCallback((): void => {
    if (fieldTextFlushScheduledRef.current) {
      return;
    }
    fieldTextFlushScheduledRef.current = true;
    queueMicrotask(() => {
      fieldTextFlushScheduledRef.current = false;
      if (!isMountedRef.current) {
        return;
      }
      flushFieldTextSnapshot(referencedTextFieldsRef.current);
    });
  }, [flushFieldTextSnapshot]);

  const activateDiscussionMode = useCallback(() => {
    if (isDiscussionModeRef.current) {
      return;
    }
    isDiscussionModeRef.current = true;
    flushFieldTextSnapshot(referencedTextFieldsRef.current);
    setIsDiscussionModeState(true);
  }, [flushFieldTextSnapshot]);

  const deactivateDiscussionMode = useCallback(() => {
    if (!isDiscussionModeRef.current) {
      return;
    }
    isDiscussionModeRef.current = false;
    setIsDiscussionModeState(false);
  }, []);

  // Sync URL query params into state when navigating to deep links (?discussion=1&thread=...)
  useEffect(() => {
    if (!isAvailable) {
      deactivateDiscussionMode();
      return;
    }
    if (urlState.isDiscussionMode) {
      activateDiscussionMode();
    }
    if (urlState.threadId !== null) {
      setActiveThreadIdState(urlState.threadId);
    }
  }, [
    activateDiscussionMode,
    deactivateDiscussionMode,
    isAvailable,
    urlState.isDiscussionMode,
    urlState.threadId,
  ]);

  // Auto-open the anchored photo once when landing on a media_region deep link
  useEffect(() => {
    if (!isAvailable || !isDiscussionMode || activeThreadId === null) {
      lastAutoOpenedThreadIdRef.current = null;
      return;
    }
    if (lastAutoOpenedThreadIdRef.current === activeThreadId) {
      return;
    }
    const activeThread = threads.find((t) => t.thread_id === activeThreadId);
    if (!activeThread) {
      return;
    }
    if (activeThread.anchor.kind !== 'media_region') {
      lastAutoOpenedThreadIdRef.current = null;
      return;
    }
    const openHandler = onOpenMediaRegionRef.current;
    if (!openHandler) {
      return;
    }
    lastAutoOpenedThreadIdRef.current = activeThreadId;
    setMobileSheetThreadId(null);
    openHandler(activeThread.anchor.media_id);
  }, [activeThreadId, isAvailable, isDiscussionMode, threads]);

  const syncUrl = useCallback(
    (nextMode: boolean, nextThreadId: string | null) => {
      const nextSearch = buildDiscussionUrlSearch(location.search, {
        isDiscussionMode: nextMode,
        threadId: nextThreadId,
      });
      if (nextSearch !== location.search) {
        void navigate(
          {
            pathname: location.pathname,
            search: nextSearch,
            hash: location.hash,
          },
          { replace: true, preventScrollReset: true }
        );
      }
    },
    [location.hash, location.pathname, location.search, navigate]
  );

  const announce = useCallback((message: string) => {
    setStatusMessage((prev) => (prev === message ? `${message}\u00A0` : message));
  }, []);

  const refreshThreads = useCallback(async (): Promise<void> => {
    if (!isAvailable) {
      referencedTextFieldsRef.current = EMPTY_FIELD_SET;
      setThreads(EMPTY_THREADS);
      setLoading(false);
      return;
    }
    const reqId = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const result = await client.listDiscussions(entityType, entityId);
      if (reqId !== loadSeqRef.current) {
        return;
      }
      if (!result) {
        referencedTextFieldsRef.current = EMPTY_FIELD_SET;
        setThreads(EMPTY_THREADS);
        setEntityRevisions(EMPTY_ENTITY_REVISIONS);
      } else {
        const nextThreads = result.threads.length === 0 ? EMPTY_THREADS : result.threads;
        const nextReferenced = collectReferencedTextFields(nextThreads);
        referencedTextFieldsRef.current = nextReferenced;
        flushFieldTextSnapshot(nextReferenced);
        const rawRevisions = result.entity_revisions;
        const nextRevisions =
          rawRevisions && Object.keys(rawRevisions).length > 0 ? rawRevisions : EMPTY_ENTITY_REVISIONS;
        setThreads(nextThreads);
        setEntityRevisions(nextRevisions);
        if (result.current_revision_id > 0) {
          setCurrentRevisionId(result.current_revision_id);
        }
      }
    } catch (err) {
      if (reqId === loadSeqRef.current) {
        setError(err instanceof Error ? err.message : 'Unable to load discussions.');
      }
    } finally {
      if (reqId === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [client, entityId, entityType, flushFieldTextSnapshot, isAvailable]);

  useEffect(() => {
    lastAutoOpenedThreadIdRef.current = null;
    referencedTextFieldsRef.current = EMPTY_FIELD_SET;
    void refreshThreads();
  }, [refreshThreads]);

  const setDiscussionMode = useCallback(
    (enabled: boolean) => {
      if (!isAvailable) {
        return;
      }
      if (!enabled) {
        deactivateDiscussionMode();
        setDraftAnchor(null);
        setMobileSheetThreadId(null);
        setHoveredThreadId(null);
        setActiveThreadIdState(null);
        syncUrl(false, null);
        announce('Discussion Mode turned off. Returned to Reading Mode.');
      } else {
        activateDiscussionMode();
        syncUrl(true, activeThreadId);
        announce('Discussion Mode turned on.');
      }
    },
    [activateDiscussionMode, activeThreadId, announce, deactivateDiscussionMode, isAvailable, syncUrl]
  );

  const toggleDiscussionMode = useCallback(() => {
    setDiscussionMode(!isDiscussionMode);
  }, [isDiscussionMode, setDiscussionMode]);

  const selectThread = useCallback(
    (threadId: string | null, options?: { readonly openMobileSheet?: boolean }) => {
      setActiveThreadIdState(threadId);
      if (options?.openMobileSheet && threadId !== null) {
        setDraftAnchor(null);
        setMobileSheetThreadId(threadId);
      } else if (threadId === null) {
        setMobileSheetThreadId(null);
      }
      if (threadId !== null && !isDiscussionMode && isAvailable) {
        activateDiscussionMode();
        syncUrl(true, threadId);
      } else if (isDiscussionMode) {
        syncUrl(true, threadId);
      }
    },
    [activateDiscussionMode, isAvailable, isDiscussionMode, syncUrl]
  );

  const closeMobileSheet = useCallback(() => {
    setDraftAnchor(null);
    setMobileSheetThreadId(null);
  }, []);

  const registerFieldText = useCallback(
    (field: string, text: string) => {
      if (fieldTextRef.current.get(field) === text) {
        return;
      }
      fieldTextRef.current.set(field, text);
      if (isDiscussionModeRef.current && referencedTextFieldsRef.current.has(field)) {
        scheduleFieldTextFlush();
      }
    },
    [scheduleFieldTextFlush]
  );

  const unregisterFieldText = useCallback(
    (field: string) => {
      if (!fieldTextRef.current.has(field)) {
        return;
      }
      fieldTextRef.current.delete(field);
      if (isDiscussionModeRef.current && referencedTextFieldsRef.current.has(field)) {
        scheduleFieldTextFlush();
      }
    },
    [scheduleFieldTextFlush]
  );

  const getFieldText = useCallback((field: string): string | undefined => {
    return fieldTextRef.current.get(field);
  }, []);

  const resolvedThreads = useMemo<readonly ResolvedDiscussionThread[]>(
    () =>
      isDiscussionMode
        ? resolveThreadsForEntity(threads, fieldTextMap, currentRevisionId, entityRevisions)
        : EMPTY_RESOLVED_THREADS,
    [isDiscussionMode, threads, fieldTextMap, currentRevisionId, entityRevisions]
  );

  const spansByField = useMemo<ReadonlyMap<string, readonly HighlightSpanInput[]>>(
    () => (isDiscussionMode ? groupHighlightSpansByField(resolvedThreads) : EMPTY_SPANS_BY_FIELD),
    [isDiscussionMode, resolvedThreads]
  );

  const getSpansForField = useCallback(
    (field: string): readonly HighlightSpanInput[] => spansByField.get(field) ?? EMPTY_SPANS,
    [spansByField]
  );

  const openDraftForAnchor = useCallback(
    (draft: DiscussionDraftAnchor) => {
      if (!permissions.canContribute) {
        return;
      }
      if (!isDiscussionMode) {
        activateDiscussionMode();
        syncUrl(true, activeThreadId);
      }
      setDraftAnchor(draft);
      announce(
        draft.threadKind === 'research_request'
          ? 'Drafting a new research request.'
          : 'Drafting a new family comment.'
      );
    },
    [activateDiscussionMode, activeThreadId, announce, isDiscussionMode, permissions.canContribute, syncUrl]
  );

  const openSectionDraft = useCallback(
    (field: string, sectionLabel: string, kind: DiscussionThreadKind) => {
      if (!permissions.canContribute) {
        return;
      }
      const fullText = fieldTextRef.current.get(field) ?? '';
      const trimmedEnd = Math.min(fullText.length, 160);
      const anchor =
        trimmedEnd > 0
          ? buildTextQuoteAnchor({
              field,
              fullText,
              startOffset: 0,
              endOffset: trimmedEnd,
              revisionId: currentRevisionId,
            })
          : null;
      openDraftForAnchor({
        anchor: anchor ?? { kind: 'whole_entity', revision_id: currentRevisionId },
        threadKind: kind,
        label: sectionLabel,
      });
    },
    [currentRevisionId, openDraftForAnchor, permissions.canContribute]
  );

  const openMediaRegionDraft = useCallback(
    (mediaId: string, region: NormalizedRect, kind: DiscussionThreadKind = 'comment') => {
      if (!permissions.canContribute) {
        return;
      }
      openDraftForAnchor({
        anchor: {
          kind: 'media_region',
          media_id: mediaId,
          x: region.x,
          y: region.y,
          w: region.w,
          h: region.h,
          revision_id: currentRevisionId,
        },
        threadKind: kind,
      });
    },
    [currentRevisionId, openDraftForAnchor, permissions.canContribute]
  );

  const clearDraft = useCallback(() => {
    setDraftAnchor(null);
  }, []);

  const openMediaRegion = useCallback(
    (mediaId: string, threadId: string) => {
      lastAutoOpenedThreadIdRef.current = threadId;
      setDraftAnchor(null);
      setMobileSheetThreadId(null);
      selectThread(threadId);
      onOpenMediaRegionRef.current?.(mediaId);
    },
    [selectThread]
  );

  const canOpenMediaRegion = Boolean(onOpenMediaRegion);

  const submitNewThread = useCallback(
    async (input: CreateDiscussionThreadInput): Promise<DiscussionThread> => {
      setError(null);
      const { thread } = await client.createThread(entityType, entityId, input);
      const effectiveField = resolveEffectiveAnchorField(thread);
      if (effectiveField !== null) {
        const nextReferenced = new Set(referencedTextFieldsRef.current);
        nextReferenced.add(effectiveField);
        referencedTextFieldsRef.current = nextReferenced;
        flushFieldTextSnapshot(nextReferenced);
      }
      setThreads((prev) => [...prev, thread]);
      setCurrentRevisionId((prev) => Math.max(prev, thread.revision_id));
      const revKey = getAnchorRevisionKey(thread);
      if (revKey) {
        setEntityRevisions((prev) => ({
          ...prev,
          [revKey]: Math.max(prev[revKey] ?? 0, thread.revision_id),
        }));
      }
      setDraftAnchor(null);
      setActiveThreadIdState(thread.thread_id);
      setMobileSheetThreadId(thread.thread_id);
      syncUrl(true, thread.thread_id);
      announce(
        thread.thread_kind === 'research_request' ? 'Research request submitted.' : 'Family comment added.'
      );
      if (thread.thread_kind === 'research_request') {
        void refreshOpenResearchCount();
      }
      return thread;
    },
    [announce, client, entityId, entityType, flushFieldTextSnapshot, refreshOpenResearchCount, syncUrl]
  );

  const submitReply = useCallback(
    async (threadId: string, bodyMd: string): Promise<void> => {
      setError(null);
      const { comment } = await client.addReply(threadId, { body_md: bodyMd });
      setThreads((prev) =>
        prev.map((t) => (t.thread_id === threadId ? { ...t, comments: [...t.comments, comment] } : t))
      );
      announce('Reply posted.');
    },
    [announce, client]
  );

  const removeComment = useCallback(
    async (commentId: string): Promise<void> => {
      setError(null);
      const result = await client.deleteComment(commentId);
      setThreads((prev) => {
        if (result.thread_deleted) {
          return prev.filter((t) => !t.comments.some((c) => c.comment_id === commentId));
        }
        return prev.map((t) => ({
          ...t,
          comments: t.comments.filter((c) => c.comment_id !== commentId),
        }));
      });
      announce(result.thread_deleted ? 'Discussion thread deleted.' : 'Comment deleted.');
      void refreshOpenResearchCount();
    },
    [announce, client, refreshOpenResearchCount]
  );

  const counts = useMemo(() => summarizeDiscussionCounts(threads), [threads]);

  const value = useMemo<DiscussionModeContextValue>(
    () => ({
      entityType,
      entityId,
      currentRevisionId,
      permissions,
      isAvailable,
      isDiscussionMode,
      loading,
      error,
      threads,
      resolvedThreads,
      counts,
      activeThreadId,
      mobileSheetThreadId,
      draftAnchor,
      statusMessage,
      toggleDiscussionMode,
      setDiscussionMode,
      selectThread,
      closeMobileSheet,
      setHoveredThreadId,
      registerFieldText,
      unregisterFieldText,
      getFieldText,
      getSpansForField,
      openDraftForAnchor,
      openSectionDraft,
      openMediaRegionDraft,
      clearDraft,
      canOpenMediaRegion,
      openMediaRegion,
      submitNewThread,
      submitReply,
      removeComment,
      refreshThreads,
      announce,
    }),
    [
      entityType,
      entityId,
      currentRevisionId,
      permissions,
      isAvailable,
      isDiscussionMode,
      loading,
      error,
      threads,
      resolvedThreads,
      counts,
      activeThreadId,
      mobileSheetThreadId,
      draftAnchor,
      statusMessage,
      toggleDiscussionMode,
      setDiscussionMode,
      selectThread,
      closeMobileSheet,
      registerFieldText,
      unregisterFieldText,
      getFieldText,
      getSpansForField,
      openDraftForAnchor,
      openSectionDraft,
      openMediaRegionDraft,
      clearDraft,
      canOpenMediaRegion,
      openMediaRegion,
      submitNewThread,
      submitReply,
      removeComment,
      refreshThreads,
      announce,
    ]
  );

  return { value, hoveredThreadId };
}

export const DiscussionModeProvider: React.FC<DiscussionModeProviderProps> = ({
  entityType,
  entityId,
  fallbackRevisionId = 1,
  onOpenMediaRegion,
  children,
}) => {
  const { value, hoveredThreadId } = useDiscussionModeController(
    entityType,
    entityId,
    fallbackRevisionId,
    onOpenMediaRegion
  );

  return (
    <DiscussionModeContext.Provider value={value}>
      <DiscussionHoverContext.Provider value={hoveredThreadId}>
        {children}
        {value.isAvailable && (
          <span className={cx(styles, 'visually-hidden')} aria-live="polite" aria-atomic="true">
            {value.statusMessage}
          </span>
        )}
      </DiscussionHoverContext.Provider>
    </DiscussionModeContext.Provider>
  );
};

export function useOptionalDiscussionMode(): DiscussionModeContextValue | null {
  return useContext(DiscussionModeContext);
}

export function useDiscussionMode(): DiscussionModeContextValue {
  const ctx = useContext(DiscussionModeContext);
  if (!ctx) {
    throw new Error('useDiscussionMode must be used inside DiscussionModeProvider');
  }
  return ctx;
}

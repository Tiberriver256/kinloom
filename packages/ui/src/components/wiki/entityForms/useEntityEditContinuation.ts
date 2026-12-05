import type { EntityPayload, EntityType } from '@kinloom/core';
import type { ChangeKind } from '@kinloom/core/changesets';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  type ContinuationWindowEntry,
  evaluateContinuationMatch,
  readContinuationWindow,
  readLatestAuthorContinuation,
  recordContinuationSave,
} from './continuationWindow.js';

function resolvePrimaryPersonId(entityType: EntityType, entityId: string, draft: EntityPayload): string {
  if (entityType === 'person') {
    return entityId;
  }
  const rawPersonId = draft['person_id'];
  const linkedPerson = typeof rawPersonId === 'string' ? rawPersonId.trim() : '';
  return linkedPerson || entityId;
}

export interface UseEntityEditContinuationParams {
  readonly authorId: string;
  readonly entityType: EntityType;
  readonly entityId: string;
  readonly initialData: EntityPayload;
  readonly draft: EntityPayload;
  readonly suggestedChangeKind: ChangeKind;
  readonly selectedSourceId: string | null;
  readonly summary: string;
  readonly autoDefaultSummary: string;
  readonly onSaved?: ((revisionId: number, snapshot: EntityPayload) => void) | undefined;
}

export function useEntityEditContinuation({
  authorId,
  entityType,
  entityId,
  initialData,
  draft,
  suggestedChangeKind,
  selectedSourceId,
  summary,
  autoDefaultSummary,
  onSaved,
}: UseEntityEditContinuationParams) {
  const [selectedChangeKind, setSelectedChangeKind] = useState<ChangeKind | null>(null);
  const [continuationMode, setContinuationMode] = useState<'auto' | 'continue' | 'separate'>('auto');
  const [lastSavedChangeKind, setLastSavedChangeKind] = useState<ChangeKind>('fix');

  const initialPrimaryPersonId = resolvePrimaryPersonId(entityType, entityId, initialData);
  const [activeContinuation, setActiveContinuation] = useState<ContinuationWindowEntry | null>(
    () => readContinuationWindow(authorId, initialPrimaryPersonId) ?? readLatestAuthorContinuation(authorId)
  );

  const effectiveChangeKind: ChangeKind = selectedChangeKind ?? suggestedChangeKind;
  const primaryPersonId = resolvePrimaryPersonId(entityType, entityId, draft);

  const saveMetaRef = useRef({
    authorId,
    primaryPersonId,
    effectiveChangeKind,
    selectedSourceId,
    continuationMode,
    activeContinuation,
    summary,
    autoDefaultSummary,
  });

  useEffect(() => {
    saveMetaRef.current = {
      authorId,
      primaryPersonId,
      effectiveChangeKind,
      selectedSourceId,
      continuationMode,
      activeContinuation,
      summary,
      autoDefaultSummary,
    };
  }, [
    authorId,
    primaryPersonId,
    effectiveChangeKind,
    selectedSourceId,
    continuationMode,
    activeContinuation,
    summary,
    autoDefaultSummary,
  ]);

  const handleSavedCallback = useCallback(
    (savedRevisionId: number, savedSnapshot: EntityPayload) => {
      const meta = saveMetaRef.current;
      const match = evaluateContinuationMatch(meta.activeContinuation, {
        primaryPersonId: meta.primaryPersonId,
        changeKind: meta.effectiveChangeKind,
        sourceKey: meta.selectedSourceId,
      });
      const resolvedMode: 'continue' | 'separate' =
        meta.continuationMode === 'separate'
          ? 'separate'
          : meta.continuationMode === 'continue'
            ? 'continue'
            : match.status === 'continue'
              ? 'continue'
              : 'separate';
      const headline = meta.summary.trim() || meta.activeContinuation?.headline || meta.autoDefaultSummary;
      const nextWindow = recordContinuationSave({
        authorId: meta.authorId,
        primaryPersonId: meta.primaryPersonId,
        changeKind: meta.effectiveChangeKind,
        sourceKey: meta.selectedSourceId,
        headline,
        mode: resolvedMode,
        previousWindow: meta.activeContinuation,
      });
      setActiveContinuation(nextWindow);
      setLastSavedChangeKind(meta.effectiveChangeKind);
      setContinuationMode('auto');
      setSelectedChangeKind(null);
      onSaved?.(savedRevisionId, savedSnapshot);
    },
    [onSaved]
  );

  const resolveSubmitFallbackSummary = useCallback((): string => {
    const match = evaluateContinuationMatch(activeContinuation, {
      primaryPersonId,
      changeKind: effectiveChangeKind,
      sourceKey: selectedSourceId,
    });
    const isContinuing =
      activeContinuation !== null &&
      ((match.status === 'continue' && continuationMode !== 'separate') ||
        (match.status === 'auto_split' && continuationMode === 'continue'));
    return isContinuing && activeContinuation ? activeContinuation.headline : autoDefaultSummary;
  }, [
    activeContinuation,
    primaryPersonId,
    effectiveChangeKind,
    selectedSourceId,
    continuationMode,
    autoDefaultSummary,
  ]);

  return {
    activeContinuation,
    continuationMode,
    setContinuationMode,
    effectiveChangeKind,
    setSelectedChangeKind,
    lastSavedChangeKind,
    primaryPersonId,
    handleSavedCallback,
    resolveSubmitFallbackSummary,
  };
}

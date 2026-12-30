import type {
  ArchiveBundle,
  ArchiveDataSource,
  RevisionBatchMeta,
  RevisionId,
  RevisionRecord,
} from '@kinloom/core';
import { asBatchId, asRevisionId, detectDuplicateEventWarnings } from '@kinloom/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { middleTruncateId } from '../../lib/formatTimestamp.js';
import {
  type AuthorFilter,
  buildEntityLinkMap,
  type ChangeKindFilter,
  groupRevisionsByBatch,
  isFeedGroupReviewed,
  type PendingRevertConfirm,
  parseAuthorFilterParam,
  parseChangeKindFilterParam,
  parseDateRangeParam,
  parseHideMaintenanceParam,
  parseUnreviewedParam,
} from './recentChangesViewModel.js';

export interface UseRecentChangesFeedOptions {
  readonly initialRevisions?: readonly RevisionRecord[] | undefined;
  readonly initialBatches?: Readonly<Record<string, RevisionBatchMeta>> | undefined;
  readonly bundle: ArchiveBundle | null;
  readonly dataSource: ArchiveDataSource;
  readonly reloadArchive: () => void;
}

async function revertBatchChunksSequentially(
  revertBatch: NonNullable<ArchiveDataSource['revertBatch']>,
  targetIds: readonly string[],
  index = 0,
  runningTotal = 0
): Promise<number> {
  const chunkId = targetIds[index];
  if (!chunkId) {
    return runningTotal;
  }
  const res = await revertBatch(asBatchId(chunkId), `Batch revert ${chunkId}`);
  return revertBatchChunksSequentially(
    revertBatch,
    targetIds,
    index + 1,
    runningTotal + res.revisions.length
  );
}

export function useRecentChangesFeed({
  initialRevisions,
  initialBatches,
  bundle,
  dataSource,
  reloadArchive,
}: UseRecentChangesFeedOptions) {
  const [searchParams, setSearchParams] = useSearchParams();
  const { authorFilter, onlyUnreviewed, changeKindFilter, hideMaintenance, fromParam, toParam } = useMemo(
    () => ({
      authorFilter: parseAuthorFilterParam(searchParams.get('author')),
      onlyUnreviewed: parseUnreviewedParam(searchParams.get('unreviewed')),
      changeKindFilter: parseChangeKindFilterParam(
        searchParams.get('change_kind') ?? searchParams.get('kind')
      ),
      hideMaintenance: parseHideMaintenanceParam(searchParams.get('hide_chore')),
      fromParam: parseDateRangeParam(searchParams.get('from')),
      toParam: parseDateRangeParam(searchParams.get('to')),
    }),
    [searchParams]
  );
  const [revisions, setRevisions] = useState<readonly RevisionRecord[]>(initialRevisions ?? []);
  const [batchesById, setBatchesById] = useState<Readonly<Record<string, RevisionBatchMeta>>>(
    () => initialBatches ?? {}
  );
  const [nextCursor, setNextCursor] = useState<RevisionId | null>(null);
  const [totalCount, setTotalCount] = useState<number | null>(null);
  const [loading, setLoading] = useState<boolean>(initialRevisions === undefined);
  const [loadingMore, setLoadingMore] = useState<boolean>(false);
  const [error, setError] = useState<string | null>(null);
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [expandedId, setExpandedId] = useState<number | null>(null);
  const [batchExpansionOverrides, setBatchExpansionOverrides] = useState<Readonly<Record<string, boolean>>>(
    {}
  );
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [pendingConfirm, setPendingConfirm] = useState<PendingRevertConfirm | null>(null);

  const applyFilters = useCallback(
    (nextAuthor: AuthorFilter, nextUnreviewed: boolean): void => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          if (nextAuthor === 'all') {
            next.delete('author');
          } else {
            next.set('author', nextAuthor);
          }
          if (nextUnreviewed) {
            next.set('unreviewed', '1');
          } else {
            next.delete('unreviewed');
          }
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const applyChangeKindFilter = useCallback(
    (nextKind: ChangeKindFilter): void => {
      setSearchParams(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.delete('kind');
          if (nextKind === 'all') {
            next.delete('change_kind');
          } else {
            next.set('change_kind', nextKind);
          }
          if (nextKind === 'chore') {
            next.delete('hide_chore');
          }
          return next;
        },
        { replace: true }
      );
    },
    [setSearchParams]
  );

  const toggleHideMaintenance = useCallback((): void => {
    const nextHide = !hideMaintenance;
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        if (nextHide) {
          next.set('hide_chore', '1');
          if (prev.get('change_kind') === 'chore' || prev.get('kind') === 'chore') {
            next.delete('change_kind');
            next.delete('kind');
          }
        } else {
          next.delete('hide_chore');
        }
        return next;
      },
      { replace: true }
    );
  }, [hideMaintenance, setSearchParams]);

  const resetAllFilters = useCallback((): void => {
    setSearchParams(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.delete('author');
        next.delete('unreviewed');
        next.delete('change_kind');
        next.delete('kind');
        next.delete('hide_chore');
        next.delete('from');
        next.delete('to');
        return next;
      },
      { replace: true }
    );
  }, [setSearchParams]);

  const entityLinkByKey = useMemo(() => buildEntityLinkMap(bundle), [bundle]);

  const loadFeed = useCallback(async (): Promise<void> => {
    if (!dataSource.listRevisions) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const res = await dataSource.listRevisions({
        ...(authorFilter !== 'all' ? { author_type: authorFilter } : {}),
        ...(changeKindFilter !== 'all' ? { change_kind: changeKindFilter } : {}),
        ...(fromParam ? { from: fromParam } : {}),
        ...(toParam ? { to: toParam } : {}),
        limit: 100,
      });
      setRevisions(res.items);
      setBatchesById(res.batches ? { ...res.batches } : {});
      setNextCursor(res.next_cursor ?? null);
      const resTotal = 'total' in res && typeof res.total === 'number' ? res.total : null;
      setTotalCount(resTotal);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [dataSource, authorFilter, changeKindFilter, fromParam, toParam]);

  const handleLoadMore = useCallback(async (): Promise<void> => {
    if (!dataSource.listRevisions || nextCursor === null || loadingMore) {
      return;
    }
    setLoadingMore(true);
    setError(null);
    try {
      const res = await dataSource.listRevisions({
        ...(authorFilter !== 'all' ? { author_type: authorFilter } : {}),
        ...(changeKindFilter !== 'all' ? { change_kind: changeKindFilter } : {}),
        ...(fromParam ? { from: fromParam } : {}),
        ...(toParam ? { to: toParam } : {}),
        limit: 100,
        cursor: nextCursor,
      });
      setRevisions((prev) => {
        const seen = new Set(prev.map((item) => item.revision_id));
        const appended = res.items.filter((item) => !seen.has(item.revision_id));
        return [...prev, ...appended];
      });
      if (res.batches) {
        const nextBatches = res.batches;
        setBatchesById((prev) => ({ ...prev, ...nextBatches }));
      }
      setNextCursor(res.next_cursor ?? null);
      if ('total' in res && typeof res.total === 'number') {
        setTotalCount(res.total);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoadingMore(false);
    }
  }, [dataSource, authorFilter, changeKindFilter, fromParam, toParam, nextCursor, loadingMore]);

  useEffect(() => {
    if (initialRevisions !== undefined) {
      return;
    }
    void loadFeed();
  }, [initialRevisions, loadFeed]);

  const filteredRevisions = useMemo(() => {
    if (authorFilter === 'all') {
      return revisions;
    }
    return revisions.filter((r) => r.author_type === authorFilter);
  }, [revisions, authorFilter]);

  const authorGroupedFeed = useMemo(
    () => groupRevisionsByBatch(filteredRevisions, batchesById),
    [filteredRevisions, batchesById]
  );

  const allGroupedFeed = useMemo(
    () =>
      authorGroupedFeed.filter((group) => {
        if (changeKindFilter !== 'all' && group.changeKind !== changeKindFilter) {
          return false;
        }
        if (hideMaintenance && group.changeKind === 'chore') {
          return false;
        }
        return true;
      }),
    [authorGroupedFeed, changeKindFilter, hideMaintenance]
  );

  const unreviewedGroupCount = useMemo(
    () => allGroupedFeed.filter((group) => !isFeedGroupReviewed(group)).length,
    [allGroupedFeed]
  );

  const groupedFeed = useMemo(
    () => (onlyUnreviewed ? allGroupedFeed.filter((group) => !isFeedGroupReviewed(group)) : allGroupedFeed),
    [allGroupedFeed, onlyUnreviewed]
  );

  const duplicateWarningsByGroup = useMemo(
    () => detectDuplicateEventWarnings(allGroupedFeed, bundle),
    [allGroupedFeed, bundle]
  );

  const runMutation = async (key: string, clearConfirm: boolean, fn: () => Promise<void>): Promise<void> => {
    setBusyKey(key);
    if (clearConfirm) {
      setPendingConfirm(null);
    }
    setError(null);
    setStatusMessage(null);
    try {
      await fn();
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusyKey(null);
    }
  };

  const handleRevertRevision = async (rev: RevisionRecord): Promise<void> => {
    const revertRevision = dataSource.revertRevision?.bind(dataSource);
    if (!revertRevision) return;
    await runMutation(`rev:${rev.revision_id}`, true, async () => {
      const res = await revertRevision(asRevisionId(rev.revision_id), `Revert r${rev.revision_id}`);
      setStatusMessage(`Reverted r${rev.revision_id} in r${res.revision.revision_id}.`);
      reloadArchive();
      if (initialRevisions === undefined) {
        await loadFeed();
      }
    });
  };

  const handleRevertBatch = async (batchId: string, chunkBatchIds?: readonly string[]): Promise<void> => {
    const revertBatch = dataSource.revertBatch?.bind(dataSource);
    if (!revertBatch) return;
    const candidateIds = chunkBatchIds && chunkBatchIds.length > 0 ? chunkBatchIds : [batchId];
    const activeIds = candidateIds.filter((id) => batchesById[id]?.reverted_at == null);
    const targetIds = activeIds.length > 0 ? activeIds : [batchId];
    await runMutation(`batch:${batchId}`, true, async () => {
      const totalReverted = await revertBatchChunksSequentially(revertBatch, targetIds);
      setStatusMessage(
        targetIds.length > 1
          ? `Reverted ${targetIds.length} batch chunks across ${totalReverted} revision${totalReverted === 1 ? '' : 's'}.`
          : `Reverted batch ${middleTruncateId(batchId, 28)} across ${totalReverted} revision${totalReverted === 1 ? '' : 's'}.`
      );
      reloadArchive();
      if (initialRevisions === undefined) {
        await loadFeed();
      }
    });
  };

  const handleMarkRevisionReviewed = async (rev: RevisionRecord): Promise<void> => {
    const markRevisionReviewed = dataSource.markRevisionReviewed?.bind(dataSource);
    if (!markRevisionReviewed) return;
    await runMutation(`review:rev:${rev.revision_id}`, false, async () => {
      const { review } = await markRevisionReviewed(asRevisionId(rev.revision_id));
      setRevisions((prev) =>
        prev.map((item) => (item.revision_id === rev.revision_id ? { ...item, review } : item))
      );
      setStatusMessage(`Marked revision r${rev.revision_id} as reviewed.`);
    });
  };

  const handleClearRevisionReview = async (rev: RevisionRecord): Promise<void> => {
    const clearRevisionReview = dataSource.clearRevisionReview?.bind(dataSource);
    if (!clearRevisionReview) return;
    await runMutation(`review:rev:${rev.revision_id}`, false, async () => {
      await clearRevisionReview(asRevisionId(rev.revision_id));
      setRevisions((prev) =>
        prev.map((item) => {
          if (item.revision_id !== rev.revision_id) {
            return item;
          }
          const { review: _removed, ...rest } = item;
          return rest;
        })
      );
      setStatusMessage(`Cleared steward review stamp on r${rev.revision_id}.`);
      if (initialRevisions === undefined) {
        await loadFeed();
      }
    });
  };

  const handleMarkBatchReviewed = async (
    batchId: string,
    chunkBatchIds?: readonly string[]
  ): Promise<void> => {
    const markBatchReviewed = dataSource.markBatchReviewed?.bind(dataSource);
    if (!markBatchReviewed) return;
    const targetIds = chunkBatchIds && chunkBatchIds.length > 0 ? chunkBatchIds : [batchId];
    const targetIdSet = new Set(targetIds);
    await runMutation(`review:batch:${batchId}`, false, async () => {
      const stampedEntries = await Promise.all(
        targetIds.map(async (chunkId) => {
          const { review } = await markBatchReviewed(asBatchId(chunkId));
          return [chunkId, review] as const;
        })
      );
      const reviewByChunk = new Map<string, RevisionRecord['review']>(stampedEntries);
      const lastReviewerName = stampedEntries.at(-1)?.[1].reviewer_name ?? '';
      setRevisions((prev) =>
        prev.map((item) => {
          if (!item.batch_id || !targetIdSet.has(item.batch_id) || item.review?.target_kind === 'revision') {
            return item;
          }
          const stamped = reviewByChunk.get(item.batch_id);
          return stamped ? { ...item, review: stamped } : item;
        })
      );
      setStatusMessage(
        targetIds.length > 1
          ? `Marked all ${targetIds.length} chunks in this batch as reviewed by ${lastReviewerName}.`
          : `Marked research batch as reviewed by ${lastReviewerName}.`
      );
    });
  };

  const handleClearBatchReview = async (
    batchId: string,
    chunkBatchIds?: readonly string[]
  ): Promise<void> => {
    const clearBatchReview = dataSource.clearBatchReview?.bind(dataSource);
    if (!clearBatchReview) return;
    const targetIds = chunkBatchIds && chunkBatchIds.length > 0 ? chunkBatchIds : [batchId];
    const targetIdSet = new Set(targetIds);
    await runMutation(`review:batch:${batchId}`, false, async () => {
      await Promise.all(targetIds.map((chunkId) => clearBatchReview(asBatchId(chunkId))));
      setRevisions((prev) =>
        prev.map((item) => {
          if (!item.batch_id || !targetIdSet.has(item.batch_id) || item.review?.target_kind === 'revision') {
            return item;
          }
          const { review: _removed, ...rest } = item;
          return rest;
        })
      );
      setStatusMessage(
        targetIds.length > 1
          ? `Cleared steward review stamp on all ${targetIds.length} batch chunks.`
          : 'Cleared steward review stamp on research batch.'
      );
    });
  };

  const toggleBatchExpanded = (batchId: string, currentlyExpanded: boolean): void => {
    setBatchExpansionOverrides((prev) => ({
      ...prev,
      [batchId]: !currentlyExpanded,
    }));
  };

  return {
    authorFilter,
    onlyUnreviewed,
    changeKindFilter,
    hideMaintenance,
    fromParam,
    toParam,
    applyFilters,
    applyChangeKindFilter,
    toggleHideMaintenance,
    resetAllFilters,
    revisions,
    batchesById,
    nextCursor,
    totalCount,
    loading,
    loadingMore,
    error,
    statusMessage,
    expandedId,
    setExpandedId,
    batchExpansionOverrides,
    toggleBatchExpanded,
    busyKey,
    pendingConfirm,
    setPendingConfirm,
    entityLinkByKey,
    filteredRevisions,
    allGroupedFeed,
    unreviewedGroupCount,
    groupedFeed,
    duplicateWarningsByGroup,
    handleLoadMore,
    handleRevertRevision,
    handleRevertBatch,
    handleMarkRevisionReviewed,
    handleClearRevisionReview,
    handleMarkBatchReviewed,
    handleClearBatchReview,
  };
}

import type {
  ArchiveBundle,
  ArchiveDataSource,
  RevisionBatchMeta,
  RevisionId,
  RevisionRecord,
} from '@kinloom/core';
import { asBatchId, asRevisionId } from '@kinloom/core';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { middleTruncateId } from '../../lib/formatTimestamp.js';
import { detectDuplicateEventWarnings } from './fieldReportFormatter.js';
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

export function useRecentChangesFeed({
  initialRevisions,
  initialBatches,
  bundle,
  dataSource,
  reloadArchive,
}: UseRecentChangesFeedOptions) {
  const [searchParams, setSearchParams] = useSearchParams();
  const [authorFilter, setAuthorFilter] = useState<AuthorFilter>(() =>
    parseAuthorFilterParam(searchParams.get('author'))
  );
  const [onlyUnreviewed, setOnlyUnreviewed] = useState<boolean>(() =>
    parseUnreviewedParam(searchParams.get('unreviewed'))
  );
  const [changeKindFilter, setChangeKindFilter] = useState<ChangeKindFilter>(() =>
    parseChangeKindFilterParam(searchParams.get('change_kind') ?? searchParams.get('kind'))
  );
  const [hideMaintenance, setHideMaintenance] = useState<boolean>(() =>
    parseHideMaintenanceParam(searchParams.get('hide_chore'))
  );
  const [fromParam, setFromParam] = useState<string | null>(() =>
    parseDateRangeParam(searchParams.get('from'))
  );
  const [toParam, setToParam] = useState<string | null>(() => parseDateRangeParam(searchParams.get('to')));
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

  useEffect(() => {
    const urlAuthor = parseAuthorFilterParam(searchParams.get('author'));
    const urlUnreviewed = parseUnreviewedParam(searchParams.get('unreviewed'));
    const urlChangeKind = parseChangeKindFilterParam(
      searchParams.get('change_kind') ?? searchParams.get('kind')
    );
    const urlHideMaintenance = parseHideMaintenanceParam(searchParams.get('hide_chore'));
    const urlFrom = parseDateRangeParam(searchParams.get('from'));
    const urlTo = parseDateRangeParam(searchParams.get('to'));
    setAuthorFilter((prev) => (prev === urlAuthor ? prev : urlAuthor));
    setOnlyUnreviewed((prev) => (prev === urlUnreviewed ? prev : urlUnreviewed));
    setChangeKindFilter((prev) => (prev === urlChangeKind ? prev : urlChangeKind));
    setHideMaintenance((prev) => (prev === urlHideMaintenance ? prev : urlHideMaintenance));
    setFromParam((prev) => (prev === urlFrom ? prev : urlFrom));
    setToParam((prev) => (prev === urlTo ? prev : urlTo));
  }, [searchParams]);

  const applyFilters = useCallback(
    (nextAuthor: AuthorFilter, nextUnreviewed: boolean): void => {
      setAuthorFilter(nextAuthor);
      setOnlyUnreviewed(nextUnreviewed);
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
      setChangeKindFilter(nextKind);
      if (nextKind === 'chore') {
        setHideMaintenance(false);
      }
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
    setHideMaintenance((prevHide) => {
      const nextHide = !prevHide;
      if (nextHide && changeKindFilter === 'chore') {
        setChangeKindFilter('all');
      }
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
      return nextHide;
    });
  }, [changeKindFilter, setSearchParams]);

  const resetAllFilters = useCallback((): void => {
    setAuthorFilter('all');
    setOnlyUnreviewed(false);
    setChangeKindFilter('all');
    setHideMaintenance(false);
    setFromParam(null);
    setToParam(null);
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

  const handleRevertBatch = async (batchId: string): Promise<void> => {
    const revertBatch = dataSource.revertBatch?.bind(dataSource);
    if (!revertBatch) return;
    await runMutation(`batch:${batchId}`, true, async () => {
      const res = await revertBatch(asBatchId(batchId), `Batch revert ${batchId}`);
      setStatusMessage(
        `Reverted batch ${middleTruncateId(batchId, 28)} across ${res.revisions.length} revision${res.revisions.length === 1 ? '' : 's'}.`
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

  const handleMarkBatchReviewed = async (batchId: string): Promise<void> => {
    const markBatchReviewed = dataSource.markBatchReviewed?.bind(dataSource);
    if (!markBatchReviewed) return;
    await runMutation(`review:batch:${batchId}`, false, async () => {
      const { review } = await markBatchReviewed(asBatchId(batchId));
      setRevisions((prev) =>
        prev.map((item) =>
          item.batch_id === batchId && item.review?.target_kind !== 'revision' ? { ...item, review } : item
        )
      );
      setStatusMessage(`Marked research batch as reviewed by ${review.reviewer_name}.`);
    });
  };

  const handleClearBatchReview = async (batchId: string): Promise<void> => {
    const clearBatchReview = dataSource.clearBatchReview?.bind(dataSource);
    if (!clearBatchReview) return;
    await runMutation(`review:batch:${batchId}`, false, async () => {
      await clearBatchReview(asBatchId(batchId));
      setRevisions((prev) =>
        prev.map((item) => {
          if (item.batch_id !== batchId || item.review?.target_kind === 'revision') {
            return item;
          }
          const { review: _removed, ...rest } = item;
          return rest;
        })
      );
      setStatusMessage('Cleared steward review stamp on research batch.');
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

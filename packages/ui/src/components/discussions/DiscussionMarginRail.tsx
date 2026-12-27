import type { MediaItem } from '@kinloom/core';
import type React from 'react';
import { useMemo, useRef, useState } from 'react';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import { DiscussionMobileSheet } from './DiscussionMobileSheet.js';
import {
  type DiscussionDraftAnchor,
  type ResolvedDiscussionThread,
  useOptionalDiscussionMode,
} from './DiscussionModeContext.js';
import styles from './Discussions.module.css';
import { DiscussionThreadCard } from './DiscussionThreadCard.js';
import { DraftComposerCard } from './DraftComposerCard.js';
import { RevisionSnapshotDialog, type RevisionSnapshotTarget } from './RevisionSnapshotDialog.js';
import {
  useActiveThreadAutoScroll,
  useCompactDiscussionViewport,
  useDesktopDraftAutoFocus,
} from './useDiscussionRailEffects.js';

const EMPTY_MEDIA: readonly MediaItem[] = [];

const DiscussionRailThreadGroup: React.FC<{
  readonly title: string;
  readonly items: readonly ResolvedDiscussionThread[];
  readonly renderThreadCard: (item: ResolvedDiscussionThread) => React.ReactNode;
}> = ({ title, items, renderThreadCard }) => {
  if (items.length === 0) {
    return null;
  }
  return (
    <>
      <h3 className={cx(styles, 'discussion-rail-group-title')}>{title}</h3>
      {items.map((item) => renderThreadCard(item))}
    </>
  );
};

function findThreadById(
  resolvedThreads: readonly ResolvedDiscussionThread[],
  threadId: string | null
): ResolvedDiscussionThread | null {
  if (threadId === null) {
    return null;
  }
  return resolvedThreads.find((item) => item.thread.thread_id === threadId) ?? null;
}

const DiscussionRailStatusBanners: React.FC<{
  readonly isGuestPass: boolean;
  readonly error: string | null;
  readonly loading: boolean;
  readonly hasThreads: boolean;
  readonly hasDraft: boolean;
}> = ({ isGuestPass, error, loading, hasThreads, hasDraft }) => (
  <>
    {isGuestPass && (
      <p className={cx(styles, 'discussion-guest-note')}>
        You&apos;re viewing with a guest pass. Sign in for lasting access to add comments or ask a researcher.
      </p>
    )}
    {error && (
      <p className={cx(styles, 'discussion-error-banner')} role="alert">
        {error}
      </p>
    )}
    {loading && !hasThreads && <p className={cx(styles, 'discussion-empty')}>Loading discussions…</p>}
    {!loading && !hasThreads && !hasDraft && (
      <p className={cx(styles, 'discussion-empty')}>No comments or research requests on this record yet.</p>
    )}
  </>
);

export const DiscussionMarginRail: React.FC = () => {
  const archiveData = useOptionalArchiveData();
  const discussion = useOptionalDiscussionMode();
  const [snapshotTarget, setSnapshotTarget] = useState<RevisionSnapshotTarget | null>(null);
  const isCompactViewport = useCompactDiscussionViewport();
  const desktopDraftWrapRef = useRef<HTMLDivElement | null>(null);

  const bundleMedia = archiveData?.bundle?.media ?? EMPTY_MEDIA;
  const mediaById = useMemo<ReadonlyMap<string, MediaItem>>(
    () => new Map(bundleMedia.map((m) => [m.id, m])),
    [bundleMedia]
  );

  const activeDraftAnchor = discussion?.isDiscussionMode ? discussion.draftAnchor : null;
  useDesktopDraftAutoFocus(desktopDraftWrapRef, activeDraftAnchor, isCompactViewport);
  useActiveThreadAutoScroll(
    discussion?.isDiscussionMode ? discussion.activeThreadId : null,
    discussion?.resolvedThreads ?? [],
    Boolean(discussion?.isDiscussionMode)
  );

  if (!discussion?.isAvailable || !discussion.isDiscussionMode) {
    return null;
  }

  const {
    currentRevisionId,
    permissions,
    loading,
    error,
    resolvedThreads,
    activeThreadId,
    mobileSheetThreadId,
    draftAnchor,
    selectThread,
    closeMobileSheet,
    setHoveredThreadId,
    canOpenMediaRegion,
    openMediaRegion,
    clearDraft,
    submitNewThread,
    submitReply,
    removeComment,
  } = discussion;

  const baseUrl = archiveData?.baseUrl;
  const activeThreads = resolvedThreads.filter((item) => !item.isOutdated);
  const outdatedThreads = resolvedThreads.filter((item) => item.isOutdated);
  const mobileSheetThread = findThreadById(resolvedThreads, mobileSheetThreadId);
  const showDesktopDraft = !isCompactViewport && draftAnchor !== null && permissions.canContribute;

  const renderDraftCard = (draft: DiscussionDraftAnchor): React.ReactNode => (
    <DraftComposerCard
      key={`${draft.anchor.kind}-${draft.threadKind}-${draft.label ?? ''}`}
      draft={draft}
      mediaById={mediaById}
      baseUrl={baseUrl}
      onCancel={clearDraft}
      onSubmit={async ({ threadKind, bodyMd, notifyOnComplete }) => {
        await submitNewThread({
          anchor: draft.anchor,
          thread_kind: threadKind,
          body_md: bodyMd,
          notify_on_complete: notifyOnComplete,
        });
      }}
    />
  );

  const renderThreadCard = (item: ResolvedDiscussionThread): React.ReactNode => (
    <DiscussionThreadCard
      key={item.thread.thread_id}
      item={item}
      currentRevisionId={currentRevisionId}
      isActive={activeThreadId === item.thread.thread_id}
      canContribute={permissions.canContribute}
      isAdmin={permissions.isAdmin}
      currentUserName={permissions.currentUserName}
      mediaById={mediaById}
      baseUrl={baseUrl}
      canOpenMediaRegion={canOpenMediaRegion}
      onSelect={selectThread}
      onHover={setHoveredThreadId}
      onOpenMediaRegion={openMediaRegion}
      onReply={submitReply}
      onDeleteComment={removeComment}
      onViewRevision={setSnapshotTarget}
    />
  );

  return (
    <aside className={cx(styles, 'discussion-rail print-hide')} aria-label="Family discussions margin">
      <div className={cx(styles, 'discussion-rail-header')}>
        <h2 className={cx(styles, 'discussion-rail-heading')}>Family Discussions</h2>
        <span className={cx(styles, 'discussion-rev-badge discussion-rev-current')}>
          Rev #{currentRevisionId}
        </span>
      </div>

      <DiscussionRailStatusBanners
        isGuestPass={permissions.isGuestPass}
        error={error}
        loading={loading}
        hasThreads={resolvedThreads.length > 0}
        hasDraft={draftAnchor !== null}
      />

      {showDesktopDraft && <div ref={desktopDraftWrapRef}>{renderDraftCard(draftAnchor)}</div>}

      <DiscussionRailThreadGroup
        title={`Active (${activeThreads.length})`}
        items={activeThreads}
        renderThreadCard={renderThreadCard}
      />

      <DiscussionRailThreadGroup
        title={`Outdated on Rev #${currentRevisionId} (${outdatedThreads.length})`}
        items={outdatedThreads}
        renderThreadCard={renderThreadCard}
      />

      {isCompactViewport && (
        <DiscussionMobileSheet
          draftAnchor={draftAnchor}
          activeThread={mobileSheetThread}
          canContribute={permissions.canContribute}
          onClose={closeMobileSheet}
          renderDraftCard={renderDraftCard}
          renderThreadCard={renderThreadCard}
        />
      )}

      <RevisionSnapshotDialog
        target={snapshotTarget}
        onClose={() => {
          setSnapshotTarget(null);
        }}
      />
    </aside>
  );
};

import type { DiscussionThreadKind, MediaItem } from '@kinloom/core';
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
  readonly canContribute: boolean;
  readonly error: string | null;
  readonly loading: boolean;
  readonly hasThreads: boolean;
  readonly hasDraft: boolean;
}> = ({ isGuestPass, canContribute, error, loading, hasThreads, hasDraft }) => (
  <>
    {isGuestPass && (
      <p className={cx(styles, 'discussion-guest-note')}>
        You&apos;re viewing with a guest pass. Sign in for lasting access to add comments or ask a researcher.
      </p>
    )}
    {!isGuestPass && !canContribute && (
      <p className={cx(styles, 'discussion-guest-note')}>Sign in to add comments or ask a researcher.</p>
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

type DraftKindOverride = {
  readonly anchorKey: string;
  readonly kind: DiscussionThreadKind;
};

function getDraftAnchorKey(draft: DiscussionDraftAnchor): string {
  return `${draft.anchor.kind}-${draft.threadKind}-${draft.label ?? ''}`;
}

function resolveEffectiveDraftKind(
  draftAnchor: DiscussionDraftAnchor | null,
  draftKindOverride: DraftKindOverride | null
): DiscussionThreadKind | undefined {
  if (!draftAnchor) {
    return undefined;
  }
  const currentDraftKey = getDraftAnchorKey(draftAnchor);
  return draftKindOverride?.anchorKey === currentDraftKey ? draftKindOverride.kind : draftAnchor.threadKind;
}

const DiscussionMarginRailBody: React.FC<{
  readonly discussion: NonNullable<ReturnType<typeof useOptionalDiscussionMode>>;
  readonly baseUrl: string | undefined;
  readonly isPublicMode: boolean;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly isCompactViewport: boolean;
  readonly desktopDraftWrapRef: React.RefObject<HTMLDivElement | null>;
  readonly draftKindOverride: DraftKindOverride | null;
  readonly onDraftKindOverride: (next: DraftKindOverride) => void;
  readonly snapshotTarget: RevisionSnapshotTarget | null;
  readonly onSnapshotTarget: (next: RevisionSnapshotTarget | null) => void;
}> = ({
  discussion,
  baseUrl,
  isPublicMode,
  mediaById,
  isCompactViewport,
  desktopDraftWrapRef,
  draftKindOverride,
  onDraftKindOverride,
  snapshotTarget,
  onSnapshotTarget,
}) => {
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

  const activeThreads = resolvedThreads.filter((item) => !item.isOutdated);
  const outdatedThreads = resolvedThreads.filter((item) => item.isOutdated);
  const mobileSheetThread = findThreadById(resolvedThreads, mobileSheetThreadId);
  const showDesktopDraft = !isCompactViewport && draftAnchor !== null && permissions.canContribute;
  const effectiveDraftKind = resolveEffectiveDraftKind(draftAnchor, draftKindOverride);

  const renderDraftCard = (draft: DiscussionDraftAnchor): React.ReactNode => {
    const anchorKey = getDraftAnchorKey(draft);
    return (
      <DraftComposerCard
        key={anchorKey}
        draft={draft}
        mediaById={mediaById}
        baseUrl={baseUrl}
        onThreadKindChange={(nextKind) => {
          onDraftKindOverride({ anchorKey, kind: nextKind });
        }}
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
  };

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
      onViewRevision={onSnapshotTarget}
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
      <p className={cx(styles, 'discussion-callout-hint')}>
        Visible to{' '}
        {isPublicMode ? 'anyone visiting this public archive' : 'all archive members and invite guests'}.
        Replies do not send emails.
      </p>

      <DiscussionRailStatusBanners
        isGuestPass={permissions.isGuestPass}
        canContribute={permissions.canContribute}
        error={error}
        loading={loading}
        hasThreads={resolvedThreads.length > 0}
        hasDraft={draftAnchor !== null}
      />

      {showDesktopDraft && <div ref={desktopDraftWrapRef}>{renderDraftCard(draftAnchor)}</div>}

      <DiscussionRailThreadGroup
        title={`Attached to current text (${activeThreads.length})`}
        items={activeThreads}
        renderThreadCard={renderThreadCard}
      />

      <DiscussionRailThreadGroup
        title={`Quoted text changed since Rev #${currentRevisionId} (${outdatedThreads.length})`}
        items={outdatedThreads}
        renderThreadCard={renderThreadCard}
      />

      {isCompactViewport && (
        <DiscussionMobileSheet
          draftAnchor={draftAnchor}
          draftThreadKind={effectiveDraftKind}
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
          onSnapshotTarget(null);
        }}
      />
    </aside>
  );
};

export const DiscussionMarginRail: React.FC = () => {
  const archiveData = useOptionalArchiveData();
  const discussion = useOptionalDiscussionMode();
  const [snapshotTarget, setSnapshotTarget] = useState<RevisionSnapshotTarget | null>(null);
  const [draftKindOverride, setDraftKindOverride] = useState<DraftKindOverride | null>(null);
  const isCompactViewport = useCompactDiscussionViewport();
  const desktopDraftWrapRef = useRef<HTMLDivElement | null>(null);

  const bundleMedia = archiveData?.bundle?.media ?? EMPTY_MEDIA;
  const mediaById = useMemo<ReadonlyMap<string, MediaItem>>(
    () => new Map(bundleMedia.map((m) => [m.id, m])),
    [bundleMedia]
  );

  const isDiscussionMode = Boolean(discussion?.isDiscussionMode);
  const activeDraftAnchor = isDiscussionMode ? (discussion?.draftAnchor ?? null) : null;
  useDesktopDraftAutoFocus(desktopDraftWrapRef, activeDraftAnchor, isCompactViewport);
  useActiveThreadAutoScroll(
    isDiscussionMode ? (discussion?.activeThreadId ?? null) : null,
    discussion?.resolvedThreads ?? [],
    isDiscussionMode
  );

  if (!discussion?.isAvailable || !discussion.isDiscussionMode) {
    return null;
  }

  return (
    <DiscussionMarginRailBody
      discussion={discussion}
      baseUrl={archiveData?.baseUrl}
      isPublicMode={archiveData?.bundle?.meta.build_mode === 'public'}
      mediaById={mediaById}
      isCompactViewport={isCompactViewport}
      desktopDraftWrapRef={desktopDraftWrapRef}
      draftKindOverride={draftKindOverride}
      onDraftKindOverride={setDraftKindOverride}
      snapshotTarget={snapshotTarget}
      onSnapshotTarget={setSnapshotTarget}
    />
  );
};

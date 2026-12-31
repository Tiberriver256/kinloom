import { clampMediaRegion, type DiscussionThread, type NormalizedRect } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useContainedImageBounds } from '../../hooks/useContainedImageBounds.js';
import { cx } from '../../lib/cx.js';
import { formatDiscussionAuthorRoleLabel, formatDiscussionStatusLabel } from '../../lib/discussionModel.js';
import { CopyThreadLinkButton } from './CopyThreadLinkButton.js';
import { DiscussionComposerForm } from './DiscussionComposerForm.js';
import {
  type DiscussionModeContextValue,
  useHoveredThreadId,
  useOptionalDiscussionMode,
} from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export const DEFAULT_KEYBOARD_PHOTO_REGION: NormalizedRect = {
  x: 0.25,
  y: 0.25,
  w: 0.5,
  h: 0.5,
};

export interface LightboxRegionAnnotatorProps {
  readonly mediaId: string;
  readonly isDrawing: boolean;
  readonly draftRegion: NormalizedRect | null;
  readonly onFinishDrawing: (region: NormalizedRect) => void;
}

interface PointerDragOrigin {
  readonly pointerId: number;
  readonly startX: number;
  readonly startY: number;
}

function getMediaRegionThreads(
  threads: readonly DiscussionThread[],
  mediaId: string
): readonly DiscussionThread[] {
  return threads.filter(
    (thread) => thread.anchor.kind === 'media_region' && thread.anchor.media_id === mediaId
  );
}

interface LightboxRegionPinProps {
  readonly thread: DiscussionThread;
  readonly index: number;
  readonly region: NormalizedRect;
  readonly isSelected: boolean;
  readonly onHoverThread: (threadId: string | null) => void;
  readonly onSelectThread: (threadId: string) => void;
}

const LightboxRegionPin: React.FC<LightboxRegionPinProps> = ({
  thread,
  index,
  region,
  isSelected,
  onHoverThread,
  onSelectThread,
}) => {
  const hoveredThreadId = useHoveredThreadId();
  const isActive = isSelected || hoveredThreadId === thread.thread_id;
  return (
    <div
      data-region-thread-id={thread.thread_id}
      data-region-active={isActive ? 'true' : 'false'}
      className={cx(
        styles,
        `lightbox-region-box${thread.thread_kind === 'research_request' ? ' lightbox-region-box-research' : ''}${isActive ? ' lightbox-region-box-active' : ''}`
      )}
      style={{
        left: `${region.x * 100}%`,
        top: `${region.y * 100}%`,
        width: `${region.w * 100}%`,
        height: `${region.h * 100}%`,
      }}
    >
      <button
        type="button"
        className={cx(styles, 'discussion-pin-btn')}
        aria-label={`Photo annotation ${index + 1}`}
        aria-pressed={isSelected}
        onMouseEnter={() => {
          onHoverThread(thread.thread_id);
        }}
        onMouseLeave={() => {
          onHoverThread(null);
        }}
        onFocus={() => {
          onHoverThread(thread.thread_id);
        }}
        onBlur={() => {
          onHoverThread(null);
        }}
        onClick={(event) => {
          event.stopPropagation();
          onSelectThread(thread.thread_id);
        }}
      >
        {index + 1}
      </button>
    </div>
  );
};

/**
 * Renders normalized `0..1` dashed bounding boxes + numbered pins over an archival photo
 * inside `ArchivalLightbox` when Discussion Mode is ON. Never modifies R2 image assets.
 */
export const LightboxRegionAnnotator: React.FC<LightboxRegionAnnotatorProps> = ({
  mediaId,
  isDrawing,
  draftRegion,
  onFinishDrawing,
}) => {
  const discussion = useOptionalDiscussionMode();
  const overlayRef = useRef<HTMLDivElement | null>(null);
  const dragOriginRef = useRef<PointerDragOrigin | null>(null);
  const pendingDragPointRef = useRef<{ readonly clientX: number; readonly clientY: number } | null>(null);
  const dragRafRef = useRef<number | null>(null);
  const [liveDragRect, setLiveDragRect] = useState<NormalizedRect | null>(null);

  const cancelPendingDragFrame = (): void => {
    if (dragRafRef.current !== null) {
      window.cancelAnimationFrame(dragRafRef.current);
      dragRafRef.current = null;
    }
    pendingDragPointRef.current = null;
  };

  useEffect(() => cancelPendingDragFrame, []);

  const isOverlayVisible = Boolean(discussion && discussion.isAvailable && discussion.isDiscussionMode);
  const imageBounds = useContainedImageBounds(overlayRef, mediaId, isOverlayVisible);

  if (!discussion || !discussion.isAvailable || !discussion.isDiscussionMode) {
    return null;
  }

  const mediaThreads = getMediaRegionThreads(discussion.threads, mediaId);

  const computeRelativePoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
    const rect = overlayRef.current?.getBoundingClientRect();
    if (!rect || rect.width <= 0 || rect.height <= 0) {
      return null;
    }
    return {
      x: Math.max(0, Math.min(1, (clientX - rect.left) / rect.width)),
      y: Math.max(0, Math.min(1, (clientY - rect.top) / rect.height)),
    };
  };

  const handlePointerDown = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (!isDrawing) {
      return;
    }
    event.stopPropagation();
    const pt = computeRelativePoint(event.clientX, event.clientY);
    if (!pt) {
      return;
    }
    dragOriginRef.current = { pointerId: event.pointerId, startX: pt.x, startY: pt.y };
    setLiveDragRect(clampMediaRegion({ x: pt.x, y: pt.y, w: 0.02, h: 0.02 }));
    try {
      event.currentTarget.setPointerCapture?.(event.pointerId);
    } catch {
      // Synthetic pointer events in tests may not register pointer capture.
    }
  };

  const handlePointerMove = (event: React.PointerEvent<HTMLDivElement>): void => {
    const origin = dragOriginRef.current;
    if (!isDrawing || !origin || origin.pointerId !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    pendingDragPointRef.current = { clientX: event.clientX, clientY: event.clientY };
    if (dragRafRef.current === null) {
      dragRafRef.current = window.requestAnimationFrame(() => {
        dragRafRef.current = null;
        const currentOrigin = dragOriginRef.current;
        const pending = pendingDragPointRef.current;
        pendingDragPointRef.current = null;
        const pt = currentOrigin && pending ? computeRelativePoint(pending.clientX, pending.clientY) : null;
        if (currentOrigin && pt) {
          setLiveDragRect(
            clampMediaRegion({
              x: currentOrigin.startX,
              y: currentOrigin.startY,
              w: pt.x - currentOrigin.startX,
              h: pt.y - currentOrigin.startY,
            })
          );
        }
      });
    }
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const origin = dragOriginRef.current;
    if (!isDrawing || !origin || origin.pointerId !== event.pointerId) {
      return;
    }
    event.stopPropagation();
    cancelPendingDragFrame();
    dragOriginRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // Ignore pointer capture release errors.
    }
    const pt = computeRelativePoint(event.clientX, event.clientY);
    const finalRect = pt
      ? clampMediaRegion({
          x: origin.startX,
          y: origin.startY,
          w: pt.x - origin.startX,
          h: pt.y - origin.startY,
        })
      : (liveDragRect ?? DEFAULT_KEYBOARD_PHOTO_REGION);
    setLiveDragRect(null);
    onFinishDrawing(finalRect);
  };

  const previewRect = liveDragRect ?? draftRegion;

  return (
    <div
      ref={overlayRef}
      data-testid="lightbox-region-overlay"
      className={cx(
        styles,
        isDrawing ? 'lightbox-region-overlay lightbox-region-overlay-drawing' : 'lightbox-region-overlay'
      )}
      style={
        imageBounds
          ? {
              left: `${imageBounds.left}px`,
              top: `${imageBounds.top}px`,
              width: `${imageBounds.width}px`,
              height: `${imageBounds.height}px`,
              right: 'auto',
              bottom: 'auto',
            }
          : undefined
      }
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={handlePointerUp}
      onPointerCancel={() => {
        cancelPendingDragFrame();
        dragOriginRef.current = null;
        setLiveDragRect(null);
      }}
    >
      {mediaThreads.map((thread, idx) => {
        if (thread.anchor.kind !== 'media_region') {
          return null;
        }
        const region = clampMediaRegion({
          x: thread.anchor.x,
          y: thread.anchor.y,
          w: thread.anchor.w,
          h: thread.anchor.h,
        });
        return (
          <LightboxRegionPin
            key={thread.thread_id}
            thread={thread}
            index={idx}
            region={region}
            isSelected={discussion.activeThreadId === thread.thread_id}
            onHoverThread={discussion.setHoveredThreadId}
            onSelectThread={discussion.selectThread}
          />
        );
      })}

      {isDrawing && !previewRect && (
        <div className={cx(styles, 'lightbox-region-draw-banner')} aria-live="polite">
          Drag across photo to mark an area
        </div>
      )}

      {previewRect && (
        <div
          data-testid="lightbox-region-draft-box"
          className={cx(styles, 'lightbox-region-box lightbox-region-box-draft')}
          style={{
            left: `${previewRect.x * 100}%`,
            top: `${previewRect.y * 100}%`,
            width: `${previewRect.w * 100}%`,
            height: `${previewRect.h * 100}%`,
          }}
        />
      )}
    </div>
  );
};

export interface LightboxDiscussionDrawerSectionProps {
  readonly mediaId: string;
  readonly isDrawing: boolean;
  readonly draftRegion: NormalizedRect | null;
  readonly onStartDrawing: () => void;
  readonly onCancelDrawing: () => void;
  readonly onPinKeyboardRegion: () => void;
  readonly onClearDraftRegion: () => void;
}

const LightboxDraftNoteForm: React.FC<{
  readonly mediaId: string;
  readonly draftRegion: NormalizedRect;
  readonly currentRevisionId: number;
  readonly onSubmitThread: DiscussionModeContextValue['submitNewThread'];
  readonly onClearDraftRegion: () => void;
}> = ({ mediaId, draftRegion, currentRevisionId, onSubmitThread, onClearDraftRegion }) => {
  const formRef = useRef<HTMLFormElement | null>(null);
  const [threadKind, setThreadKind] = useState<'comment' | 'research_request'>('comment');

  useEffect(() => {
    const form = formRef.current;
    if (!form) {
      return;
    }
    const drawer = form.closest<HTMLElement>('aside[class*="archival-lightbox-drawer"]');
    if (drawer) {
      drawer.scrollTop = drawer.scrollHeight;
    } else {
      form.scrollIntoView?.({ block: 'nearest' });
    }
    form.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
  }, [draftRegion]);

  return (
    <DiscussionComposerForm
      threadKind={threadKind}
      onThreadKindChange={setThreadKind}
      formRef={formRef}
      modeGroupLabel="Photo note type"
      textareaLabel={threadKind === 'research_request' ? 'Photo research question' : 'Photo annotation note'}
      textareaPlaceholder={
        threadKind === 'research_request'
          ? 'What should a researcher verify about this marked area?'
          : 'Who or what is shown in this marked area?'
      }
      submitLabel={threadKind === 'research_request' ? 'Send Research Request' : 'Save Photo Note'}
      fallbackErrorMessage="Unable to save photo note."
      resetBodyOnSuccess
      onCancel={onClearDraftRegion}
      onSubmit={async ({ threadKind: submittedKind, bodyMd, notifyOnComplete }) => {
        await onSubmitThread({
          anchor: {
            kind: 'media_region',
            media_id: mediaId,
            x: draftRegion.x,
            y: draftRegion.y,
            w: draftRegion.w,
            h: draftRegion.h,
            revision_id: currentRevisionId,
          },
          thread_kind: submittedKind,
          body_md: bodyMd,
          notify_on_complete: notifyOnComplete,
        });
        onClearDraftRegion();
      }}
    />
  );
};

const LightboxPhotoThreadList: React.FC<{
  readonly mediaThreads: readonly DiscussionThread[];
  readonly activeThreadId: string | null;
  readonly onHoverThread: (threadId: string | null) => void;
  readonly onSelectThread: (threadId: string) => void;
}> = ({ mediaThreads, activeThreadId, onHoverThread, onSelectThread }) => {
  if (mediaThreads.length === 0) {
    return null;
  }
  return (
    <ul className={cx(styles, 'discussion-comments-list')}>
      {mediaThreads.map((thread, idx) => {
        const opening = thread.comments[0];
        const isActive = activeThreadId === thread.thread_id;
        return (
          <li key={thread.thread_id}>
            <div
              className={cx(styles, isActive ? 'discussion-card discussion-card-active' : 'discussion-card')}
            >
              <button
                type="button"
                className={cx(styles, 'lightbox-thread-select-btn')}
                aria-pressed={isActive}
                onMouseEnter={() => {
                  onHoverThread(thread.thread_id);
                }}
                onMouseLeave={() => {
                  onHoverThread(null);
                }}
                onClick={() => {
                  onSelectThread(thread.thread_id);
                }}
              >
                <span className={cx(styles, 'discussion-card-top')}>
                  <span
                    className={cx(
                      styles,
                      thread.thread_kind === 'research_request'
                        ? 'discussion-kind-chip discussion-kind-research'
                        : 'discussion-kind-chip discussion-kind-comment'
                    )}
                  >
                    #{idx + 1} · {thread.author_name}
                  </span>
                  <span className={cx(styles, 'discussion-role-chip')}>
                    {thread.thread_kind === 'research_request'
                      ? `Research Request · ${formatDiscussionStatusLabel(thread.status)}`
                      : opening
                        ? formatDiscussionAuthorRoleLabel(opening.author_role)
                        : formatDiscussionStatusLabel(thread.status)}
                  </span>
                </span>
                {opening && <span className={cx(styles, 'discussion-comment-body')}>{opening.body_md}</span>}
              </button>
              <div className={cx(styles, 'lightbox-thread-actions')}>
                <CopyThreadLinkButton threadId={thread.thread_id} />
              </div>
            </div>
          </li>
        );
      })}
    </ul>
  );
};

/**
 * Decoupled Discussion Mode controls + thread list rendered inside `LightboxFolioDrawer`
 * when on a live archive. Keeps `ArchivalLightbox` free of discussion business logic.
 */
export const LightboxDiscussionDrawerSection: React.FC<LightboxDiscussionDrawerSectionProps> = ({
  mediaId,
  isDrawing,
  draftRegion,
  onStartDrawing,
  onCancelDrawing,
  onPinKeyboardRegion,
  onClearDraftRegion,
}) => {
  const discussion = useOptionalDiscussionMode();

  if (!discussion || !discussion.isAvailable) {
    return null;
  }

  const mediaThreads = getMediaRegionThreads(discussion.threads, mediaId);

  return (
    <div className={cx(styles, 'lightbox-discussion-panel')}>
      <div className={cx(styles, 'discussion-card-top')}>
        <span className={cx(styles, 'discussion-rail-group-title')}>
          Photo Annotations ({mediaThreads.length})
        </span>
        <button
          type="button"
          className={cx(styles, 'discussion-toggle-btn')}
          aria-pressed={discussion.isDiscussionMode}
          onClick={discussion.toggleDiscussionMode}
        >
          Discussion Mode
        </button>
      </div>

      {discussion.isDiscussionMode && (
        <>
          {discussion.permissions.isGuestPass && (
            <p className={cx(styles, 'discussion-guest-note')}>
              You&apos;re viewing with a guest pass. Sign in for lasting access to add comments or ask a
              researcher.
            </p>
          )}

          {discussion.permissions.canContribute && (
            <div className={cx(styles, 'lightbox-discussion-actions')}>
              <button
                type="button"
                className={cx(styles, 'discussion-secondary-btn')}
                aria-pressed={isDrawing}
                onClick={isDrawing ? onCancelDrawing : onStartDrawing}
              >
                {isDrawing ? 'Cancel area drag' : 'Mark area on photo'}
              </button>
              <button
                type="button"
                className={cx(styles, 'discussion-secondary-btn')}
                onClick={onPinKeyboardRegion}
              >
                Mark center area (keyboard)
              </button>
            </div>
          )}

          {draftRegion && discussion.permissions.canContribute && (
            <LightboxDraftNoteForm
              mediaId={mediaId}
              draftRegion={draftRegion}
              currentRevisionId={discussion.currentRevisionId}
              onSubmitThread={discussion.submitNewThread}
              onClearDraftRegion={onClearDraftRegion}
            />
          )}

          <LightboxPhotoThreadList
            mediaThreads={mediaThreads}
            activeThreadId={discussion.activeThreadId}
            onHoverThread={discussion.setHoveredThreadId}
            onSelectThread={discussion.selectThread}
          />
        </>
      )}
    </div>
  );
};

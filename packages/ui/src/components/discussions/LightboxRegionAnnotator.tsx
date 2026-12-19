import {
  clampMediaRegion,
  type DiscussionThread,
  type DiscussionThreadKind,
  type NormalizedRect,
} from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { cx } from '../../lib/cx.js';
import { formatDiscussionAuthorRoleLabel, formatDiscussionStatusLabel } from '../../lib/discussionModel.js';
import { CopyThreadLinkButton } from './CopyThreadLinkButton.js';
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

interface OverlayBoundsPx {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
}

/**
 * Computes the painted bitmap rect of an `object-fit: contain` `<img>` inside its
 * positioned wrapper using untransformed layout metrics (`offsetLeft`/`offsetTop`/`clientWidth`/`clientHeight`)
 * so overlays never drift under letterboxing, mobile resizes, or CSS zoom/pan transforms.
 */
function measureContainedImageBounds(wrapper: HTMLElement, img: HTMLImageElement): OverlayBoundsPx | null {
  const boxW = img.clientWidth;
  const boxH = img.clientHeight;
  if (boxW <= 0 || boxH <= 0) {
    return null;
  }

  let relLeft = 0;
  let relTop = 0;
  let node: HTMLElement | null = img;
  while (node && node !== wrapper) {
    relLeft += node.offsetLeft;
    relTop += node.offsetTop;
    node = node.offsetParent as HTMLElement | null;
  }

  const natW = img.naturalWidth;
  const natH = img.naturalHeight;
  if (natW > 0 && natH > 0) {
    const natRatio = natW / natH;
    const boxRatio = boxW / boxH;
    if (natRatio > boxRatio) {
      const paintedH = boxW / natRatio;
      return {
        left: relLeft,
        top: relTop + (boxH - paintedH) / 2,
        width: boxW,
        height: paintedH,
      };
    }
    const paintedW = boxH * natRatio;
    return {
      left: relLeft + (boxW - paintedW) / 2,
      top: relTop,
      width: paintedW,
      height: boxH,
    };
  }

  return { left: relLeft, top: relTop, width: boxW, height: boxH };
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
  const [liveDragRect, setLiveDragRect] = useState<NormalizedRect | null>(null);
  const [imageBounds, setImageBounds] = useState<OverlayBoundsPx | null>(null);

  const isOverlayVisible = Boolean(discussion && discussion.isAvailable && discussion.isDiscussionMode);

  useEffect(() => {
    if (!isOverlayVisible) {
      setImageBounds(null);
      return undefined;
    }
    const overlay = overlayRef.current;
    const wrapper = overlay?.parentElement ?? null;
    if (!wrapper) {
      return undefined;
    }

    const syncBounds = (): void => {
      const img = wrapper.querySelector<HTMLImageElement>('img');
      if (!img) {
        setImageBounds(null);
        return;
      }
      const next = measureContainedImageBounds(wrapper, img);
      setImageBounds((prev) => {
        if (
          prev &&
          next &&
          Math.abs(prev.left - next.left) < 0.5 &&
          Math.abs(prev.top - next.top) < 0.5 &&
          Math.abs(prev.width - next.width) < 0.5 &&
          Math.abs(prev.height - next.height) < 0.5
        ) {
          return prev;
        }
        return next;
      });
    };

    syncBounds();
    const img = wrapper.querySelector<HTMLImageElement>('img');
    img?.addEventListener('load', syncBounds);
    window.addEventListener('resize', syncBounds);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(syncBounds);
      observer.observe(wrapper);
      if (img) {
        observer.observe(img);
      }
    }

    return () => {
      img?.removeEventListener('load', syncBounds);
      window.removeEventListener('resize', syncBounds);
      observer?.disconnect();
    };
  }, [isOverlayVisible, mediaId]);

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
    const pt = computeRelativePoint(event.clientX, event.clientY);
    if (!pt) {
      return;
    }
    setLiveDragRect(
      clampMediaRegion({
        x: origin.startX,
        y: origin.startY,
        w: pt.x - origin.startX,
        h: pt.y - origin.startY,
      })
    );
  };

  const handlePointerUp = (event: React.PointerEvent<HTMLDivElement>): void => {
    const origin = dragOriginRef.current;
    if (!isDrawing || !origin || origin.pointerId !== event.pointerId) {
      return;
    }
    event.stopPropagation();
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
  const [threadKind, setThreadKind] = useState<DiscussionThreadKind>('comment');
  const [bodyMd, setBodyMd] = useState('');
  const [notifyOnComplete, setNotifyOnComplete] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const formRef = useRef<HTMLFormElement | null>(null);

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

  const handleSubmitDraft = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    if (!bodyMd.trim() || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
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
        thread_kind: threadKind,
        body_md: bodyMd.trim(),
        notify_on_complete: threadKind === 'research_request' ? notifyOnComplete : false,
      });
      setBodyMd('');
      onClearDraftRegion();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to save photo note.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      ref={formRef}
      className={cx(styles, 'discussion-form')}
      onSubmit={(event) => {
        void handleSubmitDraft(event);
      }}
    >
      <div className={cx(styles, 'discussion-mode-row')} role="group" aria-label="Photo note type">
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          aria-pressed={threadKind === 'comment'}
          onClick={() => {
            setThreadKind('comment');
          }}
        >
          Family Comment
        </button>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          aria-pressed={threadKind === 'research_request'}
          onClick={() => {
            setThreadKind('research_request');
          }}
        >
          Research Request
        </button>
      </div>
      <label>
        <span className={cx(styles, 'visually-hidden')}>Photo annotation note</span>
        <textarea
          className={cx(styles, 'discussion-textarea')}
          placeholder="Who or what is shown in this marked area?"
          value={bodyMd}
          onChange={(event) => {
            setBodyMd(event.target.value);
          }}
        />
      </label>
      {threadKind === 'research_request' && (
        <label className={cx(styles, 'discussion-checkbox-label')}>
          <input
            type="checkbox"
            checked={notifyOnComplete}
            onChange={(event) => {
              setNotifyOnComplete(event.target.checked);
            }}
          />
          <span>Notify me by email when answered</span>
        </label>
      )}
      {submitError && (
        <p className={cx(styles, 'discussion-error-banner')} role="alert">
          {submitError}
        </p>
      )}
      <div className={cx(styles, 'discussion-form-actions')}>
        <button
          type="submit"
          className={cx(styles, 'discussion-primary-btn')}
          disabled={!bodyMd.trim() || submitting}
        >
          {submitting ? 'Saving…' : 'Save Photo Note'}
        </button>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          disabled={submitting}
          onClick={onClearDraftRegion}
        >
          Cancel
        </button>
      </div>
    </form>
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
                  <span className={cx(styles, 'discussion-kind-chip discussion-kind-comment')}>
                    #{idx + 1} · {thread.author_name}
                  </span>
                  <span className={cx(styles, 'discussion-role-chip')}>
                    {opening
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
                Pin note to photo
              </button>
            </div>
          )}

          {isDrawing && (
            <p className={cx(styles, 'discussion-callout-hint')}>
              Drag across the photo to outline a face, caption, or detail.
            </p>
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

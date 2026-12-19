import {
  clampMediaRegion,
  type DiscussionComment,
  type DiscussionThreadKind,
  type MediaItem,
  type MediaRegionAnchor,
} from '@kinloom/core';
import type React from 'react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { cx } from '../../lib/cx.js';
import {
  computeTextQuoteRevisionBadge,
  computeThreadRevisionBadge,
  formatDiscussionAuthorRoleLabel,
  formatDiscussionStatusLabel,
  formatDiscussionTimestamp,
} from '../../lib/discussionModel.js';
import { resolveAssetUrl } from '../Atoms.js';
import { CopyThreadLinkButton } from './CopyThreadLinkButton.js';
import { DiscussionMobileSheet } from './DiscussionMobileSheet.js';
import {
  type DiscussionDraftAnchor,
  type ResolvedDiscussionThread,
  useOptionalDiscussionMode,
} from './DiscussionModeContext.js';
import styles from './Discussions.module.css';
import { RevisionSnapshotDialog, type RevisionSnapshotTarget } from './RevisionSnapshotDialog.js';

const COMPACT_DISCUSSION_QUERY = '(max-width: 1023px)';
const EMPTY_MEDIA: readonly MediaItem[] = [];

const PhotoPlaceholderIcon: React.FC = () => (
  <svg
    width="20"
    height="20"
    viewBox="0 0 24 24"
    fill="none"
    stroke="currentColor"
    strokeWidth="1.6"
    strokeLinecap="round"
    strokeLinejoin="round"
    aria-hidden="true"
  >
    <rect x="3" y="5" width="18" height="14" rx="2" />
    <circle cx="8.5" cy="10" r="1.5" />
    <path d="M21 15l-4.5-4.5a1.5 1.5 0 0 0-2.12 0L7 18" />
  </svg>
);

const PHOTO_ANCHOR_THUMB_WIDTH = 80;
const PHOTO_ANCHOR_THUMB_HEIGHT = 64;

function computeContainedThumbStageSize(
  naturalWidth: number,
  naturalHeight: number
): { readonly width: number; readonly height: number } | null {
  if (naturalWidth <= 0 || naturalHeight <= 0) {
    return null;
  }
  const natRatio = naturalWidth / naturalHeight;
  const boxRatio = PHOTO_ANCHOR_THUMB_WIDTH / PHOTO_ANCHOR_THUMB_HEIGHT;
  if (natRatio >= boxRatio) {
    return {
      width: PHOTO_ANCHOR_THUMB_WIDTH,
      height: Math.max(1, PHOTO_ANCHOR_THUMB_WIDTH / natRatio),
    };
  }
  return {
    width: Math.max(1, PHOTO_ANCHOR_THUMB_HEIGHT * natRatio),
    height: PHOTO_ANCHOR_THUMB_HEIGHT,
  };
}

const MediaRegionAnchorCard: React.FC<{
  readonly anchor: MediaRegionAnchor;
  readonly media: MediaItem | undefined;
  readonly baseUrl?: string | undefined;
  readonly isResearch: boolean;
  readonly onOpen?: (() => void) | undefined;
}> = ({ anchor, media, baseUrl, isResearch, onOpen }) => {
  const [failedSrc, setFailedSrc] = useState<string | null>(null);
  const [loadedStage, setLoadedStage] = useState<{
    readonly src: string;
    readonly width: number;
    readonly height: number;
  } | null>(null);

  if (!media) {
    return (
      <div className={cx(styles, 'discussion-photo-anchor-fallback')} data-testid="photo-anchor-fallback">
        <span className={cx(styles, 'discussion-photo-anchor-placeholder')} aria-hidden="true">
          <PhotoPlaceholderIcon />
        </span>
        <div className={cx(styles, 'discussion-photo-anchor-meta')}>
          <span className={cx(styles, 'discussion-photo-anchor-fallback-title')}>Photo unavailable</span>
          <span className={cx(styles, 'discussion-photo-anchor-fallback-hint')}>
            This photograph is missing or hidden for privacy.
          </span>
        </div>
      </div>
    );
  }

  const region = clampMediaRegion({ x: anchor.x, y: anchor.y, w: anchor.w, h: anchor.h });
  const thumbUrl = resolveAssetUrl(media.thumb_file || media.file, baseUrl);
  const showImage = Boolean(thumbUrl) && failedSrc !== thumbUrl;
  const caption = media.caption?.trim() || 'Untitled photograph';
  const stageStyle =
    showImage && loadedStage && loadedStage.src === thumbUrl
      ? { width: `${loadedStage.width}px`, height: `${loadedStage.height}px` }
      : undefined;

  const innerContent = (
    <>
      <span className={cx(styles, 'discussion-photo-anchor-thumb')}>
        <span className={cx(styles, 'discussion-photo-anchor-stage')} style={stageStyle}>
          {showImage ? (
            <img
              src={thumbUrl}
              alt=""
              width={PHOTO_ANCHOR_THUMB_WIDTH}
              height={PHOTO_ANCHOR_THUMB_HEIGHT}
              loading="lazy"
              className={cx(styles, 'discussion-photo-anchor-img')}
              onLoad={(event) => {
                const sized = computeContainedThumbStageSize(
                  event.currentTarget.naturalWidth,
                  event.currentTarget.naturalHeight
                );
                if (sized) {
                  setLoadedStage({ src: thumbUrl, ...sized });
                }
              }}
              onError={() => {
                setFailedSrc(thumbUrl);
              }}
            />
          ) : (
            <span className={cx(styles, 'discussion-photo-anchor-placeholder')} aria-hidden="true">
              <PhotoPlaceholderIcon />
            </span>
          )}
          <span
            data-testid="photo-anchor-region-box"
            className={cx(
              styles,
              isResearch
                ? 'discussion-photo-anchor-region discussion-photo-anchor-region-research'
                : 'discussion-photo-anchor-region'
            )}
            style={{
              left: `${region.x * 100}%`,
              top: `${region.y * 100}%`,
              width: `${region.w * 100}%`,
              height: `${region.h * 100}%`,
            }}
            aria-hidden="true"
          />
        </span>
      </span>
      <span className={cx(styles, 'discussion-photo-anchor-meta')}>
        <span className={cx(styles, 'discussion-photo-anchor-caption')}>{caption}</span>
        {onOpen && <span className={cx(styles, 'discussion-photo-anchor-action')}>Open photo</span>}
      </span>
    </>
  );

  if (onOpen) {
    return (
      <button
        type="button"
        className={cx(styles, 'discussion-photo-anchor-card')}
        data-testid="photo-anchor-card"
        onClick={onOpen}
      >
        {innerContent}
      </button>
    );
  }

  return (
    <div
      className={cx(styles, 'discussion-photo-anchor-card discussion-photo-anchor-preview')}
      data-testid="photo-anchor-preview"
    >
      {innerContent}
    </div>
  );
};

function useCompactDiscussionViewport(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (typeof window.matchMedia === 'function') {
      return Boolean(window.matchMedia(COMPACT_DISCUSSION_QUERY)?.matches);
    }
    return window.innerWidth < 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia(COMPACT_DISCUSSION_QUERY);
      if (mql) {
        const sync = (): void => {
          setIsCompact(Boolean(mql.matches));
        };
        sync();
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', sync);
          return () => {
            mql.removeEventListener('change', sync);
          };
        }
      }
    }
    const onResize = (): void => {
      setIsCompact(window.innerWidth < 1024);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return isCompact;
}

const DraftComposerCard: React.FC<{
  readonly draft: DiscussionDraftAnchor;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly onCancel: () => void;
  readonly onSubmit: (params: {
    readonly threadKind: DiscussionThreadKind;
    readonly bodyMd: string;
    readonly notifyOnComplete: boolean;
  }) => Promise<void>;
}> = ({ draft, mediaById, baseUrl, onCancel, onSubmit }) => {
  const [threadKind, setThreadKind] = useState<DiscussionThreadKind>(draft.threadKind);
  const [bodyMd, setBodyMd] = useState('');
  const [notifyOnComplete, setNotifyOnComplete] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const handleSubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = bodyMd.trim();
    if (!trimmed || submitting) {
      return;
    }
    setSubmitting(true);
    setSubmitError(null);
    try {
      await onSubmit({
        threadKind,
        bodyMd: trimmed,
        notifyOnComplete: threadKind === 'research_request' ? notifyOnComplete : false,
      });
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : 'Unable to save note.');
      setSubmitting(false);
    }
  };

  return (
    <article
      className={cx(
        styles,
        threadKind === 'research_request'
          ? 'discussion-card discussion-card-active discussion-card-research'
          : 'discussion-card discussion-card-active'
      )}
      aria-label="New discussion draft"
    >
      <div className={cx(styles, 'discussion-card-top')}>
        <span
          className={cx(
            styles,
            threadKind === 'research_request'
              ? 'discussion-kind-chip discussion-kind-research'
              : 'discussion-kind-chip discussion-kind-comment'
          )}
        >
          {threadKind === 'research_request' ? 'New Research Request' : 'New Comment'}
        </span>
        {draft.label && <span className={cx(styles, 'discussion-role-chip')}>{draft.label}</span>}
      </div>

      {draft.anchor.kind === 'text_quote' && (
        <blockquote className={cx(styles, 'discussion-quote-preview')}>“{draft.anchor.exact}”</blockquote>
      )}
      {draft.anchor.kind === 'media_region' && (
        <MediaRegionAnchorCard
          anchor={draft.anchor}
          media={mediaById.get(draft.anchor.media_id)}
          baseUrl={baseUrl}
          isResearch={threadKind === 'research_request'}
        />
      )}

      <form
        className={cx(styles, 'discussion-form')}
        onSubmit={(event) => {
          void handleSubmit(event);
        }}
      >
        <div className={cx(styles, 'discussion-mode-row')} role="group" aria-label="Note type">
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
          <span className={cx(styles, 'visually-hidden')}>
            {threadKind === 'research_request' ? 'Research question' : 'Family comment'}
          </span>
          <textarea
            className={cx(styles, 'discussion-textarea')}
            placeholder={
              threadKind === 'research_request'
                ? 'What should a family researcher verify or investigate?'
                : 'Share a family memory, detail, or note about this passage…'
            }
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
            {submitting ? 'Saving…' : threadKind === 'research_request' ? 'Submit Request' : 'Post Comment'}
          </button>
          <button
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            disabled={submitting}
            onClick={onCancel}
          >
            Cancel
          </button>
        </div>
      </form>
    </article>
  );
};

const ThreadCommentRow: React.FC<{
  readonly comment: DiscussionComment;
  readonly linkedSources: ResolvedDiscussionThread['thread']['linked_sources'];
  readonly canDelete: boolean;
  readonly confirmingDelete: boolean;
  readonly deleting: boolean;
  readonly onRequestDelete: (commentId: string) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (commentId: string) => Promise<void>;
}> = ({
  comment,
  linkedSources,
  canDelete,
  confirmingDelete,
  deleting,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) => {
  if (comment.deleted_at !== null) {
    return null;
  }

  return (
    <li className={cx(styles, 'discussion-comment-item')}>
      <div className={cx(styles, 'discussion-comment-meta')}>
        <span className={cx(styles, 'discussion-comment-author')}>
          <span>{comment.author_name}</span>
          <span className={cx(styles, 'discussion-role-chip')}>
            {formatDiscussionAuthorRoleLabel(comment.author_role)}
          </span>
        </span>
        <time dateTime={comment.created_at}>{formatDiscussionTimestamp(comment.created_at)}</time>
      </div>

      {comment.is_resolution ? (
        <div className={cx(styles, 'discussion-resolution-box')}>
          <span className={cx(styles, 'discussion-resolution-heading')}>Resolution</span>
          <p className={cx(styles, 'discussion-comment-body')}>{comment.body_md}</p>
          {linkedSources.length > 0 && (
            <div role="group" className={cx(styles, 'discussion-source-chips')} aria-label="Linked sources">
              {linkedSources.map((src) => (
                <span key={src.id} className={cx(styles, 'discussion-source-chip')}>
                  {src.title}
                </span>
              ))}
            </div>
          )}
        </div>
      ) : (
        <p className={cx(styles, 'discussion-comment-body')}>{comment.body_md}</p>
      )}

      {canDelete && (
        <div className={cx(styles, 'discussion-confirm-row')}>
          {confirmingDelete ? (
            <>
              <span>Delete this comment?</span>
              <button
                type="button"
                className={cx(styles, 'discussion-danger-btn')}
                disabled={deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  void onConfirmDelete(comment.comment_id);
                }}
              >
                {deleting ? 'Deleting…' : 'Confirm Delete'}
              </button>
              <button
                type="button"
                className={cx(styles, 'discussion-secondary-btn')}
                disabled={deleting}
                onClick={(event) => {
                  event.stopPropagation();
                  onCancelDelete();
                }}
              >
                Cancel
              </button>
            </>
          ) : (
            <button
              type="button"
              className={cx(styles, 'discussion-subtle-delete-btn')}
              onClick={(event) => {
                event.stopPropagation();
                onRequestDelete(comment.comment_id);
              }}
            >
              Delete
            </button>
          )}
        </div>
      )}
    </li>
  );
};

function resolveThreadBadgePresentation(
  item: ResolvedDiscussionThread,
  fallbackCurrentRevisionId: number
): { readonly label: string; readonly className: string } {
  const { thread, textResolution, mediaResolution } = item;
  const effectiveCurrentRevisionId = item.targetRevisionId || fallbackCurrentRevisionId;
  const badge =
    textResolution !== null
      ? computeTextQuoteRevisionBadge(textResolution, effectiveCurrentRevisionId)
      : mediaResolution !== null
        ? computeThreadRevisionBadge(
            mediaResolution.status === 'anchored',
            mediaResolution.originRevisionId,
            effectiveCurrentRevisionId
          )
        : computeThreadRevisionBadge(true, thread.revision_id, effectiveCurrentRevisionId);

  const className =
    badge.kind === 'outdated'
      ? 'discussion-rev-badge discussion-rev-outdated'
      : badge.kind === 'reanchored'
        ? 'discussion-rev-badge discussion-rev-reanchored'
        : 'discussion-rev-badge discussion-rev-current';

  return { label: badge.label, className };
}

const ThreadAnchorPreview: React.FC<{
  readonly item: ResolvedDiscussionThread;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly canOpenMediaRegion: boolean;
  readonly onOpenMediaRegion: (mediaId: string, threadId: string) => void;
  readonly onViewRevision: (target: RevisionSnapshotTarget) => void;
}> = ({ item, mediaById, baseUrl, canOpenMediaRegion, onOpenMediaRegion, onViewRevision }) => {
  const { thread, isOutdated } = item;

  if (thread.anchor.kind === 'text_quote' && !isOutdated) {
    return (
      <blockquote className={cx(styles, 'discussion-quote-preview')}>“{thread.anchor.exact}”</blockquote>
    );
  }

  if (thread.anchor.kind === 'text_quote' && isOutdated) {
    return (
      <details className={cx(styles, 'discussion-outdated-details')}>
        <summary className={cx(styles, 'discussion-outdated-summary')}>
          Show original quoted passage (Rev #{thread.anchor.revision_id})
        </summary>
        <p className={cx(styles, 'discussion-quote-preview')}>
          {thread.anchor.prefix && (
            <span className={cx(styles, 'discussion-quote-context')}>…{thread.anchor.prefix}</span>
          )}
          <mark className={cx(styles, 'discussion-quote-exact')}>{thread.anchor.exact}</mark>
          {thread.anchor.suffix && (
            <span className={cx(styles, 'discussion-quote-context')}>{thread.anchor.suffix}…</span>
          )}
        </p>
        <div className={cx(styles, 'discussion-outdated-actions')}>
          <button
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            onClick={(event) => {
              onViewRevision({
                revisionId: thread.anchor.revision_id,
                anchor: thread.anchor.kind === 'text_quote' ? thread.anchor : null,
                triggerEl: event.currentTarget,
              });
            }}
          >
            View Rev #{thread.anchor.revision_id}
          </button>
        </div>
      </details>
    );
  }

  const mediaAnchor = thread.anchor.kind === 'media_region' ? thread.anchor : null;

  return (
    <>
      {mediaAnchor && (
        <MediaRegionAnchorCard
          anchor={mediaAnchor}
          media={mediaById.get(mediaAnchor.media_id)}
          baseUrl={baseUrl}
          isResearch={thread.thread_kind === 'research_request'}
          onOpen={
            canOpenMediaRegion
              ? () => {
                  onOpenMediaRegion(mediaAnchor.media_id, thread.thread_id);
                }
              : undefined
          }
        />
      )}
      {isOutdated && (
        <div className={cx(styles, 'discussion-outdated-actions')}>
          <button
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            onClick={(event) => {
              onViewRevision({
                revisionId: thread.anchor.revision_id,
                anchor: null,
                triggerEl: event.currentTarget,
              });
            }}
          >
            View Rev #{thread.anchor.revision_id}
          </button>
        </div>
      )}
    </>
  );
};

const ThreadReplySection: React.FC<{
  readonly threadId: string;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
}> = ({ threadId, onReply }) => {
  const [replyOpen, setReplyOpen] = useState(false);
  const [replyText, setReplyText] = useState('');
  const [replyBusy, setReplyBusy] = useState(false);
  const [replyError, setReplyError] = useState<string | null>(null);

  const handleReplySubmit = async (event: React.FormEvent): Promise<void> => {
    event.preventDefault();
    const trimmed = replyText.trim();
    if (!trimmed || replyBusy) {
      return;
    }
    setReplyBusy(true);
    setReplyError(null);
    try {
      await onReply(threadId, trimmed);
      setReplyText('');
      setReplyOpen(false);
    } catch (err) {
      setReplyError(err instanceof Error ? err.message : 'Unable to post reply.');
    } finally {
      setReplyBusy(false);
    }
  };

  if (!replyOpen) {
    return (
      <div className={cx(styles, 'discussion-form-actions')}>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          onClick={() => {
            setReplyOpen(true);
          }}
        >
          Reply
        </button>
      </div>
    );
  }

  return (
    <form
      className={cx(styles, 'discussion-form')}
      onSubmit={(event) => {
        void handleReplySubmit(event);
      }}
    >
      <label>
        <span className={cx(styles, 'visually-hidden')}>Reply to thread</span>
        <textarea
          className={cx(styles, 'discussion-textarea')}
          placeholder="Write a reply…"
          value={replyText}
          onChange={(event) => {
            setReplyText(event.target.value);
          }}
        />
      </label>
      {replyError && (
        <p className={cx(styles, 'discussion-error-banner')} role="alert">
          {replyError}
        </p>
      )}
      <div className={cx(styles, 'discussion-form-actions')}>
        <button
          type="submit"
          className={cx(styles, 'discussion-primary-btn')}
          disabled={!replyText.trim() || replyBusy}
        >
          {replyBusy ? 'Posting…' : 'Post Reply'}
        </button>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          disabled={replyBusy}
          onClick={() => {
            setReplyOpen(false);
          }}
        >
          Cancel
        </button>
      </div>
    </form>
  );
};

const DiscussionThreadCard: React.FC<{
  readonly item: ResolvedDiscussionThread;
  readonly currentRevisionId: number;
  readonly isActive: boolean;
  readonly canContribute: boolean;
  readonly isAdmin: boolean;
  readonly currentUserName: string | null;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly canOpenMediaRegion: boolean;
  readonly onSelect: (threadId: string) => void;
  readonly onHover: (threadId: string | null) => void;
  readonly onOpenMediaRegion: (mediaId: string, threadId: string) => void;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
  readonly onDeleteComment: (commentId: string) => Promise<void>;
  readonly onViewRevision: (target: RevisionSnapshotTarget) => void;
}> = ({
  item,
  currentRevisionId,
  isActive,
  canContribute,
  isAdmin,
  currentUserName,
  mediaById,
  baseUrl,
  canOpenMediaRegion,
  onSelect,
  onHover,
  onOpenMediaRegion,
  onReply,
  onDeleteComment,
  onViewRevision,
}) => {
  const { thread, isOutdated } = item;
  const [confirmDeleteId, setConfirmDeleteId] = useState<string | null>(null);
  const [deleteBusy, setDeleteBusy] = useState(false);

  const badge = resolveThreadBadgePresentation(item, currentRevisionId);
  const cardClasses = [
    'discussion-card',
    isActive ? 'discussion-card-active' : '',
    thread.thread_kind === 'research_request' ? 'discussion-card-research' : '',
    isOutdated ? 'discussion-card-outdated' : '',
  ]
    .filter(Boolean)
    .join(' ');

  const handleConfirmDelete = async (commentId: string): Promise<void> => {
    setDeleteBusy(true);
    try {
      await onDeleteComment(commentId);
      setConfirmDeleteId(null);
    } finally {
      setDeleteBusy(false);
    }
  };

  return (
    <article
      id={`discussion-thread-${thread.thread_id}`}
      data-thread-id={thread.thread_id}
      className={cx(styles, cardClasses)}
    >
      <div className={cx(styles, 'discussion-card-top')}>
        <div className={cx(styles, 'discussion-chip-row')}>
          <button
            type="button"
            aria-pressed={isActive}
            className={cx(
              styles,
              thread.thread_kind === 'research_request'
                ? 'discussion-kind-chip discussion-kind-research'
                : 'discussion-kind-chip discussion-kind-comment'
            )}
            onMouseEnter={() => {
              onHover(thread.thread_id);
            }}
            onMouseLeave={() => {
              onHover(null);
            }}
            onFocus={() => {
              onHover(thread.thread_id);
            }}
            onBlur={() => {
              onHover(null);
            }}
            onClick={() => {
              onSelect(thread.thread_id);
            }}
          >
            {thread.thread_kind === 'research_request' ? 'Research Request' : 'Comment'}
          </button>
          {thread.thread_kind === 'research_request' && (
            <span
              className={cx(
                styles,
                thread.status === 'answered'
                  ? 'discussion-status-chip discussion-status-answered'
                  : 'discussion-status-chip'
              )}
            >
              {formatDiscussionStatusLabel(thread.status)}
            </span>
          )}
        </div>
        <div className={cx(styles, 'discussion-card-top-right')}>
          <span className={cx(styles, badge.className)}>{badge.label}</span>
          <CopyThreadLinkButton threadId={thread.thread_id} />
        </div>
      </div>

      <ThreadAnchorPreview
        item={item}
        mediaById={mediaById}
        baseUrl={baseUrl}
        canOpenMediaRegion={canOpenMediaRegion}
        onOpenMediaRegion={onOpenMediaRegion}
        onViewRevision={onViewRevision}
      />

      <ul className={cx(styles, 'discussion-comments-list')}>
        {thread.comments.map((comment) => {
          const canDelete =
            isAdmin || (canContribute && currentUserName !== null && comment.author_name === currentUserName);
          return (
            <ThreadCommentRow
              key={comment.comment_id}
              comment={comment}
              linkedSources={thread.linked_sources}
              canDelete={canDelete}
              confirmingDelete={confirmDeleteId === comment.comment_id}
              deleting={deleteBusy}
              onRequestDelete={setConfirmDeleteId}
              onCancelDelete={() => {
                setConfirmDeleteId(null);
              }}
              onConfirmDelete={handleConfirmDelete}
            />
          );
        })}
      </ul>

      {canContribute && <ThreadReplySection threadId={thread.thread_id} onReply={onReply} />}
    </article>
  );
};

const DiscussionRailThreadGroup: React.FC<{
  readonly title: string;
  readonly items: readonly ResolvedDiscussionThread[];
  readonly currentRevisionId: number;
  readonly activeThreadId: string | null;
  readonly canContribute: boolean;
  readonly isAdmin: boolean;
  readonly currentUserName: string | null;
  readonly mediaById: ReadonlyMap<string, MediaItem>;
  readonly baseUrl?: string | undefined;
  readonly canOpenMediaRegion: boolean;
  readonly onSelect: (threadId: string) => void;
  readonly onHover: (threadId: string | null) => void;
  readonly onOpenMediaRegion: (mediaId: string, threadId: string) => void;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
  readonly onDeleteComment: (commentId: string) => Promise<void>;
  readonly onViewRevision: (target: RevisionSnapshotTarget) => void;
}> = ({
  title,
  items,
  currentRevisionId,
  activeThreadId,
  canContribute,
  isAdmin,
  currentUserName,
  mediaById,
  baseUrl,
  canOpenMediaRegion,
  onSelect,
  onHover,
  onOpenMediaRegion,
  onReply,
  onDeleteComment,
  onViewRevision,
}) => {
  if (items.length === 0) {
    return null;
  }
  return (
    <>
      <h3 className={cx(styles, 'discussion-rail-group-title')}>{title}</h3>
      {items.map((item) => (
        <DiscussionThreadCard
          key={item.thread.thread_id}
          item={item}
          currentRevisionId={currentRevisionId}
          isActive={activeThreadId === item.thread.thread_id}
          canContribute={canContribute}
          isAdmin={isAdmin}
          currentUserName={currentUserName}
          mediaById={mediaById}
          baseUrl={baseUrl}
          canOpenMediaRegion={canOpenMediaRegion}
          onSelect={onSelect}
          onHover={onHover}
          onOpenMediaRegion={onOpenMediaRegion}
          onReply={onReply}
          onDeleteComment={onDeleteComment}
          onViewRevision={onViewRevision}
        />
      ))}
    </>
  );
};

function useDesktopDraftAutoFocus(
  desktopDraftWrapRef: React.RefObject<HTMLDivElement | null>,
  activeDraftAnchor: DiscussionDraftAnchor | null,
  isCompactViewport: boolean
): void {
  useEffect(() => {
    if (isCompactViewport || !activeDraftAnchor) {
      return;
    }
    const wrap = desktopDraftWrapRef.current;
    if (!wrap) {
      return;
    }
    wrap.scrollIntoView?.({ behavior: scrollBehaviorForMotion(), block: 'nearest' });
    wrap.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
  }, [activeDraftAnchor, desktopDraftWrapRef, isCompactViewport]);
}

function useActiveThreadAutoScroll(
  activeThreadId: string | null,
  resolvedThreads: readonly ResolvedDiscussionThread[],
  isDiscussionMode: boolean
): void {
  const lastScrolledIdRef = useRef<string | null>(null);
  const hasActiveThread = Boolean(
    activeThreadId && resolvedThreads.some((item) => item.thread.thread_id === activeThreadId)
  );

  useEffect(() => {
    if (!isDiscussionMode || !activeThreadId || !hasActiveThread) {
      if (!activeThreadId) {
        lastScrolledIdRef.current = null;
      }
      return;
    }
    if (lastScrolledIdRef.current === activeThreadId) {
      return;
    }
    const cardEl = document.getElementById(`discussion-thread-${activeThreadId}`);
    if (!cardEl) {
      return;
    }
    lastScrolledIdRef.current = activeThreadId;
    cardEl.scrollIntoView?.({ behavior: scrollBehaviorForMotion(), block: 'nearest' });
  }, [activeThreadId, hasActiveThread, isDiscussionMode]);
}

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

  if (!discussion || !discussion.isAvailable || !discussion.isDiscussionMode) {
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
        currentRevisionId={currentRevisionId}
        activeThreadId={activeThreadId}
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

      <DiscussionRailThreadGroup
        title={`Outdated on Rev #${currentRevisionId} (${outdatedThreads.length})`}
        items={outdatedThreads}
        currentRevisionId={currentRevisionId}
        activeThreadId={activeThreadId}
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

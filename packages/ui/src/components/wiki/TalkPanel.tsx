import type { EntityType, TalkComment } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { useFocusTransition } from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatArchivalTimestamp, formatExactTimestampTitle } from '../../lib/formatTimestamp.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import { StatusAnnouncer, useStatusAnnouncement } from '../StatusAnnouncer.js';
import { isTextareaSubmitShortcut } from './entityForms/fieldTypes.js';
import wikiAuthStyles from './WikiAuth.module.css';
import wikiChromeStyles from './WikiChrome.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface TalkPanelProps {
  entityType: EntityType;
  entityId: string;
  entityTitle?: string;
  initialComments?: readonly TalkComment[];
}

export const TalkPanel: React.FC<TalkPanelProps> = ({
  entityType,
  entityId,
  entityTitle,
  initialComments,
}) => {
  const { dataSource, capabilities, session } = useArchiveData();
  const [comments, setComments] = useState<readonly TalkComment[]>(initialComments ?? []);
  const [loading, setLoading] = useState<boolean>(initialComments === undefined);
  const [bodyMd, setBodyMd] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const headingRef = useRef<HTMLHeadingElement | null>(null);
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const deleteBtnRefs = useRef<Map<number, HTMLButtonElement>>(new Map());
  const { requestFocus } = useFocusTransition();
  const { message: statusMessage, announce } = useStatusAnnouncement();

  const canDeleteForComment = useCallback(
    (comment: TalkComment): boolean =>
      Boolean(dataSource.deleteTalkComment) &&
      capabilities.canEdit &&
      (session?.role === 'admin' || (Boolean(session?.email) && session?.email === comment.author_id)),
    [capabilities.canEdit, dataSource.deleteTalkComment, session?.email, session?.role]
  );

  const loadComments = useCallback(async (): Promise<void> => {
    if (!dataSource.listTalkComments) {
      setLoading(false);
      return;
    }
    setLoading(true);
    setError(null);
    try {
      const items = await dataSource.listTalkComments(entityType, entityId);
      setComments(items);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setLoading(false);
    }
  }, [dataSource, entityType, entityId]);

  useEffect(() => {
    if (initialComments !== undefined) {
      return;
    }
    void loadComments();
  }, [initialComments, loadComments]);

  const submitComment = async (): Promise<void> => {
    const trimmed = bodyMd.trim();
    if (!trimmed || submitting || !dataSource.postTalkComment) {
      return;
    }
    setSubmitting(true);
    setError(null);
    try {
      const created = await dataSource.postTalkComment(entityType, entityId, trimmed);
      const nextCount = comments.length + 1;
      requestFocus([textareaRef, headingRef]);
      setComments((prev) => [...prev, created]);
      setBodyMd('');
      announce(`Family note posted. ${nextCount} ${nextCount === 1 ? 'note' : 'notes'} total.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setSubmitting(false);
    }
  };

  const handleSubmit = async (e: React.FormEvent): Promise<void> => {
    e.preventDefault();
    await submitComment();
  };

  const handleDelete = async (commentId: number): Promise<void> => {
    if (!dataSource.deleteTalkComment) {
      return;
    }
    const deletableIds = comments.filter(canDeleteForComment).map((c) => c.comment_id);
    const currentIdx = deletableIds.indexOf(commentId);
    const nextDeletableId = currentIdx >= 0 ? (deletableIds[currentIdx + 1] ?? null) : null;
    const prevDeletableId = currentIdx > 0 ? (deletableIds[currentIdx - 1] ?? null) : null;

    setDeletingId(commentId);
    setError(null);
    try {
      await dataSource.deleteTalkComment(entityType, entityId, commentId);
      const nextCount = Math.max(0, comments.length - 1);
      requestFocus([
        () => (nextDeletableId !== null ? deleteBtnRefs.current.get(nextDeletableId) : null),
        () => (prevDeletableId !== null ? deleteBtnRefs.current.get(prevDeletableId) : null),
        textareaRef,
        headingRef,
      ]);
      setComments((prev) => prev.filter((c) => c.comment_id !== commentId));
      announce(`Family note deleted. ${nextCount} ${nextCount === 1 ? 'note' : 'notes'} remaining.`);
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  return (
    <section className={cx(wikiPanelStyles, 'wiki-panel')} aria-label={KINLOOM_VOCABULARY.wiki.familyNotes}>
      <StatusAnnouncer message={statusMessage} />
      <div className={cx(wikiPanelStyles, 'wiki-panel-header')}>
        <h2 ref={headingRef} tabIndex={-1}>
          Family Notes{entityTitle ? ` · ${entityTitle}` : ''}
        </h2>
        <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
          {comments.length} note{comments.length === 1 ? '' : 's'}
        </span>
      </div>

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          {error}
        </div>
      )}

      {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading discussion notes…</p>}
      {!loading && comments.length === 0 && (
        <p className={cx(controlStyles, 'empty-ring-note')}>
          No research notes or family discussion on this record yet.
        </p>
      )}

      <div className={cx(wikiPanelStyles, 'wiki-talk-list')}>
        {comments.map((comment) => {
          const canDeleteComment = canDeleteForComment(comment);
          return (
            <article key={comment.comment_id} className={cx(wikiPanelStyles, 'wiki-talk-item')}>
              <div className={cx(wikiPanelStyles, 'wiki-talk-meta')}>
                <div className={cx(wikiPanelStyles, 'wiki-talk-author-line')}>
                  <strong>{comment.author_name}</strong>
                  <time dateTime={comment.created_at} title={formatExactTimestampTitle(comment.created_at)}>
                    {formatArchivalTimestamp(comment.created_at)}
                  </time>
                </div>
                {canDeleteComment && (
                  <button
                    ref={(el) => {
                      if (el) {
                        deleteBtnRefs.current.set(comment.comment_id, el);
                      } else {
                        deleteBtnRefs.current.delete(comment.comment_id);
                      }
                    }}
                    type="button"
                    className={joinClasses(
                      cx(controlStyles, 'pill-btn'),
                      cx(wikiFormStyles, 'wiki-danger-btn')
                    )}
                    disabled={deletingId !== null}
                    onClick={() => {
                      void handleDelete(comment.comment_id);
                    }}
                  >
                    {deletingId === comment.comment_id ? 'Deleting…' : 'Delete'}
                  </button>
                )}
              </div>
              <div className={cx(wikiPanelStyles, 'wiki-talk-body')}>{comment.body_md}</div>
            </article>
          );
        })}
      </div>

      {capabilities.canEdit && dataSource.postTalkComment ? (
        <form
          className={cx(wikiPanelStyles, 'wiki-talk-form')}
          onSubmit={(e) => {
            void handleSubmit(e);
          }}
        >
          <label htmlFor={`talk-input-${entityId}`} className={cx(wikiFormStyles, 'wiki-field-label')}>
            Add a family note or question
          </label>
          <textarea
            ref={textareaRef}
            id={`talk-input-${entityId}`}
            className={cx(wikiFormStyles, 'wiki-textarea')}
            rows={3}
            placeholder="Share a memory, ask a question about a date, or add family context…"
            value={bodyMd}
            onChange={(e) => {
              setBodyMd(e.target.value);
              if (error) {
                setError(null);
              }
            }}
            onKeyDown={(e) => {
              if (isTextareaSubmitShortcut(e.nativeEvent)) {
                e.preventDefault();
                void submitComment();
              }
            }}
            disabled={submitting}
          />
          <div className={cx(wikiPanelStyles, 'wiki-form-actions')}>
            <button
              type="submit"
              className={cx(wikiChromeStyles, 'wiki-btn-primary wiki-btn-sm')}
              disabled={submitting || bodyMd.trim().length === 0}
            >
              {submitting ? 'Posting…' : 'Post Note'}
            </button>
            <span className={cx(wikiPanelStyles, 'wiki-shortcut-hint')}>
              Press <kbd className="kl-kbd">⌘</kbd>/<kbd className="kl-kbd">Ctrl</kbd>+
              <kbd className="kl-kbd">Enter</kbd> to post
            </span>
          </div>
        </form>
      ) : (
        <p className={cx(wikiAuthStyles, 'wiki-hint-text')}>
          Sign in as a family editor to add family notes.
        </p>
      )}
    </section>
  );
};

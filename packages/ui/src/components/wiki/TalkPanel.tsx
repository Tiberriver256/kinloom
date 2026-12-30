import type { EntityType, TalkComment } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { useArchiveData } from '../../context/ArchiveDataContext.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { formatArchivalTimestamp, formatExactTimestampTitle } from '../../lib/formatTimestamp.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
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

const TALK_NOTE_MAX_LENGTH = 8000;
const TALK_NOTE_COUNTER_THRESHOLD = 7200;

const TalkCommentItem: React.FC<{
  readonly comment: TalkComment;
  readonly canDelete: boolean;
  readonly isConfirming: boolean;
  readonly isDeleting: boolean;
  readonly disableActions: boolean;
  readonly onRequestDelete: (commentId: number) => void;
  readonly onCancelDelete: () => void;
  readonly onConfirmDelete: (commentId: number) => void;
}> = ({
  comment,
  canDelete,
  isConfirming,
  isDeleting,
  disableActions,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
}) => (
  <article className={cx(wikiPanelStyles, 'wiki-talk-item')}>
    <div className={cx(wikiPanelStyles, 'wiki-talk-meta')}>
      <div className={cx(wikiPanelStyles, 'wiki-talk-author-line')}>
        <strong>{comment.author_name}</strong>
        <time dateTime={comment.created_at} title={formatExactTimestampTitle(comment.created_at)}>
          {formatArchivalTimestamp(comment.created_at)}
        </time>
      </div>
      {canDelete && !isConfirming && (
        <button
          type="button"
          className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
          disabled={disableActions}
          onClick={() => {
            onRequestDelete(comment.comment_id);
          }}
        >
          Delete
        </button>
      )}
    </div>
    <div className={cx(wikiPanelStyles, 'wiki-talk-body')}>{comment.body_md}</div>
    {canDelete && isConfirming && (
      <div className={cx(wikiPanelStyles, 'wiki-confirm-inline')} role="alert">
        <p className={cx(wikiPanelStyles, 'wiki-confirm-inline-text')}>
          Delete this note permanently? It cannot be restored.
        </p>
        <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
          <button
            type="button"
            className={joinClasses(cx(controlStyles, 'pill-btn'), cx(wikiFormStyles, 'wiki-danger-btn'))}
            disabled={disableActions}
            onClick={() => {
              onConfirmDelete(comment.comment_id);
            }}
          >
            {isDeleting ? 'Deleting…' : 'Delete Note'}
          </button>
          <button
            type="button"
            className={cx(controlStyles, 'pill-btn')}
            disabled={disableActions}
            onClick={onCancelDelete}
          >
            Cancel
          </button>
        </div>
      </div>
    )}
  </article>
);

const TalkComposerFooter: React.FC<{
  readonly entityId: string;
  readonly canPost: boolean;
  readonly hasPostApi: boolean;
  readonly sessionRole: string | undefined;
  readonly bodyMd: string;
  readonly submitting: boolean;
  readonly onChangeBody: (next: string) => void;
  readonly onSubmit: (e: React.FormEvent) => void;
  readonly onShortcutSubmit: () => void;
}> = ({
  entityId,
  canPost,
  hasPostApi,
  sessionRole,
  bodyMd,
  submitting,
  onChangeBody,
  onSubmit,
  onShortcutSubmit,
}) => {
  if (!canPost) {
    const readOnlyNote = !hasPostApi
      ? 'Family notes are read-only in this archive.'
      : sessionRole === 'viewer'
        ? 'Only Editors and Administrators can add Family Notes. Use Family Discussions to post comments or ask a researcher.'
        : 'Sign in with an Editor or Administrator account to add Family Notes.';
    return <p className={cx(wikiAuthStyles, 'wiki-hint-text')}>{readOnlyNote}</p>;
  }

  return (
    <form className={cx(wikiPanelStyles, 'wiki-talk-form')} onSubmit={onSubmit}>
      <label htmlFor={`talk-input-${entityId}`} className={cx(wikiFormStyles, 'wiki-field-label')}>
        Add an internal editor note
      </label>
      <span className={cx(wikiFormStyles, 'wiki-field-helper')}>
        Visible to signed-in family members and invite guests only; never shown publicly and sends no emails.
        Use Family Discussions for research requests.
      </span>
      <textarea
        id={`talk-input-${entityId}`}
        className={cx(wikiFormStyles, 'wiki-textarea')}
        rows={3}
        maxLength={TALK_NOTE_MAX_LENGTH}
        placeholder="Add internal editor context or research notes…"
        value={bodyMd}
        onChange={(e) => {
          onChangeBody(e.target.value);
        }}
        onKeyDown={(e) => {
          if (isTextareaSubmitShortcut(e.nativeEvent)) {
            e.preventDefault();
            onShortcutSubmit();
          }
        }}
        disabled={submitting}
      />
      {bodyMd.length >= TALK_NOTE_COUNTER_THRESHOLD && (
        <span role="status" aria-live="polite" className={cx(wikiFormStyles, 'wiki-field-helper')}>
          {TALK_NOTE_MAX_LENGTH - bodyMd.length} characters remaining
        </span>
      )}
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
  );
};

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
  const [confirmingDeleteId, setConfirmingDeleteId] = useState<number | null>(null);
  const [deletingId, setDeletingId] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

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
      setComments((prev) => [...prev, created]);
      setBodyMd('');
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
    setDeletingId(commentId);
    setError(null);
    try {
      await dataSource.deleteTalkComment(entityType, entityId, commentId);
      setComments((prev) => prev.filter((c) => c.comment_id !== commentId));
      setConfirmingDeleteId((curr) => (curr === commentId ? null : curr));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setDeletingId(null);
    }
  };

  const canDeleteComment = (comment: TalkComment): boolean =>
    Boolean(dataSource.deleteTalkComment) &&
    capabilities.canEdit &&
    (session?.role === 'admin' || (Boolean(session?.email) && session?.email === comment.author_id));

  return (
    <section className={cx(wikiPanelStyles, 'wiki-panel')} aria-label={KINLOOM_VOCABULARY.wiki.familyNotes}>
      <div className={cx(wikiPanelStyles, 'wiki-panel-header')}>
        <h2>Family Notes{entityTitle ? ` · ${entityTitle}` : ''}</h2>
        <span className={cx(wikiPanelStyles, 'wiki-panel-meta')}>
          {comments.length} note{comments.length === 1 ? '' : 's'}
        </span>
      </div>

      {error && (
        <div className={cx(wikiPanelStyles, 'wiki-status-banner is-error')} role="alert">
          {error}
        </div>
      )}

      {loading && <p className={cx(controlStyles, 'empty-ring-note')}>Loading family notes…</p>}
      {!loading && comments.length === 0 && (
        <p className={cx(controlStyles, 'empty-ring-note')}>No editor notes on this record yet.</p>
      )}

      <div className={cx(wikiPanelStyles, 'wiki-talk-list')}>
        {comments.map((comment) => (
          <TalkCommentItem
            key={comment.comment_id}
            comment={comment}
            canDelete={canDeleteComment(comment)}
            isConfirming={confirmingDeleteId === comment.comment_id}
            isDeleting={deletingId === comment.comment_id}
            disableActions={deletingId !== null}
            onRequestDelete={setConfirmingDeleteId}
            onCancelDelete={() => {
              setConfirmingDeleteId(null);
            }}
            onConfirmDelete={(commentId) => {
              void handleDelete(commentId);
            }}
          />
        ))}
      </div>

      <TalkComposerFooter
        entityId={entityId}
        canPost={Boolean(capabilities.canEdit && dataSource.postTalkComment)}
        hasPostApi={Boolean(dataSource.postTalkComment)}
        sessionRole={session?.role}
        bodyMd={bodyMd}
        submitting={submitting}
        onChangeBody={(next) => {
          setBodyMd(next);
          if (error) {
            setError(null);
          }
        }}
        onSubmit={(e) => {
          void handleSubmit(e);
        }}
        onShortcutSubmit={() => {
          void submitComment();
        }}
      />
    </section>
  );
};

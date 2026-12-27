import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import styles from './Discussions.module.css';

export interface ThreadReplySectionProps {
  readonly threadId: string;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
}

export const ThreadReplySection: React.FC<ThreadReplySectionProps> = ({ threadId, onReply }) => {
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

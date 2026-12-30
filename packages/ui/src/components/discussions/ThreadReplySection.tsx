import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import styles from './Discussions.module.css';

const REPLY_MAX_LENGTH = 4000;
const REPLY_COUNTER_THRESHOLD = 3600;

export interface ThreadReplySectionProps {
  readonly threadId: string;
  readonly isAnsweredResearch?: boolean | undefined;
  readonly onReply: (threadId: string, bodyMd: string) => Promise<void>;
}

export const ThreadReplySection: React.FC<ThreadReplySectionProps> = ({
  threadId,
  isAnsweredResearch = false,
  onReply,
}) => {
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
          maxLength={REPLY_MAX_LENGTH}
          placeholder={
            isAnsweredResearch
              ? 'Add a follow-up reply (does not reopen this request or email the researcher)…'
              : 'Write a reply…'
          }
          value={replyText}
          onChange={(event) => {
            setReplyText(event.target.value);
          }}
        />
        {replyText.length >= REPLY_COUNTER_THRESHOLD && (
          <span role="status" aria-live="polite" className={cx(styles, 'discussion-callout-hint')}>
            {REPLY_MAX_LENGTH - replyText.length} characters remaining
          </span>
        )}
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

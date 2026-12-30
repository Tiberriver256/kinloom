import type { DiscussionThreadKind } from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { cx } from '../../lib/cx.js';
import styles from './Discussions.module.css';

const DISCUSSION_BODY_MAX_LENGTH = 4000;
const DISCUSSION_BODY_COUNTER_THRESHOLD = 3600;

export interface DiscussionComposerSubmitPayload {
  readonly threadKind: DiscussionThreadKind;
  readonly bodyMd: string;
  readonly notifyOnComplete: boolean;
}

export interface DiscussionComposerFormProps {
  readonly threadKind?: DiscussionThreadKind | undefined;
  readonly defaultThreadKind?: DiscussionThreadKind | undefined;
  readonly onThreadKindChange?: ((kind: DiscussionThreadKind) => void) | undefined;
  readonly formRef?: React.Ref<HTMLFormElement> | undefined;
  readonly modeGroupLabel: string;
  readonly textareaLabel: string;
  readonly textareaPlaceholder: string;
  readonly submitLabel: string;
  readonly fallbackErrorMessage: string;
  readonly resetBodyOnSuccess?: boolean | undefined;
  readonly onCancel: () => void;
  readonly onSubmit: (params: DiscussionComposerSubmitPayload) => Promise<void>;
}

export const DiscussionComposerForm: React.FC<DiscussionComposerFormProps> = ({
  threadKind,
  defaultThreadKind = 'comment',
  onThreadKindChange,
  formRef,
  modeGroupLabel,
  textareaLabel,
  textareaPlaceholder,
  submitLabel,
  fallbackErrorMessage,
  resetBodyOnSuccess = false,
  onCancel,
  onSubmit,
}) => {
  const { researchEmailOptOut } = useDiscussionsClient();
  const [uncontrolledThreadKind, setUncontrolledThreadKind] =
    useState<DiscussionThreadKind>(defaultThreadKind);
  const [bodyMd, setBodyMd] = useState('');
  const [notifyOnComplete, setNotifyOnComplete] = useState(() => researchEmailOptOut !== true);
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);

  const activeThreadKind = threadKind ?? uncontrolledThreadKind;
  const globallyOptedOut = researchEmailOptOut === true;
  const effectiveNotify = !globallyOptedOut && notifyOnComplete;

  const handleThreadKindChange = (nextKind: DiscussionThreadKind): void => {
    if (threadKind === undefined) {
      setUncontrolledThreadKind(nextKind);
    }
    onThreadKindChange?.(nextKind);
  };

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
        threadKind: activeThreadKind,
        bodyMd: trimmed,
        notifyOnComplete: activeThreadKind === 'research_request' ? effectiveNotify : false,
      });
      if (resetBodyOnSuccess) {
        setBodyMd('');
      }
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : fallbackErrorMessage);
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <form
      ref={formRef ?? null}
      className={cx(styles, 'discussion-form')}
      onSubmit={(event) => {
        void handleSubmit(event);
      }}
    >
      <div className={cx(styles, 'discussion-mode-row')} role="group" aria-label={modeGroupLabel}>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          aria-pressed={activeThreadKind === 'comment'}
          onClick={() => {
            handleThreadKindChange('comment');
          }}
        >
          Family Comment
        </button>
        <button
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          aria-pressed={activeThreadKind === 'research_request'}
          onClick={() => {
            handleThreadKindChange('research_request');
          }}
        >
          Research Request
        </button>
      </div>

      <label>
        <span className={cx(styles, 'visually-hidden')}>{textareaLabel}</span>
        <textarea
          className={cx(styles, 'discussion-textarea')}
          maxLength={DISCUSSION_BODY_MAX_LENGTH}
          placeholder={textareaPlaceholder}
          value={bodyMd}
          onChange={(event) => {
            setBodyMd(event.target.value);
          }}
        />
        {bodyMd.length >= DISCUSSION_BODY_COUNTER_THRESHOLD && (
          <span role="status" aria-live="polite" className={cx(styles, 'discussion-callout-hint')}>
            {DISCUSSION_BODY_MAX_LENGTH - bodyMd.length} characters remaining
          </span>
        )}
      </label>

      {activeThreadKind === 'research_request' &&
        (globallyOptedOut ? (
          <p className={cx(styles, 'discussion-guest-note')}>
            Research emails are turned off in your account menu. Turn them on to receive an email when this
            request is answered.
          </p>
        ) : (
          <label className={cx(styles, 'discussion-checkbox-label')}>
            <input
              type="checkbox"
              checked={effectiveNotify}
              onChange={(event) => {
                setNotifyOnComplete(event.target.checked);
              }}
            />
            <span>Notify me by email when answered</span>
          </label>
        ))}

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
          {submitting ? 'Saving…' : submitLabel}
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
  );
};

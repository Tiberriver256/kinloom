import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { useLocation } from 'react-router-dom';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { cx } from '../../lib/cx.js';
import { buildDiscussionThreadUrl } from '../../lib/discussionModel.js';
import { copyToClipboard } from '../shareHelpers.js';
import { useOptionalDiscussionMode } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

const COPIED_RESET_DELAY_MS = 2500;

export interface CopyThreadLinkButtonProps {
  readonly threadId: string;
}

export const CopyThreadLinkButton: React.FC<CopyThreadLinkButtonProps> = ({ threadId }) => {
  const location = useLocation();
  const archiveData = useOptionalArchiveData();
  const discussion = useOptionalDiscussionMode();
  const [copied, setCopied] = useState(false);
  const [manualCopyUrl, setManualCopyUrl] = useState<string | null>(null);
  const [standaloneAnnouncement, setStandaloneAnnouncement] = useState('');
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isMountedRef = useRef(true);
  const fallbackInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
      if (timerRef.current !== null) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, []);

  useEffect(() => {
    if (manualCopyUrl !== null) {
      fallbackInputRef.current?.focus();
      fallbackInputRef.current?.select();
    }
  }, [manualCopyUrl]);

  const reportStatus = (message: string): void => {
    if (discussion) {
      discussion.announce(message);
    } else {
      setStandaloneAnnouncement((prev) => (prev === message ? `${message}\u00A0` : message));
    }
  };

  const handleCopyClick = async (event: React.MouseEvent<HTMLButtonElement>): Promise<void> => {
    event.stopPropagation();
    const origin = typeof window !== 'undefined' ? window.location.origin : '';
    const livingPerson =
      discussion?.entityType === 'person'
        ? archiveData?.bundle?.people.find(
            (person) =>
              person.id === discussion.entityId && (person.is_living || person.full_name === 'Living')
          )
        : undefined;
    const url = buildDiscussionThreadUrl({
      pathname: location.pathname,
      search: location.search,
      threadId,
      baseUrl: archiveData?.baseUrl,
      origin,
      opaquePersonId: livingPerson?.id,
    });
    const ok = await copyToClipboard(url);
    if (!isMountedRef.current) {
      return;
    }
    if (timerRef.current !== null) {
      clearTimeout(timerRef.current);
      timerRef.current = null;
    }
    if (ok) {
      setManualCopyUrl(null);
      setCopied(true);
      reportStatus('Discussion link copied to clipboard.');
      timerRef.current = setTimeout(() => {
        timerRef.current = null;
        if (isMountedRef.current) {
          setCopied(false);
        }
      }, COPIED_RESET_DELAY_MS);
    } else {
      setCopied(false);
      setManualCopyUrl(url);
      reportStatus('Clipboard unavailable. Select the link to copy.');
    }
  };

  return (
    <div className={cx(styles, 'discussion-copy-link-wrap')}>
      <button
        type="button"
        className={cx(
          styles,
          copied ? 'discussion-copy-link-btn discussion-copy-link-btn-copied' : 'discussion-copy-link-btn'
        )}
        data-testid={`copy-thread-link-${threadId}`}
        onClick={(event) => {
          void handleCopyClick(event);
        }}
      >
        <svg
          width="14"
          height="14"
          viewBox="0 0 16 16"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.6"
          strokeLinecap="round"
          strokeLinejoin="round"
          aria-hidden="true"
        >
          <path d="M6.5 9.5a3.5 3.5 0 0 0 4.95 0l1.75-1.75a3.5 3.5 0 0 0-4.95-4.95L7.2 3.85" />
          <path d="M9.5 6.5a3.5 3.5 0 0 0-4.95 0L2.8 8.25a3.5 3.5 0 0 0 4.95 4.95l1.05-1.05" />
        </svg>
        <span>{copied ? 'Copied' : 'Copy link'}</span>
      </button>
      {!discussion && (
        <span className={cx(styles, 'visually-hidden')} role="status" aria-live="polite" aria-atomic="true">
          {standaloneAnnouncement}
        </span>
      )}
      {manualCopyUrl !== null && (
        <input
          ref={fallbackInputRef}
          type="text"
          readOnly
          translate="no"
          spellCheck={false}
          value={manualCopyUrl}
          aria-label="Direct thread link"
          className={cx(styles, 'discussion-copy-fallback-input')}
          onClick={(event) => {
            event.stopPropagation();
            event.currentTarget.select();
          }}
          onFocus={(event) => {
            event.currentTarget.select();
          }}
        />
      )}
    </div>
  );
};

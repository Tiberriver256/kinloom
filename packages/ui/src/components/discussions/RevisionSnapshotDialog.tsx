import { reanchorTextQuote, resolveHighlightSegments, type TextQuoteAnchor } from '@kinloom/core';
import type React from 'react';
import { useEffect, useEffectEvent, useId, useRef, useState } from 'react';
import { useOptionalArchiveData } from '../../context/ArchiveDataContext.js';
import { useDiscussionsClient } from '../../context/DiscussionsClientContext.js';
import { cx } from '../../lib/cx.js';
import {
  extractSnapshotFieldText,
  formatDiscussionTimestamp,
  type RevisionSnapshotResponse,
} from '../../lib/discussionModel.js';
import { extractArchivalMarkdownPlainText } from '../ArchivalMarkdown.js';
import styles from './Discussions.module.css';

export interface RevisionSnapshotTarget {
  readonly revisionId: number;
  readonly anchor: TextQuoteAnchor | null;
  readonly triggerEl: HTMLButtonElement | null;
}

export interface RevisionSnapshotDialogProps {
  readonly target: RevisionSnapshotTarget | null;
  readonly onClose: () => void;
}

function resolveSnapshotDisplayText(
  snapshot: RevisionSnapshotResponse | null,
  anchor: TextQuoteAnchor | null,
  archiveData: ReturnType<typeof useOptionalArchiveData>
): string {
  if (!snapshot) {
    return '';
  }
  const rawFieldText = extractSnapshotFieldText(snapshot.data, anchor?.field ?? 'biography', anchor?.exact);
  if (snapshot.entity_type !== 'narrative' || rawFieldText.length === 0) {
    return rawFieldText;
  }
  return extractArchivalMarkdownPlainText(rawFieldText, {
    ...(archiveData?.peopleById ? { peopleById: archiveData.peopleById } : {}),
    ...(archiveData?.placesById ? { placesById: archiveData.placesById } : {}),
  });
}

export const RevisionSnapshotDialog: React.FC<RevisionSnapshotDialogProps> = ({ target, onClose }) => {
  const { client } = useDiscussionsClient();
  const archiveData = useOptionalArchiveData();
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const [snapshot, setSnapshot] = useState<RevisionSnapshotResponse | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const emitClose = useEffectEvent(onClose);

  useEffect(() => {
    if (target) {
      triggerRef.current = target.triggerEl;
    }
  }, [target]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }
    if (!target) {
      if (dialog.open && typeof dialog.close === 'function') {
        dialog.close();
      }
      return undefined;
    }

    dialog.setAttribute('closedby', 'any');
    let usedNativeModal = false;
    if (typeof dialog.showModal === 'function' && !dialog.open) {
      try {
        dialog.showModal();
        usedNativeModal = true;
      } catch {
        dialog.setAttribute('open', '');
      }
    } else if (!dialog.open) {
      dialog.setAttribute('open', '');
    }
    closeBtnRef.current?.focus();

    let closed = false;
    const finishClose = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      const returnTarget = triggerRef.current;
      emitClose();
      if (returnTarget && returnTarget.isConnected) {
        returnTarget.focus();
      }
    };

    const requestClose = (): void => {
      if (usedNativeModal && typeof dialog.close === 'function' && dialog.open) {
        dialog.close();
        if (dialog.hasAttribute('open')) {
          dialog.removeAttribute('open');
        }
        finishClose();
        return;
      }
      dialog.removeAttribute('open');
      finishClose();
    };

    const handleKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        requestClose();
      }
    };

    // Light-dismiss fallback for browsers without native `closedby="any"` support (Safari).
    let pressedOutside = false;
    const isOutside = (event: PointerEvent): boolean => {
      const rect = dialog.getBoundingClientRect();
      return (
        rect.width > 0 &&
        rect.height > 0 &&
        (event.clientX < rect.left ||
          event.clientX > rect.right ||
          event.clientY < rect.top ||
          event.clientY > rect.bottom)
      );
    };
    const handlePointerDown = (event: PointerEvent): void => {
      pressedOutside = isOutside(event);
    };
    const handlePointerUp = (event: PointerEvent): void => {
      if (pressedOutside && isOutside(event)) {
        requestClose();
      }
      pressedOutside = false;
    };

    dialog.addEventListener('close', finishClose);
    dialog.addEventListener('keydown', handleKeyDown);
    const hasClosedBy = typeof HTMLDialogElement !== 'undefined' && 'closedBy' in HTMLDialogElement.prototype;
    if (!hasClosedBy) {
      dialog.addEventListener('pointerdown', handlePointerDown);
      dialog.addEventListener('pointerup', handlePointerUp);
    }

    return () => {
      dialog.removeEventListener('close', finishClose);
      dialog.removeEventListener('keydown', handleKeyDown);
      if (!hasClosedBy) {
        dialog.removeEventListener('pointerdown', handlePointerDown);
        dialog.removeEventListener('pointerup', handlePointerUp);
      }
    };
  }, [target]);

  useEffect(() => {
    if (!target) {
      setSnapshot(null);
      setError(null);
      setLoading(false);
      return undefined;
    }
    const controller = new AbortController();
    setLoading(true);
    setError(null);
    setSnapshot(null);

    void client
      .getRevisionSnapshot(target.revisionId, { signal: controller.signal })
      .then((res) => {
        if (!controller.signal.aborted) {
          setSnapshot(res);
          setLoading(false);
        }
      })
      .catch((err: unknown) => {
        if (!controller.signal.aborted) {
          setError(err instanceof Error ? err.message : 'Unable to load historical revision.');
          setLoading(false);
        }
      });

    return () => {
      controller.abort();
    };
  }, [client, target]);

  if (!target) {
    return null;
  }

  const handleCloseClick = (): void => {
    const dialog = dialogRef.current;
    if (dialog && typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
      return;
    }
    const returnTarget = triggerRef.current;
    onClose();
    if (returnTarget && returnTarget.isConnected) {
      returnTarget.focus();
    }
  };

  const fieldText = resolveSnapshotDisplayText(snapshot, target.anchor, archiveData);
  const reanchored =
    snapshot && target.anchor ? reanchorTextQuote(fieldText, target.anchor, target.revisionId) : null;
  const segments =
    fieldText.length > 0 && reanchored?.status === 'anchored'
      ? resolveHighlightSegments(fieldText, [
          {
            threadId: 'historical',
            start: reanchored.start,
            end: reanchored.end,
            threadKind: 'comment',
            status: 'open',
          },
        ])
      : null;

  return (
    <dialog ref={dialogRef} className={cx(styles, 'revision-dialog')} aria-labelledby={titleId}>
      <header className={cx(styles, 'revision-dialog-header')}>
        <h1 id={titleId} className={cx(styles, 'revision-dialog-title')}>
          Revision #{target.revisionId} Snapshot
        </h1>
        <button
          ref={closeBtnRef}
          type="button"
          className={cx(styles, 'discussion-secondary-btn')}
          onClick={handleCloseClick}
        >
          Close
        </button>
      </header>

      <div className={cx(styles, 'revision-dialog-body')}>
        {loading && <p className={cx(styles, 'discussion-comment-body')}>Loading historical revision…</p>}
        {error && (
          <p className={cx(styles, 'discussion-error-banner')} role="alert">
            {error}
          </p>
        )}
        {snapshot && (
          <>
            <div className={cx(styles, 'revision-dialog-meta')}>
              <span>Rev #{snapshot.revision_id}</span>
              <span>{formatDiscussionTimestamp(snapshot.created_at)}</span>
              {snapshot.summary && <span>{snapshot.summary}</span>}
            </div>
            <div className={cx(styles, 'revision-dialog-snapshot')}>
              {segments
                ? segments.map((seg) =>
                    seg.primaryThreadId ? (
                      <mark key={`${seg.start}-${seg.end}`} className={cx(styles, 'discussion-quote-exact')}>
                        {seg.text}
                      </mark>
                    ) : (
                      <span key={`${seg.start}-${seg.end}`}>{seg.text}</span>
                    )
                  )
                : fieldText || 'No text snapshot available for this revision.'}
            </div>
          </>
        )}
      </div>
    </dialog>
  );
};

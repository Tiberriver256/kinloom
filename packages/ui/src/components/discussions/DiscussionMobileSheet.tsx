import type React from 'react';
import { useEffect, useEffectEvent, useId, useRef } from 'react';
import { cx } from '../../lib/cx.js';
import type { DiscussionDraftAnchor, ResolvedDiscussionThread } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export interface DiscussionMobileSheetProps {
  readonly draftAnchor: DiscussionDraftAnchor | null;
  readonly activeThread: ResolvedDiscussionThread | null;
  readonly canContribute: boolean;
  readonly onClose: () => void;
  readonly renderDraftCard: (draft: DiscussionDraftAnchor) => React.ReactNode;
  readonly renderThreadCard: (item: ResolvedDiscussionThread) => React.ReactNode;
}

/**
 * Native top-layer `<dialog>` bottom-sheet for compact/mobile viewports (< 1024px)
 * where `DiscussionMarginRail` stacks below the main article. Opens immediately inside
 * the viewport on "Comment on section", text-selection actions, or inline `<mark>` taps.
 */
export const DiscussionMobileSheet: React.FC<DiscussionMobileSheetProps> = ({
  draftAnchor,
  activeThread,
  canContribute,
  onClose,
  renderDraftCard,
  renderThreadCard,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const invokerRef = useRef<HTMLElement | null>(null);
  const emitClose = useEffectEvent(onClose);

  const showingDraft = Boolean(draftAnchor && canContribute);
  const isOpen = showingDraft || activeThread !== null;

  useEffect(() => {
    if (!isOpen) {
      const dialog = dialogRef.current;
      if (dialog?.open) {
        if (typeof dialog.close === 'function') {
          dialog.close();
        } else {
          dialog.removeAttribute('open');
        }
      }
      const returnTarget = invokerRef.current;
      invokerRef.current = null;
      if (returnTarget && returnTarget !== document.body && returnTarget.isConnected) {
        returnTarget.focus({ preventScroll: true });
      }
      return undefined;
    }
    const dialog = dialogRef.current;
    if (!dialog) {
      return undefined;
    }

    if (
      typeof document !== 'undefined' &&
      document.activeElement instanceof HTMLElement &&
      !dialog.contains(document.activeElement)
    ) {
      invokerRef.current = document.activeElement;
    }

    let usedNativeModal = false;
    if (typeof dialog.showModal === 'function') {
      if (!dialog.open) {
        try {
          dialog.showModal();
          usedNativeModal = true;
        } catch {
          dialog.setAttribute('open', '');
        }
      } else {
        usedNativeModal = true;
      }
    } else if (!dialog.open) {
      dialog.setAttribute('open', '');
    }

    // Defer closedby="any" until the frame after showModal() so the triggering tap/click
    // outside the bottom-sheet bounds never light-dismisses the dialog on the same event tick.
    const closedByRaf = window.requestAnimationFrame(() => {
      if (dialog.open) {
        dialog.setAttribute('closedby', 'any');
      }
    });

    const focusTarget = dialog.querySelector<HTMLElement>('textarea') ?? closeBtnRef.current;
    focusTarget?.focus({ preventScroll: true });

    let closed = false;
    const finishClose = (): void => {
      if (closed) {
        return;
      }
      closed = true;
      const returnTarget = invokerRef.current;
      invokerRef.current = null;
      emitClose();
      if (returnTarget && returnTarget !== document.body && returnTarget.isConnected) {
        returnTarget.focus({ preventScroll: true });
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
      window.cancelAnimationFrame(closedByRaf);
      dialog.removeEventListener('close', finishClose);
      dialog.removeEventListener('keydown', handleKeyDown);
      if (!hasClosedBy) {
        dialog.removeEventListener('pointerdown', handlePointerDown);
        dialog.removeEventListener('pointerup', handlePointerUp);
      }
    };
  }, [isOpen, draftAnchor, activeThread]);

  if (!isOpen) {
    return null;
  }

  const handleCloseClick = (): void => {
    const dialog = dialogRef.current;
    if (dialog && typeof dialog.close === 'function' && dialog.open) {
      dialog.close();
    }
    onClose();
  };

  const sheetTitle = showingDraft
    ? draftAnchor?.threadKind === 'research_request'
      ? 'Ask a Researcher'
      : 'Add Family Comment'
    : activeThread?.thread.thread_kind === 'research_request'
      ? 'Research Request'
      : 'Family Discussion';

  return (
    <dialog
      ref={dialogRef}
      className={cx(styles, 'discussion-mobile-sheet')}
      aria-labelledby={titleId}
      data-testid="discussion-mobile-sheet"
    >
      <header className={cx(styles, 'discussion-mobile-sheet-header')}>
        <span className={cx(styles, 'discussion-mobile-sheet-pill')} aria-hidden="true" />
        <div className={cx(styles, 'discussion-mobile-sheet-title-row')}>
          <h1 id={titleId} className={cx(styles, 'discussion-mobile-sheet-title')}>
            {sheetTitle}
          </h1>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(styles, 'discussion-secondary-btn')}
            onClick={handleCloseClick}
          >
            Close
          </button>
        </div>
      </header>
      <div className={cx(styles, 'discussion-mobile-sheet-body')}>
        {showingDraft && draftAnchor
          ? renderDraftCard(draftAnchor)
          : activeThread
            ? renderThreadCard(activeThread)
            : null}
      </div>
    </dialog>
  );
};

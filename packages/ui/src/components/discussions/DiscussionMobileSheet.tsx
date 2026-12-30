import type { DiscussionThreadKind } from '@kinloom/core';
import type React from 'react';
import { useId, useRef } from 'react';
import { useNativeModalDialog } from '../../hooks/useNativeModalDialog.js';
import { cx } from '../../lib/cx.js';
import type { DiscussionDraftAnchor, ResolvedDiscussionThread } from './DiscussionModeContext.js';
import styles from './Discussions.module.css';

export interface DiscussionMobileSheetProps {
  readonly draftAnchor: DiscussionDraftAnchor | null;
  readonly draftThreadKind?: DiscussionThreadKind | undefined;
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
  draftThreadKind,
  activeThread,
  canContribute,
  onClose,
  renderDraftCard,
  renderThreadCard,
}) => {
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement | null>(null);
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);

  const showingDraft = Boolean(draftAnchor && canContribute);
  const isOpen = showingDraft || activeThread !== null;

  useNativeModalDialog({
    dialogRef,
    isOpen,
    onClose,
    deferClosedBy: true,
    getInitialFocusTarget: (dialog) => dialog.querySelector<HTMLElement>('textarea') ?? closeBtnRef.current,
    preventScroll: true,
    reopenKey: showingDraft ? draftAnchor : activeThread,
  });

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

  const resolvedDraftKind = draftThreadKind ?? draftAnchor?.threadKind;
  const sheetTitle = showingDraft
    ? resolvedDraftKind === 'research_request'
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

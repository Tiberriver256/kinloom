import type React from 'react';
import { useEffect, useRef } from 'react';
import {
  type FocusTargetCandidate,
  focusFirstAvailableTarget,
  useFocusTransition,
} from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import wikiFormStyles from './WikiForms.module.css';
import wikiPanelStyles from './WikiPanels.module.css';

export interface InlineConfirmActionSlots {
  readonly trigger: React.ReactNode;
  readonly banner: React.ReactNode;
}

export interface InlineConfirmActionProps {
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly onCancel: () => void;
  readonly onConfirm: () => void | Promise<void>;
  readonly triggerLabel: string;
  readonly confirmLabel: string;
  readonly cancelLabel?: string | undefined;
  readonly message: React.ReactNode;
  readonly showTrigger?: boolean | undefined;
  readonly triggerDisabled?: boolean | undefined;
  readonly confirmDisabled?: boolean | undefined;
  readonly cancelDisabled?: boolean | undefined;
  readonly triggerClassName?: string | undefined;
  readonly confirmClassName?: string | undefined;
  readonly cancelClassName?: string | undefined;
  readonly fallbackFocusTargets?: readonly FocusTargetCandidate[] | undefined;
  readonly children?: ((slots: InlineConfirmActionSlots) => React.ReactNode) | undefined;
}

/**
 * Shared inline confirmation primitive pairing a trigger button with an inline
 * confirmation banner. Moves focus to the safe Cancel button on open, restores
 * focus to the trigger button on Cancel or Escape, and moves focus to a fallback
 * target on confirm completion so focus never drops to `document.body`.
 */
export const InlineConfirmAction: React.FC<InlineConfirmActionProps> = ({
  open,
  onOpen,
  onCancel,
  onConfirm,
  triggerLabel,
  confirmLabel,
  cancelLabel = 'Cancel',
  message,
  showTrigger = true,
  triggerDisabled = false,
  confirmDisabled = false,
  cancelDisabled = false,
  triggerClassName,
  confirmClassName,
  cancelClassName,
  fallbackFocusTargets,
  children,
}) => {
  const triggerBtnRef = useRef<HTMLButtonElement | null>(null);
  const cancelBtnRef = useRef<HTMLButtonElement | null>(null);
  const mountedRef = useRef(true);
  const openRef = useRef(open);
  const { requestFocus } = useFocusTransition();

  useEffect(() => {
    openRef.current = open;
  }, [open]);

  useEffect(() => {
    mountedRef.current = true;
    return (): void => {
      mountedRef.current = false;
    };
  }, []);

  const defaultDangerClass = joinClasses(
    cx(controlStyles, 'pill-btn'),
    cx(wikiFormStyles, 'wiki-danger-btn')
  );
  const defaultCancelClass = cx(controlStyles, 'pill-btn');

  const handleOpen = (): void => {
    requestFocus([cancelBtnRef]);
    onOpen();
  };

  const handleCancel = (): void => {
    requestFocus([triggerBtnRef, ...(fallbackFocusTargets ?? [])]);
    onCancel();
  };

  const handleConfirm = (): void => {
    const confirmTargets: readonly FocusTargetCandidate[] = [...(fallbackFocusTargets ?? []), triggerBtnRef];
    requestFocus(confirmTargets);
    const result = onConfirm();
    if (result && typeof (result as Promise<unknown>).then === 'function') {
      void Promise.resolve(result).finally(() => {
        if (!mountedRef.current || openRef.current) {
          return;
        }
        if (!focusFirstAvailableTarget(confirmTargets)) {
          requestFocus(confirmTargets);
        }
      });
    }
  };

  const handleBannerKeyDown = (event: React.KeyboardEvent<HTMLDivElement>): void => {
    if (event.key === 'Escape' && !cancelDisabled) {
      event.preventDefault();
      event.stopPropagation();
      handleCancel();
    }
  };

  const trigger =
    showTrigger && !open ? (
      <button
        ref={triggerBtnRef}
        type="button"
        className={triggerClassName ?? defaultDangerClass}
        disabled={triggerDisabled}
        onClick={handleOpen}
      >
        {triggerLabel}
      </button>
    ) : null;

  const banner = open ? (
    <div className={cx(wikiPanelStyles, 'wiki-confirm-inline')} role="alert" onKeyDown={handleBannerKeyDown}>
      <p className={cx(wikiPanelStyles, 'wiki-confirm-inline-text')}>{message}</p>
      <div className={cx(wikiPanelStyles, 'wiki-inline-actions')}>
        <button
          type="button"
          className={confirmClassName ?? defaultDangerClass}
          disabled={confirmDisabled}
          onClick={handleConfirm}
        >
          {confirmLabel}
        </button>
        <button
          ref={cancelBtnRef}
          type="button"
          className={cancelClassName ?? defaultCancelClass}
          disabled={cancelDisabled}
          onClick={handleCancel}
        >
          {cancelLabel}
        </button>
      </div>
    </div>
  ) : null;

  if (children) {
    return <>{children({ trigger, banner })}</>;
  }

  return (
    <>
      {trigger}
      {banner}
    </>
  );
};

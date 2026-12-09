import type React from 'react';
import { useRef } from 'react';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { getFocusableElements, useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import styles from './GuideOverlays.module.css';
import { TutorialModal } from './tutorials/TutorialModal.js';

interface ShortcutEntry {
  readonly keys: readonly string[];
  readonly label: string;
}

const KEYBOARD_SHORTCUTS: readonly ShortcutEntry[] = [
  { keys: ['/', 'Ctrl/Cmd + K'], label: 'Open global archive search' },
  { keys: ['Esc'], label: 'Close the topmost dialog, drawer, or menu' },
  {
    keys: ['Arrow Left', 'Arrow Right'],
    label: 'Step through Archive Guide tutorials, Evidence tabs, and media lightbox items',
  },
  {
    keys: ['Arrow Up', 'Arrow Down'],
    label: 'Switch chapters in the Archive Guide sidebar',
  },
  { keys: ['Tab', 'Shift + Tab'], label: 'Move keyboard focus through interactive controls' },
];

export const KeyboardShortcutsDialog: React.FC = () => {
  const onboarding = useOptionalOnboarding();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const open = Boolean(onboarding?.shortcutsDialogOpen);

  const dialogRef = useDialogFocusTrap<HTMLDialogElement>({
    open,
    onClose: () => {
      onboarding?.closeShortcutsDialog();
    },
    initialFocusRef: cardRef,
  });

  if (!open || !onboarding) {
    return null;
  }

  const handleKeyDown = (event: React.KeyboardEvent<HTMLDialogElement>): void => {
    if (event.key === 'Tab' && event.shiftKey && document.activeElement === cardRef.current) {
      const container = dialogRef.current;
      if (container) {
        const focusables = getFocusableElements(container);
        const last = focusables.at(-1);
        if (last) {
          event.preventDefault();
          last.focus();
        }
      }
    }
  };

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      aria-labelledby="kinloom-shortcuts-title"
      aria-describedby="kinloom-shortcuts-desc"
      className={cx(styles, 'guide-dialog-backdrop')}
      onKeyDown={handleKeyDown}
    >
      <div ref={cardRef} tabIndex={-1} className={cx(styles, 'guide-dialog-card')}>
        <div className={cx(styles, 'guide-dialog-header')}>
          <div>
            <h2 id="kinloom-shortcuts-title" className={cx(styles, 'guide-dialog-title')}>
              Keyboard Shortcuts
            </h2>
            <p id="kinloom-shortcuts-desc" className={cx(styles, 'guide-dialog-desc')}>
              Navigate the Source Reader, Evidence views, and family records without leaving your keyboard.
            </p>
          </div>
          <button
            type="button"
            className={cx(styles, 'guide-dialog-close')}
            onClick={onboarding.closeShortcutsDialog}
          >
            Close
          </button>
        </div>

        <ul className={cx(styles, 'guide-shortcut-list')}>
          {KEYBOARD_SHORTCUTS.map((entry) => (
            <li key={entry.label} className={cx(styles, 'guide-shortcut-row')}>
              <span>{entry.label}</span>
              <span className={cx(styles, 'guide-kbd-group')}>
                {entry.keys.map((key) => (
                  <kbd key={key} className="kl-kbd">
                    {key}
                  </kbd>
                ))}
              </span>
            </li>
          ))}
        </ul>
      </div>
    </dialog>
  );
};

/**
 * Legacy export kept for backwards compatibility with #54 callers; always renders the
 * full interactive TutorialModal rather than static placeholder cards.
 */
export const QuickArchiveGuideDialog: React.FC = () => <TutorialModal />;

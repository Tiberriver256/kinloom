import type React from 'react';
import { useId, useRef } from 'react';
import { useOptionalArchiveUi } from '../context/ArchiveUiContext.js';
import { useOptionalOnboarding } from '../context/OnboardingContext.js';
import { getFocusableElements, useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';
import { cx } from '../lib/cx.js';
import styles from './GuideOverlays.module.css';
import { TutorialModal } from './tutorials/TutorialModal.js';

interface ShortcutEntry {
  readonly keys: readonly string[];
  readonly label: string;
}

function buildKeyboardShortcuts(singleKeyShortcutsEnabled: boolean): readonly ShortcutEntry[] {
  return [
    {
      keys: singleKeyShortcutsEnabled ? ['/', 'Ctrl/Cmd + K'] : ['Ctrl/Cmd + K'],
      label: singleKeyShortcutsEnabled
        ? 'Open global archive search'
        : 'Open global archive search (/ disabled)',
    },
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
}

export const KeyboardShortcutsDialog: React.FC = () => {
  const onboarding = useOptionalOnboarding();
  const archiveUi = useOptionalArchiveUi();
  const cardRef = useRef<HTMLDivElement | null>(null);
  const switchLabelId = useId();
  const switchDescId = useId();
  const open = Boolean(onboarding?.shortcutsDialogOpen);
  const singleKeyShortcutsEnabled = archiveUi?.singleKeyShortcutsEnabled ?? true;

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

  const shortcuts = buildKeyboardShortcuts(singleKeyShortcutsEnabled);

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

        <div className={cx(styles, 'guide-shortcut-pref')}>
          <div className={cx(styles, 'guide-shortcut-pref-copy')}>
            <span id={switchLabelId} className={cx(styles, 'guide-shortcut-pref-label')}>
              Single-key shortcuts
            </span>
            <p id={switchDescId} className={cx(styles, 'guide-shortcut-pref-desc')}>
              {singleKeyShortcutsEnabled
                ? 'Unmodified keys such as /, zoom keys, and lightbox letters are active. Turn off to avoid accidental voice or keyboard triggers.'
                : 'Single-key shortcuts are off. Standard navigation keys and modifier shortcuts (Ctrl/Cmd + K, Alt + T/M/K) remain active.'}
            </p>
          </div>
          <button
            type="button"
            role="switch"
            aria-checked={singleKeyShortcutsEnabled}
            aria-labelledby={switchLabelId}
            aria-describedby={switchDescId}
            className={cx(styles, `guide-switch${singleKeyShortcutsEnabled ? ' is-checked' : ''}`)}
            onClick={() => {
              archiveUi?.setSingleKeyShortcutsEnabled(!singleKeyShortcutsEnabled);
            }}
          >
            <span className={cx(styles, 'guide-switch-track')} aria-hidden="true">
              <span className={cx(styles, 'guide-switch-thumb')} />
            </span>
            <span className={cx(styles, 'guide-switch-state')} aria-hidden="true">
              {singleKeyShortcutsEnabled ? 'On' : 'Off'}
            </span>
          </button>
        </div>

        <ul className={cx(styles, 'guide-shortcut-list')}>
          {shortcuts.map((entry) => (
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

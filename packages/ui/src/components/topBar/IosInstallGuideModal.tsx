import type React from 'react';
import { useId, useRef } from 'react';
import { useDialogFocusTrap } from '../../hooks/useDialogFocusTrap.js';
import { cx } from '../../lib/cx.js';
import overlayStyles from '../../styles/Overlays.module.css';
import wikiChromeStyles from '../wiki/WikiChrome.module.css';
import wikiFormStyles from '../wiki/WikiForms.module.css';

export interface IosInstallGuideModalProps {
  readonly open: boolean;
  readonly siteTitle: string;
  readonly onClose: () => void;
}

export const IosInstallGuideModal: React.FC<IosInstallGuideModalProps> = ({ open, siteTitle, onClose }) => {
  const titleId = useId();
  const closeBtnRef = useRef<HTMLButtonElement | null>(null);
  const dialogRef = useDialogFocusTrap({
    open,
    onClose,
    initialFocusRef: closeBtnRef,
  });

  if (!open) {
    return null;
  }

  return (
    <dialog
      ref={dialogRef}
      open
      aria-modal="true"
      aria-labelledby={titleId}
      className={cx(overlayStyles, 'lightbox-backdrop')}
      data-testid="ios-install-guide-modal"
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close installation guide"
        onClick={onClose}
      />
      <div className={cx(wikiFormStyles, 'wiki-modal-card')} style={{ width: 'min(420px, 94vw)' }}>
        <div className={cx(wikiFormStyles, 'wiki-modal-header')}>
          <h2 id={titleId}>Add to Home Screen</h2>
          <button
            ref={closeBtnRef}
            type="button"
            className={cx(wikiFormStyles, 'wiki-btn-ghost')}
            onClick={onClose}
          >
            Close
          </button>
        </div>

        <div className={cx(wikiFormStyles, 'wiki-modal-body')}>
          <p className={cx(wikiFormStyles, 'wiki-relative-hint')}>
            Install {siteTitle} on your iPhone or iPad home screen for direct access in Safari:
          </p>
          <ol style={{ margin: '12px 0 0', paddingLeft: '20px', display: 'grid', gap: '8px' }}>
            <li>
              Select the <strong>Share</strong> button in Safari&apos;s toolbar.
            </li>
            <li>
              Scroll the action sheet and select <strong>Add to Home Screen</strong>.
            </li>
            <li>
              Select <strong>Add</strong> in the top-right corner to place the icon on your home screen.
            </li>
          </ol>
        </div>

        <div className={cx(wikiFormStyles, 'wiki-drawer-footer')}>
          <span className={cx(wikiFormStyles, 'wiki-drawer-footer-hint')}>
            Records stay off browser cache so private family data remains protected.
          </span>
          <button type="button" className={cx(wikiChromeStyles, 'wiki-btn-primary')} onClick={onClose}>
            Done
          </button>
        </div>
      </div>
    </dialog>
  );
};

import type React from 'react';
import { useRef } from 'react';
import { useDialogFocusTrap } from '../../../hooks/useDialogFocusTrap.js';
import { cx, joinClasses } from '../../../lib/cx.js';
import citationStyles from '../../../styles/Citations.module.css';
import controlStyles from '../../../styles/Controls.module.css';
import overlayStyles from '../../../styles/Overlays.module.css';
import { ArchivalImage } from '../ArchivalImage.js';
import type { ActiveScanPreview } from './citationFormatters.js';

interface RecordScanLightboxProps {
  readonly activeScan: ActiveScanPreview | null;
  readonly onClose: () => void;
}

export const RecordScanLightbox: React.FC<RecordScanLightboxProps> = ({ activeScan, onClose }) => {
  const scanCloseRef = useRef<HTMLButtonElement | null>(null);
  const scanDialogRef = useDialogFocusTrap({
    open: Boolean(activeScan),
    onClose,
    initialFocusRef: scanCloseRef,
  });

  if (!activeScan) {
    return null;
  }

  return (
    <dialog
      ref={scanDialogRef}
      open
      aria-modal="true"
      className={cx(overlayStyles, 'lightbox-backdrop photo-lightbox-overlay')}
      aria-label="Record scan lightbox"
    >
      <button
        type="button"
        tabIndex={-1}
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close record scan lightbox"
        onClick={onClose}
      />
      <div className={cx(overlayStyles, 'scan-lightbox-card')}>
        <div className={cx(overlayStyles, 'scan-lightbox-header')}>
          <strong className={cx(citationStyles, 'citation-scan-lightbox-title')}>
            RECORD SCAN · {activeScan.title}
          </strong>
          <button
            ref={scanCloseRef}
            type="button"
            className={joinClasses(
              cx(controlStyles, 'pill-btn'),
              cx(citationStyles, 'citation-scan-close-btn')
            )}
            onClick={onClose}
          >
            Close <span className="sr-only">[</span>
            <kbd className="kl-kbd">Esc</kbd>
            <span className="sr-only">]</span>
          </button>
        </div>
        <div className={cx(overlayStyles, 'scan-lightbox-scroll')}>
          <ArchivalImage
            src={activeScan.url}
            alt=""
            loading="eager"
            frameStyle={{ width: '100%' }}
            className={joinClasses(
              cx(overlayStyles, 'scan-page-img-full'),
              cx(citationStyles, 'citation-scan-img')
            )}
            fallbackCaption={activeScan.title}
          />
          {activeScan.citation && (
            <p className={cx(citationStyles, 'citation-scan-lightbox-caption')}>{activeScan.citation}</p>
          )}
        </div>
      </div>
    </dialog>
  );
};

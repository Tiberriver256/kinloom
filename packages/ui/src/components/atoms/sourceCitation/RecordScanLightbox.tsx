import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { cx, joinClasses } from '../../../lib/cx.js';
import controlStyles from '../../../styles/Controls.module.css';
import overlayStyles from '../../../styles/Overlays.module.css';
import type { ActiveScanPreview } from './citationFormatters.js';

interface RecordScanLightboxProps {
  readonly activeScan: ActiveScanPreview | null;
  readonly onClose: () => void;
}

const ZOOM_STEPS = [1, 1.5, 2, 2.5] as const;

export const RecordScanLightbox: React.FC<RecordScanLightboxProps> = ({ activeScan, onClose }) => {
  const [zoomIdx, setZoomIdx] = useState(0);
  const closeButtonRef = useRef<HTMLButtonElement | null>(null);
  const onCloseRef = useRef(onClose);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    if (!activeScan || typeof document === 'undefined') {
      return undefined;
    }
    const previousFocus = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeButtonRef.current?.focus();

    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onCloseRef.current();
      }
    };
    window.addEventListener('keydown', onKeyDown);

    return (): void => {
      window.removeEventListener('keydown', onKeyDown);
      document.body.style.overflow = prevOverflow;
      if (previousFocus && document.contains(previousFocus)) {
        previousFocus.focus();
      }
    };
  }, [activeScan]);

  if (!activeScan) {
    return null;
  }

  const zoomScale = ZOOM_STEPS[zoomIdx] ?? 1;
  const caption = `RECORD SCAN · ${activeScan.title}`;

  return (
    <dialog
      open
      aria-modal="true"
      aria-label="Record scan lightbox"
      className={cx(overlayStyles, 'lightbox-backdrop')}
    >
      <button
        type="button"
        className={cx(overlayStyles, 'lightbox-backdrop-close')}
        aria-label="Close record scan lightbox backdrop"
        tabIndex={-1}
        onClick={onClose}
      />
      <div className={cx(overlayStyles, 'scan-lightbox-card')}>
        <div
          className={cx(overlayStyles, 'drawer-top')}
          style={{ padding: '12px 16px', alignItems: 'center' }}
        >
          <div style={{ minWidth: 0, flex: '1 1 auto' }}>
            <strong style={{ display: 'block', fontSize: 'var(--text-sm)' }}>{caption}</strong>
            {activeScan.citation && (
              <span style={{ display: 'block', fontSize: 'var(--text-xs)', color: 'var(--text-secondary)' }}>
                {activeScan.citation}
              </span>
            )}
          </div>
          <div style={{ display: 'flex', alignItems: 'center', gap: '8px', flexShrink: 0 }}>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              aria-label="Zoom out"
              disabled={zoomIdx <= 0}
              onClick={() => {
                setZoomIdx((idx) => Math.max(0, idx - 1));
              }}
            >
              −
            </button>
            <button
              type="button"
              className={cx(controlStyles, 'pill-btn')}
              aria-label="Zoom in"
              disabled={zoomIdx >= ZOOM_STEPS.length - 1}
              onClick={() => {
                setZoomIdx((idx) => Math.min(ZOOM_STEPS.length - 1, idx + 1));
              }}
            >
              +
            </button>
            <a
              href={activeScan.url}
              download
              className={cx(controlStyles, 'pill-btn')}
              aria-label={`Download ${activeScan.title}`}
            >
              Download
            </a>
            <button
              ref={closeButtonRef}
              type="button"
              className={joinClasses(cx(controlStyles, 'pill-btn'))}
              aria-label="Close record scan lightbox"
              onClick={onClose}
            >
              Close
            </button>
          </div>
        </div>
        <div className={cx(overlayStyles, 'scan-lightbox-scroll')}>
          <img
            src={activeScan.url}
            alt={activeScan.title}
            className={cx(overlayStyles, 'scan-page-img-full')}
            style={
              zoomScale > 1 ? { transform: `scale(${zoomScale})`, transformOrigin: 'top center' } : undefined
            }
          />
        </div>
      </div>
    </dialog>
  );
};

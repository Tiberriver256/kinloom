import type React from 'react';
import { useState } from 'react';
import { cx } from '../../lib/cx.js';
import {
  LIGHTBOX_MIN_ZOOM,
  LIGHTBOX_QUADRANTS,
  type LightboxOpticalFilter,
  type LightboxQuadrantSpec,
  type LightboxRotationDeg,
} from '../../lib/lightboxModel.js';
import styles from '../ArchivalLightbox.module.css';
import type { ArchivalLightboxItem } from './LightboxParts.js';

export interface LightboxFolioDrawerProps {
  readonly item: ArchivalLightboxItem;
  readonly headerTitle: string;
  readonly isOpen: boolean;
  readonly isZoomable: boolean;
  readonly zoom: number;
  readonly rotation: LightboxRotationDeg;
  readonly opticalFilter: LightboxOpticalFilter;
  readonly rulerOn: boolean;
  readonly singleKeyShortcutsEnabled?: boolean;
  readonly onToggleOpen: () => void;
  readonly onRotate: () => void;
  readonly onSetFilter: (filter: LightboxOpticalFilter) => void;
  readonly onToggleRuler: () => void;
  readonly onSelectQuadrant: (q: LightboxQuadrantSpec) => void;
  readonly onResetView: () => void;
  readonly extraContent?: React.ReactNode | undefined;
}

const DrawerMetadataList: React.FC<{ readonly item: ArchivalLightboxItem }> = ({ item }) => (
  <dl className={cx(styles, 'archival-lightbox-drawer-dl')}>
    {item.dateLabel && (
      <>
        <dt>Date</dt>
        <dd>{item.dateLabel}</dd>
      </>
    )}
    {item.provenance && (
      <>
        <dt>Source</dt>
        <dd>{item.provenance}</dd>
      </>
    )}
    {item.citation && (
      <>
        <dt>Citation</dt>
        <dd>{item.citation}</dd>
      </>
    )}
    {!item.provenance && !item.citation && item.meta && (
      <>
        <dt>Notes</dt>
        <dd>{item.meta}</dd>
      </>
    )}
  </dl>
);

const DrawerLensTools: React.FC<{
  readonly zoom: number;
  readonly rotation: LightboxRotationDeg;
  readonly opticalFilter: LightboxOpticalFilter;
  readonly rulerOn: boolean;
  readonly singleKeyShortcutsEnabled: boolean;
  readonly onRotate: () => void;
  readonly onSetFilter: (filter: LightboxOpticalFilter) => void;
  readonly onToggleRuler: () => void;
  readonly onSelectQuadrant: (q: LightboxQuadrantSpec) => void;
  readonly onResetView: () => void;
  readonly extraContent?: React.ReactNode | undefined;
}> = ({
  zoom,
  rotation,
  opticalFilter,
  rulerOn,
  singleKeyShortcutsEnabled,
  onRotate,
  onSetFilter,
  onToggleRuler,
  onSelectQuadrant,
  onResetView,
}) => (
  <>
    <div className={cx(styles, 'archival-lightbox-drawer-section')}>
      <div className={cx(styles, 'archival-lightbox-drawer-label')}>Document &amp; Lens Tools</div>
      <div className={cx(styles, 'archival-lightbox-drawer-tools')}>
        <button type="button" className={cx(styles, 'archival-lightbox-btn')} onClick={onRotate}>
          Rotate {rotation ? `(${rotation}°)` : '90°'}
        </button>
        <button
          type="button"
          className={cx(
            styles,
            opticalFilter === 'invert'
              ? 'archival-lightbox-btn archival-lightbox-btn-active'
              : 'archival-lightbox-btn'
          )}
          aria-pressed={opticalFilter === 'invert'}
          onClick={() => {
            onSetFilter(opticalFilter === 'invert' ? 'original' : 'invert');
          }}
        >
          Invert Scan
        </button>
        <button
          type="button"
          className={cx(
            styles,
            opticalFilter === 'pencil'
              ? 'archival-lightbox-btn archival-lightbox-btn-active'
              : 'archival-lightbox-btn'
          )}
          aria-pressed={opticalFilter === 'pencil'}
          onClick={() => {
            onSetFilter(opticalFilter === 'pencil' ? 'original' : 'pencil');
          }}
        >
          Faded Ink +
        </button>
        <button
          type="button"
          className={cx(
            styles,
            rulerOn ? 'archival-lightbox-btn archival-lightbox-btn-active' : 'archival-lightbox-btn'
          )}
          aria-pressed={rulerOn}
          onClick={onToggleRuler}
        >
          Reading Ruler
        </button>
      </div>
    </div>

    {zoom > LIGHTBOX_MIN_ZOOM && (
      <div className={cx(styles, 'archival-lightbox-drawer-section')}>
        <div className={cx(styles, 'archival-lightbox-drawer-label')}>
          {singleKeyShortcutsEnabled
            ? '3×3 Loupe Quadrant (Keys 1–9)'
            : '3×3 Loupe Quadrant (Single-key shortcuts off)'}
        </div>
        <div className={cx(styles, 'archival-lightbox-quad-grid')}>
          {LIGHTBOX_QUADRANTS.map((q) => (
            <button
              key={q.key}
              type="button"
              className={cx(styles, 'archival-lightbox-quad-btn')}
              aria-label={q.ariaLabel}
              onClick={() => {
                onSelectQuadrant(q);
              }}
            >
              {q.label}
            </button>
          ))}
        </div>
        <button type="button" className={cx(styles, 'archival-lightbox-btn')} onClick={onResetView}>
          Reset View
        </button>
      </div>
    )}
  </>
);

export const LightboxFolioDrawer: React.FC<LightboxFolioDrawerProps> = ({
  item,
  headerTitle,
  isOpen,
  isZoomable,
  zoom,
  rotation,
  opticalFilter,
  rulerOn,
  singleKeyShortcutsEnabled = true,
  onToggleOpen,
  onRotate,
  onSetFilter,
  onToggleRuler,
  onSelectQuadrant,
  onResetView,
  extraContent,
}) => {
  const [copiedCite, setCopiedCite] = useState(false);
  const citationText = item.citation || item.provenance || item.meta || headerTitle;

  const handleCopyCitation = (): void => {
    if (typeof navigator !== 'undefined' && navigator.clipboard?.writeText) {
      void navigator.clipboard.writeText(citationText).catch(() => {});
    }
    setCopiedCite(true);
    window.setTimeout(() => {
      setCopiedCite(false);
    }, 1800);
  };

  return (
    <aside
      className={cx(
        styles,
        isOpen ? 'archival-lightbox-drawer archival-lightbox-drawer-open' : 'archival-lightbox-drawer'
      )}
      aria-label="Archival folio details"
    >
      <button
        type="button"
        className={cx(styles, 'archival-lightbox-mobile-handle')}
        aria-expanded={isOpen}
        onClick={onToggleOpen}
      >
        <span className={cx(styles, 'archival-lightbox-handle-pill')} aria-hidden="true" />
        <span className={cx(styles, 'archival-lightbox-handle-row')}>
          <span className={cx(styles, 'archival-lightbox-handle-title')}>{headerTitle}</span>
          <span className={cx(styles, 'archival-lightbox-handle-cta')}>
            {isOpen ? 'Hide details' : 'Details'}
          </span>
        </span>
      </button>

      {isOpen && (
        <div className={cx(styles, 'archival-lightbox-drawer-body')}>
          {item.kindLabel && (
            <div className={cx(styles, 'archival-lightbox-drawer-kicker')}>{item.kindLabel}</div>
          )}
          <h3 className={cx(styles, 'archival-lightbox-drawer-title')}>{headerTitle}</h3>

          <DrawerMetadataList item={item} />

          {isZoomable && (
            <DrawerLensTools
              zoom={zoom}
              rotation={rotation}
              opticalFilter={opticalFilter}
              rulerOn={rulerOn}
              singleKeyShortcutsEnabled={singleKeyShortcutsEnabled}
              onRotate={onRotate}
              onSetFilter={onSetFilter}
              onToggleRuler={onToggleRuler}
              onSelectQuadrant={onSelectQuadrant}
              onResetView={onResetView}
            />
          )}

          <div className={cx(styles, 'archival-lightbox-drawer-actions')}>
            <button
              type="button"
              className={cx(styles, 'archival-lightbox-btn')}
              onClick={handleCopyCitation}
            >
              {copiedCite ? 'Copied Citation' : 'Copy Citation'}
            </button>
            {item.downloadUrl && (
              <a
                href={item.downloadUrl}
                download
                className={cx(styles, 'archival-lightbox-btn archival-lightbox-link-btn')}
              >
                Download Original
              </a>
            )}
            {item.footerAction}
          </div>

          {extraContent}
        </div>
      )}
    </aside>
  );
};

import type React from 'react';
import { memo, useEffect, useRef, useState } from 'react';
import { CanvasPanControls, type CanvasPanDirection } from '../../components/CanvasPanControls.js';
import canvasSurfaceStyles from '../../components/CanvasSurfacePrimitives.module.css';
import { buildAccessibleName } from '../../lib/accessibleName.js';
import { cx, joinClasses } from '../../lib/cx.js';
import { KINLOOM_VOCABULARY } from '../../lib/vocabulary.js';
import controlStyles from '../../styles/Controls.module.css';
import treePageStyles from '../TreePage.module.css';
import type { ViewportSnapshot } from './useTreeViewportTransform.js';

export interface TreeZoomControlsProps {
  readonly controlsRef?: React.RefObject<HTMLDivElement | null>;
  readonly getViewportSnapshot: () => ViewportSnapshot;
  readonly subscribeTransform: (listener: (snapshot: ViewportSnapshot) => void) => () => void;
  readonly onPan?: (direction: CanvasPanDirection) => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onFit: () => void;
  readonly onResetZoom: () => void;
}

export const TreeZoomControls = memo(function TreeZoomControls({
  controlsRef,
  getViewportSnapshot,
  subscribeTransform,
  onPan,
  onZoomIn,
  onZoomOut,
  onFit,
  onResetZoom,
}: TreeZoomControlsProps) {
  const [initialZoomPercent] = useState<number>(() => Math.round(getViewportSnapshot().zoom * 100));
  const readoutRef = useRef<HTMLOutputElement | null>(null);
  const lastZoomPercentRef = useRef<number>(initialZoomPercent);
  const buttonClass = joinClasses(cx(controlStyles, 'pill-btn'), cx(treePageStyles, 'tree-zoom-btn'));

  useEffect(() => {
    const syncZoomReadout = (snapshot: ViewportSnapshot): void => {
      const nextPercent = Math.round(snapshot.zoom * 100);
      const readoutEl = readoutRef.current;
      if (!readoutEl || nextPercent === lastZoomPercentRef.current) {
        return;
      }
      lastZoomPercentRef.current = nextPercent;
      readoutEl.textContent = `${nextPercent}%`;
      readoutEl.setAttribute('aria-label', `Zoom ${nextPercent}%`);
    };
    syncZoomReadout(getViewportSnapshot());
    return subscribeTransform(syncZoomReadout);
  }, [getViewportSnapshot, subscribeTransform]);

  return (
    <div
      ref={controlsRef}
      className={joinClasses(
        cx(canvasSurfaceStyles, 'tree-controls'),
        cx(treePageStyles, 'tree-zoom-controls')
      )}
      role="group"
      aria-label={KINLOOM_VOCABULARY.tree.zoomControlsAria}
    >
      {onPan && <CanvasPanControls onPan={onPan} groupLabel="Chart pan controls" />}
      <button
        type="button"
        className={buttonClass}
        aria-label="Zoom in"
        title="Zoom in (+)"
        onClick={onZoomIn}
      >
        +
      </button>
      <button
        type="button"
        className={buttonClass}
        aria-label="Zoom out"
        title="Zoom out (-)"
        onClick={onZoomOut}
      >
        −
      </button>
      <button type="button" className={buttonClass} title="Fit full chart (0)" onClick={onFit}>
        Fit
      </button>
      <button
        type="button"
        className={buttonClass}
        aria-label={buildAccessibleName('1:1', 'Reset zoom to 100%')}
        title="Reset zoom to 100% (1)"
        onClick={onResetZoom}
      >
        1:1
      </button>
      <output
        ref={readoutRef}
        className={cx(treePageStyles, 'tree-zoom-readout')}
        aria-live="polite"
        aria-label={`Zoom ${initialZoomPercent}%`}
      >
        {`${initialZoomPercent}%`}
      </output>
    </div>
  );
});

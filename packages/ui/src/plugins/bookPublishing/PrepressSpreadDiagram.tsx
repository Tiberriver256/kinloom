import type React from 'react';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import type { LivePrepressPreviewMetrics } from './prepressPreview.js';

export type PrepressDiagramMode = 'spread' | 'cover';

const PrepressCoverDiagram: React.FC<{ readonly metrics: LivePrepressPreviewMetrics }> = ({ metrics }) => {
  const svgH = 196;
  const aspect = metrics.coverTotalWidthIn / metrics.coverTotalHeightIn;
  const svgW = Math.round(Math.min(580, Math.max(250, svgH * aspect)));
  const padX = 14;
  const padY = 14;
  const drawW = svgW - padX * 2;
  const drawH = svgH - padY * 2;
  const scaleX = drawW / metrics.coverTotalWidthIn;
  const scaleY = drawH / metrics.coverTotalHeightIn;

  const wrapW = metrics.wrapAllowanceIn * scaleX;
  const wrapH = metrics.wrapAllowanceIn * scaleY;
  const panelW = metrics.trimWidthIn * scaleX;
  const spineW = Math.max(6, metrics.spineWidthIn * scaleX);
  const hingeW = metrics.hingeWidthIn * scaleX;
  const spineX = padX + wrapW + panelW;
  const frontX = spineX + spineW;
  const boardY = padY + wrapH;
  const boardH = drawH - wrapH * 2;

  return (
    <svg
      className={cx(styles, 'bp-preview-svg')}
      viewBox={`0 0 ${svgW} ${svgH}`}
      role="img"
      aria-label={`Hardcover casewrap layout ${metrics.coverTotalWidthIn} by ${metrics.coverTotalHeightIn} inches with ${metrics.spineWidthIn} inch spine`}
      data-testid="bp-preview-svg-cover"
    >
      <title>Hardcover casewrap layout diagram</title>
      <rect x={padX} y={padY} width={drawW} height={drawH} className={cx(styles, 'bp-svg-bleed')} />
      <rect
        x={padX + wrapW}
        y={boardY}
        width={drawW - wrapW * 2}
        height={boardH}
        className={cx(styles, 'bp-svg-cover-board')}
      />
      <rect x={spineX} y={boardY} width={spineW} height={boardH} className={cx(styles, 'bp-svg-gutter')} />
      <line
        x1={spineX - hingeW}
        y1={boardY}
        x2={spineX - hingeW}
        y2={boardY + boardH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <line
        x1={frontX + hingeW}
        y1={boardY}
        x2={frontX + hingeW}
        y2={boardY + boardH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <line x1={spineX} y1={padY} x2={spineX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />
      <line x1={frontX} y1={padY} x2={frontX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />
      <text
        x={padX + wrapW + panelW * 0.5}
        y={boardY + boardH * 0.46}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        BACK COVER
      </text>
      <text
        x={padX + wrapW + panelW * 0.5}
        y={boardY + boardH * 0.58}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-mono')}
      >
        {metrics.trimWidthIn} × {metrics.trimHeightIn}&nbsp;in.
      </text>
      <rect
        x={spineX - Math.min(panelW * 0.34, 42) - 8}
        y={boardY + boardH - 22}
        width={Math.min(panelW * 0.34, 42)}
        height={15}
        className={cx(styles, 'bp-svg-trim')}
      />
      <text
        x={frontX + panelW * 0.5}
        y={boardY + boardH * 0.46}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        FRONT COVER
      </text>
      <text
        x={frontX + panelW * 0.5}
        y={boardY + boardH * 0.58}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-mono')}
      >
        0.75&nbsp;in. wrap
      </text>
      <text
        x={spineX + spineW * 0.5}
        y={padY - 3}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-mono')}
      >
        {metrics.spineWidthIn}″
      </text>
    </svg>
  );
};

const PrepressInteriorSpreadDiagram: React.FC<{ readonly metrics: LivePrepressPreviewMetrics }> = ({
  metrics,
}) => {
  const spreadWIn = metrics.bleedWidthIn * 2;
  const spreadHIn = metrics.bleedHeightIn;
  const svgH = 196;
  const aspect = spreadWIn / spreadHIn;
  const svgW = Math.round(Math.min(580, Math.max(240, svgH * aspect)));
  const padX = 14;
  const padY = 12;
  const drawW = svgW - padX * 2;
  const drawH = svgH - padY * 2;
  const leafW = drawW / 2;
  const scaleX = leafW / metrics.bleedWidthIn;
  const scaleY = drawH / metrics.bleedHeightIn;

  const bleedPxX = metrics.bleedIn * scaleX;
  const bleedPxY = metrics.bleedIn * scaleY;
  const gutterPx = metrics.insideGutterIn * scaleX;
  const outerPx = metrics.outsideMarginIn * scaleX;
  const topPx = metrics.topMarginIn * scaleY;
  const bottomPx = metrics.bottomMarginIn * scaleY;
  const foldX = padX + leafW;

  const versoLiveX = padX + bleedPxX + outerPx;
  const versoLiveW = Math.max(16, leafW - bleedPxX * 2 - outerPx - gutterPx);
  const rectoLiveX = foldX + bleedPxX + gutterPx;
  const rectoLiveW = versoLiveW;
  const liveY = padY + bleedPxY + topPx;
  const liveH = Math.max(24, drawH - bleedPxY * 2 - topPx - bottomPx);

  return (
    <svg
      className={cx(styles, 'bp-preview-svg')}
      viewBox={`0 0 ${svgW} ${svgH}`}
      role="img"
      aria-label={`Facing verso and recto interior spread for ${metrics.trimWidthIn} by ${metrics.trimHeightIn} inch trim with mirrored ${metrics.insideGutterIn} inch binding gutter`}
      data-testid="bp-preview-svg-spread"
    >
      <title>Facing verso and recto interior spread diagram</title>
      <rect x={padX} y={padY} width={drawW} height={drawH} className={cx(styles, 'bp-svg-bleed')} />
      <rect
        x={padX + bleedPxX}
        y={padY + bleedPxY}
        width={drawW - bleedPxX * 2}
        height={drawH - bleedPxY * 2}
        className={cx(styles, 'bp-svg-trim')}
      />
      <rect
        x={foldX - bleedPxX - gutterPx}
        y={padY + bleedPxY}
        width={(bleedPxX + gutterPx) * 2}
        height={drawH - bleedPxY * 2}
        className={cx(styles, 'bp-svg-gutter')}
      />
      <rect
        x={versoLiveX}
        y={liveY}
        width={versoLiveW}
        height={liveH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <rect
        x={rectoLiveX}
        y={liveY}
        width={rectoLiveW}
        height={liveH}
        className={cx(styles, 'bp-svg-live-box')}
      />
      <line x1={foldX} y1={padY} x2={foldX} y2={padY + drawH} className={cx(styles, 'bp-svg-fold')} />

      <rect
        x={versoLiveX + 4}
        y={liveY + 5}
        width={Math.max(12, versoLiveW * 0.56)}
        height={5}
        className={cx(styles, 'bp-svg-heading-bar')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 17}
        x2={versoLiveX + versoLiveW - 5}
        y2={liveY + 17}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 24}
        x2={versoLiveX + versoLiveW - 9}
        y2={liveY + 24}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 13}
        y1={liveY + 32}
        x2={versoLiveX + versoLiveW - 5}
        y2={liveY + 32}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={versoLiveX + 4}
        y1={liveY + 39}
        x2={versoLiveX + versoLiveW - 12}
        y2={liveY + 39}
        className={cx(styles, 'bp-svg-prose-line')}
      />

      <rect
        x={rectoLiveX + 4}
        y={liveY + 5}
        width={Math.max(12, rectoLiveW * 0.48)}
        height={5}
        className={cx(styles, 'bp-svg-heading-bar')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 17}
        x2={rectoLiveX + rectoLiveW - 5}
        y2={liveY + 17}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 24}
        x2={rectoLiveX + rectoLiveW - 8}
        y2={liveY + 24}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 13}
        y1={liveY + 32}
        x2={rectoLiveX + rectoLiveW - 5}
        y2={liveY + 32}
        className={cx(styles, 'bp-svg-prose-line')}
      />
      <line
        x1={rectoLiveX + 4}
        y1={liveY + 39}
        x2={rectoLiveX + rectoLiveW - 11}
        y2={liveY + 39}
        className={cx(styles, 'bp-svg-prose-line')}
      />

      <text
        x={versoLiveX + 2}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="start"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        2
      </text>
      <text
        x={rectoLiveX + rectoLiveW - 2}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="end"
        className={cx(styles, 'bp-svg-label-strong')}
      >
        3
      </text>
      <text
        x={foldX}
        y={padY + drawH - bleedPxY - 5}
        textAnchor="middle"
        className={cx(styles, 'bp-svg-label-mono')}
      >
        GUTTER
      </text>
    </svg>
  );
};

export const PrepressSpreadDiagram: React.FC<{
  readonly metrics: LivePrepressPreviewMetrics;
  readonly mode: PrepressDiagramMode;
}> = ({ metrics, mode }) =>
  mode === 'cover' ? (
    <PrepressCoverDiagram metrics={metrics} />
  ) : (
    <PrepressInteriorSpreadDiagram metrics={metrics} />
  );

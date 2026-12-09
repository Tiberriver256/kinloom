import type React from 'react';
import { memo } from 'react';
import { cx, joinClasses } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';
import canvasSurfaceStyles from './CanvasSurfacePrimitives.module.css';

export type CanvasPanDirection = 'up' | 'down' | 'left' | 'right';

export interface CanvasPanControlsProps {
  readonly onPan: (direction: CanvasPanDirection) => void;
  readonly buttonClassName?: string;
  readonly groupLabel?: string;
}

const PAN_DIRECTIONS: ReadonlyArray<{
  readonly direction: CanvasPanDirection;
  readonly label: string;
  readonly slotClass: string;
  readonly iconPath: string;
}> = [
  {
    direction: 'up',
    label: 'Pan up',
    slotClass: 'canvas-pan-up',
    iconPath: 'M12 6L6 13H18L12 6Z',
  },
  {
    direction: 'left',
    label: 'Pan left',
    slotClass: 'canvas-pan-left',
    iconPath: 'M6 12L13 6V18L6 12Z',
  },
  {
    direction: 'right',
    label: 'Pan right',
    slotClass: 'canvas-pan-right',
    iconPath: 'M18 12L11 6V18L18 12Z',
  },
  {
    direction: 'down',
    label: 'Pan down',
    slotClass: 'canvas-pan-down',
    iconPath: 'M12 18L6 11H18L12 18Z',
  },
];

export const CanvasPanControls: React.FC<CanvasPanControlsProps> = memo(
  ({ onPan, buttonClassName, groupLabel = 'Pan controls' }) => (
    <div className={cx(canvasSurfaceStyles, 'canvas-pan-pad')} role="group" aria-label={groupLabel}>
      {PAN_DIRECTIONS.map(({ direction, label, slotClass, iconPath }) => (
        <button
          key={direction}
          type="button"
          className={joinClasses(
            cx(controlStyles, 'pill-btn'),
            cx(canvasSurfaceStyles, `canvas-pan-btn ${slotClass}`),
            buttonClassName
          )}
          aria-label={label}
          title={label}
          onClick={() => {
            onPan(direction);
          }}
        >
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="currentColor"
            aria-hidden="true"
            focusable="false"
          >
            <path d={iconPath} />
          </svg>
        </button>
      ))}
    </div>
  )
);

CanvasPanControls.displayName = 'CanvasPanControls';

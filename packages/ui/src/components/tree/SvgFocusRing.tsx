import type React from 'react';

export type SvgFocusRingProps =
  | {
      readonly shape: 'rect';
      readonly x: number;
      readonly y: number;
      readonly width: number;
      readonly height: number;
      readonly rx?: number;
      readonly outset?: number;
    }
  | {
      readonly shape: 'circle';
      readonly cx?: number;
      readonly cy?: number;
      readonly r: number;
      readonly outset?: number;
    };

export const SvgFocusRing: React.FC<SvgFocusRingProps> = (props) => {
  if (props.shape === 'circle') {
    const cx = props.cx ?? 0;
    const cy = props.cy ?? 0;
    const outset = props.outset ?? 3;
    const radius = props.r + outset;
    return (
      // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG focus ring is not focusable
      <g className="tree-focus-ring" aria-hidden="true" pointerEvents="none">
        <circle
          className="tree-focus-ring-halo"
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke="var(--surface-card)"
          strokeWidth={6}
          vectorEffect="non-scaling-stroke"
        />
        <circle
          className="tree-focus-ring-stroke"
          cx={cx}
          cy={cy}
          r={radius}
          fill="none"
          stroke="var(--action-focus)"
          strokeWidth={2.5}
          vectorEffect="non-scaling-stroke"
        />
      </g>
    );
  }

  const outset = props.outset ?? 3;
  const rx = (props.rx ?? 4) + Math.max(0, outset - 1);
  const x = props.x - outset;
  const y = props.y - outset;
  const width = Math.max(0, props.width + outset * 2);
  const height = Math.max(0, props.height + outset * 2);

  return (
    // biome-ignore lint/a11y/noAriaHiddenOnFocusable: decorative SVG focus ring is not focusable
    <g className="tree-focus-ring" aria-hidden="true" pointerEvents="none">
      <rect
        className="tree-focus-ring-halo"
        x={x}
        y={y}
        width={width}
        height={height}
        rx={rx}
        fill="none"
        stroke="var(--surface-card)"
        strokeWidth={6}
        vectorEffect="non-scaling-stroke"
      />
      <rect
        className="tree-focus-ring-stroke"
        x={x}
        y={y}
        width={width}
        height={height}
        rx={rx}
        fill="none"
        stroke="var(--action-focus)"
        strokeWidth={2.5}
        vectorEffect="non-scaling-stroke"
      />
    </g>
  );
};

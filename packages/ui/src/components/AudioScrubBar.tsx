import type React from 'react';
import { useRef } from 'react';
import { type AudioScrubUnit, formatAudioScrubValueText } from '../lib/formatDuration.js';

export interface AudioScrubBarProps {
  /** Accessible name for the native range slider (`aria-label`). */
  readonly ariaLabel: string;
  /** Current playback position in `unit` (`seconds` or `milliseconds`). */
  readonly value: number;
  /** Total media duration in `unit`. Non-positive values disable scrubbing and announce "Duration unavailable". */
  readonly duration: number;
  /** Unit of `value`, `duration`, `step`, and `onSeek`. Defaults to `'seconds'`. */
  readonly unit?: AudioScrubUnit | undefined;
  /** Step increment for keyboard seeking on the native range input. Defaults to `1`. */
  readonly step?: number | undefined;
  /** Explicitly disable scrubbing (also automatically disabled when `duration <= 0`). */
  readonly disabled?: boolean | undefined;
  /** Optional spoken section context appended to `aria-valuetext` (e.g. `"Editor's notes"`). */
  readonly sectionContext?: string | null | undefined;
  /** Class name applied to the outer pointer-capture wrapper `<div>`. */
  readonly className?: string | undefined;
  /** Class name applied to the native `<input type="range">`. */
  readonly inputClassName?: string | undefined;
  /** Visual track markup rendered behind the native range input. */
  readonly track?: React.ReactNode;
  /** Callback invoked with the target playback position in `unit`. */
  readonly onSeek: (nextValue: number) => void;
}

function computeScrubTarget(element: HTMLElement, clientX: number, duration: number): number | null {
  const rect = element.getBoundingClientRect();
  if (rect.width <= 0) {
    return null;
  }
  const ratio = Math.max(0, Math.min(1, (clientX - rect.left) / rect.width));
  return Math.round(ratio * duration);
}

export const AudioScrubBar: React.FC<AudioScrubBarProps> = ({
  ariaLabel,
  value,
  duration,
  unit = 'seconds',
  step = 1,
  disabled = false,
  sectionContext,
  className,
  inputClassName,
  track,
  onSeek,
}) => {
  const activePointerIdRef = useRef<number | null>(null);
  const hasDuration = Number.isFinite(duration) && duration > 0;
  const isDisabled = disabled || !hasDuration;
  const maxRange = hasDuration ? duration : 100;
  const clampedValue = Number.isFinite(value) ? Math.max(0, Math.min(value, maxRange)) : 0;
  const valueText = formatAudioScrubValueText({
    value,
    total: duration,
    unit,
    sectionContext,
  });

  const seekFromPointer = (element: HTMLElement, clientX: number): void => {
    const target = computeScrubTarget(element, clientX, duration);
    if (target !== null) {
      onSeek(target);
    }
  };

  const releasePointer = (event: React.PointerEvent<HTMLDivElement>): void => {
    if (activePointerIdRef.current !== event.pointerId) {
      return;
    }
    activePointerIdRef.current = null;
    try {
      if (event.currentTarget.hasPointerCapture?.(event.pointerId)) {
        event.currentTarget.releasePointerCapture?.(event.pointerId);
      }
    } catch {
      // Ignore release errors when the pointer is no longer captured.
    }
  };

  return (
    <div
      className={className}
      onPointerDown={(event) => {
        if (isDisabled || (event.pointerType === 'mouse' && event.button !== 0)) {
          return;
        }
        activePointerIdRef.current = event.pointerId;
        try {
          event.currentTarget.setPointerCapture?.(event.pointerId);
        } catch {
          // Synthetic or untracked pointers throw NotFoundError under strict Pointer Events.
        }
        seekFromPointer(event.currentTarget, event.clientX);
      }}
      onPointerMove={(event) => {
        if (activePointerIdRef.current !== event.pointerId) {
          return;
        }
        seekFromPointer(event.currentTarget, event.clientX);
      }}
      onPointerUp={releasePointer}
      onPointerCancel={releasePointer}
    >
      {track}
      <input
        type="range"
        min={0}
        max={maxRange}
        step={step}
        value={clampedValue}
        disabled={isDisabled}
        className={inputClassName}
        aria-label={ariaLabel}
        aria-valuetext={valueText}
        onChange={(event) => {
          if (!isDisabled) {
            onSeek(Number(event.target.value));
          }
        }}
      />
    </div>
  );
};

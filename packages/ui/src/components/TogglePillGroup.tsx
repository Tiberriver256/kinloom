import type React from 'react';
import { cx } from '../lib/cx.js';
import controlStyles from '../styles/Controls.module.css';

export interface TogglePillOption<T extends string> {
  readonly value: T;
  readonly label: React.ReactNode;
  readonly disabled?: boolean | undefined;
}

export interface TogglePillGroupProps<T extends string> {
  readonly ariaLabel: string;
  readonly options: readonly TogglePillOption<T>[];
  readonly value: T;
  readonly onChange: (value: T) => void;
  readonly className?: string | undefined;
  readonly containerRef?: React.Ref<HTMLDivElement> | undefined;
}

export function TogglePillGroup<T extends string>({
  ariaLabel,
  options,
  value,
  onChange,
  className,
  containerRef,
}: TogglePillGroupProps<T>): React.ReactElement {
  return (
    <div ref={containerRef} className={className} role="group" aria-label={ariaLabel}>
      {options.map((option) => {
        const isPressed = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            disabled={option.disabled}
            aria-pressed={isPressed}
            className={cx(controlStyles, isPressed ? 'pill-btn active' : 'pill-btn')}
            onClick={() => {
              onChange(option.value);
            }}
          >
            {option.label}
          </button>
        );
      })}
    </div>
  );
}

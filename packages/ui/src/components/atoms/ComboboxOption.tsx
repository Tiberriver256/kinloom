import type React from 'react';

/**
 * Returns true when the current pointer environment supports fine hover (mouse/trackpad),
 * preventing touch taps from triggering hover-based active option changes.
 */
export function isFinePointerHover(): boolean {
  return (
    typeof window === 'undefined' ||
    typeof window.matchMedia !== 'function' ||
    window.matchMedia('(hover: hover) and (pointer: fine)').matches
  );
}

export interface ComboboxOptionProps
  extends Omit<
    React.ButtonHTMLAttributes<HTMLButtonElement>,
    'type' | 'role' | 'tabIndex' | 'aria-selected' | 'onSelect'
  > {
  readonly id: string;
  readonly isActive: boolean;
  readonly onActivate?: (() => void) | undefined;
  readonly onSelect: () => void;
  readonly children: React.ReactNode;
}

/**
 * Accessible WAI-ARIA combobox listbox option primitive.
 * Keeps options out of the keyboard Tab sequence (`tabIndex={-1}`), prevents mouse-down
 * focus theft from the controlling combobox input, and activates on fine-pointer hover.
 */
export const ComboboxOption: React.FC<ComboboxOptionProps> = ({
  id,
  isActive,
  onActivate,
  onSelect,
  onMouseDown,
  onPointerEnter,
  onMouseEnter,
  onClick,
  children,
  ...rest
}) => (
  <button
    {...rest}
    id={id}
    type="button"
    role="option"
    tabIndex={-1}
    aria-selected={isActive}
    onMouseDown={(e) => {
      e.preventDefault();
      onMouseDown?.(e);
    }}
    onPointerEnter={(e) => {
      if (e.pointerType === 'mouse') {
        onActivate?.();
      }
      onPointerEnter?.(e);
    }}
    onMouseEnter={(e) => {
      if (isFinePointerHover()) {
        onActivate?.();
      }
      onMouseEnter?.(e);
    }}
    onClick={(e) => {
      onSelect();
      onClick?.(e);
    }}
  >
    {children}
  </button>
);

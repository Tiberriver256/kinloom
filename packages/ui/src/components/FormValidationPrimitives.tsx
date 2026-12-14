import type React from 'react';
import { cx, joinClasses } from '../lib/cx.js';
import styles from './FormValidationPrimitives.module.css';

export interface RequiredMarkProps {
  readonly className?: string;
}

/**
 * Visual required indicator hidden from the accessibility tree so accessible
 * control names match visible labels (WCAG 2.5.3 Label in Name).
 */
export const RequiredMark: React.FC<RequiredMarkProps> = ({ className }) => (
  <span aria-hidden="true" className={joinClasses(cx(styles, 'form-required-mark'), className)}>
    *
  </span>
);

export interface FieldErrorProps {
  readonly id: string;
  readonly message: string | null | undefined;
  readonly className?: string;
  readonly as?: 'p' | 'span';
}

/**
 * Inline field validation message linked to its control via `aria-describedby`.
 * Intentionally omits `role="alert"` and `aria-live` so simultaneous field
 * errors do not flood screen readers; reserve `role="alert"` for form summaries.
 */
export const FieldError: React.FC<FieldErrorProps> = ({ id, message, className, as = 'p' }) => {
  if (!message) {
    return null;
  }
  const mergedClassName = joinClasses(cx(styles, 'form-field-error'), className);
  if (as === 'span') {
    return (
      <span id={id} className={mergedClassName}>
        {message}
      </span>
    );
  }
  return (
    <p id={id} className={mergedClassName}>
      {message}
    </p>
  );
};

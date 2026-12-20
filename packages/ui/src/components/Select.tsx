import type React from 'react';
import { createElement } from 'react';
import { cx, joinClasses } from '../lib/cx.js';
import styles from './Select.module.css';

export type SelectVariant = 'field' | 'compact';

export interface SelectProps extends React.ComponentPropsWithRef<'select'> {
  readonly variant?: SelectVariant | undefined;
}

const BASE_SELECT_TRIGGER =
  typeof CSS !== 'undefined' && CSS.supports?.('appearance', 'base-select') ? (
    <button type="button">{createElement('selectedcontent')}</button>
  ) : null;

export const Select: React.FC<SelectProps> = ({ variant = 'field', className, children, ...rest }) => (
  <select data-variant={variant} className={joinClasses(cx(styles, 'kl-select'), className)} {...rest}>
    {BASE_SELECT_TRIGGER}
    {children}
  </select>
);

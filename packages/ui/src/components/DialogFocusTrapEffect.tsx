import type React from 'react';
import { type UseDialogFocusTrapOptions, useDialogFocusTrap } from '../hooks/useDialogFocusTrap.js';

export const DialogFocusTrapEffect: React.FC<UseDialogFocusTrapOptions<HTMLElement>> = (props) => {
  useDialogFocusTrap(props);
  return null;
};

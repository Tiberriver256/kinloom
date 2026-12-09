import type React from 'react';
import { joinClasses } from '../lib/cx.js';

export interface StatusAnnouncerProps {
  readonly message: string;
  readonly politeness?: 'polite' | 'assertive' | undefined;
  readonly className?: string | undefined;
}

/**
 * Persistent visually-hidden live region per WCAG 2.2 SC 4.1.3 (ARIA22).
 * Keep mounted in the tree before updating `message` so assistive technologies
 * reliably announce changes.
 */
export const StatusAnnouncer: React.FC<StatusAnnouncerProps> = ({
  message,
  politeness = 'polite',
  className,
}) => (
  <div
    role="status"
    aria-live={politeness}
    aria-atomic="true"
    className={joinClasses('visually-hidden', className)}
  >
    {message}
  </div>
);

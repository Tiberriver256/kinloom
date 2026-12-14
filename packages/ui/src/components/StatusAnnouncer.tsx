import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { joinClasses } from '../lib/cx.js';

export interface StatusAnnouncerProps {
  readonly message: string;
  readonly politeness?: 'polite' | 'assertive' | undefined;
  readonly className?: string | undefined;
}

export interface UseStatusAnnouncementOptions {
  readonly debounceMs?: number | undefined;
}

export interface AnnounceOptions {
  readonly immediate?: boolean | undefined;
}

export interface UseStatusAnnouncementResult {
  readonly message: string;
  readonly announce: (nextMessage: string, options?: AnnounceOptions) => void;
  readonly clear: () => void;
}

/**
 * Manages live-region status text with optional debouncing and repeat-message
 * flushing (clearing and re-inserting identical text on the next animation frame
 * so NVDA, JAWS, and VoiceOver re-announce repeated actions).
 */
export function useStatusAnnouncement(options?: UseStatusAnnouncementOptions): UseStatusAnnouncementResult {
  const debounceMs = options?.debounceMs ?? 0;
  const [message, setMessage] = useState<string>('');
  const lastMessageRef = useRef<string>('');
  const debounceTimerRef = useRef<number | null>(null);
  const rafIdRef = useRef<number | null>(null);
  const fallbackTimerRef = useRef<number | null>(null);

  const cancelPending = useCallback((): void => {
    if (typeof window === 'undefined') {
      return;
    }
    if (debounceTimerRef.current !== null) {
      window.clearTimeout(debounceTimerRef.current);
      debounceTimerRef.current = null;
    }
    if (rafIdRef.current !== null && typeof window.cancelAnimationFrame === 'function') {
      window.cancelAnimationFrame(rafIdRef.current);
      rafIdRef.current = null;
    }
    if (fallbackTimerRef.current !== null) {
      window.clearTimeout(fallbackTimerRef.current);
      fallbackTimerRef.current = null;
    }
  }, []);

  const commitMessage = useCallback((nextMessage: string): void => {
    if (!nextMessage) {
      lastMessageRef.current = '';
      setMessage('');
      return;
    }
    if (nextMessage === lastMessageRef.current) {
      setMessage('');
      if (typeof window !== 'undefined' && typeof window.requestAnimationFrame === 'function') {
        rafIdRef.current = window.requestAnimationFrame(() => {
          rafIdRef.current = null;
          setMessage(nextMessage);
        });
      } else if (typeof window !== 'undefined') {
        fallbackTimerRef.current = window.setTimeout(() => {
          fallbackTimerRef.current = null;
          setMessage(nextMessage);
        }, 0);
      } else {
        setMessage(nextMessage);
      }
      return;
    }
    lastMessageRef.current = nextMessage;
    setMessage(nextMessage);
  }, []);

  const announce = useCallback(
    (nextMessage: string, announceOptions?: AnnounceOptions): void => {
      cancelPending();
      const shouldDelay = debounceMs > 0 && !announceOptions?.immediate && nextMessage.length > 0;
      if (shouldDelay && typeof window !== 'undefined') {
        debounceTimerRef.current = window.setTimeout(() => {
          debounceTimerRef.current = null;
          commitMessage(nextMessage);
        }, debounceMs);
        return;
      }
      commitMessage(nextMessage);
    },
    [cancelPending, commitMessage, debounceMs]
  );

  const clear = useCallback((): void => {
    cancelPending();
    lastMessageRef.current = '';
    setMessage('');
  }, [cancelPending]);

  useEffect(() => cancelPending, [cancelPending]);

  return { message, announce, clear };
}

/**
 * Persistent visually-hidden live region per WCAG 2.2 SC 4.1.3 (ARIA22 / ARIA19).
 * Keep mounted in the tree before updating `message` so assistive technologies
 * reliably announce changes.
 */
export const StatusAnnouncer: React.FC<StatusAnnouncerProps> = ({
  message,
  politeness = 'polite',
  className,
}) => (
  <div
    role={politeness === 'assertive' ? 'alert' : 'status'}
    aria-live={politeness}
    aria-atomic="true"
    className={joinClasses('visually-hidden', className)}
  >
    {message}
  </div>
);

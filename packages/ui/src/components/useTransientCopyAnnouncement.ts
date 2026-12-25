import { useCallback, useEffect, useRef, useState } from 'react';
import { useStatusAnnouncement } from './StatusAnnouncer.js';

const DEFAULT_COPY_FEEDBACK_DURATION_MS = 1800;

export interface UseTransientCopyAnnouncementOptions {
  readonly durationMs?: number | undefined;
}

export interface CopyAnnouncementParams {
  readonly key: string;
  readonly text: string;
  readonly successMessage: string;
  readonly failureMessage?: string | undefined;
}

export interface UseTransientCopyAnnouncementResult {
  readonly copiedKey: string | null;
  readonly announcement: string;
  readonly copy: (params: CopyAnnouncementParams) => void;
  readonly clear: () => void;
}

/**
 * Shared transient clipboard-copy state paired with a persistent live-region
 * status announcement (WCAG 2.2 SC 4.1.3). Cleans up pending reset timers on
 * unmount and re-announces identical repeated copy confirmations via
 * `useStatusAnnouncement`.
 */
export function useTransientCopyAnnouncement(
  options?: UseTransientCopyAnnouncementOptions
): UseTransientCopyAnnouncementResult {
  const durationMs = options?.durationMs ?? DEFAULT_COPY_FEEDBACK_DURATION_MS;
  const [copiedKey, setCopiedKey] = useState<string | null>(null);
  const { message: announcement, announce, clear: clearAnnouncement } = useStatusAnnouncement();
  const copyTimerRef = useRef<number | null>(null);
  const mountedRef = useRef<boolean>(true);

  const clearTimer = useCallback((): void => {
    if (copyTimerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(copyTimerRef.current);
      copyTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      clearTimer();
    };
  }, [clearTimer]);

  const clear = useCallback((): void => {
    clearTimer();
    setCopiedKey(null);
    clearAnnouncement();
  }, [clearAnnouncement, clearTimer]);

  const copy = useCallback(
    ({ key, text, successMessage, failureMessage }: CopyAnnouncementParams): void => {
      if (typeof navigator === 'undefined' || !navigator.clipboard?.writeText) {
        if (failureMessage) {
          announce(failureMessage);
        }
        return;
      }
      navigator.clipboard
        .writeText(text)
        .then(() => {
          if (!mountedRef.current) {
            return;
          }
          setCopiedKey(key);
          announce(successMessage);
          if (typeof window === 'undefined') {
            return;
          }
          clearTimer();
          copyTimerRef.current = window.setTimeout(() => {
            copyTimerRef.current = null;
            if (mountedRef.current) {
              setCopiedKey((prev) => (prev === key ? null : prev));
            }
          }, durationMs);
        })
        .catch(() => {
          if (!mountedRef.current) {
            return;
          }
          setCopiedKey(null);
          if (failureMessage) {
            announce(failureMessage);
          }
        });
    },
    [announce, clearTimer, durationMs]
  );

  return { copiedKey, announcement, copy, clear };
}

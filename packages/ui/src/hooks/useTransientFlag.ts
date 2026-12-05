import { useCallback, useEffect, useMemo, useRef, useState } from 'react';

export interface ManagedTimeout {
  readonly schedule: (callback: () => void, delayMs?: number) => void;
  readonly cancel: () => void;
}

/**
 * Imperative one-shot timer controller that cancels any pending timeout before
 * scheduling a replacement and clears its stored handle once fired.
 */
export function createManagedTimeout(): ManagedTimeout {
  let timerId: number | null = null;

  const cancel = (): void => {
    if (timerId !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerId);
      timerId = null;
    }
  };

  const schedule = (callback: () => void, delayMs = 0): void => {
    cancel();
    if (typeof window === 'undefined') {
      return;
    }
    timerId = window.setTimeout(() => {
      timerId = null;
      callback();
    }, delayMs);
  };

  return { schedule, cancel };
}

/**
 * React hook for scheduling a single managed timeout that automatically clears
 * any pending timer on re-schedule or component unmount.
 */
export function useManagedTimeout(): ManagedTimeout {
  const timerRef = useRef<number | null>(null);

  const cancel = useCallback((): void => {
    if (timerRef.current !== null && typeof window !== 'undefined') {
      window.clearTimeout(timerRef.current);
      timerRef.current = null;
    }
  }, []);

  const schedule = useCallback(
    (callback: () => void, delayMs = 0): void => {
      cancel();
      if (typeof window === 'undefined') {
        return;
      }
      timerRef.current = window.setTimeout(() => {
        timerRef.current = null;
        callback();
      }, delayMs);
    },
    [cancel]
  );

  useEffect(() => cancel, [cancel]);

  return useMemo(() => ({ schedule, cancel }), [schedule, cancel]);
}

export interface TransientFlagControls {
  readonly active: boolean;
  readonly trigger: (durationMs?: number) => void;
  readonly clear: () => void;
}

/**
 * Boolean flag that flips to `true` when triggered and automatically resets to
 * `false` after `defaultDurationMs`, cleaning up its timer on unmount.
 */
export function useTransientFlag(defaultDurationMs = 2000): TransientFlagControls {
  const [active, setActive] = useState(false);
  const { schedule, cancel } = useManagedTimeout();

  const clear = useCallback((): void => {
    cancel();
    setActive(false);
  }, [cancel]);

  const trigger = useCallback(
    (durationMs = defaultDurationMs): void => {
      setActive(true);
      schedule(() => {
        setActive(false);
      }, durationMs);
    },
    [defaultDurationMs, schedule]
  );

  return useMemo(() => ({ active, trigger, clear }), [active, trigger, clear]);
}

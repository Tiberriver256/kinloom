import type React from 'react';
import { useEffect, useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { scrollTargetForNavigation } from '../lib/scrollMemory.js';

const MAX_SAVED_SCROLL_ENTRIES = 200;
const SCROLL_PERSIST_DEBOUNCE_MS = 120;
const scrollYByLocationKey = new Map<string, number>();

function rememberScrollPosition(key: string, y: number): void {
  if (scrollYByLocationKey.has(key)) {
    scrollYByLocationKey.delete(key);
  }
  scrollYByLocationKey.set(key, y);
  while (scrollYByLocationKey.size > MAX_SAVED_SCROLL_ENTRIES) {
    const oldestKey = scrollYByLocationKey.keys().next().value;
    if (oldestKey === undefined) {
      break;
    }
    scrollYByLocationKey.delete(oldestKey);
  }
}

export function resetScrollMemoryForTests(): void {
  scrollYByLocationKey.clear();
}

export const ScrollMemory: React.FC = () => {
  const location = useLocation();
  const navType = useNavigationType();
  const { key, pathname, hash } = location;
  const prevPathnameRef = useRef<string | null>(null);
  const currentKeyRef = useRef<string>(key);
  const lastKnownScrollYRef = useRef<number>(0);
  const retryRafIdRef = useRef<number | null>(null);
  const scrollTimerRef = useRef<number | null>(null);
  const scrollDirtyRef = useRef<boolean>(false);
  const lastScrollEventTsRef = useRef<number>(0);

  useLayoutEffect(() => {
    history.scrollRestoration = 'manual';
  }, []);

  useEffect(() => {
    const recordCurrentScrollY = (targetKey: string): void => {
      const y = window.scrollY;
      lastKnownScrollYRef.current = y;
      rememberScrollPosition(targetKey, y);
      scrollDirtyRef.current = false;
    };

    const scheduleTrailingFlush = (delayMs: number): void => {
      scrollTimerRef.current = window.setTimeout(() => {
        scrollTimerRef.current = null;
        if (!scrollDirtyRef.current) {
          return;
        }
        const elapsed = Date.now() - lastScrollEventTsRef.current;
        if (elapsed < SCROLL_PERSIST_DEBOUNCE_MS) {
          scheduleTrailingFlush(SCROLL_PERSIST_DEBOUNCE_MS - elapsed);
          return;
        }
        recordCurrentScrollY(currentKeyRef.current);
      }, delayMs);
    };

    const flushIfDirty = (): void => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
      if (scrollDirtyRef.current) {
        recordCurrentScrollY(currentKeyRef.current);
      }
    };

    const onScroll = (): void => {
      if (retryRafIdRef.current !== null) {
        window.cancelAnimationFrame(retryRafIdRef.current);
        retryRafIdRef.current = null;
      }
      lastScrollEventTsRef.current = Date.now();
      if (scrollTimerRef.current === null) {
        recordCurrentScrollY(currentKeyRef.current);
        scheduleTrailingFlush(SCROLL_PERSIST_DEBOUNCE_MS);
        return;
      }
      scrollDirtyRef.current = true;
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('pointerdown', flushIfDirty, { capture: true, passive: true });
    window.addEventListener('keydown', flushIfDirty, { capture: true, passive: true });
    window.addEventListener('pagehide', flushIfDirty);
    return (): void => {
      if (scrollTimerRef.current !== null) {
        window.clearTimeout(scrollTimerRef.current);
        scrollTimerRef.current = null;
      }
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('pointerdown', flushIfDirty, { capture: true });
      window.removeEventListener('keydown', flushIfDirty, { capture: true });
      window.removeEventListener('pagehide', flushIfDirty);
    };
  }, []);

  useLayoutEffect(() => {
    const prevKey = currentKeyRef.current;
    if (scrollTimerRef.current !== null) {
      window.clearTimeout(scrollTimerRef.current);
      scrollTimerRef.current = null;
    }
    if (scrollDirtyRef.current) {
      const y = window.scrollY;
      lastKnownScrollYRef.current = y;
      rememberScrollPosition(prevKey, y);
      scrollDirtyRef.current = false;
    }
    currentKeyRef.current = key;

    const samePathnameInPage =
      navType !== 'POP' && prevPathnameRef.current !== null && prevPathnameRef.current === pathname && !hash;
    prevPathnameRef.current = pathname;

    if (retryRafIdRef.current !== null) {
      window.cancelAnimationFrame(retryRafIdRef.current);
      retryRafIdRef.current = null;
    }

    if (samePathnameInPage) {
      rememberScrollPosition(key, lastKnownScrollYRef.current);
      return undefined;
    }

    if (navType !== 'POP' && hash.length > 1) {
      let hashTarget: HTMLElement | null = null;
      try {
        hashTarget = document.getElementById(decodeURIComponent(hash.slice(1)));
      } catch {
        hashTarget = document.getElementById(hash.slice(1));
      }
      if (hashTarget && typeof hashTarget.scrollIntoView === 'function') {
        hashTarget.scrollIntoView({ behavior: 'auto', block: 'start' });
      } else {
        window.scrollTo(0, 0);
        lastKnownScrollYRef.current = 0;
      }
    } else {
      const targetY = scrollTargetForNavigation(navType, scrollYByLocationKey.get(key));
      window.scrollTo(0, targetY);
      lastKnownScrollYRef.current = targetY;
      if (targetY > 0 && Math.abs(window.scrollY - targetY) > 1) {
        retryRafIdRef.current = window.requestAnimationFrame(() => {
          retryRafIdRef.current = null;
          window.scrollTo(0, targetY);
          lastKnownScrollYRef.current = targetY;
        });
      }
    }

    return (): void => {
      if (retryRafIdRef.current !== null) {
        window.cancelAnimationFrame(retryRafIdRef.current);
        retryRafIdRef.current = null;
      }
    };
  }, [key, pathname, hash, navType]);

  return null;
};

import type React from 'react';
import { useLayoutEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { scrollTargetForNavigation } from '../lib/scrollMemory.js';

const MAX_SAVED_SCROLL_ENTRIES = 200;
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

  useLayoutEffect(() => {
    history.scrollRestoration = 'manual';
  }, []);

  useLayoutEffect(() => {
    const samePathnameInPage =
      navType !== 'POP' &&
      prevPathnameRef.current !== null &&
      prevPathnameRef.current === pathname &&
      !hash;
    prevPathnameRef.current = pathname;

    let rafId: number | null = null;
    if (samePathnameInPage) {
      rememberScrollPosition(key, window.scrollY);
    } else if (navType !== 'POP' && hash.length > 1) {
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
      }
    } else {
      const targetY = scrollTargetForNavigation(navType, scrollYByLocationKey.get(key));
      window.scrollTo(0, targetY);
      if (targetY > 0 && Math.abs(window.scrollY - targetY) > 1) {
        rafId = window.requestAnimationFrame(() => {
          rafId = null;
          window.scrollTo(0, targetY);
        });
      }
    }

    const onScroll = (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      rememberScrollPosition(key, window.scrollY);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', onScroll);
    };
  }, [key, pathname, hash, navType]);

  return null;
};

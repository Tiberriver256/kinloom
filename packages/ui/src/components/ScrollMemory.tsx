import type React from 'react';
import { useLayoutEffect } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import { scrollTargetForNavigation } from '../lib/scrollMemory.js';

const scrollYByLocationKey = new Map<string, number>();

export function resetScrollMemoryForTests(): void {
  scrollYByLocationKey.clear();
}

export const ScrollMemory: React.FC = () => {
  const location = useLocation();
  const navType = useNavigationType();
  const { key } = location;

  useLayoutEffect(() => {
    history.scrollRestoration = 'manual';
  }, []);

  useLayoutEffect(() => {
    const targetY = scrollTargetForNavigation(navType, scrollYByLocationKey.get(key));
    window.scrollTo(0, targetY);

    let rafId: number | null = null;
    if (targetY > 0 && Math.abs(window.scrollY - targetY) > 1) {
      rafId = window.requestAnimationFrame(() => {
        rafId = null;
        window.scrollTo(0, targetY);
      });
    }

    const onScroll = (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
        rafId = null;
      }
      scrollYByLocationKey.set(key, window.scrollY);
    };

    window.addEventListener('scroll', onScroll, { passive: true });
    return (): void => {
      if (rafId !== null) {
        window.cancelAnimationFrame(rafId);
      }
      window.removeEventListener('scroll', onScroll);
    };
  }, [key, navType]);

  return null;
};

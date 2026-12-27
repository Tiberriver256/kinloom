import type React from 'react';
import { useEffect, useRef, useState } from 'react';
import { scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import type { DiscussionDraftAnchor, ResolvedDiscussionThread } from './DiscussionModeContext.js';

const COMPACT_DISCUSSION_QUERY = '(max-width: 1023px)';

export function useCompactDiscussionViewport(): boolean {
  const [isCompact, setIsCompact] = useState<boolean>(() => {
    if (typeof window === 'undefined') {
      return false;
    }
    if (typeof window.matchMedia === 'function') {
      return Boolean(window.matchMedia(COMPACT_DISCUSSION_QUERY)?.matches);
    }
    return window.innerWidth < 1024;
  });

  useEffect(() => {
    if (typeof window === 'undefined') {
      return undefined;
    }
    if (typeof window.matchMedia === 'function') {
      const mql = window.matchMedia(COMPACT_DISCUSSION_QUERY);
      if (mql) {
        const sync = (): void => {
          setIsCompact(Boolean(mql.matches));
        };
        sync();
        if (typeof mql.addEventListener === 'function') {
          mql.addEventListener('change', sync);
          return () => {
            mql.removeEventListener('change', sync);
          };
        }
      }
    }
    const onResize = (): void => {
      setIsCompact(window.innerWidth < 1024);
    };
    window.addEventListener('resize', onResize);
    return () => {
      window.removeEventListener('resize', onResize);
    };
  }, []);

  return isCompact;
}

export function useDesktopDraftAutoFocus(
  desktopDraftWrapRef: React.RefObject<HTMLDivElement | null>,
  activeDraftAnchor: DiscussionDraftAnchor | null,
  isCompactViewport: boolean
): void {
  useEffect(() => {
    if (isCompactViewport || !activeDraftAnchor) {
      return;
    }
    const wrap = desktopDraftWrapRef.current;
    if (!wrap) {
      return;
    }
    wrap.scrollIntoView?.({ behavior: scrollBehaviorForMotion(), block: 'nearest' });
    wrap.querySelector<HTMLTextAreaElement>('textarea')?.focus({ preventScroll: true });
  }, [activeDraftAnchor, desktopDraftWrapRef, isCompactViewport]);
}

export function useActiveThreadAutoScroll(
  activeThreadId: string | null,
  resolvedThreads: readonly ResolvedDiscussionThread[],
  isDiscussionMode: boolean
): void {
  const lastScrolledIdRef = useRef<string | null>(null);
  const hasActiveThread = Boolean(
    activeThreadId && resolvedThreads.some((item) => item.thread.thread_id === activeThreadId)
  );

  useEffect(() => {
    if (!isDiscussionMode || !activeThreadId || !hasActiveThread) {
      if (!activeThreadId) {
        lastScrolledIdRef.current = null;
      }
      return;
    }
    if (lastScrolledIdRef.current === activeThreadId) {
      return;
    }
    const cardEl = document.getElementById(`discussion-thread-${activeThreadId}`);
    if (!cardEl) {
      return;
    }
    lastScrolledIdRef.current = activeThreadId;
    cardEl.scrollIntoView?.({ behavior: scrollBehaviorForMotion(), block: 'nearest' });
  }, [activeThreadId, hasActiveThread, isDiscussionMode]);
}

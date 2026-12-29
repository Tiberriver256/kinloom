import type { ReadingDocument } from '@kinloom/core';
import type React from 'react';
import { useEffect, useRef } from 'react';
import { handleTablistKeyDown, scrollBehaviorForMotion } from '../../hooks/keyboardNav.js';
import { cx, joinClasses } from '../../lib/cx.js';
import controlStyles from '../../styles/Controls.module.css';
import readerStyles from '../SourceReaderDrawer.module.css';

interface SourceReaderCollectionTabsProps {
  readonly orderedDocs: readonly ReadingDocument[];
  readonly activeDocId: string;
  readonly currentDocId: string | undefined;
  readonly isOpen: boolean;
  readonly onSelectDoc: (docId: string) => void;
}

export const SourceReaderCollectionTabs: React.FC<SourceReaderCollectionTabsProps> = ({
  orderedDocs,
  activeDocId,
  currentDocId,
  isOpen,
  onSelectDoc,
}) => {
  const collectionTabsRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (!isOpen || !activeDocId || orderedDocs.length <= 1) {
      return undefined;
    }
    const scrollActiveTab = (): void => {
      const tabsEl = collectionTabsRef.current;
      if (!tabsEl) {
        return;
      }
      if (tabsEl.clientWidth > 0 && tabsEl.scrollWidth <= tabsEl.clientWidth + 1) {
        return;
      }
      const activeTab = tabsEl.querySelector<HTMLElement>('[aria-selected="true"]');
      if (!activeTab || typeof activeTab.scrollIntoView !== 'function') {
        return;
      }
      const containerRect = tabsEl.getBoundingClientRect();
      const tabRect = activeTab.getBoundingClientRect();
      if (
        containerRect.width > 0 &&
        tabRect.width > 0 &&
        tabRect.left >= containerRect.left &&
        tabRect.right <= containerRect.right
      ) {
        return;
      }
      activeTab.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'nearest',
      });
    };
    if (typeof window === 'undefined' || typeof window.requestAnimationFrame !== 'function') {
      scrollActiveTab();
      return undefined;
    }
    const rafId = window.requestAnimationFrame(scrollActiveTab);
    return (): void => {
      window.cancelAnimationFrame(rafId);
    };
  }, [activeDocId, isOpen, orderedDocs.length]);

  if (orderedDocs.length === 0) {
    return null;
  }

  return (
    <div
      ref={collectionTabsRef}
      className={joinClasses(cx(controlStyles, 'filter-bar'), cx(readerStyles, 'source-collection-tabs'))}
      role="tablist"
      aria-label="Source collections"
      onKeyDown={(event) => {
        const ids = orderedDocs.map((d) => d.source_id);
        const active = currentDocId ?? ids[0] ?? '';
        handleTablistKeyDown(event, ids, active, onSelectDoc);
      }}
    >
      {orderedDocs.map((doc) => {
        const isSelected = currentDocId === doc.source_id;
        return (
          <button
            key={doc.source_id}
            type="button"
            role="tab"
            title={doc.title}
            tabIndex={isSelected ? 0 : -1}
            aria-selected={isSelected}
            className={cx(controlStyles, `pill-btn ${isSelected ? 'active' : ''}`)}
            onClick={() => {
              onSelectDoc(doc.source_id);
            }}
          >
            <span className={cx(readerStyles, 'source-collection-tab-label')}>{doc.title}</span>
          </button>
        );
      })}
    </div>
  );
};

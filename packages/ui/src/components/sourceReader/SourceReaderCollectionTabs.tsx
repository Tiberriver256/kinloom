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
    if (!isOpen || !activeDocId) {
      return;
    }
    const activeTab = collectionTabsRef.current?.querySelector<HTMLElement>('[aria-selected="true"]');
    if (activeTab && typeof activeTab.scrollIntoView === 'function') {
      activeTab.scrollIntoView({
        behavior: scrollBehaviorForMotion(),
        block: 'nearest',
        inline: 'nearest',
      });
    }
  }, [activeDocId, isOpen]);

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

import type { AdminDocEntry } from '@kinloom/core';
import type React from 'react';
import { ArchivalMarkdown } from '../../components/ArchivalMarkdown.js';
import { Select } from '../../components/Select.js';
import { type AdminDocsKindFilter, getAdminDocKindLabel } from '../../lib/adminDocsModel.js';
import { cx } from '../../lib/cx.js';
import docsStyles from './AdminDocsSection.module.css';

const KIND_OPTIONS: readonly { readonly value: AdminDocsKindFilter; readonly label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'core', label: 'Core Guides' },
  { value: 'plugin', label: 'Plugins' },
];

export function resolveActiveAdminDoc(
  filteredDocs: readonly AdminDocEntry[],
  selectedId: string | null
): AdminDocEntry | null {
  if (filteredDocs.length === 0) {
    return null;
  }
  if (selectedId) {
    const match = filteredDocs.find((item) => item.id === selectedId);
    if (match) {
      return match;
    }
  }
  return filteredDocs[0] ?? null;
}

export interface AdminDocsControlsProps {
  readonly kindFilter: AdminDocsKindFilter;
  readonly query: string;
  readonly onKindFilterChange: (next: AdminDocsKindFilter) => void;
  readonly onQueryChange: (next: string) => void;
}

export const AdminDocsControls: React.FC<AdminDocsControlsProps> = ({
  kindFilter,
  query,
  onKindFilterChange,
  onQueryChange,
}) => (
  <div className={cx(docsStyles, 'docs-controls')}>
    <div
      role="group"
      aria-label="Filter documentation by source"
      className={cx(docsStyles, 'docs-segmented')}
    >
      {KIND_OPTIONS.map(({ value, label }) => (
        <button
          key={value}
          type="button"
          className={cx(docsStyles, kindFilter === value ? 'docs-seg-btn is-active' : 'docs-seg-btn')}
          aria-pressed={kindFilter === value}
          onClick={() => {
            onKindFilterChange(value);
          }}
        >
          {label}
        </button>
      ))}
    </div>

    <input
      type="search"
      spellCheck={false}
      aria-label="Search administration documentation"
      placeholder="Search guides, settings, or plugins…"
      className={cx(docsStyles, 'docs-search-input')}
      value={query}
      onChange={(e) => {
        onQueryChange(e.target.value);
      }}
    />
  </div>
);

export interface AdminDocsReaderProps {
  readonly filteredDocs: readonly AdminDocEntry[];
  readonly coreDocs: readonly AdminDocEntry[];
  readonly pluginDocs: readonly AdminDocEntry[];
  readonly activeDoc: AdminDocEntry;
  readonly onSelectDocId: (nextId: string) => void;
}

export const AdminDocsReader: React.FC<AdminDocsReaderProps> = ({
  filteredDocs,
  coreDocs,
  pluginDocs,
  activeDoc,
  onSelectDocId,
}) => (
  <div className={cx(docsStyles, 'docs-layout')}>
    <label className={cx(docsStyles, 'docs-mobile-jump')}>
      <span className={cx(docsStyles, 'docs-mobile-jump-label')}>Topic</span>
      <Select
        variant="compact"
        aria-label="Jump to documentation topic"
        className={cx(docsStyles, 'docs-mobile-select')}
        value={activeDoc.id}
        onChange={(e) => {
          onSelectDocId(e.target.value);
        }}
      >
        {coreDocs.length > 0 && (
          <optgroup label="Core Guides">
            {coreDocs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </optgroup>
        )}
        {pluginDocs.length > 0 && (
          <optgroup label="Plugins">
            {pluginDocs.map((item) => (
              <option key={item.id} value={item.id}>
                {item.title}
              </option>
            ))}
          </optgroup>
        )}
      </Select>
    </label>

    <nav aria-label="Documentation topics" className={cx(docsStyles, 'docs-nav')}>
      {filteredDocs.map((item) => {
        const isActive = item.id === activeDoc.id;
        return (
          <button
            key={item.id}
            type="button"
            className={cx(docsStyles, isActive ? 'docs-nav-item is-active' : 'docs-nav-item')}
            aria-current={isActive ? 'true' : undefined}
            onClick={() => {
              onSelectDocId(item.id);
            }}
          >
            <span className={cx(docsStyles, 'docs-nav-title')}>{item.title}</span>
            <span className={cx(docsStyles, 'docs-kind-badge')}>{getAdminDocKindLabel(item.kind)}</span>
          </button>
        );
      })}
    </nav>

    <article className={cx(docsStyles, 'docs-article')}>
      <header className={cx(docsStyles, 'docs-article-header')}>
        <h3 className={cx(docsStyles, 'docs-article-title')}>{activeDoc.title}</h3>
        <div className={cx(docsStyles, 'docs-article-meta')}>
          <span className={cx(docsStyles, 'docs-kind-badge')}>{getAdminDocKindLabel(activeDoc.kind)}</span>
          <span className={cx(docsStyles, 'docs-source-id')} translate="no">
            {activeDoc.source_id}
          </span>
        </div>
      </header>

      <p className={cx(docsStyles, 'docs-article-summary')}>{activeDoc.summary}</p>

      {activeDoc.external_url && (
        <a
          href={activeDoc.external_url}
          target="_blank"
          rel="noopener noreferrer"
          className={cx(docsStyles, 'docs-external-link')}
        >
          External reference documentation ↗
        </a>
      )}

      <div className={cx(docsStyles, 'docs-sections')}>
        {activeDoc.sections.map((section) => (
          <div key={section.id} className={cx(docsStyles, 'docs-section-block')}>
            <h4 className={cx(docsStyles, 'docs-section-heading')}>{section.heading}</h4>
            <ArchivalMarkdown markdown={section.markdown} />
          </div>
        ))}
      </div>
    </article>
  </div>
);

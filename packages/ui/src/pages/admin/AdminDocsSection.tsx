import type { AdminDocsResponse } from '@kinloom/core';
import type React from 'react';
import { useMemo, useState } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import { type AdminDocsKindFilter, filterAdminDocs, mergeAdminDocs } from '../../lib/adminDocsModel.js';
import { cx } from '../../lib/cx.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import controlStyles from '../../styles/Controls.module.css';
import { AdminDocsControls, AdminDocsReader, resolveActiveAdminDoc } from './AdminDocsArticle.js';
import docsStyles from './AdminDocsSection.module.css';

export interface AdminDocsSectionProps {
  readonly docs: AdminDocsResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly selectedDocId?: string | null | undefined;
  readonly kindFilter?: AdminDocsKindFilter | undefined;
  readonly query?: string | undefined;
  readonly onSelectDocId?: ((nextId: string | null) => void) | undefined;
  readonly onKindFilterChange?: ((nextKind: AdminDocsKindFilter) => void) | undefined;
  readonly onQueryChange?: ((nextQuery: string) => void) | undefined;
}

export const AdminDocsSection: React.FC<AdminDocsSectionProps> = ({
  docs,
  loading,
  error,
  supported,
  onRefresh,
  selectedDocId: controlledDocId,
  kindFilter: controlledKindFilter,
  query: controlledQuery,
  onSelectDocId,
  onKindFilterChange,
  onQueryChange,
}) => {
  const { plugins: uiPlugins } = useKinloomPlugins();
  const [localKindFilter, setLocalKindFilter] = useState<AdminDocsKindFilter>('all');
  const [localQuery, setLocalQuery] = useState('');
  const [localSelectedId, setLocalSelectedId] = useState<string | null>(null);

  const kindFilter = controlledKindFilter ?? localKindFilter;
  const query = controlledQuery ?? localQuery;
  const selectedId = controlledDocId !== undefined ? controlledDocId : localSelectedId;

  const setKindFilter = (next: AdminDocsKindFilter): void => {
    setLocalKindFilter(next);
    onKindFilterChange?.(next);
  };

  const setQuery = (next: string): void => {
    setLocalQuery(next);
    onQueryChange?.(next);
  };

  const setSelectedId = (next: string | null): void => {
    setLocalSelectedId(next);
    onSelectDocId?.(next);
  };

  const mergedDocs = useMemo(
    () =>
      mergeAdminDocs({
        serverDocs: docs,
        uiPlugins,
      }),
    [docs, uiPlugins]
  );

  const filteredDocs = useMemo(
    () =>
      filterAdminDocs({
        docs: mergedDocs,
        kindFilter,
        query,
      }),
    [mergedDocs, kindFilter, query]
  );

  const coreDocs = useMemo(() => filteredDocs.filter((item) => item.kind === 'core'), [filteredDocs]);
  const pluginDocs = useMemo(() => filteredDocs.filter((item) => item.kind !== 'core'), [filteredDocs]);
  const activeDoc = useMemo(
    () => resolveActiveAdminDoc(filteredDocs, selectedId),
    [filteredDocs, selectedId]
  );

  if (!supported && mergedDocs.length === 0) {
    return null;
  }

  return (
    <section
      id="admin-docs"
      className={cx(wikiPanelStyles, 'wiki-admin-section')}
      aria-labelledby="admin-docs-heading"
    >
      <div className={cx(docsStyles, 'docs-header')}>
        <div>
          <h2 id="admin-docs-heading">Admin Documentation</h2>
          <p className={cx(docsStyles, 'docs-lead')}>
            Built-in server administration guides and documentation contributed by installed plugins.
          </p>
        </div>
        {supported && (
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
            disabled={loading}
            onClick={() => {
              void onRefresh();
            }}
          >
            {loading ? 'Refreshing…' : 'Refresh'}
          </button>
        )}
      </div>

      {error && (
        <p className={cx(controlStyles, 'empty-ring-note')} role="alert">
          {error}
        </p>
      )}

      {loading && mergedDocs.length === 0 ? (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading administration documentation…</p>
      ) : (
        <>
          <AdminDocsControls
            kindFilter={kindFilter}
            query={query}
            onKindFilterChange={setKindFilter}
            onQueryChange={setQuery}
          />
          {activeDoc ? (
            <AdminDocsReader
              filteredDocs={filteredDocs}
              coreDocs={coreDocs}
              pluginDocs={pluginDocs}
              activeDoc={activeDoc}
              onSelectDocId={setSelectedId}
            />
          ) : (
            <p className={cx(controlStyles, 'empty-ring-note')}>
              No documentation guides match your search or filter.
            </p>
          )}
        </>
      )}
    </section>
  );
};

import type { AdminChangelogsResponse, ChangelogCategory } from '@kinloom/core';
import type React from 'react';
import { useMemo, useState } from 'react';
import { Select } from '../../components/Select.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import wikiPanelStyles from '../../components/wiki/WikiPanels.module.css';
import {
  CHANGELOG_CATEGORY_LABELS,
  type ChangelogCategoryFilter,
  type ChangelogKindFilter,
  filterAdminChangelogs,
  mergeAdminChangelogs,
} from '../../lib/adminChangelogsModel.js';
import { cx } from '../../lib/cx.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import controlStyles from '../../styles/Controls.module.css';
import changelogStyles from './ChangelogsSection.module.css';

export interface ChangelogsSectionProps {
  readonly changelogs: AdminChangelogsResponse | null;
  readonly loading: boolean;
  readonly error: string | null;
  readonly supported: boolean;
  readonly onRefresh: () => Promise<void>;
  readonly kindFilter?: ChangelogKindFilter | undefined;
  readonly selectedId?: string | undefined;
  readonly categoryFilter?: ChangelogCategoryFilter | undefined;
  readonly onKindFilterChange?: ((next: ChangelogKindFilter) => void) | undefined;
  readonly onSelectedIdChange?: ((next: string) => void) | undefined;
  readonly onCategoryFilterChange?: ((next: ChangelogCategoryFilter) => void) | undefined;
}

const CATEGORIES: readonly ChangelogCategory[] = ['added', 'changed', 'fixed', 'security', 'breaking'];
const INITIAL_RELEASES_PER_COMPONENT = 3;

export const ChangelogsSection: React.FC<ChangelogsSectionProps> = ({
  changelogs,
  loading,
  error,
  supported,
  onRefresh,
  kindFilter: controlledKind,
  selectedId: controlledSelectedId,
  categoryFilter: controlledCategory,
  onKindFilterChange,
  onSelectedIdChange,
  onCategoryFilterChange,
}) => {
  const { plugins: uiPlugins } = useKinloomPlugins();
  const [localKindFilter, setLocalKindFilter] = useState<ChangelogKindFilter>('all');
  const [localSelectedId, setLocalSelectedId] = useState<string>('all');
  const [localCategoryFilter, setLocalCategoryFilter] = useState<ChangelogCategoryFilter>('all');
  const [expandedModules, setExpandedModules] = useState<ReadonlySet<string>>(() => new Set());

  const kindFilter = controlledKind ?? localKindFilter;
  const selectedId = controlledSelectedId ?? localSelectedId;
  const categoryFilter = controlledCategory ?? localCategoryFilter;

  const setKindFilter = (next: ChangelogKindFilter): void => {
    setLocalKindFilter(next);
    setLocalSelectedId('all');
    onKindFilterChange?.(next);
  };

  const setSelectedId = (next: string): void => {
    setLocalSelectedId(next);
    onSelectedIdChange?.(next);
  };

  const setCategoryFilter = (next: ChangelogCategoryFilter): void => {
    setLocalCategoryFilter(next);
    onCategoryFilterChange?.(next);
  };

  const toggleModuleExpanded = (moduleId: string): void => {
    setExpandedModules((prev) => {
      const next = new Set(prev);
      if (next.has(moduleId)) {
        next.delete(moduleId);
      } else {
        next.add(moduleId);
      }
      return next;
    });
  };

  const merged = useMemo(
    () =>
      mergeAdminChangelogs({
        serverChangelogs: changelogs,
        uiPlugins,
      }),
    [changelogs, uiPlugins]
  );

  const kindFilteredItems = useMemo(
    () =>
      merged.filter((item) =>
        kindFilter === 'all'
          ? true
          : kindFilter === 'module'
            ? item.kind === 'module'
            : item.kind !== 'module'
      ),
    [merged, kindFilter]
  );

  const visibleItems = useMemo(
    () =>
      filterAdminChangelogs({
        items: merged,
        kindFilter,
        selectedId,
        categoryFilter,
      }),
    [merged, kindFilter, selectedId, categoryFilter]
  );

  if (!supported && merged.length === 0) {
    return null;
  }

  return (
    <section
      id="admin-changelogs"
      className={cx(wikiPanelStyles, 'wiki-admin-section')}
      aria-labelledby="admin-changelogs-heading"
    >
      <div className={cx(changelogStyles, 'changelog-header')}>
        <div>
          <h2 id="admin-changelogs-heading">Changelogs &amp; What’s New</h2>
          <p className={cx(changelogStyles, 'changelog-lead')}>
            Versioned release notes for installed Kinloom modules, server plugins, and UI extensions.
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

      {loading && merged.length === 0 ? (
        <p className={cx(controlStyles, 'empty-ring-note')}>Loading module and plugin changelogs…</p>
      ) : (
        <>
          <div className={cx(changelogStyles, 'changelog-filters')}>
            <div
              role="group"
              aria-label="Filter changelogs by component type"
              className={cx(changelogStyles, 'changelog-segmented')}
            >
              {(['all', 'module', 'plugin'] as const).map((kind) => (
                <button
                  key={kind}
                  type="button"
                  className={cx(
                    changelogStyles,
                    kindFilter === kind ? 'changelog-seg-btn is-active' : 'changelog-seg-btn'
                  )}
                  aria-pressed={kindFilter === kind}
                  onClick={() => {
                    setKindFilter(kind);
                  }}
                >
                  {kind === 'all' ? 'All' : kind === 'module' ? 'Modules' : 'Plugins'}
                </button>
              ))}
            </div>

            <Select
              variant="compact"
              aria-label="Filter by module or plugin"
              className={cx(changelogStyles, 'changelog-select')}
              value={selectedId}
              onChange={(e) => {
                setSelectedId(e.target.value);
              }}
            >
              <option value="all">All modules &amp; plugins ({merged.length})</option>
              {kindFilteredItems.map((item) => (
                <option key={item.id} value={item.id}>
                  {item.name} (v{item.current_version})
                </option>
              ))}
            </Select>

            <Select
              variant="compact"
              aria-label="Filter by change category"
              className={cx(changelogStyles, 'changelog-select')}
              value={categoryFilter}
              onChange={(e) => {
                setCategoryFilter(e.target.value as ChangelogCategoryFilter);
              }}
            >
              <option value="all">All categories</option>
              {CATEGORIES.map((cat) => (
                <option key={cat} value={cat}>
                  {CHANGELOG_CATEGORY_LABELS[cat]}
                </option>
              ))}
            </Select>
          </div>

          {visibleItems.length === 0 ? (
            <p className={cx(controlStyles, 'empty-ring-note')}>
              No changelog entries match the selected filters.
            </p>
          ) : (
            <div className={cx(changelogStyles, 'changelog-list')}>
              {visibleItems.map((item) => {
                const isExpanded =
                  selectedId !== 'all' || categoryFilter !== 'all' || expandedModules.has(item.id);
                const hiddenCount = Math.max(0, item.entries.length - INITIAL_RELEASES_PER_COMPONENT);
                const shownEntries = isExpanded
                  ? item.entries
                  : item.entries.slice(0, INITIAL_RELEASES_PER_COMPONENT);

                return (
                  <article key={item.id} className={cx(changelogStyles, 'changelog-module-card')}>
                    <header className={cx(changelogStyles, 'changelog-module-header')}>
                      <div className={cx(changelogStyles, 'changelog-module-title-row')}>
                        <h3 className={cx(changelogStyles, 'changelog-module-name')}>{item.name}</h3>
                        <span className={cx(changelogStyles, 'changelog-module-id')} translate="no">
                          {item.id}
                        </span>
                      </div>
                      <div className={cx(changelogStyles, 'changelog-module-badges')}>
                        <span className={cx(changelogStyles, 'changelog-kind-badge')}>
                          {item.kind === 'module'
                            ? 'Core Module'
                            : item.kind === 'server_plugin'
                              ? 'Server Plugin'
                              : 'UI Plugin'}
                        </span>
                        <span className={cx(changelogStyles, 'changelog-version-badge')} translate="no">
                          v{item.current_version}
                        </span>
                      </div>
                    </header>

                    <div className={cx(changelogStyles, 'changelog-entries')}>
                      {shownEntries.map((entry) => (
                        <div
                          key={`${item.id}-${entry.version}`}
                          className={cx(changelogStyles, 'changelog-entry')}
                        >
                          <div className={cx(changelogStyles, 'changelog-entry-meta')}>
                            <span className={cx(changelogStyles, 'changelog-entry-version')} translate="no">
                              v{entry.version}
                            </span>
                            <time
                              dateTime={entry.date}
                              title={entry.date}
                              className={cx(changelogStyles, 'changelog-entry-date')}
                              translate="no"
                            >
                              {entry.date}
                            </time>
                            <span className={cx(changelogStyles, 'changelog-entry-summary')}>
                              {entry.summary}
                            </span>
                          </div>
                          <ul className={cx(changelogStyles, 'changelog-changes-list')}>
                            {entry.changes.map((change) => (
                              <li
                                key={`${entry.version}-${change.category}-${change.text}`}
                                className={cx(changelogStyles, 'changelog-change-item')}
                              >
                                <span
                                  className={cx(changelogStyles, `changelog-cat-tag cat-${change.category}`)}
                                >
                                  {CHANGELOG_CATEGORY_LABELS[change.category]}
                                </span>
                                <span>{change.text}</span>
                              </li>
                            ))}
                          </ul>
                        </div>
                      ))}
                    </div>

                    {selectedId === 'all' && categoryFilter === 'all' && hiddenCount > 0 && (
                      <button
                        type="button"
                        className={cx(changelogStyles, 'changelog-more-btn')}
                        aria-expanded={isExpanded}
                        onClick={() => {
                          toggleModuleExpanded(item.id);
                        }}
                      >
                        {isExpanded
                          ? 'Show recent releases only'
                          : `Show ${hiddenCount} older ${hiddenCount === 1 ? 'release' : 'releases'}`}
                      </button>
                    )}
                  </article>
                );
              })}
            </div>
          )}
        </>
      )}
    </section>
  );
};

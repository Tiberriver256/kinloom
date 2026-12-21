import type {
  AdminChangelogsResponse,
  AdminDiagnosticsReport,
  AdminDocsResponse,
  AdminSiteUpdatesResponse,
  ApplySiteUpdateRequest,
  PluginSettingsSnapshot,
  PluginSettingsUpdateRequest,
  RollbackSiteUpdateRequest,
  SiteUpdateMutationResponse,
  UpdateSiteUpdatePolicyRequest,
} from '@kinloom/core';
import type React from 'react';
import { useState } from 'react';
import type { ChangelogCategoryFilter, ChangelogKindFilter } from '../../lib/adminChangelogsModel.js';
import type { AdminDocsKindFilter } from '../../lib/adminDocsModel.js';
import { cx } from '../../lib/cx.js';
import { PluginSlot } from '../../plugins/PluginContext.js';
import { AdminDocsSection } from './AdminDocsSection.js';
import navStyles from './AdminNavShell.module.css';
import { ChangelogsSection } from './ChangelogsSection.js';
import { PluginSettingsSection } from './PluginSettingsSection.js';
import { SiteUpdatesSection } from './SiteUpdatesSection.js';
import { SystemDiagnosticsSection } from './SystemDiagnosticsSection.js';

export type AdminSectionTabId = 'access' | 'updates' | 'plugins' | 'system';

export interface AdminSettingsShellProps {
  readonly activeTab?: AdminSectionTabId;
  readonly diagnostics: AdminDiagnosticsReport | null;
  readonly diagnosticsLoading: boolean;
  readonly diagnosticsError: string | null;
  readonly diagnosticsSupported: boolean;
  readonly onRefreshDiagnostics: () => Promise<void>;
  readonly changelogs?: AdminChangelogsResponse | null;
  readonly changelogsLoading?: boolean;
  readonly changelogsError?: string | null;
  readonly changelogsSupported?: boolean;
  readonly onRefreshChangelogs?: () => Promise<void>;
  readonly changelogKindFilter?: ChangelogKindFilter | undefined;
  readonly changelogModuleFilter?: string | undefined;
  readonly changelogCategoryFilter?: ChangelogCategoryFilter | undefined;
  readonly onChangelogKindChange?: ((next: ChangelogKindFilter) => void) | undefined;
  readonly onChangelogModuleChange?: ((next: string) => void) | undefined;
  readonly onChangelogCategoryChange?: ((next: ChangelogCategoryFilter) => void) | undefined;
  readonly docs?: AdminDocsResponse | null;
  readonly docsLoading?: boolean;
  readonly docsError?: string | null;
  readonly docsSupported?: boolean;
  readonly onRefreshDocs?: () => Promise<void>;
  readonly docsSelectedId?: string | null | undefined;
  readonly docsKindFilter?: AdminDocsKindFilter | undefined;
  readonly docsQuery?: string | undefined;
  readonly onDocsSelectId?: ((nextId: string | null) => void) | undefined;
  readonly onDocsKindChange?: ((nextKind: AdminDocsKindFilter) => void) | undefined;
  readonly onDocsQueryChange?: ((nextQuery: string) => void) | undefined;
  readonly pluginSettings?: readonly PluginSettingsSnapshot[];
  readonly pluginSettingsLoading?: boolean;
  readonly pluginSettingsError?: string | null;
  readonly pluginSettingsSupported?: boolean;
  readonly onRefreshPluginSettings?: () => Promise<void>;
  readonly onUpdatePluginSettings?: (
    pluginId: string,
    input: PluginSettingsUpdateRequest
  ) => Promise<PluginSettingsSnapshot>;
  /** Extensible slot for additional core or plugin settings sections (e.g. plugin settingsSchema forms, observability stats). */
  readonly siteUpdates?: AdminSiteUpdatesResponse | null;
  readonly siteUpdatesLoading?: boolean;
  readonly siteUpdatesError?: string | null;
  readonly siteUpdatesSupported?: boolean;
  readonly onCheckSiteUpdates?: () => Promise<void>;
  readonly onUpdateSiteUpdatePolicy?: (input: UpdateSiteUpdatePolicyRequest) => Promise<void>;
  readonly onApplySiteUpdate?: (input: ApplySiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
  readonly onRollbackSiteUpdate?: (input: RollbackSiteUpdateRequest) => Promise<SiteUpdateMutationResponse>;
  readonly extraPanels?: React.ReactNode;
}

const PanelContainer: React.FC<{
  readonly id: string;
  readonly tabId: string;
  readonly isTabbed: boolean;
  readonly hidden: boolean;
  readonly className: string;
  readonly children: React.ReactNode;
}> = ({ id, tabId, isTabbed, hidden, className, children }) =>
  isTabbed ? (
    <div id={id} role="tabpanel" aria-labelledby={tabId} className={className} hidden={hidden}>
      {children}
    </div>
  ) : (
    <div id={id} className={className}>
      {children}
    </div>
  );

const EMPTY_PLUGIN_SETTINGS: readonly PluginSettingsSnapshot[] = [];

function isPanelHidden(activeTab: AdminSectionTabId | undefined, tab: AdminSectionTabId): boolean {
  return activeTab !== undefined && activeTab !== tab;
}

function isPluginsTabActive(activeTab: AdminSectionTabId | undefined): boolean {
  return activeTab === undefined || activeTab === 'plugins';
}

/**
 * Composable Admin Settings area inside AdminPage.
 * Hosts Updates & Backups, Plugins & Publishing, and Diagnostics & Docs in dedicated tab panels
 * when `activeTab` is provided, or renders all sections directly when mounted standalone.
 */
export const AdminSettingsShell: React.FC<AdminSettingsShellProps> = ({
  activeTab,
  diagnostics,
  diagnosticsLoading,
  diagnosticsError,
  diagnosticsSupported,
  onRefreshDiagnostics,
  changelogs = null,
  changelogsLoading = false,
  changelogsError = null,
  changelogsSupported = false,
  onRefreshChangelogs,
  changelogKindFilter,
  changelogModuleFilter,
  changelogCategoryFilter,
  onChangelogKindChange,
  onChangelogModuleChange,
  onChangelogCategoryChange,
  docs = null,
  docsLoading = false,
  docsError = null,
  docsSupported = false,
  onRefreshDocs,
  docsSelectedId,
  docsKindFilter,
  docsQuery,
  onDocsSelectId,
  onDocsKindChange,
  onDocsQueryChange,
  pluginSettings = EMPTY_PLUGIN_SETTINGS,
  pluginSettingsLoading = false,
  pluginSettingsError = null,
  pluginSettingsSupported = false,
  onRefreshPluginSettings,
  onUpdatePluginSettings,
  siteUpdates = null,
  siteUpdatesLoading = false,
  siteUpdatesError = null,
  siteUpdatesSupported = false,
  onCheckSiteUpdates,
  onUpdateSiteUpdatePolicy,
  onApplySiteUpdate,
  onRollbackSiteUpdate,
  extraPanels,
}) => {
  const isTabbed = activeTab !== undefined;
  const panelClass = cx(navStyles, 'admin-tab-panel');
  const pluginsActive = isPluginsTabActive(activeTab);
  const [pluginsVisited, setPluginsVisited] = useState<boolean>(pluginsActive);
  if (!pluginsVisited && pluginsActive) {
    setPluginsVisited(true);
  }
  const mountPluginsSlot = pluginsVisited || pluginsActive;

  return (
    <div data-testid="admin-settings-shell">
      <PanelContainer
        id="admin-panel-updates"
        tabId="admin-tab-updates"
        isTabbed={isTabbed}
        className={panelClass}
        hidden={isPanelHidden(activeTab, 'updates')}
      >
        {siteUpdatesSupported &&
          onCheckSiteUpdates &&
          onUpdateSiteUpdatePolicy &&
          onApplySiteUpdate &&
          onRollbackSiteUpdate && (
            <SiteUpdatesSection
              updates={siteUpdates}
              loading={siteUpdatesLoading}
              error={siteUpdatesError}
              supported={siteUpdatesSupported}
              onCheckUpdates={onCheckSiteUpdates}
              onUpdatePolicy={onUpdateSiteUpdatePolicy}
              onApplyUpdate={onApplySiteUpdate}
              onRollbackUpdate={onRollbackSiteUpdate}
            />
          )}
      </PanelContainer>

      <PanelContainer
        id="admin-panel-plugins"
        tabId="admin-tab-plugins"
        isTabbed={isTabbed}
        className={panelClass}
        hidden={isPanelHidden(activeTab, 'plugins')}
      >
        {pluginSettingsSupported && onRefreshPluginSettings && onUpdatePluginSettings && (
          <div id="plugin-settings">
            <PluginSettingsSection
              plugins={pluginSettings}
              loading={pluginSettingsLoading}
              error={pluginSettingsError}
              supported={pluginSettingsSupported}
              onRefresh={onRefreshPluginSettings}
              onUpdatePlugin={onUpdatePluginSettings}
            />
          </div>
        )}
        {mountPluginsSlot && <PluginSlot name="adminSettings" />}
        {extraPanels}
      </PanelContainer>

      <PanelContainer
        id="admin-panel-system"
        tabId="admin-tab-system"
        isTabbed={isTabbed}
        className={panelClass}
        hidden={isPanelHidden(activeTab, 'system')}
      >
        <SystemDiagnosticsSection
          report={diagnostics}
          loading={diagnosticsLoading}
          error={diagnosticsError}
          supported={diagnosticsSupported}
          onRefresh={onRefreshDiagnostics}
        />
        <AdminDocsSection
          docs={docs}
          loading={docsLoading}
          error={docsError}
          supported={docsSupported}
          onRefresh={onRefreshDocs ?? (async () => {})}
          selectedDocId={docsSelectedId}
          kindFilter={docsKindFilter}
          query={docsQuery}
          onSelectDocId={onDocsSelectId}
          onKindFilterChange={onDocsKindChange}
          onQueryChange={onDocsQueryChange}
        />
        <ChangelogsSection
          changelogs={changelogs}
          loading={changelogsLoading}
          error={changelogsError}
          supported={changelogsSupported}
          onRefresh={onRefreshChangelogs ?? (async () => {})}
          kindFilter={changelogKindFilter}
          selectedId={changelogModuleFilter}
          categoryFilter={changelogCategoryFilter}
          onKindFilterChange={onChangelogKindChange}
          onSelectedIdChange={onChangelogModuleChange}
          onCategoryFilterChange={onChangelogCategoryChange}
        />
      </PanelContainer>
    </div>
  );
};

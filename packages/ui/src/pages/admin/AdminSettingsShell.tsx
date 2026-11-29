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
import { PluginSlot } from '../../plugins/PluginContext.js';
import { AdminDocsSection } from './AdminDocsSection.js';
import { ChangelogsSection } from './ChangelogsSection.js';
import { PluginSettingsSection } from './PluginSettingsSection.js';
import { SiteUpdatesSection } from './SiteUpdatesSection.js';
import { SystemDiagnosticsSection } from './SystemDiagnosticsSection.js';

export interface AdminSettingsShellProps {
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
  readonly docs?: AdminDocsResponse | null;
  readonly docsLoading?: boolean;
  readonly docsError?: string | null;
  readonly docsSupported?: boolean;
  readonly onRefreshDocs?: () => Promise<void>;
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

/**
 * Composable Admin Settings area inside AdminPage.
 * Hosts Core Application Settings & Diagnostics, declarative Plugins & Integrations settings,
 * and plugin-contributed adminSettings panels.
 */
export const AdminSettingsShell: React.FC<AdminSettingsShellProps> = ({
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
  docs = null,
  docsLoading = false,
  docsError = null,
  docsSupported = false,
  onRefreshDocs,
  pluginSettings = [],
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
}) => (
  <div data-testid="admin-settings-shell">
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
    <div id="diagnostics">
      <SystemDiagnosticsSection
        report={diagnostics}
        loading={diagnosticsLoading}
        error={diagnosticsError}
        supported={diagnosticsSupported}
        onRefresh={onRefreshDiagnostics}
      />
    </div>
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
    <AdminDocsSection
      docs={docs}
      loading={docsLoading}
      error={docsError}
      supported={docsSupported}
      onRefresh={onRefreshDocs ?? (async () => {})}
    />
    <ChangelogsSection
      changelogs={changelogs}
      loading={changelogsLoading}
      error={changelogsError}
      supported={changelogsSupported}
      onRefresh={onRefreshChangelogs ?? (async () => {})}
    />
    <PluginSlot name="adminSettings" />
    {extraPanels}
  </div>
);

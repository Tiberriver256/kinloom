import type {
  AdminChangelogsResponse,
  AdminDataSource,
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
import { useCallback, useEffect, useState } from 'react';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';

export interface UseAdminSystemDataOptions {
  readonly client: AdminDataSource | null;
  readonly canManageSite: boolean;
  readonly recordOnboardingSignal: OnboardingContextValue['recordSignal'] | undefined;
}

export function useAdminSystemData({
  client,
  canManageSite,
  recordOnboardingSignal,
}: UseAdminSystemDataOptions) {
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();

  const [diagnostics, setDiagnostics] = useState<AdminDiagnosticsReport | null>(null);
  const [diagnosticsLoading, setDiagnosticsLoading] = useState<boolean>(false);
  const [diagnosticsError, setDiagnosticsError] = useState<string | null>(null);
  const [changelogs, setChangelogs] = useState<AdminChangelogsResponse | null>(null);
  const [changelogsLoading, setChangelogsLoading] = useState<boolean>(false);
  const [changelogsError, setChangelogsError] = useState<string | null>(null);
  const [docs, setDocs] = useState<AdminDocsResponse | null>(null);
  const [docsLoading, setDocsLoading] = useState<boolean>(false);
  const [docsError, setDocsError] = useState<string | null>(null);
  const [pluginSettings, setPluginSettings] = useState<readonly PluginSettingsSnapshot[]>([]);
  const [pluginSettingsLoading, setPluginSettingsLoading] = useState<boolean>(false);
  const [pluginSettingsError, setPluginSettingsError] = useState<string | null>(null);
  const [siteUpdates, setSiteUpdates] = useState<AdminSiteUpdatesResponse | null>(null);
  const [siteUpdatesLoading, setSiteUpdatesLoading] = useState<boolean>(false);
  const [siteUpdatesError, setSiteUpdatesError] = useState<string | null>(null);

  const diagnosticsSupported = Boolean(client?.getSystemDiagnostics);
  const changelogsSupported = Boolean(client?.getChangelogs);
  const docsSupported = Boolean(client?.getAdminDocs);
  const pluginSettingsSupported = Boolean(client?.getPluginSettings && client?.updatePluginSettings);
  const siteUpdatesSupported = Boolean(
    client?.getSiteUpdates &&
      client?.checkSiteUpdates &&
      client?.updateSiteUpdatePolicy &&
      client?.applySiteUpdate &&
      client?.rollbackSiteUpdate
  );

  const loadDiagnostics = useCallback(async (): Promise<void> => {
    if (!client?.getSystemDiagnostics || !canManageSite) {
      setDiagnostics(null);
      setDiagnosticsLoading(false);
      setDiagnosticsError(null);
      return;
    }
    setDiagnosticsLoading(true);
    setDiagnosticsError(null);
    try {
      const report = await client.getSystemDiagnostics();
      setDiagnostics(report);
      if (
        report &&
        report.health_checks.length > 0 &&
        report.health_checks.every((check) => check.status === 'pass')
      ) {
        recordOnboardingSignal?.('admin_diagnostics_healthy');
      }
    } catch (err) {
      setDiagnosticsError(err instanceof Error ? err.message : String(err));
    } finally {
      setDiagnosticsLoading(false);
    }
  }, [client, canManageSite, recordOnboardingSignal]);

  const loadChangelogs = useCallback(async (): Promise<void> => {
    if (!client?.getChangelogs || !canManageSite) {
      setChangelogs(null);
      setChangelogsLoading(false);
      setChangelogsError(null);
      return;
    }
    setChangelogsLoading(true);
    setChangelogsError(null);
    try {
      const data = await client.getChangelogs();
      setChangelogs(data);
    } catch (err) {
      setChangelogsError(err instanceof Error ? err.message : String(err));
    } finally {
      setChangelogsLoading(false);
    }
  }, [client, canManageSite]);

  const loadDocs = useCallback(async (): Promise<void> => {
    if (!client?.getAdminDocs || !canManageSite) {
      setDocs(null);
      setDocsLoading(false);
      setDocsError(null);
      return;
    }
    setDocsLoading(true);
    setDocsError(null);
    try {
      const data = await client.getAdminDocs();
      setDocs(data);
    } catch (err) {
      setDocsError(err instanceof Error ? err.message : String(err));
    } finally {
      setDocsLoading(false);
    }
  }, [client, canManageSite]);

  const loadPluginSettings = useCallback(async (): Promise<void> => {
    if (!client?.getPluginSettings || !canManageSite) {
      setPluginSettings([]);
      setPluginSettingsLoading(false);
      setPluginSettingsError(null);
      return;
    }
    setPluginSettingsLoading(true);
    setPluginSettingsError(null);
    try {
      const list = await client.getPluginSettings();
      setPluginSettings(list);
    } catch (err) {
      setPluginSettingsError(err instanceof Error ? err.message : String(err));
    } finally {
      setPluginSettingsLoading(false);
    }
  }, [client, canManageSite]);

  const handleUpdatePluginSettings = useCallback(
    async (pluginId: string, input: PluginSettingsUpdateRequest): Promise<PluginSettingsSnapshot> => {
      if (!client?.updatePluginSettings) {
        throw new Error('The active admin data source does not support plugin settings updates.');
      }
      const updated = await client.updatePluginSettings(pluginId, input);
      setPluginSettings((prev) =>
        prev.map((item) => (item.plugin_id === updated.plugin_id ? updated : item))
      );
      notifyPluginSettingsUpdated({
        pluginId: updated.plugin_id,
        snapshot: updated,
        source: 'plugin-settings-section',
      });
      recordOnboardingSignal?.('admin_settings_or_token_saved');
      void loadDiagnostics();
      void loadChangelogs();
      return updated;
    },
    [client, notifyPluginSettingsUpdated, recordOnboardingSignal, loadDiagnostics, loadChangelogs]
  );

  useEffect(() => {
    return subscribePluginSettings('*', (evt) => {
      if (evt.source === 'plugin-panel') {
        void loadPluginSettings();
        void loadDiagnostics();
      }
    });
  }, [subscribePluginSettings, loadPluginSettings, loadDiagnostics]);

  const loadSiteUpdates = useCallback(async (): Promise<void> => {
    if (!client?.getSiteUpdates || !canManageSite) {
      setSiteUpdates(null);
      setSiteUpdatesLoading(false);
      setSiteUpdatesError(null);
      return;
    }
    setSiteUpdatesLoading(true);
    setSiteUpdatesError(null);
    try {
      const status = await client.getSiteUpdates();
      setSiteUpdates(status);
    } catch (err) {
      setSiteUpdatesError(err instanceof Error ? err.message : String(err));
    } finally {
      setSiteUpdatesLoading(false);
    }
  }, [client, canManageSite]);

  useEffect(() => {
    void loadDiagnostics();
    void loadChangelogs();
    void loadDocs();
    void loadPluginSettings();
    void loadSiteUpdates();
  }, [loadDiagnostics, loadChangelogs, loadDocs, loadPluginSettings, loadSiteUpdates]);

  const handleCheckSiteUpdates = useCallback(async (): Promise<void> => {
    if (!client?.checkSiteUpdates) return;
    const status = await client.checkSiteUpdates();
    setSiteUpdates(status);
  }, [client]);

  const handleUpdateSiteUpdatePolicy = useCallback(
    async (input: UpdateSiteUpdatePolicyRequest): Promise<void> => {
      if (!client?.updateSiteUpdatePolicy) return;
      const status = await client.updateSiteUpdatePolicy(input);
      setSiteUpdates(status);
    },
    [client]
  );

  const handleApplySiteUpdate = useCallback(
    async (input: ApplySiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.applySiteUpdate) {
        throw new Error('The active admin data source does not support site updates.');
      }
      const result = await client.applySiteUpdate(input);
      setSiteUpdates(result.status);
      void loadDiagnostics();
      return result;
    },
    [client, loadDiagnostics]
  );

  const handleRollbackSiteUpdate = useCallback(
    async (input: RollbackSiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.rollbackSiteUpdate) {
        throw new Error('The active admin data source does not support site rollbacks.');
      }
      const result = await client.rollbackSiteUpdate(input);
      setSiteUpdates(result.status);
      void loadDiagnostics();
      return result;
    },
    [client, loadDiagnostics]
  );

  return {
    diagnostics,
    diagnosticsLoading,
    diagnosticsError,
    diagnosticsSupported,
    loadDiagnostics,
    changelogs,
    changelogsLoading,
    changelogsError,
    changelogsSupported,
    loadChangelogs,
    docs,
    docsLoading,
    docsError,
    docsSupported,
    loadDocs,
    pluginSettings,
    pluginSettingsLoading,
    pluginSettingsError,
    pluginSettingsSupported,
    loadPluginSettings,
    handleUpdatePluginSettings,
    siteUpdates,
    siteUpdatesLoading,
    siteUpdatesError,
    siteUpdatesSupported,
    handleCheckSiteUpdates,
    handleUpdateSiteUpdatePolicy,
    handleApplySiteUpdate,
    handleRollbackSiteUpdate,
  };
}

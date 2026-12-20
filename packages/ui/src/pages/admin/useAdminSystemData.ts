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
import { useCallback, useEffect, useRef, useState } from 'react';
import type { OnboardingContextValue } from '../../context/OnboardingContext.js';
import { useKinloomPlugins } from '../../plugins/PluginContext.js';
import type { AdminSectionTabId } from './AdminSettingsShell.js';
import { ADMIN_COPY } from './adminCopy.js';

export interface UseAdminSystemDataOptions {
  readonly client: AdminDataSource | null;
  readonly canManageSite: boolean;
  readonly activeTab?: AdminSectionTabId;
  readonly recordOnboardingSignal: OnboardingContextValue['recordSignal'] | undefined;
}

type SystemResourceKey = 'siteUpdates' | 'pluginSettings' | 'diagnostics' | 'changelogs' | 'docs';

interface ResourceLoadState {
  loaded: boolean;
  stale: boolean;
}

interface SystemResourceStore {
  client: AdminDataSource | null;
  canManageSite: boolean;
  resources: Record<SystemResourceKey, ResourceLoadState>;
}

function createInitialResourceState(): Record<SystemResourceKey, ResourceLoadState> {
  return {
    siteUpdates: { loaded: false, stale: false },
    pluginSettings: { loaded: false, stale: false },
    diagnostics: { loaded: false, stale: false },
    changelogs: { loaded: false, stale: false },
    docs: { loaded: false, stale: false },
  };
}

function syncResourceStore(
  store: SystemResourceStore,
  client: AdminDataSource | null,
  canManageSite: boolean
): Record<SystemResourceKey, ResourceLoadState> {
  if (store.client !== client || store.canManageSite !== canManageSite) {
    store.client = client;
    store.canManageSite = canManageSite;
    store.resources = createInitialResourceState();
  }
  return store.resources;
}

function needsLoad(state: ResourceLoadState): boolean {
  return !state.loaded || state.stale;
}

export function useAdminSystemData({
  client,
  canManageSite,
  activeTab = 'access',
  recordOnboardingSignal,
}: UseAdminSystemDataOptions) {
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();
  const resourceStoreRef = useRef<SystemResourceStore>({
    client: null,
    canManageSite: false,
    resources: createInitialResourceState(),
  });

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
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client?.getSystemDiagnostics || !canManageSite) {
      resources.diagnostics = { loaded: true, stale: false };
      setDiagnostics(null);
      setDiagnosticsLoading(false);
      setDiagnosticsError(null);
      return;
    }
    resources.diagnostics = { loaded: true, stale: false };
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
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client?.getChangelogs || !canManageSite) {
      resources.changelogs = { loaded: true, stale: false };
      setChangelogs(null);
      setChangelogsLoading(false);
      setChangelogsError(null);
      return;
    }
    resources.changelogs = { loaded: true, stale: false };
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
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client?.getAdminDocs || !canManageSite) {
      resources.docs = { loaded: true, stale: false };
      setDocs(null);
      setDocsLoading(false);
      setDocsError(null);
      return;
    }
    resources.docs = { loaded: true, stale: false };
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
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client?.getPluginSettings || !canManageSite) {
      resources.pluginSettings = { loaded: true, stale: false };
      setPluginSettings([]);
      setPluginSettingsLoading(false);
      setPluginSettingsError(null);
      return;
    }
    resources.pluginSettings = { loaded: true, stale: false };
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

  const markSystemResourcesStale = useCallback(
    (includeChangelogs: boolean): void => {
      const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
      if (activeTab === 'system') {
        void loadDiagnostics();
        if (includeChangelogs) {
          void loadChangelogs();
        }
        return;
      }
      resources.diagnostics.stale = true;
      if (includeChangelogs) {
        resources.changelogs.stale = true;
      }
    },
    [activeTab, canManageSite, client, loadChangelogs, loadDiagnostics]
  );

  const handleUpdatePluginSettings = useCallback(
    async (pluginId: string, input: PluginSettingsUpdateRequest): Promise<PluginSettingsSnapshot> => {
      if (!client?.updatePluginSettings) {
        throw new Error(ADMIN_COPY.pluginSettingsUpdateUnsupported);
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
      markSystemResourcesStale(true);
      return updated;
    },
    [client, markSystemResourcesStale, notifyPluginSettingsUpdated, recordOnboardingSignal]
  );

  useEffect(() => {
    return subscribePluginSettings('*', (evt) => {
      if (evt.source === 'plugin-panel') {
        const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
        if (activeTab === 'plugins') {
          void loadPluginSettings();
        } else {
          resources.pluginSettings.stale = true;
        }
        markSystemResourcesStale(false);
      }
    });
  }, [
    activeTab,
    canManageSite,
    client,
    loadPluginSettings,
    markSystemResourcesStale,
    subscribePluginSettings,
  ]);

  const loadSiteUpdates = useCallback(async (): Promise<void> => {
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client?.getSiteUpdates || !canManageSite) {
      resources.siteUpdates = { loaded: true, stale: false };
      setSiteUpdates(null);
      setSiteUpdatesLoading(false);
      setSiteUpdatesError(null);
      return;
    }
    resources.siteUpdates = { loaded: true, stale: false };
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
    const resources = syncResourceStore(resourceStoreRef.current, client, canManageSite);
    if (!client || !canManageSite) {
      return;
    }
    if (activeTab === 'updates' && needsLoad(resources.siteUpdates)) {
      void loadSiteUpdates();
      return;
    }
    if (activeTab === 'plugins' && needsLoad(resources.pluginSettings)) {
      void loadPluginSettings();
      return;
    }
    if (activeTab === 'system') {
      if (needsLoad(resources.diagnostics)) {
        void loadDiagnostics();
      }
      if (needsLoad(resources.changelogs)) {
        void loadChangelogs();
      }
      if (needsLoad(resources.docs)) {
        void loadDocs();
      }
    }
  }, [
    activeTab,
    canManageSite,
    client,
    loadChangelogs,
    loadDiagnostics,
    loadDocs,
    loadPluginSettings,
    loadSiteUpdates,
  ]);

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
        throw new Error(ADMIN_COPY.siteUpdatesUnsupported);
      }
      const result = await client.applySiteUpdate(input);
      setSiteUpdates(result.status);
      markSystemResourcesStale(false);
      return result;
    },
    [client, markSystemResourcesStale]
  );

  const handleRollbackSiteUpdate = useCallback(
    async (input: RollbackSiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.rollbackSiteUpdate) {
        throw new Error(ADMIN_COPY.siteRollbacksUnsupported);
      }
      const result = await client.rollbackSiteUpdate(input);
      setSiteUpdates(result.status);
      markSystemResourcesStale(false);
      return result;
    },
    [client, markSystemResourcesStale]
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

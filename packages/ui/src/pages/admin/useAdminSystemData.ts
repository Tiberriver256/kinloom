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
  readonly activeTab: AdminSectionTabId;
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

interface ResourceSlot<T> {
  readonly ownerClient: AdminDataSource | null;
  readonly ownerCanManage: boolean;
  readonly data: T;
  readonly loading: boolean;
  readonly error: string | null;
}

const EMPTY_PLUGIN_SETTINGS: readonly PluginSettingsSnapshot[] = [];

function createInitialResourceState(): Record<SystemResourceKey, ResourceLoadState> {
  return {
    siteUpdates: { loaded: false, stale: false },
    pluginSettings: { loaded: false, stale: false },
    diagnostics: { loaded: false, stale: false },
    changelogs: { loaded: false, stale: false },
    docs: { loaded: false, stale: false },
  };
}

function createEmptySlot<T>(
  ownerClient: AdminDataSource | null,
  ownerCanManage: boolean,
  data: T
): ResourceSlot<T> {
  return { ownerClient, ownerCanManage, data, loading: false, error: null };
}

function readSlot<T>(
  slot: ResourceSlot<T>,
  client: AdminDataSource | null,
  canManageSite: boolean,
  emptyData: T
): ResourceSlot<T> {
  if (slot.ownerClient !== client || slot.ownerCanManage !== canManageSite) {
    return createEmptySlot(client, canManageSite, emptyData);
  }
  return slot;
}

function syncResourceStore(
  store: SystemResourceStore,
  client: AdminDataSource | null,
  canManageSite: boolean
): { resources: Record<SystemResourceKey, ResourceLoadState>; didReset: boolean } {
  if (store.client !== client || store.canManageSite !== canManageSite) {
    store.client = client;
    store.canManageSite = canManageSite;
    store.resources = createInitialResourceState();
    return { resources: store.resources, didReset: true };
  }
  return { resources: store.resources, didReset: false };
}

function needsLoad(state: ResourceLoadState): boolean {
  return !state.loaded || state.stale;
}

export function useAdminSystemData({
  client,
  canManageSite,
  activeTab,
  recordOnboardingSignal,
}: UseAdminSystemDataOptions) {
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();
  const mountedRef = useRef<boolean>(true);
  const requestSeqRef = useRef<Record<SystemResourceKey, number>>({
    siteUpdates: 0,
    pluginSettings: 0,
    diagnostics: 0,
    changelogs: 0,
    docs: 0,
  });
  const resourceStoreRef = useRef<SystemResourceStore | null>(null);

  const getStore = useCallback((): SystemResourceStore => {
    if (!resourceStoreRef.current) {
      resourceStoreRef.current = {
        client,
        canManageSite,
        resources: createInitialResourceState(),
      };
    }
    return resourceStoreRef.current;
  }, [client, canManageSite]);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
      for (const key of Object.keys(requestSeqRef.current) as SystemResourceKey[]) {
        requestSeqRef.current[key] += 1;
      }
    };
  }, []);

  const [diagnosticsSlot, setDiagnosticsSlot] = useState<ResourceSlot<AdminDiagnosticsReport | null>>(() =>
    createEmptySlot(client, canManageSite, null)
  );
  const [changelogsSlot, setChangelogsSlot] = useState<ResourceSlot<AdminChangelogsResponse | null>>(() =>
    createEmptySlot(client, canManageSite, null)
  );
  const [docsSlot, setDocsSlot] = useState<ResourceSlot<AdminDocsResponse | null>>(() =>
    createEmptySlot(client, canManageSite, null)
  );
  const [pluginSettingsSlot, setPluginSettingsSlot] = useState<
    ResourceSlot<readonly PluginSettingsSnapshot[]>
  >(() => createEmptySlot(client, canManageSite, EMPTY_PLUGIN_SETTINGS));
  const [siteUpdatesSlot, setSiteUpdatesSlot] = useState<ResourceSlot<AdminSiteUpdatesResponse | null>>(() =>
    createEmptySlot(client, canManageSite, null)
  );

  const diagnosticsView = readSlot(diagnosticsSlot, client, canManageSite, null);
  const changelogsView = readSlot(changelogsSlot, client, canManageSite, null);
  const docsView = readSlot(docsSlot, client, canManageSite, null);
  const pluginSettingsView = readSlot(pluginSettingsSlot, client, canManageSite, EMPTY_PLUGIN_SETTINGS);
  const siteUpdatesView = readSlot(siteUpdatesSlot, client, canManageSite, null);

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
    const { resources } = syncResourceStore(getStore(), client, canManageSite);
    const seq = requestSeqRef.current.diagnostics + 1;
    requestSeqRef.current.diagnostics = seq;
    if (!client?.getSystemDiagnostics || !canManageSite) {
      resources.diagnostics = { loaded: true, stale: false };
      setDiagnosticsSlot(createEmptySlot(client, canManageSite, null));
      return;
    }
    resources.diagnostics = { loaded: true, stale: false };
    setDiagnosticsSlot((prev) => ({
      ...readSlot(prev, client, canManageSite, null),
      loading: true,
      error: null,
    }));
    try {
      const report = await client.getSystemDiagnostics();
      if (!mountedRef.current || requestSeqRef.current.diagnostics !== seq) {
        return;
      }
      setDiagnosticsSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: report,
        loading: false,
        error: null,
      });
      if (
        report &&
        report.health_checks.length > 0 &&
        report.health_checks.every((check) => check.status === 'pass')
      ) {
        recordOnboardingSignal?.('admin_diagnostics_healthy');
      }
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current.diagnostics !== seq) {
        return;
      }
      resources.diagnostics.stale = true;
      const message = err instanceof Error ? err.message : String(err);
      setDiagnosticsSlot((prev) => ({
        ...readSlot(prev, client, canManageSite, null),
        loading: false,
        error: message,
      }));
    }
  }, [client, canManageSite, getStore, recordOnboardingSignal]);

  const loadChangelogs = useCallback(async (): Promise<void> => {
    const { resources } = syncResourceStore(getStore(), client, canManageSite);
    const seq = requestSeqRef.current.changelogs + 1;
    requestSeqRef.current.changelogs = seq;
    if (!client?.getChangelogs || !canManageSite) {
      resources.changelogs = { loaded: true, stale: false };
      setChangelogsSlot(createEmptySlot(client, canManageSite, null));
      return;
    }
    resources.changelogs = { loaded: true, stale: false };
    setChangelogsSlot((prev) => ({
      ...readSlot(prev, client, canManageSite, null),
      loading: true,
      error: null,
    }));
    try {
      const data = await client.getChangelogs();
      if (!mountedRef.current || requestSeqRef.current.changelogs !== seq) {
        return;
      }
      setChangelogsSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current.changelogs !== seq) {
        return;
      }
      resources.changelogs.stale = true;
      const message = err instanceof Error ? err.message : String(err);
      setChangelogsSlot((prev) => ({
        ...readSlot(prev, client, canManageSite, null),
        loading: false,
        error: message,
      }));
    }
  }, [client, canManageSite, getStore]);

  const loadDocs = useCallback(async (): Promise<void> => {
    const { resources } = syncResourceStore(getStore(), client, canManageSite);
    const seq = requestSeqRef.current.docs + 1;
    requestSeqRef.current.docs = seq;
    if (!client?.getAdminDocs || !canManageSite) {
      resources.docs = { loaded: true, stale: false };
      setDocsSlot(createEmptySlot(client, canManageSite, null));
      return;
    }
    resources.docs = { loaded: true, stale: false };
    setDocsSlot((prev) => ({
      ...readSlot(prev, client, canManageSite, null),
      loading: true,
      error: null,
    }));
    try {
      const data = await client.getAdminDocs();
      if (!mountedRef.current || requestSeqRef.current.docs !== seq) {
        return;
      }
      setDocsSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current.docs !== seq) {
        return;
      }
      resources.docs.stale = true;
      const message = err instanceof Error ? err.message : String(err);
      setDocsSlot((prev) => ({
        ...readSlot(prev, client, canManageSite, null),
        loading: false,
        error: message,
      }));
    }
  }, [client, canManageSite, getStore]);

  const loadPluginSettings = useCallback(async (): Promise<void> => {
    const { resources } = syncResourceStore(getStore(), client, canManageSite);
    const seq = requestSeqRef.current.pluginSettings + 1;
    requestSeqRef.current.pluginSettings = seq;
    if (!client?.getPluginSettings || !canManageSite) {
      resources.pluginSettings = { loaded: true, stale: false };
      setPluginSettingsSlot(createEmptySlot(client, canManageSite, EMPTY_PLUGIN_SETTINGS));
      return;
    }
    resources.pluginSettings = { loaded: true, stale: false };
    setPluginSettingsSlot((prev) => ({
      ...readSlot(prev, client, canManageSite, EMPTY_PLUGIN_SETTINGS),
      loading: true,
      error: null,
    }));
    try {
      const list = await client.getPluginSettings();
      if (!mountedRef.current || requestSeqRef.current.pluginSettings !== seq) {
        return;
      }
      setPluginSettingsSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: list,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current.pluginSettings !== seq) {
        return;
      }
      resources.pluginSettings.stale = true;
      const message = err instanceof Error ? err.message : String(err);
      setPluginSettingsSlot((prev) => ({
        ...readSlot(prev, client, canManageSite, EMPTY_PLUGIN_SETTINGS),
        loading: false,
        error: message,
      }));
    }
  }, [client, canManageSite, getStore]);

  const markSystemResourcesStale = useCallback(
    (includeChangelogs: boolean): void => {
      const { resources } = syncResourceStore(getStore(), client, canManageSite);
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
    [activeTab, canManageSite, client, getStore, loadChangelogs, loadDiagnostics]
  );

  const handleUpdatePluginSettings = useCallback(
    async (pluginId: string, input: PluginSettingsUpdateRequest): Promise<PluginSettingsSnapshot> => {
      if (!client?.updatePluginSettings) {
        throw new Error(ADMIN_COPY.pluginSettingsUpdateUnsupported);
      }
      const updated = await client.updatePluginSettings(pluginId, input);
      setPluginSettingsSlot((prev) => {
        const current = readSlot(prev, client, canManageSite, EMPTY_PLUGIN_SETTINGS);
        return {
          ...current,
          data: current.data.map((item) => (item.plugin_id === updated.plugin_id ? updated : item)),
        };
      });
      notifyPluginSettingsUpdated({
        pluginId: updated.plugin_id,
        snapshot: updated,
        source: 'plugin-settings-section',
      });
      recordOnboardingSignal?.('admin_settings_or_token_saved');
      markSystemResourcesStale(true);
      return updated;
    },
    [canManageSite, client, markSystemResourcesStale, notifyPluginSettingsUpdated, recordOnboardingSignal]
  );

  useEffect(() => {
    return subscribePluginSettings('*', (evt) => {
      if (evt.source === 'plugin-panel') {
        const { resources } = syncResourceStore(getStore(), client, canManageSite);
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
    getStore,
    loadPluginSettings,
    markSystemResourcesStale,
    subscribePluginSettings,
  ]);

  const loadSiteUpdates = useCallback(async (): Promise<void> => {
    const { resources } = syncResourceStore(getStore(), client, canManageSite);
    const seq = requestSeqRef.current.siteUpdates + 1;
    requestSeqRef.current.siteUpdates = seq;
    if (!client?.getSiteUpdates || !canManageSite) {
      resources.siteUpdates = { loaded: true, stale: false };
      setSiteUpdatesSlot(createEmptySlot(client, canManageSite, null));
      return;
    }
    resources.siteUpdates = { loaded: true, stale: false };
    setSiteUpdatesSlot((prev) => ({
      ...readSlot(prev, client, canManageSite, null),
      loading: true,
      error: null,
    }));
    try {
      const status = await client.getSiteUpdates();
      if (!mountedRef.current || requestSeqRef.current.siteUpdates !== seq) {
        return;
      }
      setSiteUpdatesSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: status,
        loading: false,
        error: null,
      });
    } catch (err) {
      if (!mountedRef.current || requestSeqRef.current.siteUpdates !== seq) {
        return;
      }
      resources.siteUpdates.stale = true;
      const message = err instanceof Error ? err.message : String(err);
      setSiteUpdatesSlot((prev) => ({
        ...readSlot(prev, client, canManageSite, null),
        loading: false,
        error: message,
      }));
    }
  }, [client, canManageSite, getStore]);

  useEffect(() => {
    const { resources, didReset } = syncResourceStore(getStore(), client, canManageSite);
    if (didReset) {
      for (const key of Object.keys(requestSeqRef.current) as SystemResourceKey[]) {
        requestSeqRef.current[key] += 1;
      }
    }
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
    getStore,
    loadChangelogs,
    loadDiagnostics,
    loadDocs,
    loadPluginSettings,
    loadSiteUpdates,
  ]);

  const handleCheckSiteUpdates = useCallback(async (): Promise<void> => {
    if (!client?.checkSiteUpdates) return;
    const status = await client.checkSiteUpdates();
    setSiteUpdatesSlot({
      ownerClient: client,
      ownerCanManage: canManageSite,
      data: status,
      loading: false,
      error: null,
    });
  }, [canManageSite, client]);

  const handleUpdateSiteUpdatePolicy = useCallback(
    async (input: UpdateSiteUpdatePolicyRequest): Promise<void> => {
      if (!client?.updateSiteUpdatePolicy) return;
      const status = await client.updateSiteUpdatePolicy(input);
      setSiteUpdatesSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: status,
        loading: false,
        error: null,
      });
    },
    [canManageSite, client]
  );

  const handleApplySiteUpdate = useCallback(
    async (input: ApplySiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.applySiteUpdate) {
        throw new Error(ADMIN_COPY.siteUpdatesUnsupported);
      }
      const result = await client.applySiteUpdate(input);
      setSiteUpdatesSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: result.status,
        loading: false,
        error: null,
      });
      markSystemResourcesStale(false);
      return result;
    },
    [canManageSite, client, markSystemResourcesStale]
  );

  const handleRollbackSiteUpdate = useCallback(
    async (input: RollbackSiteUpdateRequest): Promise<SiteUpdateMutationResponse> => {
      if (!client?.rollbackSiteUpdate) {
        throw new Error(ADMIN_COPY.siteRollbacksUnsupported);
      }
      const result = await client.rollbackSiteUpdate(input);
      setSiteUpdatesSlot({
        ownerClient: client,
        ownerCanManage: canManageSite,
        data: result.status,
        loading: false,
        error: null,
      });
      markSystemResourcesStale(false);
      return result;
    },
    [canManageSite, client, markSystemResourcesStale]
  );

  return {
    diagnostics: diagnosticsView.data,
    diagnosticsLoading: diagnosticsView.loading,
    diagnosticsError: diagnosticsView.error,
    diagnosticsSupported,
    loadDiagnostics,
    changelogs: changelogsView.data,
    changelogsLoading: changelogsView.loading,
    changelogsError: changelogsView.error,
    changelogsSupported,
    loadChangelogs,
    docs: docsView.data,
    docsLoading: docsView.loading,
    docsError: docsView.error,
    docsSupported,
    loadDocs,
    pluginSettings: pluginSettingsView.data,
    pluginSettingsLoading: pluginSettingsView.loading,
    pluginSettingsError: pluginSettingsView.error,
    pluginSettingsSupported,
    loadPluginSettings,
    handleUpdatePluginSettings,
    siteUpdates: siteUpdatesView.data,
    siteUpdatesLoading: siteUpdatesView.loading,
    siteUpdatesError: siteUpdatesView.error,
    siteUpdatesSupported,
    handleCheckSiteUpdates,
    handleUpdateSiteUpdatePolicy,
    handleApplySiteUpdate,
    handleRollbackSiteUpdate,
  };
}

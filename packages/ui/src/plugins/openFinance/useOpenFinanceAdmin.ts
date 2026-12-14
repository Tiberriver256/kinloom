import type React from 'react';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  normalizeUiOpenFinanceConfig,
  OPEN_FINANCE_SERVER_PLUGIN_ID,
  UI_DONATION_PLATFORM_IDS,
  type UiDonationPlatformId,
} from '../../lib/openFinanceModel.js';
import { formatReaderLoadError } from '../../lib/vocabulary.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { useOpenFinanceContext } from './OpenFinanceContext.js';
import {
  addCostItemToDraft,
  addPlatformToDraft,
  buildConfigInputFromDraft,
  type CostItemDraftRow,
  computeDraftPreviewTotals,
  configToDraft,
  movePlatformInDraft,
  type OpenFinanceDraftState,
  type PlatformDraftRow,
  removePlatformFromDraft,
  type SaveFeedback,
  updateCostItemInDraft,
  updatePlatformInDraft,
} from './openFinanceAdminDraft.js';

export function useOpenFinanceAdmin() {
  const { client, initialConfig, applyAdminUpdate } = useOpenFinanceContext();
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();

  const [draft, setDraft] = useState<OpenFinanceDraftState>(() =>
    configToDraft(initialConfig ?? normalizeUiOpenFinanceConfig({}))
  );
  const [loading, setLoading] = useState<boolean>(Boolean(client));
  const [loadError, setLoadError] = useState<string | null>(null);
  const [endpointDisabled, setEndpointDisabled] = useState<boolean>(false);
  const [saving, setSaving] = useState<boolean>(false);
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [feedback, setFeedback] = useState<SaveFeedback>({ kind: 'idle' });
  const [updatedAt, setUpdatedAt] = useState<string | null>(null);
  const [updatedBy, setUpdatedBy] = useState<string | null>(null);
  const [platformToAdd, setPlatformToAdd] = useState<UiDonationPlatformId>('github_sponsors');

  const loadConfig = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!client) {
        setLoading(false);
        return;
      }
      setLoading(true);
      setLoadError(null);
      try {
        const result = await client.getAdminConfig({ signal });
        if (signal?.aborted) {
          return;
        }
        if (result === null) {
          setEndpointDisabled(true);
        } else {
          setEndpointDisabled(false);
          setDraft(configToDraft(result.config));
          setUpdatedAt(result.updated_at);
          setUpdatedBy(result.updated_by);
          applyAdminUpdate(result);
        }
      } catch (err) {
        if (!signal?.aborted) {
          setLoadError(
            formatReaderLoadError(
              err instanceof Error ? err.message : String(err),
              'Unable to load Open Finance settings right now. Please try again.'
            )
          );
        }
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client, applyAdminUpdate]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadConfig(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadConfig]);

  useEffect(() => {
    return subscribePluginSettings(OPEN_FINANCE_SERVER_PLUGIN_ID, (evt) => {
      if (evt.source === 'plugin-settings-section') {
        void loadConfig();
      }
    });
  }, [subscribePluginSettings, loadConfig]);

  const availablePlatformsToAdd = useMemo(() => {
    const configured = new Set(draft.platforms.map((p) => p.platform));
    return UI_DONATION_PLATFORM_IDS.filter((id) => !configured.has(id));
  }, [draft.platforms]);

  useEffect(() => {
    const firstAvailable = availablePlatformsToAdd[0];
    if (firstAvailable && !availablePlatformsToAdd.includes(platformToAdd)) {
      setPlatformToAdd(firstAvailable);
    }
  }, [availablePlatformsToAdd, platformToAdd]);

  const previewTotals = useMemo(() => computeDraftPreviewTotals(draft.costItems), [draft.costItems]);

  const updateDraft = useCallback((patch: Partial<OpenFinanceDraftState>): void => {
    setDraft((prev) => ({ ...prev, ...patch }));
  }, []);

  const handleAddPlatform = useCallback((): void => {
    if (!availablePlatformsToAdd.includes(platformToAdd)) {
      return;
    }
    setDraft((prev) => addPlatformToDraft(prev, platformToAdd));
  }, [availablePlatformsToAdd, platformToAdd]);

  const handleMovePlatform = useCallback((index: number, direction: -1 | 1): void => {
    setDraft((prev) => movePlatformInDraft(prev, index, direction));
  }, []);

  const handleRemovePlatform = useCallback((platform: UiDonationPlatformId): void => {
    setDraft((prev) => removePlatformFromDraft(prev, platform));
  }, []);

  const handleUpdatePlatform = useCallback(
    (platform: UiDonationPlatformId, patch: Partial<PlatformDraftRow>): void => {
      setDraft((prev) => updatePlatformInDraft(prev, platform, patch));
    },
    []
  );

  const handleAddCostItem = useCallback((): void => {
    setDraft((prev) => addCostItemToDraft(prev));
  }, []);

  const handleRemoveCostItem = useCallback((id: string): void => {
    setDraft((prev) => ({
      ...prev,
      costItems: prev.costItems.filter((item) => item.id !== id),
    }));
  }, []);

  const handleUpdateCostItem = useCallback((id: string, patch: Partial<CostItemDraftRow>): void => {
    setDraft((prev) => updateCostItemInDraft(prev, id, patch));
  }, []);

  const handleSubmit = async (e: React.FormEvent<HTMLFormElement>): Promise<void> => {
    e.preventDefault();
    if (loading || saving || !client) {
      return;
    }
    setFeedback({ kind: 'idle' });
    const built = buildConfigInputFromDraft(draft);
    if (!built.ok) {
      setFieldErrors(built.errors);
      setFeedback({
        kind: 'error',
        message: Object.values(built.errors)[0] ?? 'Please fix the highlighted validation errors.',
      });
      return;
    }

    setFieldErrors({});
    setSaving(true);
    try {
      const saved = await client.saveAdminConfig(built.payload);
      setDraft(configToDraft(saved.config));
      setUpdatedAt(saved.updated_at);
      setUpdatedBy(saved.updated_by);
      applyAdminUpdate(saved);
      notifyPluginSettingsUpdated({
        pluginId: OPEN_FINANCE_SERVER_PLUGIN_ID,
        source: 'plugin-panel',
      });
      setFeedback({ kind: 'success', message: 'Open Finance settings saved.' });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : String(err),
      });
    } finally {
      setSaving(false);
    }
  };

  return {
    client,
    draft,
    loading,
    loadError,
    endpointDisabled,
    saving,
    fieldErrors,
    feedback,
    updatedAt,
    updatedBy,
    platformToAdd,
    availablePlatformsToAdd,
    previewTotals,
    setPlatformToAdd,
    loadConfig,
    updateDraft,
    handleAddPlatform,
    handleMovePlatform,
    handleRemovePlatform,
    handleUpdatePlatform,
    handleAddCostItem,
    handleRemoveCostItem,
    handleUpdateCostItem,
    handleSubmit,
  };
}

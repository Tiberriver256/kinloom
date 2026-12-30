import { useCallback, useEffect, useState } from 'react';
import {
  OBSERVABILITY_STATS_SERVER_PLUGIN_ID,
  type UiAdminObservabilityStats,
  type UiObservabilityStatsWindow,
} from '../../lib/observabilityStatsModel.js';
import { formatReaderLoadError } from '../../lib/vocabulary.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { useObservabilityStatsContext } from './ObservabilityStatsContext.js';
import type { ToggleFeedback } from './observabilityStatsFormatters.js';

export interface ObservabilityAdminStatsState {
  readonly stats: UiAdminObservabilityStats | null;
  readonly endpointDisabled: boolean;
  readonly loading: boolean;
  readonly error: string | null;
  readonly toggling: boolean;
  readonly toggleFeedback: ToggleFeedback;
  readonly reload: () => void;
  readonly togglePublicBadges: (nextChecked: boolean) => void;
}

export function useObservabilityAdminStats(
  requestedWindow: UiObservabilityStatsWindow | undefined
): ObservabilityAdminStatsState {
  const { client, setDefaultWindow, setShowPublicBadges } = useObservabilityStatsContext();
  const { subscribePluginSettings, notifyPluginSettingsUpdated } = useKinloomPlugins();

  const [stats, setStats] = useState<UiAdminObservabilityStats | null>(null);
  const [endpointDisabled, setEndpointDisabled] = useState<boolean>(false);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string | null>(null);
  const [toggling, setToggling] = useState<boolean>(false);
  const [toggleFeedback, setToggleFeedback] = useState<ToggleFeedback>({ kind: 'idle' });

  const loadStats = useCallback(
    async (win: UiObservabilityStatsWindow | undefined, signal?: AbortSignal): Promise<void> => {
      setLoading(true);
      setError(null);
      try {
        const result = await client.getAdminStats(win, signal ? { signal } : {});
        if (signal?.aborted) {
          return;
        }
        if (result === null) {
          setStats(null);
          setEndpointDisabled(true);
        } else {
          setEndpointDisabled(false);
          setStats(result);
          setShowPublicBadges(result.public_badges_enabled);
          if (win === undefined) {
            setDefaultWindow(result.window);
          }
        }
      } catch (err) {
        if (signal?.aborted) {
          return;
        }
        setError(
          formatReaderLoadError(
            err instanceof Error ? err.message : String(err),
            'Unable to load page visit stats right now. Please try again.'
          )
        );
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client, setDefaultWindow, setShowPublicBadges]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadStats(requestedWindow, controller.signal);
    return () => {
      controller.abort();
    };
  }, [requestedWindow, loadStats]);

  useEffect(() => {
    return subscribePluginSettings(OBSERVABILITY_STATS_SERVER_PLUGIN_ID, (evt) => {
      if (evt.source === 'plugin-settings-section') {
        const nextFlag = evt.snapshot?.values['show_public_visit_badges'];
        if (typeof nextFlag === 'boolean') {
          setStats((prev) => (prev ? { ...prev, public_badges_enabled: nextFlag } : prev));
        }
        const nextWindow = evt.snapshot?.values['default_window'];
        if (nextWindow === '7d' || nextWindow === '30d' || nextWindow === 'all') {
          setDefaultWindow(nextWindow);
        }
        void loadStats(requestedWindow);
      }
    });
  }, [subscribePluginSettings, requestedWindow, loadStats, setDefaultWindow]);

  const togglePublicBadges = useCallback(
    (nextChecked: boolean): void => {
      if (toggling) {
        return;
      }
      setToggling(true);
      setToggleFeedback({ kind: 'idle' });
      void client
        .setPublicBadgesEnabled(nextChecked)
        .then((saved) => {
          setShowPublicBadges(saved);
          setStats((prev) => (prev ? { ...prev, public_badges_enabled: saved } : prev));
          notifyPluginSettingsUpdated({
            pluginId: OBSERVABILITY_STATS_SERVER_PLUGIN_ID,
            source: 'plugin-panel',
          });
          setToggleFeedback({
            kind: 'success',
            message: saved ? 'Public visit counts enabled.' : 'Public visit counts hidden.',
          });
        })
        .catch((err: unknown) => {
          setToggleFeedback({
            kind: 'error',
            message: err instanceof Error ? err.message : String(err),
          });
        })
        .finally(() => {
          setToggling(false);
        });
    },
    [client, notifyPluginSettingsUpdated, setShowPublicBadges, toggling]
  );

  const reload = useCallback(() => {
    void loadStats(requestedWindow);
  }, [requestedWindow, loadStats]);

  return {
    stats,
    endpointDisabled,
    loading,
    error,
    toggling,
    toggleFeedback,
    reload,
    togglePublicBadges,
  };
}

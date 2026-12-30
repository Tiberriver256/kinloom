import type React from 'react';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { WeeklyDigestRunSummary } from '../../adapters/weeklyDigestClient.js';
import {
  type WeeklyDigestDiagnosticsData,
  WeeklyDigestPanel,
  type WeeklyDigestPreviewData,
} from '../../pages/admin/WeeklyDigestPanel.js';
import { useKinloomPlugins } from '../PluginContext.js';
import { useWeeklyDigestContext, WEEKLY_DIGEST_SERVER_PLUGIN_ID } from './weeklyDigestContextCore.js';

/**
 * Connected Admin Editorial Desk container mounted in the `adminSettings` slot.
 * Loads `/preview`, `/diagnostics`, and `/runs` via the injected `WeeklyDigestClient`.
 */
export const WeeklyDigestAdminSection: React.FC = () => {
  const { client, refreshSubscription } = useWeeklyDigestContext();
  const { subscribePluginSettings } = useKinloomPlugins();

  const [preview, setPreview] = useState<WeeklyDigestPreviewData | null>(null);
  const [diagnostics, setDiagnostics] = useState<WeeklyDigestDiagnosticsData | null>(null);
  const [runs, setRuns] = useState<readonly WeeklyDigestRunSummary[]>([]);
  const [endpointMissing, setEndpointMissing] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const loadAll = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      const seq = ++loadSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const reqOpts = signal ? { signal } : undefined;
        const [diagRes, previewRes, runsRes] = await Promise.all([
          client.getDiagnostics(reqOpts),
          client.getPreview(reqOpts),
          client.getRuns(reqOpts),
        ]);
        if (loadSeqRef.current !== seq) {
          return;
        }
        if (diagRes === null && previewRes === null && runsRes === null) {
          setEndpointMissing(true);
          setDiagnostics(null);
          setPreview(null);
          setRuns([]);
          return;
        }
        setEndpointMissing(false);
        setDiagnostics(diagRes);
        setPreview(previewRes);
        setRuns(runsRes ?? []);
      } catch (err) {
        if (loadSeqRef.current !== seq || signal?.aborted) {
          return;
        }
        setError(err instanceof Error ? err.message : 'Unable to load weekly digest data.');
      } finally {
        if (loadSeqRef.current === seq) {
          setLoading(false);
        }
      }
    },
    [client]
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAll(controller.signal);
    return () => {
      controller.abort();
    };
  }, [loadAll]);

  useEffect(() => {
    return subscribePluginSettings(WEEKLY_DIGEST_SERVER_PLUGIN_ID, () => {
      void loadAll();
    });
  }, [subscribePluginSettings, loadAll]);

  const handleRefresh = useCallback(async (): Promise<void> => {
    await loadAll();
  }, [loadAll]);

  const handleSendTest = useCallback(async () => {
    const result = await client.sendTest();
    if (!result.ok) {
      throw new Error(
        result.outcome ? `Test email failed: ${result.outcome}` : 'Test email was not delivered.'
      );
    }
    return result;
  }, [client]);

  const handleSendNow = useCallback(
    async (opts: { force: boolean; confirmForce: boolean }) => {
      const result = await client.sendNow({ force: opts.force, confirmForce: opts.confirmForce });
      await Promise.all([loadAll(), refreshSubscription()]);
      if (result.status === 'failed') {
        throw new Error('Weekly family update failed to send. Check delivery diagnostics and recent runs.');
      }
      if (result.status === 'skipped_empty') {
        return 'No new updates since the last scheduled digest. No emails were sent.';
      }
      if (result.recipient_count === 0) {
        return 'No active subscribers. No emails were sent.';
      }
      if (result.status === 'sent') {
        const sentCount = result.sent_count ?? result.recipient_count;
        return `Sent weekly update to ${sentCount} of ${result.recipient_count} subscribers.`;
      }
      if (result.status === 'partial' || result.status === 'partial_complete') {
        const failedSuffix = result.failed_count ? `, ${result.failed_count} failed` : '';
        return `Started sending weekly update (${result.sent_count ?? 0} of ${result.recipient_count} sent so far; remaining recipients deliver on the next cron tick${failedSuffix}).`;
      }
      return 'Weekly family update processed.';
    },
    [client, loadAll, refreshSubscription]
  );

  if (endpointMissing) {
    return null;
  }

  return (
    <WeeklyDigestPanel
      preview={preview}
      diagnostics={diagnostics}
      runs={runs}
      loading={loading}
      error={error}
      onRefresh={handleRefresh}
      onSendTest={handleSendTest}
      onSendNow={handleSendNow}
    />
  );
};

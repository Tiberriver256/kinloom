import type { BookBackendHealthReport, BookBackendSetupReport } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import { formatBackendKindLabel, type UiBookBackendScheduleResponse } from '../../lib/bookBackendModel.js';
import { formatBookTimestampLabel } from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';

interface BackendFeedback {
  readonly kind: 'idle' | 'success' | 'error';
  readonly message: string;
}

function formatHealthStatusBadge(health: BookBackendHealthReport): string {
  if (!health.monitored || health.status === 'static_pipeline') {
    return 'Static Pipeline (Not Monitored)';
  }
  switch (health.status) {
    case 'healthy':
      return 'Healthy';
    case 'degraded':
      return 'Degraded';
    case 'unhealthy':
      return 'Unhealthy';
    case 'unconfigured':
      return 'Not Configured';
  }
}

function formatCheckIcon(status: 'pass' | 'warn' | 'fail'): string {
  if (status === 'pass') return '✓';
  if (status === 'warn') return '!';
  return '✕';
}

const BackendHealthKpiGrid: React.FC<{ readonly health: BookBackendHealthReport }> = ({ health }) => (
  <div className={cx(styles, 'bp-kpi-grid')} data-testid="bp-backend-health-grid">
    <div className={cx(styles, 'bp-kpi-card')}>
      <span className={cx(styles, 'bp-kpi-label')}>Backend Health</span>
      <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-backend-health-status">
        {formatHealthStatusBadge(health)}
      </span>
      <span className={cx(styles, 'bp-kpi-meta')}>{health.summary}</span>
    </div>

    <div className={cx(styles, 'bp-kpi-card')}>
      <span className={cx(styles, 'bp-kpi-label')}>Content Sync</span>
      <span className={cx(styles, 'bp-kpi-value')}>
        {health.contentHashDrift ? 'Rebuild Needed' : 'Up to Date'}
      </span>
      <span className={cx(styles, 'bp-kpi-meta')}>
        Last build: {health.lastBuildStatus}
        {health.lastBuildAt ? ` · ${formatBookTimestampLabel(health.lastBuildAt)}` : ''}
      </span>
    </div>

    <div className={cx(styles, 'bp-kpi-card')}>
      <span className={cx(styles, 'bp-kpi-label')}>Plugin Version</span>
      <span className={cx(styles, 'bp-kpi-value')}>
        {health.pluginVersionDrift ? 'Update Available' : `v${health.expectedPluginVersion}`}
      </span>
      <span className={cx(styles, 'bp-kpi-meta')}>
        Deployed: {health.deployedPluginVersion ? `v${health.deployedPluginVersion}` : 'Not synced yet'}
      </span>
    </div>
  </div>
);

const BackendSetupChecklist: React.FC<{ readonly setup: BookBackendSetupReport }> = ({ setup }) => {
  if (setup.checks.length === 0) {
    return null;
  }
  return (
    <div className={cx(styles, 'bp-field-spaced')} data-testid="bp-backend-setup-checklist">
      <span className={cx(styles, 'bp-label')}>
        Setup Verification — {setup.ready ? 'All Checks Ready' : 'Action Required'}
      </span>
      <p className={cx(styles, 'bp-subtitle')}>{setup.summary}</p>
      <ul>
        {setup.checks.map((check) => (
          <li key={check.id} data-testid={`bp-setup-check-${check.id}`}>
            <strong>
              {formatCheckIcon(check.status)} {check.label}:
            </strong>{' '}
            {check.detail}
            {check.remediation ? ` — ${check.remediation}` : ''}
          </li>
        ))}
      </ul>
    </div>
  );
};

interface BackendLiveControlsProps {
  readonly idPrefix: string;
  readonly scheduleResp: UiBookBackendScheduleResponse | null;
  readonly cronDraft: string;
  readonly scheduleEnabledDraft: boolean;
  readonly forceRebuild: boolean;
  readonly triggering: boolean;
  readonly savingSchedule: boolean;
  readonly syncing: boolean;
  readonly canTrigger: boolean;
  readonly canSync: boolean;
  readonly canUpdateSchedule: boolean;
  readonly onChangeCron: (value: string) => void;
  readonly onChangeEnabled: (enabled: boolean) => void;
  readonly onChangeForce: (force: boolean) => void;
  readonly onTrigger: () => void;
  readonly onSaveSchedule: () => void;
  readonly onSync: () => void;
}

const BackendLiveControls: React.FC<BackendLiveControlsProps> = ({
  idPrefix,
  scheduleResp,
  cronDraft,
  scheduleEnabledDraft,
  forceRebuild,
  triggering,
  savingSchedule,
  syncing,
  canTrigger,
  canSync,
  canUpdateSchedule,
  onChangeCron,
  onChangeEnabled,
  onChangeForce,
  onTrigger,
  onSaveSchedule,
  onSync,
}) => {
  const schedule = scheduleResp?.schedule ?? null;
  const cronInputId = `${idPrefix}-backend-cron`;

  return (
    <div className={cx(styles, 'bp-grid')}>
      <div className={cx(styles, 'bp-field')}>
        <span className={cx(styles, 'bp-label')}>Manual Build Trigger (Admin Only)</span>
        <label className={cx(styles, 'bp-checkbox-row')}>
          <input
            type="checkbox"
            className={cx(styles, 'bp-checkbox-input')}
            checked={forceRebuild}
            onChange={(e) => onChangeForce(e.target.checked)}
          />
          <span>Force rebuild even if content hash is unchanged</span>
        </label>
        <div className={cx(styles, 'bp-actions-row')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            disabled={triggering || !canTrigger}
            data-testid="bp-backend-trigger-btn"
            onClick={onTrigger}
          >
            {triggering ? 'Triggering Build…' : 'Trigger Book Build Now'}
          </button>
          {canSync && (
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
              disabled={syncing}
              data-testid="bp-backend-sync-btn"
              onClick={onSync}
            >
              {syncing ? 'Syncing…' : 'Sync Workflow / Container'}
            </button>
          )}
        </div>
      </div>

      {schedule && (
        <div className={cx(styles, 'bp-field')} data-testid="bp-backend-schedule-box">
          <label htmlFor={cronInputId} className={cx(styles, 'bp-label')}>
            Polling Schedule ({schedule.timezone}) · {schedule.enabled ? 'Enabled' : 'Paused'}
          </label>
          <input
            id={cronInputId}
            type="text"
            className={cx(styles, 'bp-input')}
            value={cronDraft}
            disabled={!schedule.supported || savingSchedule}
            onChange={(e) => onChangeCron(e.target.value)}
            aria-describedby={`${idPrefix}-cron-help`}
            data-testid="bp-backend-cron-input"
          />
          <span id={`${idPrefix}-cron-help`} className={cx(styles, 'bp-kpi-meta')}>
            {schedule.description}
            {schedule.source ? ` · Source: ${schedule.source}` : ''}
          </span>
          {schedule.supported && (
            <>
              <label className={cx(styles, 'bp-checkbox-row')}>
                <input
                  type="checkbox"
                  className={cx(styles, 'bp-checkbox-input')}
                  checked={scheduleEnabledDraft}
                  onChange={(e) => onChangeEnabled(e.target.checked)}
                  data-testid="bp-backend-schedule-enabled"
                />
                <span>Enable scheduled polling for archive changes</span>
              </label>
              <div className={cx(styles, 'bp-actions-row')}>
                <button
                  type="button"
                  className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
                  disabled={savingSchedule || !canUpdateSchedule}
                  data-testid="bp-backend-schedule-save-btn"
                  onClick={onSaveSchedule}
                >
                  {savingSchedule ? 'Saving Schedule…' : 'Save Schedule'}
                </button>
              </div>
            </>
          )}
        </div>
      )}
    </div>
  );
};

function useBookPublishingBackend() {
  const { client } = useBookPublishingContext();

  const [health, setHealth] = useState<BookBackendHealthReport | null>(null);
  const [setup, setSetup] = useState<BookBackendSetupReport | null>(null);
  const [scheduleResp, setScheduleResp] = useState<UiBookBackendScheduleResponse | null>(null);
  const [loading, setLoading] = useState<boolean>(false);

  const [cronDraft, setCronDraft] = useState<string>('0 6 * * *');
  const [scheduleEnabledDraft, setScheduleEnabledDraft] = useState<boolean>(true);
  const [forceRebuild, setForceRebuild] = useState<boolean>(false);

  const [triggering, setTriggering] = useState<boolean>(false);
  const [savingSchedule, setSavingSchedule] = useState<boolean>(false);
  const [syncing, setSyncing] = useState<boolean>(false);
  const [feedback, setFeedback] = useState<BackendFeedback>({ kind: 'idle', message: '' });

  const hasAnyBackendClient = Boolean(
    client.getBackendHealth || client.getBackendSetup || client.getBackendSchedule
  );

  const loadBackendState = useCallback(
    async (signal?: AbortSignal): Promise<void> => {
      if (!hasAnyBackendClient) {
        return;
      }
      setLoading(true);
      try {
        const reqOpts = signal ? { signal } : {};
        const [h, s, sch] = await Promise.all([
          client.getBackendHealth
            ? client.getBackendHealth(reqOpts).catch(() => null)
            : Promise.resolve(null),
          client.getBackendSetup ? client.getBackendSetup(reqOpts).catch(() => null) : Promise.resolve(null),
          client.getBackendSchedule
            ? client.getBackendSchedule(reqOpts).catch(() => null)
            : Promise.resolve(null),
        ]);
        if (signal?.aborted) {
          return;
        }
        setHealth(h);
        setSetup(s);
        setScheduleResp(sch);
        if (sch?.schedule) {
          if (sch.schedule.cron) {
            setCronDraft(sch.schedule.cron);
          }
          setScheduleEnabledDraft(sch.schedule.enabled);
        }
      } finally {
        setLoading((current) => (signal?.aborted ? current : false));
      }
    },
    [client, hasAnyBackendClient]
  );

  useEffect(() => {
    if (!hasAnyBackendClient) {
      return;
    }
    const controller = new AbortController();
    void loadBackendState(controller.signal);
    return () => {
      controller.abort();
    };
  }, [hasAnyBackendClient, loadBackendState]);

  const handleTrigger = async (): Promise<void> => {
    if (!client.triggerBackendBuild || triggering) {
      return;
    }
    setTriggering(true);
    setFeedback({ kind: 'idle', message: '' });
    try {
      const res = await client.triggerBackendBuild({ force: forceRebuild });
      setFeedback({
        kind: res.accepted ? 'success' : 'error',
        message: res.message,
      });
      await loadBackendState();
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Failed to trigger book build.',
      });
    } finally {
      setTriggering(false);
    }
  };

  const handleSaveSchedule = async (): Promise<void> => {
    if (!client.updateBackendSchedule || savingSchedule) {
      return;
    }
    setSavingSchedule(true);
    setFeedback({ kind: 'idle', message: '' });
    try {
      const updated = await client.updateBackendSchedule({
        enabled: scheduleEnabledDraft,
        cron: cronDraft.trim(),
        timezone: scheduleResp?.schedule.timezone ?? 'UTC',
      });
      setScheduleResp(updated);
      setFeedback({
        kind: 'success',
        message: `Updated publishing schedule (${updated.schedule.enabled ? updated.schedule.cron : 'paused'}).`,
      });
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not update publishing schedule.',
      });
    } finally {
      setSavingSchedule(false);
    }
  };

  const handleSyncDeployment = async (): Promise<void> => {
    if (!client.syncBackendDeployment || syncing) {
      return;
    }
    setSyncing(true);
    setFeedback({ kind: 'idle', message: '' });
    try {
      const res = await client.syncBackendDeployment({ preserveSchedule: true, dryRun: false });
      setFeedback({
        kind: 'success',
        message: res.summary || `Synced ${res.targetResource} to v${res.targetVersion}.`,
      });
      await loadBackendState();
    } catch (err) {
      setFeedback({
        kind: 'error',
        message: err instanceof Error ? err.message : 'Could not sync backend deployment.',
      });
    } finally {
      setSyncing(false);
    }
  };

  return {
    client,
    hasAnyBackendClient,
    health,
    setup,
    scheduleResp,
    loading,
    cronDraft,
    setCronDraft,
    scheduleEnabledDraft,
    setScheduleEnabledDraft,
    forceRebuild,
    setForceRebuild,
    triggering,
    savingSchedule,
    syncing,
    feedback,
    loadBackendState,
    handleTrigger,
    handleSaveSchedule,
    handleSyncDeployment,
  };
}

export interface BookPublishingBackendSectionProps {
  readonly idPrefix: string;
}

function resolveBackendViewMeta(b: ReturnType<typeof useBookPublishingBackend>) {
  const shouldHide = !b.hasAnyBackendClient || (!b.loading && !b.health && !b.setup && !b.scheduleResp);
  const backendKind =
    b.health?.backendKind ?? b.setup?.backendKind ?? b.scheduleResp?.backendKind ?? 'static';
  const isStaticBackend = backendKind === 'static' || b.health?.monitored === false;
  const feedbackRole = b.feedback.kind === 'error' ? 'alert' : 'status';
  const feedbackClass = b.feedback.kind === 'success' ? 'bp-feedback is-success' : 'bp-feedback is-error';
  const refreshLabel = b.loading ? 'Refreshing…' : 'Refresh Backend';
  return { shouldHide, backendKind, isStaticBackend, feedbackRole, feedbackClass, refreshLabel };
}

export const BookPublishingBackendSection: React.FC<BookPublishingBackendSectionProps> = ({ idPrefix }) => {
  const b = useBookPublishingBackend();
  const meta = resolveBackendViewMeta(b);

  if (meta.shouldHide) {
    return null;
  }

  return (
    <fieldset
      className={cx(styles, 'bp-fieldset')}
      data-testid="admin-book-backend-section"
      aria-busy={b.loading}
    >
      <legend className={cx(styles, 'bp-legend')}>
        Automated Publishing Backend · {formatBackendKindLabel(meta.backendKind)}
      </legend>

      <div className={cx(styles, 'bp-header')}>
        <p className={cx(styles, 'bp-subtitle')}>
          Pre-builds Portrait PDF, Landscape PDF, and EPUB 3.0 editions through the unified Typst engine and
          publishes them to storage whenever archive content changes.
        </p>
        <button
          type="button"
          className={cx(wikiChromeStyles, 'wiki-btn-secondary wiki-btn-sm')}
          disabled={b.loading}
          onClick={() => {
            void b.loadBackendState();
          }}
        >
          {meta.refreshLabel}
        </button>
      </div>

      {b.health ? <BackendHealthKpiGrid health={b.health} /> : null}

      {meta.isStaticBackend ? (
        <div className={cx(styles, 'bp-info-box')} data-testid="bp-backend-static-notice">
          Static sites render book editions inline during the static publish pipeline; live backend health
          monitoring and external cron schedules do not apply.
        </div>
      ) : (
        <BackendLiveControls
          idPrefix={idPrefix}
          scheduleResp={b.scheduleResp}
          cronDraft={b.cronDraft}
          scheduleEnabledDraft={b.scheduleEnabledDraft}
          forceRebuild={b.forceRebuild}
          triggering={b.triggering}
          savingSchedule={b.savingSchedule}
          syncing={b.syncing}
          canTrigger={Boolean(b.client.triggerBackendBuild)}
          canSync={Boolean(b.client.syncBackendDeployment)}
          canUpdateSchedule={Boolean(b.client.updateBackendSchedule)}
          onChangeCron={b.setCronDraft}
          onChangeEnabled={b.setScheduleEnabledDraft}
          onChangeForce={b.setForceRebuild}
          onTrigger={() => {
            void b.handleTrigger();
          }}
          onSaveSchedule={() => {
            void b.handleSaveSchedule();
          }}
          onSync={() => {
            void b.handleSyncDeployment();
          }}
        />
      )}

      {b.setup ? <BackendSetupChecklist setup={b.setup} /> : null}

      {b.feedback.kind !== 'idle' ? (
        <p
          role={meta.feedbackRole}
          aria-live="polite"
          className={cx(styles, meta.feedbackClass)}
          data-testid="bp-backend-feedback"
        >
          {b.feedback.message}
        </p>
      ) : null}
    </fieldset>
  );
};

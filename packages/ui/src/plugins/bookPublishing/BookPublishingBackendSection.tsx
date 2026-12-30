import type { BookBackendHealthReport, BookBackendSetupReport } from '@kinloom/core';
import type React from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Select } from '../../components/Select.js';
import wikiChromeStyles from '../../components/wiki/WikiChrome.module.css';
import type { UiBookBackendScheduleResponse } from '../../lib/bookBackendModel.js';
import { formatBookTimestampLabel } from '../../lib/bookPublishingModel.js';
import { cx } from '../../lib/cx.js';
import styles from './BookPublishing.module.css';
import { useBookPublishingContext } from './BookPublishingContext.js';

type SchedulePresetId = 'daily' | 'weekly' | 'monthly' | 'custom';

interface SchedulePresetOption {
  readonly id: Exclude<SchedulePresetId, 'custom'>;
  readonly label: string;
  readonly cron: string;
  readonly description: string;
}

const SCHEDULE_PRESETS: readonly SchedulePresetOption[] = [
  {
    id: 'daily',
    label: 'Daily at 6:00 AM (UTC)',
    cron: '0 6 * * *',
    description: 'Checks once per day and publishes new editions only when family records change.',
  },
  {
    id: 'weekly',
    label: 'Weekly (Sundays at 6:00 AM UTC)',
    cron: '0 6 * * 0',
    description: 'Checks once per week and publishes new editions only when family records change.',
  },
  {
    id: 'monthly',
    label: 'Monthly (1st of month at 6:00 AM UTC)',
    cron: '0 6 1 * *',
    description: 'Checks once per month and publishes new editions only when family records change.',
  },
];

function resolveSchedulePresetId(cron: string): SchedulePresetId {
  const normalized = cron.trim();
  const match = SCHEDULE_PRESETS.find((preset) => preset.cron === normalized);
  return match ? match.id : 'custom';
}

function getSchedulePresetSummary(cron: string): string {
  const normalized = cron.trim();
  const match = SCHEDULE_PRESETS.find((preset) => preset.cron === normalized);
  return match ? match.label : normalized;
}

interface BackendFeedback {
  readonly kind: 'idle' | 'success' | 'info' | 'error';
  readonly message: string;
}

function formatBuildStatusLabel(status: BookBackendHealthReport['lastBuildStatus']): string {
  switch (status) {
    case 'idle':
      return 'Never run';
    case 'queued':
      return 'Queued';
    case 'running':
      return 'Running';
    case 'succeeded':
      return 'Succeeded';
    case 'failed':
      return 'Failed';
    case 'skipped_unchanged':
      return 'Skipped (up to date)';
  }
}

function formatHealthEditionStatus(health: BookBackendHealthReport): string {
  if (!health.lastBuildAt && health.lastBuildStatus === 'idle') {
    return 'Not Published Yet';
  }
  return health.contentHashDrift ? 'Rebuild Needed' : 'Up to Date';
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
      <span className={cx(styles, 'bp-kpi-label')}>Publishing Service</span>
      <span className={cx(styles, 'bp-kpi-value')} data-testid="bp-backend-health-status">
        {formatHealthStatusBadge(health)}
      </span>
      <span className={cx(styles, 'bp-kpi-meta')}>{health.summary}</span>
    </div>

    <div className={cx(styles, 'bp-kpi-card')}>
      <span className={cx(styles, 'bp-kpi-label')}>Edition Status</span>
      <span className={cx(styles, 'bp-kpi-value')}>{formatHealthEditionStatus(health)}</span>
      <span className={cx(styles, 'bp-kpi-meta')}>
        Last build: {formatBuildStatusLabel(health.lastBuildStatus)}
        {health.lastBuildAt ? ` · ${formatBookTimestampLabel(health.lastBuildAt)}` : ''}
      </span>
    </div>

    <div className={cx(styles, 'bp-kpi-card')}>
      <span className={cx(styles, 'bp-kpi-label')}>Service Version</span>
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
  readonly backendKind: BookBackendHealthReport['backendKind'];
  readonly scheduleResp: UiBookBackendScheduleResponse | null;
  readonly schedulePreset: SchedulePresetId;
  readonly cronDraft: string;
  readonly scheduleEnabledDraft: boolean;
  readonly forceRebuild: boolean;
  readonly triggering: boolean;
  readonly savingSchedule: boolean;
  readonly syncing: boolean;
  readonly canTrigger: boolean;
  readonly canSync: boolean;
  readonly canUpdateSchedule: boolean;
  readonly onChangePreset: (preset: SchedulePresetId) => void;
  readonly onChangeCron: (value: string) => void;
  readonly onChangeEnabled: (enabled: boolean) => void;
  readonly onChangeForce: (force: boolean) => void;
  readonly onTrigger: () => void;
  readonly onSaveSchedule: () => void;
  readonly onSync: () => void;
}

function resolveScheduleHelpText(
  schedule: UiBookBackendScheduleResponse['schedule'],
  schedulePreset: SchedulePresetId
): string {
  const activePresetOption = SCHEDULE_PRESETS.find((preset) => preset.id === schedulePreset);
  if (schedule.enabled && schedule.supported && activePresetOption) {
    return activePresetOption.description;
  }
  return schedule.description;
}

const BackendScheduleTechnicalDetails: React.FC<{
  readonly schedule: UiBookBackendScheduleResponse['schedule'];
  readonly cronDraft: string;
}> = ({ schedule, cronDraft }) => {
  if (!schedule.source && !schedule.cron) {
    return null;
  }
  const displayCron = cronDraft.trim() || schedule.cron || 'none';
  return (
    <details className={cx(styles, 'bp-tech-details')} data-testid="bp-backend-schedule-tech-details">
      <summary className={cx(styles, 'bp-tech-summary')}>Technical details</summary>
      <p className={cx(styles, 'bp-tech-body')}>
        Schedule expression: <code>{displayCron}</code> ({schedule.timezone})
        {schedule.source ? (
          <>
            {' '}
            · Source: <code>{schedule.source}</code>
          </>
        ) : null}
      </p>
    </details>
  );
};

function resolveBackendSyncCopy(backendKind: BookBackendHealthReport['backendKind']): {
  readonly idleLabel: string;
  readonly busyLabel: string;
  readonly note: string | null;
} {
  if (backendKind === 'github-actions') {
    return {
      idleLabel: 'Sync Workflow YAML',
      busyLabel: 'Syncing Workflow…',
      note: 'Sync Workflow YAML commits the workflow file to your configured GitHub branch.',
    };
  }
  if (backendKind === 'cloudflare-container') {
    return {
      idleLabel: 'Sync Container Image',
      busyLabel: 'Syncing Container…',
      note: 'Sync Container Image updates the deployed Cloudflare Container image reference.',
    };
  }
  return {
    idleLabel: 'Update Publishing Service',
    busyLabel: 'Updating…',
    note: null,
  };
}

const BackendSchedulePanel: React.FC<{
  readonly idPrefix: string;
  readonly schedule: UiBookBackendScheduleResponse['schedule'];
  readonly schedulePreset: SchedulePresetId;
  readonly cronDraft: string;
  readonly scheduleEnabledDraft: boolean;
  readonly savingSchedule: boolean;
  readonly canUpdateSchedule: boolean;
  readonly onChangePreset: (preset: SchedulePresetId) => void;
  readonly onChangeCron: (value: string) => void;
  readonly onChangeEnabled: (enabled: boolean) => void;
  readonly onSaveSchedule: () => void;
}> = ({
  idPrefix,
  schedule,
  schedulePreset,
  cronDraft,
  scheduleEnabledDraft,
  savingSchedule,
  canUpdateSchedule,
  onChangePreset,
  onChangeCron,
  onChangeEnabled,
  onSaveSchedule,
}) => {
  const presetSelectId = `${idPrefix}-backend-schedule-preset`;
  const cronInputId = `${idPrefix}-backend-cron`;
  const controlsDisabled = !schedule.supported || savingSchedule;
  const helpText = resolveScheduleHelpText(schedule, schedulePreset);

  return (
    <div className={cx(styles, 'bp-field')} data-testid="bp-backend-schedule-box">
      <label htmlFor={presetSelectId} className={cx(styles, 'bp-label')}>
        Publishing Schedule · {schedule.enabled ? 'Enabled' : 'Paused'}
      </label>
      <Select
        id={presetSelectId}
        value={schedulePreset}
        disabled={controlsDisabled}
        onChange={(e) => onChangePreset(e.target.value as SchedulePresetId)}
        aria-describedby={`${idPrefix}-cron-help`}
        data-testid="bp-backend-schedule-preset"
      >
        {SCHEDULE_PRESETS.map((preset) => (
          <option key={preset.id} value={preset.id}>
            {preset.label}
          </option>
        ))}
        <option value="custom">Custom schedule</option>
      </Select>

      {schedulePreset === 'custom' && (
        <div className={cx(styles, 'bp-field bp-field-spaced')}>
          <label htmlFor={cronInputId} className={cx(styles, 'bp-label')}>
            Custom cron expression ({schedule.timezone})
          </label>
          <input
            id={cronInputId}
            type="text"
            className={cx(styles, 'bp-input')}
            value={cronDraft}
            disabled={controlsDisabled}
            onChange={(e) => onChangeCron(e.target.value)}
            aria-describedby={`${idPrefix}-cron-help`}
            data-testid="bp-backend-cron-input"
          />
        </div>
      )}

      <span id={`${idPrefix}-cron-help`} className={cx(styles, 'bp-kpi-meta')}>
        {helpText}
      </span>

      <BackendScheduleTechnicalDetails schedule={schedule} cronDraft={cronDraft} />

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
            <span>Automatically check for archive updates</span>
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
  );
};

const BackendLiveControls: React.FC<BackendLiveControlsProps> = ({
  idPrefix,
  backendKind,
  scheduleResp,
  schedulePreset,
  cronDraft,
  scheduleEnabledDraft,
  forceRebuild,
  triggering,
  savingSchedule,
  syncing,
  canTrigger,
  canSync,
  canUpdateSchedule,
  onChangePreset,
  onChangeCron,
  onChangeEnabled,
  onChangeForce,
  onTrigger,
  onSaveSchedule,
  onSync,
}) => {
  const schedule = scheduleResp?.schedule ?? null;
  const syncCopy = resolveBackendSyncCopy(backendKind);
  const triggerHint =
    canSync && syncCopy.note
      ? `Starts a background build; new editions appear on /books when compilation finishes. ${syncCopy.note}`
      : 'Starts a background build; new editions appear on /books when compilation finishes.';

  return (
    <div className={cx(styles, 'bp-grid')}>
      <div className={cx(styles, 'bp-field')}>
        <span className={cx(styles, 'bp-label')}>Manual Edition Build</span>
        <label className={cx(styles, 'bp-checkbox-row')}>
          <input
            type="checkbox"
            className={cx(styles, 'bp-checkbox-input')}
            checked={forceRebuild}
            onChange={(e) => onChangeForce(e.target.checked)}
          />
          <span>Rebuild even if the archive has not changed</span>
        </label>
        <div className={cx(styles, 'bp-actions-row')}>
          <button
            type="button"
            className={cx(wikiChromeStyles, 'wiki-btn-primary')}
            disabled={triggering || !canTrigger}
            data-testid="bp-backend-trigger-btn"
            onClick={onTrigger}
          >
            {triggering ? 'Queueing Build…' : 'Queue Book Build'}
          </button>
          {canSync && (
            <button
              type="button"
              className={cx(wikiChromeStyles, 'wiki-btn-secondary')}
              disabled={syncing}
              data-testid="bp-backend-sync-btn"
              onClick={onSync}
            >
              {syncing ? syncCopy.busyLabel : syncCopy.idleLabel}
            </button>
          )}
        </div>
        <span className={cx(styles, 'bp-kpi-meta')}>{triggerHint}</span>
      </div>

      {schedule && (
        <BackendSchedulePanel
          idPrefix={idPrefix}
          schedule={schedule}
          schedulePreset={schedulePreset}
          cronDraft={cronDraft}
          scheduleEnabledDraft={scheduleEnabledDraft}
          savingSchedule={savingSchedule}
          canUpdateSchedule={canUpdateSchedule}
          onChangePreset={onChangePreset}
          onChangeCron={onChangeCron}
          onChangeEnabled={onChangeEnabled}
          onSaveSchedule={onSaveSchedule}
        />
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
  const [schedulePreset, setSchedulePreset] = useState<SchedulePresetId>('daily');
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
            setSchedulePreset(resolveSchedulePresetId(sch.schedule.cron));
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
      if (res.status === 'skipped_unchanged') {
        setFeedback({
          kind: 'info',
          message:
            'Editions are already up to date. Select "Rebuild even if the archive has not changed" to queue a forced rebuild.',
        });
      } else {
        setFeedback({
          kind: res.accepted ? 'success' : 'error',
          message: res.message,
        });
      }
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

  const handleChangePreset = useCallback((preset: SchedulePresetId): void => {
    setSchedulePreset(preset);
    if (preset !== 'custom') {
      const match = SCHEDULE_PRESETS.find((item) => item.id === preset);
      if (match) {
        setCronDraft(match.cron);
      }
    }
  }, []);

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
      const summaryLabel = updated.schedule.enabled
        ? getSchedulePresetSummary(updated.schedule.cron ?? cronDraft)
        : 'paused';
      setFeedback({
        kind: 'success',
        message: `Updated publishing schedule (${summaryLabel}).`,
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
    schedulePreset,
    handleChangePreset,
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
  const isStaticFallback =
    b.health?.backendId === 'kinloom-book-backend-static-fallback' ||
    b.setup?.backendId === 'kinloom-book-backend-static-fallback';
  const feedbackRole = b.feedback.kind === 'error' ? 'alert' : 'status';
  const feedbackClass =
    b.feedback.kind === 'success'
      ? 'bp-feedback is-success'
      : b.feedback.kind === 'info'
        ? 'bp-info-box'
        : 'bp-feedback is-error';
  const refreshLabel = b.loading ? 'Refreshing…' : 'Refresh Publishing Status';
  return {
    shouldHide,
    backendKind,
    isStaticBackend,
    isStaticFallback,
    feedbackRole,
    feedbackClass,
    refreshLabel,
  };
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
      <legend className={cx(styles, 'bp-legend')}>Automatic Book Publishing</legend>

      <div className={cx(styles, 'bp-header')}>
        <p className={cx(styles, 'bp-subtitle')}>
          Builds Portrait PDF, Landscape PDF, and EPUB editions on your publishing schedule or manual trigger
          when archive content has changed since the last edition.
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
        <div
          className={cx(styles, meta.isStaticFallback ? 'bp-warning-box' : 'bp-info-box')}
          data-testid="bp-backend-static-notice"
        >
          {meta.isStaticFallback ? (
            <>
              No automated publishing backend is configured on this server. Configure GitHub Actions or
              Cloudflare Container in{' '}
              <strong>Plugins &amp; Publishing → Archival Book Publishing &amp; POD</strong> to publish
              pre-built editions automatically.
            </>
          ) : (
            'This site builds book editions automatically whenever the site is published, so separate automatic book publishing schedules are not needed.'
          )}
        </div>
      ) : (
        <BackendLiveControls
          idPrefix={idPrefix}
          backendKind={meta.backendKind}
          scheduleResp={b.scheduleResp}
          schedulePreset={b.schedulePreset}
          cronDraft={b.cronDraft}
          scheduleEnabledDraft={b.scheduleEnabledDraft}
          forceRebuild={b.forceRebuild}
          triggering={b.triggering}
          savingSchedule={b.savingSchedule}
          syncing={b.syncing}
          canTrigger={Boolean(b.client.triggerBackendBuild)}
          canSync={Boolean(b.client.syncBackendDeployment)}
          canUpdateSchedule={Boolean(b.client.updateBackendSchedule)}
          onChangePreset={b.handleChangePreset}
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

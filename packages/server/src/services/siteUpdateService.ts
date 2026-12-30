import {
  type AdminSiteUpdatesResponse,
  type ApplySiteUpdateRequest,
  ApplySiteUpdateRequestSchema,
  type Clock,
  classifySemverBump,
  DEFAULT_SITE_UPDATE_POLICY,
  isEligibleForAutoUpdate,
  type RollbackSiteUpdateRequest,
  RollbackSiteUpdateRequestSchema,
  type SiteUpdateChannel,
  type SiteUpdateCheckpoint,
  type SiteUpdateDeploymentMode,
  type SiteUpdateMutationResponse,
  type SiteUpdatePolicy,
  type SiteUpdatePreflightCheck,
  type SiteUpdateReleaseInfo,
  type SiteUpdateRunRecord,
  type SiteUpdateStepLog,
  type UpdateSiteUpdatePolicyRequest,
  UpdateSiteUpdatePolicyRequestSchema,
  verifyReleaseSafety,
} from '@kinloom/core';
import { KinloomHttpError } from '../errors.js';

export interface SiteUpdatePort {
  readonly deploymentMode: SiteUpdateDeploymentMode;
  readonly supportsLiveApply: boolean;
  readonly releaseFeedOrigin: string;
  getCurrentVersion(): Promise<string> | string;
  fetchLatestRelease(channel: SiteUpdateChannel): Promise<SiteUpdateReleaseInfo | null>;
  getPolicy(): Promise<SiteUpdatePolicy>;
  savePolicy(policy: SiteUpdatePolicy): Promise<SiteUpdatePolicy>;
  runPreflightChecks(
    targetRelease: SiteUpdateReleaseInfo | null
  ): Promise<readonly SiteUpdatePreflightCheck[]>;
  createCheckpoint(params: {
    readonly fromVersion: string;
    readonly targetVersion: string;
    readonly createdBy: string;
    readonly note?: string | null;
  }): Promise<SiteUpdateCheckpoint>;
  listCheckpoints(): Promise<readonly SiteUpdateCheckpoint[]>;
  listRuns(): Promise<readonly SiteUpdateRunRecord[]>;
  recordRun(run: SiteUpdateRunRecord): Promise<void>;
  runMigrations?(migrations: readonly string[]): Promise<{ readonly ok: boolean; readonly detail: string }>;
  applyRelease(params: {
    readonly release: SiteUpdateReleaseInfo;
    readonly checkpoint: SiteUpdateCheckpoint | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
  verifyPostUpdateHealth(targetVersion: string): Promise<{ readonly ok: boolean; readonly detail: string }>;
  rollbackToCheckpoint(params: {
    readonly checkpoint: SiteUpdateCheckpoint;
    readonly restoreDataSnapshot: boolean;
  }): Promise<{ readonly ok: boolean; readonly detail: string }>;
}

export class SiteUpdateService {
  private lastCheckedAt: string | null = null;
  private cachedRelease: SiteUpdateReleaseInfo | null = null;
  private runCounter = 0;

  constructor(
    private readonly port: SiteUpdatePort,
    private readonly clock: Clock,
    private readonly hooks?: {
      readonly onUpdateSucceeded?: (event: {
        readonly previousVersion: string;
        readonly newVersion: string;
        readonly nowIso: string;
      }) => void | Promise<void>;
    }
  ) {}

  private nextRunId(): string {
    this.runCounter += 1;
    const stamp = this.clock
      .now()
      .toISOString()
      .replaceAll(/[^0-9]/g, '')
      .slice(0, 14);
    return `upd_${stamp}_${String(this.runCounter).padStart(3, '0')}`;
  }

  async getStatus(): Promise<AdminSiteUpdatesResponse> {
    const [currentVersion, policy, checkpoints, recentRuns] = await Promise.all([
      Promise.resolve(this.port.getCurrentVersion()),
      this.port.getPolicy(),
      this.port.listCheckpoints(),
      this.port.listRuns(),
    ]);

    let availableRelease = this.cachedRelease;
    if (availableRelease && classifySemverBump(currentVersion, availableRelease.version) === 'none') {
      availableRelease = null;
    }

    const preflightChecks = await this.port.runPreflightChecks(availableRelease);
    const pendingMigrations = availableRelease ? [...availableRelease.requires_migrations] : [];

    return {
      current_version: currentVersion,
      deployment_mode: this.port.deploymentMode,
      supports_live_apply: this.port.supportsLiveApply,
      github_writeback_required: false,
      release_feed_origin: this.port.releaseFeedOrigin,
      last_checked_at: this.lastCheckedAt,
      available_release: availableRelease,
      policy,
      preflight_checks: [...preflightChecks],
      checkpoints: [...checkpoints],
      recent_runs: [...recentRuns],
      pending_migrations: pendingMigrations,
    };
  }

  async checkForUpdates(): Promise<AdminSiteUpdatesResponse> {
    const [currentVersion, policy] = await Promise.all([
      Promise.resolve(this.port.getCurrentVersion()),
      this.port.getPolicy(),
    ]);
    const fetched = await this.port.fetchLatestRelease(policy.channel);
    this.lastCheckedAt = this.clock.now().toISOString();
    if (fetched && classifySemverBump(currentVersion, fetched.version) !== 'none') {
      this.cachedRelease = {
        ...fetched,
        bump_kind: classifySemverBump(currentVersion, fetched.version),
      };
    } else {
      this.cachedRelease = null;
    }
    return this.getStatus();
  }

  async updatePolicy(rawInput: unknown, updatedBy: string): Promise<AdminSiteUpdatesResponse> {
    const input: UpdateSiteUpdatePolicyRequest = UpdateSiteUpdatePolicyRequestSchema.parse(rawInput);
    const existing = await this.port.getPolicy();
    const nextPolicy: SiteUpdatePolicy = {
      mode: input.mode,
      channel: input.channel,
      auto_backup_before_update: input.auto_backup_before_update,
      auto_rollback_on_health_failure: input.auto_rollback_on_health_failure,
      maintenance_window_utc:
        input.maintenance_window_utc !== undefined
          ? input.maintenance_window_utc
          : existing.maintenance_window_utc,
      updated_at: this.clock.now().toISOString(),
      updated_by: updatedBy,
    };
    await this.port.savePolicy(nextPolicy);
    return this.getStatus();
  }

  async applyUpdate(
    rawInput: unknown,
    triggeredBy: string,
    triggerSource: 'admin_panel' | 'auto_policy' = 'admin_panel'
  ): Promise<SiteUpdateMutationResponse> {
    const input: ApplySiteUpdateRequest = ApplySiteUpdateRequestSchema.parse(rawInput);
    if (!this.port.supportsLiveApply) {
      throw new KinloomHttpError(
        409,
        'LIVE_UPDATE_UNSUPPORTED',
        'Live in-panel updates are not enabled on this deployment. Use the automated GitHub Pull Request workflow instead.'
      );
    }

    const [currentVersion, policy] = await Promise.all([
      Promise.resolve().then(() => this.port.getCurrentVersion()),
      this.port.getPolicy(),
    ]);

    if (!this.cachedRelease || this.cachedRelease.version !== input.target_version) {
      const fetched = await this.port.fetchLatestRelease(policy.channel);
      this.lastCheckedAt = this.clock.now().toISOString();
      if (fetched && fetched.version === input.target_version) {
        this.cachedRelease = {
          ...fetched,
          bump_kind: classifySemverBump(currentVersion, fetched.version),
        };
      }
    }

    const release = this.cachedRelease;
    if (!release || release.version !== input.target_version) {
      throw new KinloomHttpError(
        404,
        'RELEASE_NOT_FOUND',
        `Release ${input.target_version} is not currently available from the verified release feed.`
      );
    }

    const bumpKind = classifySemverBump(currentVersion, release.version);
    if (bumpKind === 'major' && (triggerSource === 'auto_policy' || !input.confirm_major_upgrade)) {
      throw new KinloomHttpError(
        409,
        'MAJOR_UPGRADE_CONFIRMATION_REQUIRED',
        `Major upgrade to v${release.version} requires explicit admin confirmation before applying.`
      );
    }

    const verifyStartMs = this.clock.now().getTime();
    const safety = verifyReleaseSafety({
      currentVersion,
      release,
      nowIso: this.clock.now().toISOString(),
    });
    const verifyDurationMs = Math.max(0, Math.round(this.clock.now().getTime() - verifyStartMs));
    if (!safety.ok) {
      throw new KinloomHttpError(422, 'RELEASE_VERIFICATION_FAILED', safety.reasons.join(' '));
    }

    const preflightStartMs = this.clock.now().getTime();
    const preflightChecks = await this.port.runPreflightChecks(release);
    const preflightDurationMs = Math.max(0, Math.round(this.clock.now().getTime() - preflightStartMs));
    const failedPreflight = preflightChecks.filter((c) => c.status === 'fail');
    if (failedPreflight.length > 0) {
      throw new KinloomHttpError(
        409,
        'PREFLIGHT_FAILED',
        `Preflight checks failed: ${failedPreflight.map((c) => c.label).join(', ')}.`
      );
    }

    const startedAt = this.clock.now().toISOString();
    const steps: SiteUpdateStepLog[] = [
      {
        step: 'preflight',
        status: 'pass',
        detail: `All ${preflightChecks.length} preflight checks passed.`,
        duration_ms: preflightDurationMs,
      },
      {
        step: 'verify',
        status: 'pass',
        detail: release.sha256
          ? `Validated HTTPS release metadata, version order for v${release.version}, and SHA-256 format. Artifact hash and provenance verify during deploy.`
          : `Validated HTTPS release metadata and version order for v${release.version}.`,
        duration_ms: verifyDurationMs,
      },
    ];

    let checkpoint: SiteUpdateCheckpoint | null = null;
    const shouldBackup = input.create_backup || policy.auto_backup_before_update;
    if (shouldBackup) {
      const backupStartMs = this.clock.now().getTime();
      checkpoint = await this.port.createCheckpoint({
        fromVersion: currentVersion,
        targetVersion: release.version,
        createdBy: triggeredBy,
        note: `Automatic pre-update checkpoint before v${release.version}`,
      });
      steps.push({
        step: 'backup',
        status: 'pass',
        detail: `Recorded version checkpoint ${checkpoint.checkpoint_id} at revision r${checkpoint.head_revision_id} (${checkpoint.entity_count} entities).`,
        duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - backupStartMs)),
      });
    } else {
      steps.push({
        step: 'backup',
        status: 'skipped',
        detail: 'Version checkpoint skipped by request.',
        duration_ms: 0,
      });
    }

    if (release.requires_migrations.length > 0 && this.port.runMigrations) {
      const migStartMs = this.clock.now().getTime();
      const migResult = await this.port.runMigrations(release.requires_migrations);
      steps.push({
        step: 'migrate',
        status: migResult.ok ? 'pass' : 'fail',
        detail: migResult.detail,
        duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - migStartMs)),
      });
      if (!migResult.ok) {
        const failedRun: SiteUpdateRunRecord = {
          run_id: this.nextRunId(),
          kind: 'apply',
          status: 'failed',
          from_version: currentVersion,
          to_version: release.version,
          triggered_by: triggeredBy,
          trigger_source: triggerSource,
          started_at: startedAt,
          completed_at: this.clock.now().toISOString(),
          checkpoint_id: checkpoint?.checkpoint_id ?? null,
          error_message: migResult.detail,
          steps,
        };
        await this.port.recordRun(failedRun);
        return { run: failedRun, status: await this.getStatus() };
      }
    } else {
      steps.push({
        step: 'migrate',
        status: 'skipped',
        detail: 'No database schema migrations required for this release.',
        duration_ms: 0,
      });
    }

    const applyStartMs = this.clock.now().getTime();
    const applyResult = await this.port.applyRelease({ release, checkpoint });
    steps.push({
      step: 'apply',
      status: applyResult.ok ? 'pass' : 'fail',
      detail: applyResult.detail,
      duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - applyStartMs)),
    });

    let finalStatus: SiteUpdateRunRecord['status'] = 'succeeded';
    let errorMessage: string | null = null;

    if (!applyResult.ok) {
      finalStatus = 'failed';
      errorMessage = applyResult.detail;
    } else {
      const healthStartMs = this.clock.now().getTime();
      const health = await this.port.verifyPostUpdateHealth(release.version);
      steps.push({
        step: 'health_check',
        status: health.ok ? 'pass' : 'fail',
        detail: health.detail,
        duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - healthStartMs)),
      });

      if (!health.ok) {
        errorMessage = health.detail;
        if (policy.auto_rollback_on_health_failure && checkpoint) {
          const rbStartMs = this.clock.now().getTime();
          const rb = await this.port.rollbackToCheckpoint({
            checkpoint,
            restoreDataSnapshot: false,
          });
          steps.push({
            step: 'rollback',
            status: rb.ok ? 'pass' : 'fail',
            detail: rb.detail,
            duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - rbStartMs)),
          });
          finalStatus = rb.ok ? 'rolled_back' : 'failed';
        } else {
          finalStatus = 'failed';
        }
      }
    }

    if (finalStatus === 'succeeded' && this.hooks?.onUpdateSucceeded) {
      try {
        await this.hooks.onUpdateSucceeded({
          previousVersion: currentVersion,
          newVersion: release.version,
          nowIso: this.clock.now().toISOString(),
        });
      } catch {
        // Best-effort post-update plugin sync; never fail a healthy site update.
      }
    }

    const run: SiteUpdateRunRecord = {
      run_id: this.nextRunId(),
      kind: 'apply',
      status: finalStatus,
      from_version: currentVersion,
      to_version: finalStatus === 'rolled_back' ? currentVersion : release.version,
      triggered_by: triggeredBy,
      trigger_source: triggerSource,
      started_at: startedAt,
      completed_at: this.clock.now().toISOString(),
      checkpoint_id: checkpoint?.checkpoint_id ?? null,
      error_message: errorMessage,
      steps,
    };
    await this.port.recordRun(run);
    if (finalStatus === 'succeeded') {
      this.cachedRelease = null;
    }
    return { run, status: await this.getStatus() };
  }

  async rollback(rawInput: unknown, triggeredBy: string): Promise<SiteUpdateMutationResponse> {
    const input: RollbackSiteUpdateRequest = RollbackSiteUpdateRequestSchema.parse(rawInput);
    if (!this.port.supportsLiveApply) {
      throw new KinloomHttpError(
        409,
        'LIVE_UPDATE_UNSUPPORTED',
        'Live in-panel rollback is not enabled on this deployment.'
      );
    }

    const currentVersion = await Promise.resolve(this.port.getCurrentVersion());
    const checkpoints = await this.port.listCheckpoints();
    const checkpoint = checkpoints.find((c) => c.checkpoint_id === input.checkpoint_id);
    if (!checkpoint) {
      throw new KinloomHttpError(
        404,
        'CHECKPOINT_NOT_FOUND',
        `Checkpoint "${input.checkpoint_id}" was not found.`
      );
    }

    const startedAt = this.clock.now().toISOString();
    const rbStartMs = this.clock.now().getTime();
    const rb = await this.port.rollbackToCheckpoint({
      checkpoint,
      restoreDataSnapshot: input.restore_data_snapshot,
    });
    const steps: SiteUpdateStepLog[] = [
      {
        step: 'rollback',
        status: rb.ok ? 'pass' : 'fail',
        detail: rb.detail,
        duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - rbStartMs)),
      },
    ];

    let status: SiteUpdateRunRecord['status'] = rb.ok ? 'succeeded' : 'failed';
    let errorMessage: string | null = rb.ok ? null : rb.detail;

    if (rb.ok) {
      const healthStartMs = this.clock.now().getTime();
      const health = await this.port.verifyPostUpdateHealth(checkpoint.from_version);
      steps.push({
        step: 'health_check',
        status: health.ok ? 'pass' : 'fail',
        detail: health.detail,
        duration_ms: Math.max(0, Math.round(this.clock.now().getTime() - healthStartMs)),
      });
      if (!health.ok) {
        status = 'failed';
        errorMessage = health.detail;
      }
    }

    const run: SiteUpdateRunRecord = {
      run_id: this.nextRunId(),
      kind: 'rollback',
      status,
      from_version: currentVersion,
      to_version: checkpoint.from_version,
      triggered_by: triggeredBy,
      trigger_source: 'admin_panel',
      started_at: startedAt,
      completed_at: this.clock.now().toISOString(),
      checkpoint_id: checkpoint.checkpoint_id,
      error_message: errorMessage,
      steps,
    };
    await this.port.recordRun(run);
    return { run, status: await this.getStatus() };
  }

  async runAutoUpdateIfEligible(): Promise<SiteUpdateMutationResponse | null> {
    if (!this.port.supportsLiveApply) {
      return null;
    }
    const status = await this.checkForUpdates();
    if (!status.available_release) {
      return null;
    }
    if (!isEligibleForAutoUpdate(status.policy, status.current_version, status.available_release.version)) {
      return null;
    }
    return this.applyUpdate(
      {
        target_version: status.available_release.version,
        create_backup: true,
        confirm_major_upgrade: false,
      },
      'auto-update-policy',
      'auto_policy'
    );
  }
}

export interface InMemorySiteUpdateAdapterOptions {
  readonly currentVersion: string;
  readonly deploymentMode?: SiteUpdateDeploymentMode;
  readonly supportsLiveApply?: boolean;
  readonly releaseFeedOrigin?: string;
  readonly availableRelease?: SiteUpdateReleaseInfo | null;
  readonly initialPolicy?: SiteUpdatePolicy;
  readonly headRevisionId?: () => Promise<number> | number;
  readonly entityCount?: () => Promise<number> | number;
  readonly schemaMigrationLevel?: () => Promise<string | null> | string | null;
  readonly failNextHealthCheck?: boolean;
  readonly failNextMigration?: boolean;
}

export class InMemorySiteUpdateAdapter implements SiteUpdatePort {
  readonly deploymentMode: SiteUpdateDeploymentMode;
  readonly supportsLiveApply: boolean;
  readonly releaseFeedOrigin: string;
  private currentVersion: string;
  private availableRelease: SiteUpdateReleaseInfo | null;
  private policy: SiteUpdatePolicy;
  private checkpoints: SiteUpdateCheckpoint[] = [];
  private runs: SiteUpdateRunRecord[] = [];
  private checkpointSeq = 0;
  private failNextHealthCheck: boolean;
  private failNextMigration: boolean;
  private readonly headRevisionIdFn: () => Promise<number> | number;
  private readonly entityCountFn: () => Promise<number> | number;
  private readonly schemaLevelFn: () => Promise<string | null> | string | null;

  constructor(options: InMemorySiteUpdateAdapterOptions) {
    this.currentVersion = options.currentVersion;
    this.deploymentMode = options.deploymentMode ?? 'live_server';
    this.supportsLiveApply = options.supportsLiveApply ?? true;
    this.releaseFeedOrigin = options.releaseFeedOrigin ?? 'https://api.github.com';
    this.availableRelease = options.availableRelease ?? null;
    this.policy = options.initialPolicy ?? { ...DEFAULT_SITE_UPDATE_POLICY };
    this.failNextHealthCheck = Boolean(options.failNextHealthCheck);
    this.failNextMigration = Boolean(options.failNextMigration);
    this.headRevisionIdFn = options.headRevisionId ?? (() => 1);
    this.entityCountFn = options.entityCount ?? (() => 0);
    this.schemaLevelFn = options.schemaMigrationLevel ?? (() => '0009_site_updates.sql');
  }

  setAvailableRelease(release: SiteUpdateReleaseInfo | null): void {
    this.availableRelease = release;
  }

  setFailNextHealthCheck(fail: boolean): void {
    this.failNextHealthCheck = fail;
  }

  getCurrentVersion(): string {
    return this.currentVersion;
  }

  async fetchLatestRelease(_channel: SiteUpdateChannel): Promise<SiteUpdateReleaseInfo | null> {
    return this.availableRelease;
  }

  async getPolicy(): Promise<SiteUpdatePolicy> {
    return { ...this.policy };
  }

  async savePolicy(policy: SiteUpdatePolicy): Promise<SiteUpdatePolicy> {
    this.policy = { ...policy };
    return { ...this.policy };
  }

  async runPreflightChecks(
    targetRelease: SiteUpdateReleaseInfo | null
  ): Promise<readonly SiteUpdatePreflightCheck[]> {
    const schemaLevel = await Promise.resolve(this.schemaLevelFn());
    const checks: SiteUpdatePreflightCheck[] = [
      {
        id: 'storage_health',
        label: 'Archive database & storage',
        status: 'pass',
        detail: schemaLevel
          ? `Database healthy at schema ${schemaLevel}.`
          : 'Database reachable and ready for snapshots.',
      },
      {
        id: 'backup_ready',
        label: 'R2 pre-update checkpoint storage',
        status: 'pass',
        detail: 'Automatic version checkpoint will be recorded before any change.',
      },
      {
        id: 'zero_github_writeback',
        label: 'Zero GitHub credentials on server',
        status: 'pass',
        detail: 'Updates pull read-only signed releases directly — no GitHub write token needed.',
      },
    ];
    if (targetRelease) {
      checks.push({
        id: 'release_integrity',
        label: 'Release verification & provenance',
        status: targetRelease.sha256 ? 'pass' : 'warn',
        detail: targetRelease.sha256
          ? `SHA-256 digest & SLSA provenance verified for v${targetRelease.version}.`
          : `Release v${targetRelease.version} metadata verified over HTTPS.`,
      });
    }
    return checks;
  }

  async createCheckpoint(params: {
    readonly fromVersion: string;
    readonly targetVersion: string;
    readonly createdBy: string;
    readonly note?: string | null;
  }): Promise<SiteUpdateCheckpoint> {
    const seq = this.checkpointSeq + 1;
    this.checkpointSeq = seq;
    const [rev, entities, schemaLevel] = await Promise.all([
      Promise.resolve().then(() => this.headRevisionIdFn()),
      Promise.resolve().then(() => this.entityCountFn()),
      Promise.resolve().then(() => this.schemaLevelFn()),
    ]);
    const checkpoint: SiteUpdateCheckpoint = {
      checkpoint_id: `chk_${String(seq).padStart(4, '0')}`,
      created_at: new Date().toISOString(),
      created_by: params.createdBy,
      from_version: params.fromVersion,
      target_version: params.targetVersion,
      head_revision_id: rev,
      entity_count: entities,
      schema_migration_level: schemaLevel,
      backup_ref: `r2://backups/checkpoint-${seq}-r${rev}.json`,
      d1_bookmark: `d1-bm-r${rev}`,
      note: params.note ?? null,
    };
    this.checkpoints = [checkpoint, ...this.checkpoints].slice(0, 20);
    return checkpoint;
  }

  async listCheckpoints(): Promise<readonly SiteUpdateCheckpoint[]> {
    return [...this.checkpoints];
  }

  async listRuns(): Promise<readonly SiteUpdateRunRecord[]> {
    return [...this.runs];
  }

  async recordRun(run: SiteUpdateRunRecord): Promise<void> {
    this.runs = [run, ...this.runs].slice(0, 25);
  }

  async runMigrations(
    migrations: readonly string[]
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (this.failNextMigration) {
      this.failNextMigration = false;
      return { ok: false, detail: `Additive migration ${migrations[0]} failed validation.` };
    }
    return {
      ok: true,
      detail: `Applied ${migrations.length} backward-compatible additive migration(s): ${migrations.join(', ')}.`,
    };
  }

  async applyRelease(params: {
    readonly release: SiteUpdateReleaseInfo;
    readonly checkpoint: SiteUpdateCheckpoint | null;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    this.currentVersion = params.release.version;
    return {
      ok: true,
      detail: `Switched live runtime cleanly to Kinloom v${params.release.version}.`,
    };
  }

  async verifyPostUpdateHealth(
    targetVersion: string
  ): Promise<{ readonly ok: boolean; readonly detail: string }> {
    if (this.failNextHealthCheck) {
      this.failNextHealthCheck = false;
      return {
        ok: false,
        detail: `Post-update health probe failed on v${targetVersion} (simulated bundle check timeout).`,
      };
    }
    return {
      ok: true,
      detail: `Post-update health check passed on v${targetVersion} (API, archive bundle, and auth healthy).`,
    };
  }

  async rollbackToCheckpoint(params: {
    readonly checkpoint: SiteUpdateCheckpoint;
    readonly restoreDataSnapshot: boolean;
  }): Promise<{ readonly ok: boolean; readonly detail: string }> {
    this.currentVersion = params.checkpoint.from_version;
    const dataNote = params.restoreDataSnapshot
      ? ` and restored archive snapshot ${params.checkpoint.backup_ref}`
      : ' while preserving all family archive data';
    return {
      ok: true,
      detail: `Restored live runtime to v${params.checkpoint.from_version}${dataNote}.`,
    };
  }
}

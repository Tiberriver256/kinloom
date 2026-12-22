import {
  type BookBackendBuildStatus,
  type BookBackendCapabilities,
  type BookBackendContext,
  type BookBackendHealthReport,
  type BookBackendHealthStatus,
  type BookBackendKind,
  type BookBackendScheduleState,
  type BookBackendSetupCheck,
  type BookBackendSetupReport,
  type BookBackendTriggerResult,
  evaluateBookBackendChangeCheck,
} from './contracts.js';

/**
 * Shared capability descriptor for live book publishing backends
 * (Cloudflare Container and GitHub Actions).
 */
export const LIVE_BOOK_BACKEND_CAPABILITIES: Readonly<BookBackendCapabilities> = Object.freeze({
  supportsLiveHealth: true,
  supportsSchedule: true,
  supportsManualTrigger: true,
  supportsDeploymentSync: true,
});

export type LiveBookBackendHealthStatus = 'healthy' | 'degraded' | 'unhealthy';

export interface LiveBookBackendIdentity {
  readonly backendId: string;
  readonly backendKind: BookBackendKind;
}

export type LiveBookBackendHealthContext = Pick<
  BookBackendContext,
  | 'currentContentHash'
  | 'publishedContentHash'
  | 'pluginVersion'
  | 'lastBuildAt'
  | 'lastBuildStatus'
  | 'nowIso'
>;

export interface DeriveLiveBookBackendHealthStatusInput {
  readonly unhealthy: boolean;
  readonly contentHashDrift: boolean;
  readonly pluginVersionDrift: boolean;
}

export interface BuildLiveBookBackendHealthReportInput extends LiveBookBackendIdentity {
  readonly status: BookBackendHealthStatus;
  readonly summary: string;
  readonly lastBuildAt?: string | null | undefined;
  readonly lastBuildStatus?: BookBackendBuildStatus | undefined;
  readonly lastBuildUrl?: string | null | undefined;
  readonly contentHashDrift?: boolean | undefined;
  readonly pluginVersionDrift?: boolean | undefined;
  readonly deployedPluginVersion?: string | null | undefined;
  readonly checks: readonly BookBackendSetupCheck[];
}

export interface BuildUnconfiguredBookBackendHealthReportInput extends LiveBookBackendIdentity {
  readonly summary: string;
  readonly check: BookBackendSetupCheck;
}

export interface BuildErrorBookBackendHealthReportInput extends LiveBookBackendIdentity {
  readonly error: unknown;
  readonly summaryPrefix: string;
  readonly checkId: string;
  readonly checkLabel: string;
}

export interface EvaluateBookBackendTriggerSkipOptions {
  readonly force?: boolean | undefined;
  readonly message?: string | undefined;
}

export interface BuildBookBackendSetupReportInput extends LiveBookBackendIdentity {
  readonly checks: readonly BookBackendSetupCheck[];
  readonly readySummary: string;
  readonly notReadySummary: string;
}

export interface BuildLiveBookBackendScheduleStateInput {
  readonly enabled: boolean;
  readonly cron: string | null;
  readonly timezone?: string | null | undefined;
  readonly description?: string | undefined;
  readonly providerLabel?: string | undefined;
  readonly pausedDescription?: string | undefined;
  readonly lastRunAt: string | null;
  readonly nextRunAt?: string | null | undefined;
  readonly source: string;
}

/**
 * Determines whether a live book backend has unpublished or drifted content.
 * Live backends treat an absent `publishedContentHash` as drifted.
 */
export function hasLiveBookContentHashDrift(
  ctx: Pick<BookBackendContext, 'currentContentHash' | 'publishedContentHash'>
): boolean {
  return ctx.publishedContentHash === null || ctx.publishedContentHash !== ctx.currentContentHash;
}

/**
 * Determines whether the deployed backend plugin version differs from the expected version.
 */
export function hasBookPluginVersionDrift(
  deployedPluginVersion: string | null,
  expectedPluginVersion: string
): boolean {
  return deployedPluginVersion !== expectedPluginVersion;
}

/**
 * Derives the 3-state health status for a live book publishing backend.
 */
export function deriveLiveBookBackendHealthStatus(
  input: DeriveLiveBookBackendHealthStatusInput
): LiveBookBackendHealthStatus {
  if (input.unhealthy) {
    return 'unhealthy';
  }
  if (input.pluginVersionDrift || input.contentHashDrift) {
    return 'degraded';
  }
  return 'healthy';
}

/**
 * Assembles a monitored `BookBackendHealthReport` for a live book publishing backend.
 */
export function buildLiveBookBackendHealthReport(
  ctx: LiveBookBackendHealthContext,
  input: BuildLiveBookBackendHealthReportInput
): BookBackendHealthReport {
  return {
    backendId: input.backendId,
    backendKind: input.backendKind,
    status: input.status,
    monitored: true,
    summary: input.summary,
    checkedAt: ctx.nowIso,
    lastBuildAt: input.lastBuildAt ?? ctx.lastBuildAt,
    lastBuildStatus: input.lastBuildStatus ?? ctx.lastBuildStatus,
    lastBuildUrl: input.lastBuildUrl ?? null,
    contentHashDrift: input.contentHashDrift ?? hasLiveBookContentHashDrift(ctx),
    pluginVersionDrift: input.pluginVersionDrift ?? false,
    deployedPluginVersion: input.deployedPluginVersion ?? null,
    expectedPluginVersion: ctx.pluginVersion,
    checks: [...input.checks],
  };
}

/**
 * Assembles an `unconfigured` health report for a live book publishing backend.
 */
export function buildUnconfiguredBookBackendHealthReport(
  ctx: LiveBookBackendHealthContext,
  input: BuildUnconfiguredBookBackendHealthReportInput
): BookBackendHealthReport {
  return buildLiveBookBackendHealthReport(ctx, {
    backendId: input.backendId,
    backendKind: input.backendKind,
    status: 'unconfigured',
    summary: input.summary,
    checks: [input.check],
  });
}

/**
 * Assembles an `unhealthy` health report from a caught error during a live health probe.
 */
export function buildErrorBookBackendHealthReport(
  ctx: LiveBookBackendHealthContext,
  input: BuildErrorBookBackendHealthReportInput
): BookBackendHealthReport {
  const message = input.error instanceof Error ? input.error.message : String(input.error);
  return buildLiveBookBackendHealthReport(ctx, {
    backendId: input.backendId,
    backendKind: input.backendKind,
    status: 'unhealthy',
    summary: `${input.summaryPrefix}: ${message}`,
    checks: [
      {
        id: input.checkId,
        label: input.checkLabel,
        status: 'fail',
        detail: message,
      },
    ],
  });
}

/**
 * Builds a rejected `failed` trigger result for unconfigured or errored trigger guards.
 */
export function buildBookBackendTriggerFailure(
  ctx: Pick<BookBackendContext, 'nowIso'>,
  message: string
): BookBackendTriggerResult {
  return {
    accepted: false,
    status: 'failed',
    runId: null,
    runUrl: null,
    message,
    triggeredAt: ctx.nowIso,
  };
}

/**
 * Builds a rejected `failed` trigger result for non-OK HTTP responses.
 */
export function buildBookBackendTriggerHttpFailure(
  ctx: Pick<BookBackendContext, 'nowIso'>,
  label: string,
  statusCode: number
): BookBackendTriggerResult {
  return buildBookBackendTriggerFailure(ctx, `${label} failed with HTTP ${statusCode}.`);
}

/**
 * Evaluates whether a build trigger can be skipped as `skipped_unchanged` via
 * `evaluateBookBackendChangeCheck`. Returns `null` when a rebuild is required.
 */
export function evaluateBookBackendTriggerSkip(
  ctx: Pick<
    BookBackendContext,
    'currentContentHash' | 'publishedContentHash' | 'engineVersion' | 'publishedEngineVersion' | 'nowIso'
  >,
  options: EvaluateBookBackendTriggerSkipOptions = {}
): BookBackendTriggerResult | null {
  const changeCheck = evaluateBookBackendChangeCheck(ctx, Boolean(options.force));
  if (changeCheck.needsRebuild) {
    return null;
  }
  return {
    accepted: false,
    status: 'skipped_unchanged',
    runId: null,
    runUrl: null,
    message: options.message ?? 'Books are already up to date with the current archive content hash.',
    triggeredAt: ctx.nowIso,
  };
}

/**
 * Assembles a `BookBackendSetupReport`, deriving `ready` from the absence of any `'fail'` check.
 */
export function buildBookBackendSetupReport(
  ctx: Pick<BookBackendContext, 'nowIso'>,
  input: BuildBookBackendSetupReportInput
): BookBackendSetupReport {
  const ready = input.checks.every((check) => check.status !== 'fail');
  return {
    backendId: input.backendId,
    backendKind: input.backendKind,
    ready,
    summary: ready ? input.readySummary : input.notReadySummary,
    checkedAt: ctx.nowIso,
    checks: [...input.checks],
  };
}

/**
 * Assembles a `BookBackendScheduleState` for a live book publishing backend with
 * `supported: true` and a default `'UTC'` timezone.
 */
export function buildLiveBookBackendScheduleState(
  input: BuildLiveBookBackendScheduleStateInput
): BookBackendScheduleState {
  const timezone = input.timezone ?? 'UTC';
  const description =
    input.description ??
    (input.enabled
      ? `Scheduled via ${input.providerLabel ?? input.source} (${input.cron ?? 'unscheduled'} ${timezone}).`
      : (input.pausedDescription ?? `${input.providerLabel ?? input.source} schedule is paused.`));

  return {
    supported: true,
    enabled: input.enabled,
    cron: input.cron,
    timezone,
    description,
    lastRunAt: input.lastRunAt,
    nextRunAt: input.nextRunAt ?? null,
    source: input.source,
  };
}

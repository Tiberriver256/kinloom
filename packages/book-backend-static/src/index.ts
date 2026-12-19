import {
  type BookBackendChangeCheckResult,
  type BookBackendContext,
  type BookBackendHealthReport,
  type BookBackendScheduleState,
  type BookBackendScheduleUpdate,
  type BookBackendSetupCheck,
  type BookBackendSetupReport,
  type BookBackendSyncDeploymentRequest,
  type BookBackendSyncDeploymentResult,
  type BookBackendTriggerRequest,
  type BookBackendTriggerResult,
  type BookPublishingBackend,
  evaluateBookBackendChangeCheck,
} from '@kinloom/core';

export const STATIC_BOOK_BACKEND_ID = 'kinloom-book-backend-static';
export const STATIC_BOOK_BACKEND_VERSION = '0.159.11';

export interface StaticBookBackendOptions {
  readonly outputDir?: string | undefined;
  readonly version?: string | undefined;
  /**
   * Optional inline build runner invoked during static site generation (`kinloom build` / publish pipeline).
   */
  readonly runInlineBuild?:
    | ((params: {
        readonly ctx: BookBackendContext;
        readonly force: boolean;
        readonly outputDir: string;
      }) => Promise<{ readonly artifactCount: number; readonly runId?: string | undefined }>)
    | undefined;
}

/**
 * Static-site book publishing backend plugin.
 * Books are compiled inline during the static publish pipeline; live server
 * health monitoring and runtime scheduling are not applicable.
 */
export function createStaticBookBackend(options: StaticBookBackendOptions = {}): BookPublishingBackend {
  const outputDir = options.outputDir?.trim() || 'dist/books';
  const version = options.version?.trim() || STATIC_BOOK_BACKEND_VERSION;

  return {
    id: STATIC_BOOK_BACKEND_ID,
    kind: 'static',
    displayName: 'Static Site Publish Pipeline',
    version,
    capabilities: {
      supportsLiveHealth: false,
      supportsSchedule: false,
      supportsManualTrigger: Boolean(options.runInlineBuild),
      supportsDeploymentSync: false,
    },

    async checkForChanges(ctx: BookBackendContext): Promise<BookBackendChangeCheckResult> {
      return evaluateBookBackendChangeCheck(ctx, false);
    },

    async triggerBuild(
      ctx: BookBackendContext,
      request?: BookBackendTriggerRequest
    ): Promise<BookBackendTriggerResult> {
      const force = Boolean(request?.force);
      const changeCheck = evaluateBookBackendChangeCheck(ctx, force);
      if (!changeCheck.needsRebuild) {
        return {
          accepted: false,
          status: 'skipped_unchanged',
          runId: null,
          runUrl: null,
          message: 'Static book artifacts are already up to date with the current archive content hash.',
          triggeredAt: ctx.nowIso,
        };
      }
      if (!options.runInlineBuild) {
        return {
          accepted: false,
          status: 'idle',
          runId: null,
          runUrl: null,
          message:
            'Static sites compile books inside the static publish pipeline (no live server trigger is configured).',
          triggeredAt: ctx.nowIso,
        };
      }
      const result = await options.runInlineBuild({ ctx, force, outputDir });
      return {
        accepted: true,
        status: 'succeeded',
        runId: result.runId ?? `static-${ctx.nowIso}`,
        runUrl: null,
        message: `Compiled ${result.artifactCount} book artifact(s) into ${outputDir} during static publish.`,
        triggeredAt: ctx.nowIso,
      };
    },

    async getSchedule(ctx: BookBackendContext): Promise<BookBackendScheduleState> {
      return {
        supported: false,
        enabled: false,
        cron: null,
        timezone: 'UTC',
        description: 'Rendered inline during static site deployment; no external schedule is needed.',
        lastRunAt: ctx.lastBuildAt,
        nextRunAt: null,
        source: 'static-pipeline',
      };
    },

    async updateSchedule(
      _ctx: BookBackendContext,
      _update: BookBackendScheduleUpdate
    ): Promise<BookBackendScheduleState> {
      throw new Error(
        'Static book publishing runs inside the static site build pipeline and does not support a live cron schedule.'
      );
    },

    async getHealth(ctx: BookBackendContext): Promise<BookBackendHealthReport> {
      const contentHashDrift =
        ctx.publishedContentHash !== null && ctx.publishedContentHash !== ctx.currentContentHash;
      return {
        backendId: STATIC_BOOK_BACKEND_ID,
        backendKind: 'static',
        status: 'static_pipeline',
        monitored: false,
        summary:
          'Static site mode: books are rendered inside the static publish pipeline; live backend health monitoring is disabled.',
        checkedAt: ctx.nowIso,
        lastBuildAt: ctx.lastBuildAt,
        lastBuildStatus: ctx.lastBuildStatus,
        lastBuildUrl: null,
        contentHashDrift,
        pluginVersionDrift: false,
        deployedPluginVersion: version,
        expectedPluginVersion: ctx.pluginVersion,
        checks: [
          {
            id: 'static-pipeline-mode',
            label: 'Static Publish Pipeline',
            status: 'pass',
            detail: `Artifacts are emitted to ${outputDir} at static build time.`,
          },
        ],
      };
    },

    async inspectSetup(ctx: BookBackendContext): Promise<BookBackendSetupReport> {
      const checks: BookBackendSetupCheck[] = [
        {
          id: 'output-dir',
          label: 'Static Artifact Output Path',
          status: outputDir.length > 0 ? 'pass' : 'fail',
          detail: `Configured static output directory: ${outputDir}`,
        },
        {
          id: 'content-hash',
          label: 'Archive Content Hash',
          status:
            ctx.publishedContentHash === ctx.currentContentHash
              ? 'pass'
              : ctx.publishedContentHash === null
                ? 'warn'
                : 'warn',
          detail:
            ctx.publishedContentHash === ctx.currentContentHash
              ? 'Prebuilt static books match the current archive content hash.'
              : 'Archive content has changed since the last static book build; the next static deploy will rebuild them.',
        },
      ];
      return {
        backendId: STATIC_BOOK_BACKEND_ID,
        backendKind: 'static',
        ready: checks.every((check) => check.status !== 'fail'),
        summary: 'Static book publishing pipeline is configured.',
        checkedAt: ctx.nowIso,
        checks,
      };
    },

    async syncDeployment(
      ctx: BookBackendContext,
      request: BookBackendSyncDeploymentRequest
    ): Promise<BookBackendSyncDeploymentResult> {
      return {
        updated: false,
        targetVersion: request.targetVersion,
        previousVersion: request.previousVersion ?? ctx.syncedPluginVersion,
        targetResource: outputDir,
        summary:
          'Static sites automatically use the installed npm package version on the next static build; no external deployment sync is required.',
        syncedAt: ctx.nowIso,
        changeUrl: null,
      };
    },
  };
}
